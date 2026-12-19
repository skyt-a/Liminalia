/**
 * Web Audio による音響フィルタ（@bgm / @se / @voice の filter=、および @voice-filter）。
 * こもり音（muffled: 壁越し・水中）、電話越し（phone）、無線・ラジオ（radio）、ホール残響（hall）の4種を提供し、
 * 強度（0〜100）に応じた原音とのミックスおよびフェード切り替えを行う。
 * ルーティングは input → dry → output と input → フィルタ段 → wet → output の並列構成で、dry / wet ゲイン比で強度とフェードを制御する。
 */

export const SOUND_FILTERS = ["muffled", "phone", "radio", "hall"] as const;
export type SoundFilterType = (typeof SOUND_FILTERS)[number];

/** 適用する音響フィルタ指定（strength は 0〜100）。 */
export interface SoundFilter {
  type: SoundFilterType;
  strength: number;
}

/** シリアライズされた状態値（{ type, strength }）を検証して SoundFilter に変換する（"none"、未知の種別、強度 0 以下は null）。 */
export function soundFilter(v: unknown): SoundFilter | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { type?: unknown; strength?: unknown };
  if (typeof o.type !== "string" || !(SOUND_FILTERS as readonly string[]).includes(o.type)) return null;
  const strength = typeof o.strength === "number" && Number.isFinite(o.strength) ? Math.max(0, Math.min(100, o.strength)) : 100;
  return strength === 0 ? null : { type: o.type as SoundFilterType, strength };
}

/** ホール残響用のインパルス応答バッファ（AudioContext ごとに1つ生成して共有）。 */
const halls = new WeakMap<BaseAudioContext, AudioBuffer>();

function hallImpulse(context: BaseAudioContext): AudioBuffer {
  let buffer = halls.get(context);
  if (buffer) return buffer;
  const seconds = 2.4;
  const length = Math.floor(context.sampleRate * seconds);
  buffer = context.createBuffer(2, length, context.sampleRate);
  // 毎回同じ残響特性になるよう固定シードの疑似乱数で減衰ノイズを生成する
  let seed = 0x2f6b1d3;
  const noise = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000 - 0.5;
  };
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) data[i] = noise() * 2 * Math.pow(1 - i / length, 2.6);
  }
  halls.set(context, buffer);
  return buffer;
}

/** 電話・無線用の波形歪み（クリッピング）ノードを生成する（amount は 0〜1）。 */
function distortion(context: BaseAudioContext, amount: number): WaveShaperNode {
  const shaper = context.createWaveShaper();
  const n = 1024;
  const curve = new Float32Array(n);
  const k = amount * 40;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  shaper.curve = curve;
  shaper.oversample = "2x";
  return shaper;
}

function biquad(context: BaseAudioContext, type: BiquadFilterType, frequency: number, q = 0.707, gain = 0): BiquadFilterNode {
  const f = context.createBiquadFilter();
  f.type = type;
  f.frequency.value = frequency;
  f.Q.value = q;
  f.gain.value = gain;
  return f;
}

/** 指定種別のフィルタ処理ノード列を構築し、先頭ノードと末尾ノードを返す。 */
function buildChain(context: BaseAudioContext, type: SoundFilterType): { first: AudioNode; last: AudioNode } {
  const nodes: AudioNode[] = [];
  switch (type) {
    case "muffled":
      nodes.push(biquad(context, "lowpass", 650, 0.9), biquad(context, "lowpass", 1200, 0.5));
      break;
    case "phone":
      nodes.push(biquad(context, "highpass", 380, 0.9), biquad(context, "lowpass", 3200, 0.9), biquad(context, "peaking", 1600, 1.2, 6), distortion(context, 0.15));
      break;
    case "radio":
      nodes.push(biquad(context, "highpass", 600, 1.1), biquad(context, "lowpass", 2600, 1.1), biquad(context, "peaking", 1300, 1.4, 8), distortion(context, 0.45));
      break;
    case "hall": {
      const convolver = context.createConvolver();
      convolver.buffer = hallImpulse(context);
      nodes.push(biquad(context, "highpass", 180, 0.7), convolver);
      break;
    }
  }
  for (let i = 0; i < nodes.length - 1; i++) nodes[i]!.connect(nodes[i + 1]!);
  return { first: nodes[0]!, last: nodes.at(-1)! };
}

/** フィルタ強度から dry（原音）と wet（フィルタ通過音）のゲイン係数を算出する（hall は原音を残しつつ残響を加算する）。 */
function levels(filter: SoundFilter | null): { dry: number; wet: number } {
  if (!filter) return { dry: 1, wet: 0 };
  const s = filter.strength / 100;
  if (filter.type === "hall") return { dry: 1 - 0.35 * s, wet: 0.9 * s };
  // 電話・無線・こもり音は帯域制限で聴感音量が下がるため wet ゲインを少し補正する
  const boost = filter.type === "muffled" ? 1.15 : 1.3;
  return { dry: 1 - s, wet: s * boost };
}

/** 単一音源系統（BGM、各 SE チャンネル、ボイス）に挿入する dry/wet ミックス段。 */
export class FilterStage {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly dry: GainNode;
  private wet: { type: SoundFilterType; gain: GainNode; first: AudioNode } | null = null;
  private current: SoundFilter | null = null;

  constructor(private readonly context: BaseAudioContext) {
    this.input = context.createGain();
    this.output = context.createGain();
    this.dry = context.createGain();
    this.input.connect(this.dry).connect(this.output);
  }

  /** 現在適用されているフィルタ設定（未適用時は null）。 */
  get filter(): SoundFilter | null {
    return this.current;
  }

  /** フィルタ設定を変更・解除する（null で解除、fadeMs かけてクロスフェード遷移）。 */
  set(filter: SoundFilter | null, fadeMs: number): void {
    const now = this.context.currentTime;
    const end = now + Math.max(0, fadeMs) / 1000;
    const ramp = (param: AudioParam, to: number) => {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
      if (fadeMs > 0) param.linearRampToValueAtTime(to, end);
      else param.setValueAtTime(to, now);
    };
    const { dry, wet } = levels(filter);
    // フィルタ種別が変わる場合は新しい wet チェーンを構築し、旧チェーンはフェードアウト完了後に切断する
    if (this.wet && (!filter || filter.type !== this.wet.type)) {
      const old = this.wet;
      ramp(old.gain.gain, 0);
      this.wet = null;
      setTimeout(() => {
        try {
          this.input.disconnect(old.first);
        } catch {
          // 既に切断済みの場合は無視する
        }
        old.gain.disconnect();
      }, fadeMs + 100);
    }
    if (filter && !this.wet) {
      const { first, last } = buildChain(this.context, filter.type);
      const gain = this.context.createGain();
      gain.gain.setValueAtTime(0, now);
      this.input.connect(first);
      last.connect(gain).connect(this.output);
      this.wet = { type: filter.type, gain, first };
    }
    if (this.wet) ramp(this.wet.gain.gain, wet);
    ramp(this.dry.gain, dry);
    this.current = filter;
  }
}
