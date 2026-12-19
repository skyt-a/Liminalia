import { readLoopTags, type UiAudioMix } from "@liminalia/lang";
import type { SoundOptions, Value } from "@liminalia/runtime";
import { AUDIO_CACHE_LIMITS, AudioCache } from "./audio-cache.ts";
import { FilterStage, soundFilter, type SoundFilter } from "./audio-filter.ts";
import { StreamSource } from "./audio-stream.ts";

export { readLoopTags };
export { SOUND_FILTERS, soundFilter, type SoundFilter, type SoundFilterType } from "./audio-filter.ts";

/** 音声アセットの読み込み元フォルダ種別。 */
export type AudioFolder = "bgm" | "se" | "voice";
/** 音量を一括制御するバス系統（コンフィグ画面の各音量スライダーに対応）。 */
export type AudioBus = "bgm" | "sound" | "voice" | "ambience";
type Bus = AudioBus;

/** 現在の実行環境で <video> / <audio> の volume プロパティが機能するか判定する（iOS の Safari / WKWebView では変更できず常に 1 になる）。 */
let mediaVolumeWorks: boolean | undefined;
function canSetMediaVolume(): boolean {
  if (mediaVolumeWorks === undefined) {
    try {
      const probe = document.createElement("audio");
      probe.volume = 0.5;
      mediaVolumeWorks = Math.abs(probe.volume - 0.5) < 0.01;
    } catch {
      mediaVolumeWorks = true;
    }
  }
  return mediaVolumeWorks;
}

/** 再生オプション。ループ区間は秒（省略時はファイル埋め込みの LOOPSTART / LOOPLENGTH、なければ先頭〜末尾）、pan は -1（左）〜1（右）、rate は再生速度。 */
export interface PlayOptions {
  ambience?: boolean;
  loopStart?: number;
  loopEnd?: number;
  pan?: number;
  rate?: number;
  /** 再生開始位置（秒、一時停止位置からの再開時に指定）。 */
  offset?: number;
  /** 音響フィルタ（muffled / phone / radio / hall）。null または省略時は適用しない。 */
  filter?: SoundFilter | null;
  /** フィルタ適用時のクロスフェード時間（ミリ秒、同一 BGM 再生中のフィルタ切り替え用）。 */
  filterFadeMs?: number;
}

/** 音源ノード（デコード済み AudioBufferSourceNode またはストリーミング再生の StreamSource）。 */
type Source = AudioBufferSourceNode | StreamSource;

/**
 * 再生中音源のオーディオグラフルーティング
 * （source → input［定位ありなら StereoPanner、なしなら gain］→ gain →［ボイスのみ口パク計測用 meter］→［filter］→ 各バス系統）。
 * tail はバス系統直前のノードを保持し、後からフィルタ段を動的挿入する際の接続切り替えに使う。
 */
interface Voice {
  source: Source;
  input: AudioNode;
  gain: GainNode;
  bus: Bus;
  tail: AudioNode;
  filter?: FilterStage;
  meter?: AnalyserNode;
}

type BgmVoice = Voice & { file: string };

/** 再生中のボイスエントリ（speaker は話者名、地の文ボイスは null）。 */
type VoiceEntry = Voice & { speaker: string | null; endsAt: number; channel: number };

/**
 * このバイトサイズを超える BGM は一括デコードせずストリーミング再生（StreamSource）に切り替える（1MB の Vorbis は約1分で、展開時は 20MB 超）。
 * 配信元が HTTP Range リクエストに対応している場合のみ有効とし、非対応時は従来どおりデコード再生する。
 */
export const STREAM_BGM_BYTES = 1024 * 1024;
/** ストリーミング可否判定および埋め込みループタグ抽出のために先頭から取得するプローブサイズ（バイト）。 */
const PROBE_BYTES = 256 * 1024;

/**
 * 先頭プローブの結果。ranged は配信元が Range リクエストに応答したか、total はファイル総サイズ、tags は埋め込みループ区間。
 * data は先頭の要求で音源全体が返された場合のバッファ（一括デコードに流用後破棄する）。
 */
interface Probe {
  ranged: boolean;
  total: number;
  tags: { start?: number; end?: number } | null;
  data?: ArrayBuffer;
}

/**
 * デコード時の最大サンプルレート上限。
 * Web Audio は出力デバイスのサンプルレートに合わせて PCM 展開するため、96kHz 出力環境（Mac 等）では 44.1kHz / 48kHz 素材も倍サイズに膨張する（4.5分曲で約 200MB）。
 * 48kHz を上限として AudioContext を生成し、デバイス出力へのリサンプリングはブラウザ側に任せる。
 */
const MAX_SAMPLE_RATE = 48_000;

function createContext(): AudioContext {
  const context = new AudioContext();
  if (context.sampleRate <= MAX_SAMPLE_RATE) return context;
  try {
    const capped = new AudioContext({ sampleRate: MAX_SAMPLE_RATE });
    void context.close();
    return capped;
  } catch {
    return context;
  }
}

/**
 * Web Audio API ベースの音声再生プレイヤー（BGM 1系統、SE チャンネル別、ボイス チャンネル別）。
 * 音量は 0〜100、時間はミリ秒単位で指定する。
 */
export class AudioPlayer {
  readonly context = createContext();
  /** バス系統別のデコード済み AudioBuffer LRU キャッシュ。 */
  private readonly buffers: Record<"bgm" | "sound" | "voice", AudioCache<AudioBuffer>> = {
    bgm: new AudioCache<AudioBuffer>(AUDIO_CACHE_LIMITS.bgm, bufferBytes),
    sound: new AudioCache<AudioBuffer>(AUDIO_CACHE_LIMITS.sound, bufferBytes),
    voice: new AudioCache<AudioBuffer>(AUDIO_CACHE_LIMITS.voice, bufferBytes),
  };
  /** 長尺 BGM のストリーミング再生を有効にするか（ui.sound.streamBgm、既定 true）。 */
  private streaming = true;
  /** ストリーミング再生に切り替えるファイルサイズ閾値（バイト、テスト時に変更可能）。 */
  streamBytes = STREAM_BGM_BYTES;
  /** URL ごとの Range 対応・ループタグのプローブ結果キャッシュ。 */
  private readonly probes = new Map<string, Promise<Probe>>();
  private bgm: BgmVoice | null = null;
  /** クロスフェード遷移で次の曲のロード完了まで再生継続している旧 BGM（後続の停止・切り替え要求で確実に停止できるよう保持）。 */
  private crossfadeFrom: BgmVoice | null = null;
  private readonly se = new Map<string, Voice>();
  /** 再生中のボイスマップ（チャンネル番号 → ボイスエントリ。同時発話時は複数チャンネルを併用）。 */
  private readonly voices = new Map<number, VoiceEntry>();
  /** キャラクター別のボイス音量設定（0〜100、未設定の話者は 100）。 */
  private speakerVolumes: Record<string, number> = {};
  /** 全ボイス合算の音量レベル計測用アナライザ（口パク同期用）。 */
  private readonly voiceMeter = this.context.createAnalyser();
  private readonly meterData = new Float32Array(1024);
  /** コンフィグ画面の系統別マスターゲイン（BGM / SE / ボイス / 環境音）。 */
  private readonly master = { bgm: this.context.createGain(), sound: this.context.createGain(), voice: this.context.createGain(), ambience: this.context.createGain() };
  private readonly mix: Partial<Record<Bus, { gain: GainNode; filter: BiquadFilterNode | null }>> = {};
  /** 最終出力ゲイン。コンフィグ音量とは独立して外部から消音（Studio プレビューのミュート等: setMuted）する際に 0 にする。 */
  private readonly output = this.context.createGain();
  /** プレイヤー設定のマスター音量・全体ミュート用ゲインノード（setVolume）。 */
  private readonly overall = this.context.createGain();
  private overallVolume = 100;
  private overallMuted = false;
  /** コンフィグ画面の系統別音量値（0〜100、HTMLMediaElement の音量連動計算にも使用）。 */
  private readonly levels: Record<Bus, number> = { bgm: 100, sound: 100, voice: 100, ambience: 100 };
  /** 動画音声を連動させるバス系統（ui.sound.movie、null の場合はマスター音量のみ適用）。 */
  private mediaBus: Bus | null = "bgm";
  /** bindMedia で音量管理下に置いている HTMLMediaElement のマップ。 */
  private readonly media = new Map<HTMLMediaElement, { volume: number; bus: Bus | null; muted: boolean; gain: GainNode | null }>();
  /** ボイス再生中のみ BGM 音量を減衰させるダッキング用ゲインノード（duckLevel=1 の場合は減衰なし）。 */
  private readonly duck = this.context.createGain();
  private duckLevel = 1;
  private muted = false;

  constructor(
    private readonly url: (kind: AudioFolder, file: string) => string,
    /** ビルド時に元音源から抽出済みのループ区間取得関数（モバイル向け再圧縮音源などで埋め込みタグより優先して参照）。 */
    private readonly knownLoop?: (kind: AudioFolder, file: string) => { start?: number; end?: number } | undefined,
  ) {
    this.output.connect(this.overall);
    this.overall.connect(this.context.destination);
    this.master.bgm.connect(this.duck);
    this.duck.connect(this.output);
    this.master.sound.connect(this.output);
    this.master.ambience.connect(this.output);
    this.voiceMeter.fftSize = 1024;
    this.master.voice.connect(this.voiceMeter);
    this.voiceMeter.connect(this.output);
  }

  /** 外部ミュートの切り替え（再生自体は継続し、コンフィグ側の音量設定値は変更しない）。 */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.output.gain.setValueAtTime(muted ? 0 : 1, this.context.currentTime);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** 系統別マスター音量（0〜100）を設定する（再生中の音声にも即時反映）。 */
  setMasterVolume(kind: Bus, volume: number): void {
    this.levels[kind] = Math.max(0, Math.min(100, volume));
    this.master[kind].gain.setValueAtTime(this.levels[kind] / 100, this.context.currentTime);
    this.syncMedia();
  }

  /** シーン別オーディオミックスを適用する（コンフィグ音量に乗算され、ローパス指定のない系統はフィルタをバイパスする）。 */
  setMix(preset: UiAudioMix | undefined, fadeMs = 0): void {
    const now = this.context.currentTime;
    for (const bus of ["bgm", "sound", "ambience", "voice"] as const) {
      const setting = preset?.[bus === "sound" ? "se" : bus];
      const state = this.mix[bus];
      if (!setting && !state) continue;
      const target = bus === "bgm" ? this.duck : bus === "voice" ? this.voiceMeter : this.output;
      const entry = state ?? { gain: this.context.createGain(), filter: null };
      if (!state) {
        this.mix[bus] = entry;
        this.master[bus].disconnect(target);
        this.master[bus].connect(entry.gain);
        entry.gain.connect(target);
      }
      const lowpass = Number.isFinite(setting?.lowpass) ? Math.max(40, Math.min(this.context.sampleRate / 2, setting!.lowpass!)) : 0;
      if (lowpass && !entry.filter) {
        entry.gain.disconnect(target);
        entry.filter = this.context.createBiquadFilter();
        entry.filter.type = "lowpass";
        entry.filter.Q.value = Math.SQRT1_2;
        entry.gain.connect(entry.filter).connect(target);
      } else if (!lowpass && entry.filter) {
        entry.gain.disconnect(entry.filter);
        entry.filter.disconnect();
        entry.filter = null;
        entry.gain.connect(target);
      }
      entry.filter?.frequency.setValueAtTime(lowpass, now);
      const volume = Number.isFinite(setting?.volume) ? Math.max(0, Math.min(100, setting!.volume!)) / 100 : 1;
      const gain = entry.gain.gain;
      if (fadeMs > 0) {
        const current = gain.value;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(current, now);
        gain.linearRampToValueAtTime(volume, now + fadeMs / 1000);
      } else {
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(volume, now);
      }
    }
  }

  /** 全体のマスター音量（0〜100）とミュート状態を設定する（全 Web Audio 系統および bindMedia 済みの動画に反映）。 */
  setVolume(volume: number, muted: boolean): void {
    this.overallVolume = Math.max(0, Math.min(100, volume));
    this.overallMuted = muted;
    this.overall.gain.setValueAtTime(muted ? 0 : this.overallVolume / 100, this.context.currentTime);
    this.syncMedia();
  }

  /** 現在のマスター音量と全体ミュート状態。 */
  get volume(): { volume: number; muted: boolean } {
    return { volume: this.overallVolume, muted: this.overallMuted };
  }

  /** 長尺 BGM のストリーミング再生の有効・無効を切り替える（ui.sound.streamBgm、次回再生曲から有効）。 */
  setStreaming(enabled: boolean): void {
    this.streaming = enabled && !(typeof OfflineAudioContext !== "undefined" && this.context instanceof OfflineAudioContext);
  }

  /** 各系統のデコード済みキャッシュ使用量（バイト）と、現在 BGM がストリーミング再生中かどうかを返す。 */
  memory(): { bgm: number; sound: number; voice: number; streaming: boolean } {
    return { bgm: this.buffers.bgm.size, sound: this.buffers.sound.size, voice: this.buffers.voice.size, streaming: this.bgm?.source instanceof StreamSource };
  }

  /** 動画音声が従うバス系統を設定する（ui.sound.movie、"none" はマスター音量のみ。次回 bindMedia 時から適用）。 */
  setMediaBus(bus: Bus | "none"): void {
    this.mediaBus = bus === "none" ? null : bus;
  }

  /**
   * <video> / <audio> 要素の音量を（コマンド指定の volume × 対象バス音量 × マスター音量）に連動させ、ミュート状態も同期する。
   * HTMLMediaElement.volume が機能しない環境（iOS）では MediaElementAudioSourceNode 経由で Web Audio グラフに通して音量制御する
   * （接続不可の場合は実効音量 0 のときのみ muted にフォールバック）。要素自身の muted 指定（@movie mute=true 等）は維持し、DOM から外れた要素は次回同期時に解放する。
   */
  bindMedia(el: HTMLMediaElement, volume = 100, bus: Bus | null = this.mediaBus): void {
    const entry = this.media.get(el) ?? { volume, bus, muted: el.muted, gain: null as GainNode | null };
    entry.volume = Math.max(0, Math.min(100, volume));
    entry.bus = bus;
    if (!this.media.has(el) && (!canSetMediaVolume() || this.captures.size > 0)) this.routeMedia(el, entry);
    this.media.set(el, entry);
    this.syncMedia();
  }

  /** HTMLMediaElement の音声出力を Web Audio グラフへ接続する（接続失敗時は gain を null のままにする）。 */
  private routeMedia(el: HTMLMediaElement, entry: { bus: Bus | null; gain: GainNode | null }): void {
    try {
      const source = this.context.createMediaElementSource(el);
      entry.gain = this.context.createGain();
      source.connect(entry.gain).connect(entry.bus ? this.master[entry.bus] : this.output);
      // 要素側の volume は 1 に固定し、実効音量は接続先の GainNode 側で制御する
      el.volume = 1;
    } catch {
      entry.gain = null;
    }
  }

  /** 音声出力のキャプチャ接続先ノード集合（自動録画用）。 */
  private readonly captures = new Set<AudioNode>();

  /**
   * マスター音量・ミュート適用後の全音声出力（BGM・SE・ボイス・動画音声）を指定した AudioNode にも分岐出力する（lim shot --video の音声録音用）。
   * キャプチャ中は再生中の要素も含め bindMedia 管理下の全メディア要素を Web Audio 経由に切り替える。返却関数で接続を解除する。
   */
  capture(node: AudioNode): () => void {
    this.overall.connect(node);
    this.captures.add(node);
    for (const [el, entry] of this.media) if (!entry.gain) this.routeMedia(el, entry);
    this.syncMedia();
    return () => {
      if (!this.captures.delete(node)) return;
      try {
        this.overall.disconnect(node);
      } catch {
        // 既に切断済みの場合は無視する
      }
    };
  }

  /** bindMedia 管理下のメディア要素の音量を現在の設定値に同期する（DOM から切断済みの要素は登録解除する）。 */
  private syncMedia(): void {
    for (const [el, m] of this.media) {
      if (!el.isConnected && el.readyState > 0) {
        this.media.delete(el);
        continue;
      }
      const own = m.volume / 100;
      if (m.gain) {
        // Web Audio 経由でルーティング済みの要素は下流でバス音量・マスター音量が掛かるため要素固有の音量のみ設定する
        m.gain.gain.setValueAtTime(own, this.context.currentTime);
        continue;
      }
      const level = (m.bus ? this.levels[m.bus] / 100 : 1) * (this.overallMuted ? 0 : this.overallVolume / 100) * own;
      if (canSetMediaVolume()) el.volume = Math.max(0, Math.min(1, level));
      else el.muted = m.muted || level === 0;
    }
  }

  /** ボイス再生中の BGM ダッキング倍率（0〜1、1 で減衰なし）を設定する。 */
  setDucking(level: number): void {
    this.duckLevel = Math.max(0, Math.min(1, level));
    this.rampDuck(this.voices.size > 0 ? this.duckLevel : 1, 0.1);
  }

  private rampDuck(to: number, seconds: number): void {
    const g = this.duck.gain;
    const now = this.context.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(to, now + seconds);
  }

  /** ユーザー操作イベント内で AudioContext を resume し、ブラウザの自動再生制限を解除する。 */
  unlock(): Promise<void> {
    return this.context.resume();
  }

  /**
   * BGM を再生する。crossfadeMs > 0 の場合は新曲の読み込み完了まで現在の曲を鳴らし続け、完了後にクロスフェードする。
   * それ以外は現在の曲を fadeMs で停止し、新曲を fadeMs でフェードインさせる。
   */
  async playBgm(file: string, volume: number, loop: boolean, fadeMs: number, o: PlayOptions & { crossfadeMs?: number } = {}): Promise<void> {
    // 同一ファイルが既に再生中の場合は先頭から鳴らし直さず、フィルタ設定のみ更新する
    if (this.bgm?.file === file) {
      this.applyFilter(this.bgm, o.filter ?? null, o.filterFadeMs ?? 0);
      return;
    }
    if (this.loadingBgm?.file === file) {
      this.loadingBgm.filter = { value: o.filter ?? null, fadeMs: o.filterFadeMs ?? 0 };
      return;
    }
    const crossfade = o.crossfadeMs ?? 0;
    const previous = crossfade > 0 ? (this.bgm ?? this.crossfadeFrom) : null;
    if (previous) {
      // 新曲のロード完了まで旧曲の再生を維持し、進行中の他リクエスト用トークンのみ進める
      this.pausedBgm = null;
      this.bgmToken++;
      this.bgm = null;
      this.crossfadeFrom = previous;
    } else this.stopBgm(fadeMs);
    const token = this.bgmToken;
    const loading: NonNullable<typeof this.loadingBgm> = { file };
    this.loadingBgm = loading;
    const node = await this.start("bgm", "bgm", file, volume, loop, crossfade > 0 ? crossfade : fadeMs, o);
    if (token !== this.bgmToken) {
      // 非同期ロード中に別の BGM 再生や停止が要求されていた場合は再生せず即停止する
      node?.source.stop();
      return;
    }
    this.loadingBgm = null;
    this.crossfadeFrom = null;
    if (previous) this.fadeOutAndStop(previous, crossfade);
    if (node) {
      if (loading.filter) this.applyFilter(node, loading.filter.value, loading.filter.fadeMs);
      this.bgm = { file, ...node };
    }
  }

  /** 現在非同期ロード中の BGM ファイル名と、ロード中に要求された最新のフィルタ変更。 */
  private loadingBgm: { file: string; filter?: { value: SoundFilter | null; fadeMs: number } } | null = null;
  private bgmToken = 0;

  stopBgm(fadeMs: number): void {
    this.pausedBgm = null;
    this.bgmToken++;
    this.loadingBgm = null;
    const audible = this.bgm ?? this.crossfadeFrom;
    this.bgm = null;
    this.crossfadeFrom = null;
    if (audible) this.fadeOutAndStop(audible, fadeMs);
  }

  async playSe(channel: string, file: string, volume: number, loop: boolean, fadeMs: number, o: PlayOptions = {}): Promise<void> {
    this.stopSe(channel, 0);
    const token = this.seTokens.get(channel) ?? 0;
    const node = await this.start(o.ambience ? "ambience" : "sound", "se", file, volume, loop, fadeMs, o);
    // 非同期ロード中に同一チャンネルで次の SE 再生や停止が要求されていた場合は即停止する
    if (node && token !== (this.seTokens.get(channel) ?? 0)) {
      node.source.stop();
      return;
    }
    if (node) {
      this.se.set(channel, node);
      node.source.addEventListener("ended", () => {
        if (this.se.get(channel) === node) this.se.delete(channel);
      });
    }
  }

  /**
   * 文字送り効果音（@text-sound）を単発再生する。SE バスの音量に従い、チャンネル管理なしで重畳再生を許可する。
   * 初回ロード未完了の間は文字表示をブロックしないよう発音をスキップする。
   */
  playBlip(file: string, volume: number): void {
    const url = this.url("se", file);
    const loaded = this.blips.get(url);
    if (!loaded) {
      if (this.blips.has(url)) return;
      // 文字送り音キャッシュが増えすぎないよう 16 件を上限に古いエントリから削除する
      while (this.blips.size >= 16) this.blips.delete(this.blips.keys().next().value!);
      this.blips.set(url, null);
      void this.load(url, "sound").then(
        (b) => this.blips.set(url, b),
        () => console.warn(`音声を読み込めません: ${file}`),
      );
      return;
    }
    const source = this.context.createBufferSource();
    source.buffer = loaded;
    const gain = this.context.createGain();
    gain.gain.value = Math.max(0, Math.min(1, volume / 100));
    source.connect(gain).connect(this.master.sound);
    source.start();
  }

  /** デコード済みの文字送り効果音バッファマップ（ロード中は null）。 */
  private readonly blips = new Map<string, AudioBuffer | null>();

  /** SE チャンネルごとの世代トークン（playSe / stopSe のたびにインクリメントして古い非同期ロードを無効化）。 */
  private readonly seTokens = new Map<string, number>();

  stopSe(channel: string, fadeMs: number): void {
    this.seTokens.set(channel, (this.seTokens.get(channel) ?? 0) + 1);
    this.pausedSe.delete(channel);
    const node = this.se.get(channel);
    if (!node) return;
    this.fadeOutAndStop(node, fadeMs);
    this.se.delete(channel);
  }

  /** 全音声を停止する。keepBgm と同じ曲が再生中（またはロード中）であればその BGM のみ継続させる（ロード時の同一 BGM 途切れ防止用）。 */
  stopAll(keepBgm?: string): void {
    if (keepBgm === undefined || (this.bgm?.file ?? this.loadingBgm?.file) !== keepBgm) this.stopBgm(0);
    // 非同期ロード途中の SE チャンネルも含めてすべて停止する
    for (const channel of new Set([...this.se.keys(), ...this.seTokens.keys()])) this.stopSe(channel, 0);
    this.stopVoice(0);
  }

  // ---- ボイス ----

  /**
   * ボイスを再生する（同一チャンネルの既存ボイスは停止、既定チャンネルは 1）。speaker は話者別音量および口パク解析の紐付けに使用する。
   * 複数キャラクターの同時発話は別チャンネル（2 など）を指定して重ねられ、filter で電話越し等の音響フィルタを適用できる。
   */
  async playVoice(folder: "voice" | "se", file: string, volume: number, speaker: string | null, o: { channel?: number; filter?: SoundFilter | null } = {}): Promise<void> {
    const channel = o.channel ?? 1;
    this.stopVoiceChannel(channel, 0);
    const token = (this.voiceTokens.get(channel) ?? 0) + 1;
    this.voiceTokens.set(channel, token);
    const scale = speaker === null ? 1 : (this.speakerVolumes[speaker] ?? 100) / 100;
    const node = await this.start("voice", folder, file, volume * scale, false, 0, { ...(o.filter ? { filter: o.filter } : {}) });
    if (!node) return;
    // 非同期ロード中に同一チャンネルで次のボイス再生や停止が要求されていた場合は再生せず破棄する
    if (token !== this.voiceTokens.get(channel)) {
      node.source.stop();
      return;
    }
    const entry: VoiceEntry = { ...node, speaker, channel, endsAt: this.context.currentTime + durationOf(node.source) };
    this.voices.set(channel, entry);
    if (this.duckLevel < 1) this.rampDuck(this.duckLevel, 0.15);
    node.source.addEventListener("ended", () => {
      if (this.voices.get(channel) !== entry) return;
      this.voices.delete(channel);
      if (this.voices.size === 0) this.rampDuck(1, 0.4);
    });
  }

  /** ボイスチャンネルごとの世代トークン（playVoice / stopVoice のたびにインクリメント）。 */
  private readonly voiceTokens = new Map<number, number>();

  /** ボイスを停止する（channel 省略時は全チャンネル対象）。 */
  stopVoice(fadeMs: number, channel?: number): void {
    if (channel !== undefined) return this.stopVoiceChannel(channel, fadeMs);
    for (const c of new Set([...this.voices.keys(), ...this.voiceTokens.keys()])) this.stopVoiceChannel(c, fadeMs);
  }

  private stopVoiceChannel(channel: number, fadeMs: number): void {
    this.voiceTokens.set(channel, (this.voiceTokens.get(channel) ?? 0) + 1);
    const entry = this.voices.get(channel);
    if (!entry) return;
    this.fadeOutAndStop(entry, fadeMs);
    this.voices.delete(channel);
    if (this.voices.size === 0) this.rampDuck(1, 0.4);
  }

  /** 再生中の全チャンネルのボイスが終了するまで待機する（未再生時は即時解決）。 */
  waitVoice(): Promise<void> {
    return this.ended([...this.voices.values()].map((v) => v.source));
  }

  /** 再生中ボイスの最大残り時間（ミリ秒、未再生時は 0）。オートモードの待機計算に使用する。 */
  voiceRemaining(): number {
    let ms = 0;
    for (const v of this.voices.values()) ms = Math.max(ms, (v.endsAt - this.context.currentTime) * 1000);
    return Math.max(0, ms);
  }

  /** 現在再生中のボイスの代表話者名（最小チャンネル番号の話者、地の文ボイスは null、未再生時は undefined）。 */
  get voiceSpeaker(): string | null | undefined {
    const first = [...this.voices.values()].sort((a, b) => a.channel - b.channel)[0];
    return first ? first.speaker : undefined;
  }

  /** 現在再生中の全ボイスの話者名一覧（チャンネル番号順）。 */
  get voiceSpeakers(): (string | null)[] {
    return [...this.voices.values()].sort((a, b) => a.channel - b.channel).map((v) => v.speaker);
  }

  /** 現在再生中の全ボイス合算の振幅レベル（0〜1 の概算値）。 */
  voiceLevel(): number {
    if (this.voices.size === 0) return 0;
    return this.measure(this.voiceMeter);
  }

  /**
   * 指定した話者名候補（names）のいずれかに一致する再生中ボイスの振幅レベル（0〜1、口パク同期用）を返す。
   * 他話者のボイスのみ再生中なら 0、ボイスが1つも再生されていなければ undefined を返す。
   */
  speakerLevel(names: readonly string[]): number | undefined {
    if (this.voices.size === 0) return undefined;
    let level = 0;
    for (const v of this.voices.values()) if (v.speaker !== null && names.includes(v.speaker) && v.meter) level = Math.max(level, this.measure(v.meter));
    return level;
  }

  private measure(meter: AnalyserNode): number {
    meter.getFloatTimeDomainData(this.meterData);
    let sum = 0;
    for (const v of this.meterData) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.meterData.length) * 4);
  }

  /**
   * 現在再生中のボイスに音響フィルタを適用・解除する（@voice-filter）。speaker 指定時は該当話者のボイスのみ対象とする。
   * 以降に再生されるボイスには Runtime 側から playVoice の filter オプションとして渡される。
   */
  setVoiceFilter(filter: SoundFilter | null, fadeMs: number, speaker?: string): void {
    for (const v of this.voices.values()) if (speaker === undefined || v.speaker === speaker) this.applyFilter(v, filter, fadeMs);
  }

  /** 再生中（または一時停止中）の BGM の音響フィルタを更新・解除する（null で解除）。 */
  setBgmFilter(filter: SoundFilter | null, fadeMs: number): void {
    const node = this.bgm ?? this.pausedBgm?.node;
    if (node) this.applyFilter(node, filter, fadeMs);
  }

  /** 再生中の効果音の音響フィルタを更新・解除する（channel 省略時は全チャンネル対象）。 */
  setSeFilter(channel: string | undefined, filter: SoundFilter | null, fadeMs: number): void {
    for (const [c, node] of this.se) if (channel === undefined || c === channel) this.applyFilter(node, filter, fadeMs);
  }

  /** 現在適用中の音響フィルタ設定を取得する（テストおよび開発ツール用）。 */
  filterOf(kind: "bgm" | "se" | "voice", channel?: string | number): SoundFilter | null {
    const node = kind === "bgm" ? (this.bgm ?? this.pausedBgm?.node) : kind === "se" ? this.se.get(String(channel ?? 0)) : this.voices.get(Number(channel ?? 1));
    return node?.filter?.filter ?? null;
  }

  /** 再生ノードに音響フィルタを適用する（未挿入の場合はバス接続の手前に FilterStage を動的挿入する）。 */
  private applyFilter(node: Voice, filter: SoundFilter | null, fadeMs: number): void {
    if (!node.filter) {
      if (!filter) return;
      const stage = new FilterStage(this.context);
      node.tail.disconnect();
      node.tail.connect(stage.input);
      stage.output.connect(this.master[node.bus]);
      node.filter = stage;
    }
    node.filter.set(filter, fadeMs);
  }

  private systemVoice: Voice | null = null;

  /** システムボイスを再生する（ボイス音量バスに従い、直前のシステムボイスのみ停止してシナリオ本編のボイスは妨げない）。 */
  async playSystemVoice(file: string, volume: number): Promise<void> {
    if (this.systemVoice) this.fadeOutAndStop(this.systemVoice, 0);
    const token = ++this.systemVoiceToken;
    const node = await this.start("voice", "voice", file, volume, false, 0);
    if (!node) return;
    if (token !== this.systemVoiceToken) return void node.source.stop();
    this.systemVoice = node;
  }

  private systemVoiceToken = 0;

  /** コンフィグ画面の音量調整時に再生中の試聴サンプル音源（playSample）。 */
  private sample: Voice | null = null;
  private sampleToken = 0;

  /**
   * コンフィグ画面の音量確認サンプル音声を単発再生する（ui.settings.samples）。直前の試聴音は停止し、本編の BGM・SE・ボイス状態には影響させない。
   * BGM サンプルは現在本編やタイトルの BGM が流れていない場合のみ再生する。
   */
  async playSample(kind: "bgm" | "se" | "voice", file: string): Promise<void> {
    if (kind === "bgm" && (this.bgm || this.loadingBgm)) return;
    this.stopSample(0);
    const token = this.sampleToken;
    const bus: Bus = kind === "bgm" ? "bgm" : kind === "se" ? "sound" : "voice";
    const node = await this.start(bus, kind, file, 100, false, 0);
    if (!node) return;
    if (token !== this.sampleToken) return void node.source.stop();
    this.sample = node;
  }

  /** 再生中の試聴サンプル音声を停止する（コンフィグ画面クローズ時など）。 */
  stopSample(fadeMs = 300): void {
    this.sampleToken++;
    if (!this.sample) return;
    this.fadeOutAndStop(this.sample, fadeMs);
    this.sample = null;
  }

  /** 話者別のボイス音量マップ（0〜100）を更新する（次回再生ボイスから反映）。 */
  setSpeakerVolumes(volumes: Record<string, number>): void {
    this.speakerVolumes = { ...volumes };
  }

  private async start(bus: Bus, folder: AudioFolder, file: string, volume: number, loop: boolean, fadeMs: number, o: PlayOptions = {}): Promise<Voice | null> {
    const url = this.url(folder, file);
    // 条件を満たす長尺 BGM はストリーミング再生を試み、非対応時は通常デコード再生にフォールバックする
    const probe = bus === "bgm" && folder === "bgm" && this.streaming ? await this.probe(url).catch(() => undefined) : undefined;
    if (probe && this.streams(probe)) {
      const streamed = await this.startStream(probe, url, folder, file, volume, loop, fadeMs, o);
      if (streamed) return streamed;
    }
    let buffer: AudioBuffer;
    try {
      buffer = await this.load(url, bus, probe);
    } catch (e) {
      console.warn(`音声を読み込めません: ${file}`, e);
      return null;
    }
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    // ループ区間の優先順: コマンド明示指定 → ビルド時抽出メタデータ（knownLoop）→ 音源ファイル埋め込みタグ
    const tags = this.knownLoop?.(folder, file) ?? this.loopTags.get(buffer);
    const loopStart = o.loopStart ?? tags?.start;
    const loopEnd = o.loopEnd ?? tags?.end;
    if (loop && loopStart !== undefined && loopStart < buffer.duration) source.loopStart = loopStart;
    if (loop && loopEnd !== undefined && loopEnd > (loopStart ?? 0)) source.loopEnd = Math.min(loopEnd, buffer.duration);
    if (o.rate !== undefined && o.rate > 0) source.playbackRate.value = o.rate;
    const { input, gain } = this.chain(volume, fadeMs, o);
    source.connect(input);
    const node = this.connectOut({ source, input, gain, bus, tail: gain }, o);
    const offset = Math.max(0, Math.min(o.offset ?? 0, buffer.duration - 0.05));
    source.start(0, offset);
    this.playing.set(source, { buffer, startedAt: this.context.currentTime, offset, loop, rate: source.playbackRate.value });
    return node;
  }

  /** 音源ノードを対象バスへ接続する（ボイスは口パク計測用アナライザを経由し、フィルタ指定があれば FilterStage を挟む）。 */
  private connectOut(node: Voice, o: PlayOptions): Voice {
    if (node.bus === "voice") {
      const meter = this.context.createAnalyser();
      meter.fftSize = 1024;
      node.gain.connect(meter);
      node.meter = meter;
      node.tail = meter;
    }
    if (o.filter) {
      const stage = new FilterStage(this.context);
      node.tail.connect(stage.input);
      stage.output.connect(this.master[node.bus]);
      stage.set(o.filter, 0);
      node.filter = stage;
    } else node.tail.connect(this.master[node.bus]);
    return node;
  }

  /**
   * ストリーミング方式で BGM を再生開始する（対象外または再生失敗時は null を返しデコード方式へフォールバックさせる）。
   * ループ区間は通常再生と同じ優先順で決定する（埋め込みタグは先頭プローブ時に取得済み）。
   */
  private async startStream(probe: Probe, url: string, folder: AudioFolder, file: string, volume: number, loop: boolean, fadeMs: number, o: PlayOptions): Promise<Voice | null> {
    let source: StreamSource;
    try {
      source = new StreamSource(this.context, url);
    } catch {
      return null;
    }
    const tags = this.knownLoop?.(folder, file) ?? probe.tags ?? undefined;
    source.loop = loop;
    const loopStart = o.loopStart ?? tags?.start;
    const loopEnd = o.loopEnd ?? tags?.end;
    if (loop && loopStart !== undefined) source.loopStart = loopStart;
    if (loop && loopEnd !== undefined && loopEnd > (loopStart ?? 0)) source.loopEnd = loopEnd;
    if (o.rate !== undefined && o.rate > 0) source.playbackRate.value = o.rate;
    const { input, gain } = this.chain(volume, fadeMs, o);
    source.connect(input);
    const node = this.connectOut({ source, input, gain, bus: "bgm", tail: gain }, o);
    try {
      await source.play(Math.max(0, o.offset ?? 0));
    } catch (e) {
      // 自動再生制限や非対応コーデック等で失敗した場合はこの URL をストリーミング不可として記録し、デコード再生へフォールバックする
      console.info(`BGM をストリーミング再生できないため、デコードして再生します: ${file}`, e);
      source.stop();
      node.tail.disconnect();
      node.filter?.output.disconnect();
      if (!(typeof e === "object" && e !== null && (e as { name?: unknown }).name === "NotAllowedError")) {
        this.rememberProbe(url, Promise.resolve({ ranged: false, total: probe.total, tags: probe.tags }));
      }
      return null;
    }
    // メタデータ確定後に loopStart が曲長以上だった場合は先頭（0秒）に補正する
    if (source.loopStart >= source.duration && source.duration > 0) source.loopStart = 0;
    if (fadeMs > 0) {
      // ストリーミング開始待機で経過した時間を除き、実際の再生開始時点からフェードインをスケジュールし直す
      const now = this.context.currentTime;
      const target = Math.max(0, Math.min(1, volume / 100));
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(target, now + fadeMs / 1000);
    }
    return node;
  }

  /** 曲が増えても過去の URL をすべて残さない。再生中の音源はノード側が保持する。 */
  private rememberProbe(url: string, p: Promise<Probe>): void {
    this.probes.delete(url);
    this.probes.set(url, p);
    if (this.probes.size > 256) this.probes.delete(this.probes.keys().next().value!);
  }

  /** 先頭 PROBE_BYTES だけ Range リクエストを送る。短い曲の 206 応答では、完全なファイルを再取得せずに使う。 */
  private probe(url: string): Promise<Probe> {
    let p = this.probes.get(url);
    if (!p) {
      p = fetch(url, { headers: { Range: `bytes=0-${PROBE_BYTES - 1}` } }).then(async (r): Promise<Probe> => {
        if (r.status === 206) {
          const range = r.headers.get("content-range") ?? "";
          const total = Number(/\/(\d+)\s*$/.exec(range)?.[1] ?? 0);
          const data = await r.arrayBuffer();
          const probe: Probe = { ranged: true, total, tags: readLoopTags(data) };
          if (data.byteLength === total && range === `bytes 0-${total - 1}/${total}` && !this.streams(probe)) probe.data = data;
          return probe;
        }
        if (!r.ok) throw new Error(`${r.status} ${r.url}`);
        const data = await r.arrayBuffer();
        return { ranged: false, total: data.byteLength, tags: null, data };
      });
      p.catch(() => {
        if (this.probes.get(url) === p) this.probes.delete(url);
      });
    }
    this.rememberProbe(url, p);
    return p;
  }

  /** プローブ結果からストリーミング再生を使用すべきか判定する（Range 対応かつ streamBytes 超のサイズ）。 */
  private streams(p: Probe): boolean {
    return this.streaming && p.ranged && p.total > this.streamBytes;
  }

  /** 音源の入力ノードチェーン（ステレオパンナーおよびフェード付きゲインノード）を構築する。 */
  private chain(volume: number, fadeMs: number, o: PlayOptions): { input: AudioNode; gain: GainNode } {
    const gain = this.context.createGain();
    const target = Math.max(0, Math.min(1, volume / 100));
    const now = this.context.currentTime;
    if (fadeMs > 0) {
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(target, now + fadeMs / 1000);
    } else {
      gain.gain.setValueAtTime(target, now);
    }
    let input: AudioNode = gain;
    if (o.pan) {
      const panner = this.context.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, o.pan));
      panner.connect(gain);
      input = panner;
    }
    return { input, gain };
  }

  private fadeOutAndStop(node: Voice, fadeMs: number): void {
    const now = this.context.currentTime;
    if (fadeMs > 0) {
      node.gain.gain.cancelScheduledValues(now);
      node.gain.gain.setValueAtTime(node.gain.gain.value, now);
      node.gain.gain.linearRampToValueAtTime(0, now + fadeMs / 1000);
      node.source.stop(now + fadeMs / 1000);
    } else {
      node.source.stop();
    }
  }

  /** 音声アセットを先行プリロード・デコードする（エラーは実再生時に扱うため無視し、ストリーミング対象 BGM は先頭プローブのみ行う）。 */
  preload(kind: AudioFolder, file: string): void {
    const url = this.url(kind, file);
    if (kind === "bgm" && this.streaming) {
      void this.probe(url).then(
        (p) => (this.streams(p) ? undefined : this.load(url, "bgm", p)),
        () => undefined,
      ).catch(() => undefined);
      return;
    }
    this.load(url, kind === "bgm" ? "bgm" : kind === "voice" ? "voice" : "sound").catch(() => undefined);
  }

  // ---- 一時停止・音量変更・再生終了待機 ----

  /** 再生中 AudioBufferSourceNode の開始時刻・オフセット・再生速度メタデータ（一時停止時の再生位置算出用）。 */
  private readonly playing = new WeakMap<Source, { buffer: AudioBuffer; startedAt: number; offset: number; loop: boolean; rate: number }>();
  private pausedBgm: { file: string; node: Voice; at: number } | null = null;
  private readonly pausedSe = new Map<string, { node: Voice; at: number }>();

  pauseBgm(): void {
    if (this.crossfadeFrom) return this.stopBgm(0);
    if (!this.bgm) {
      // ロード途中の BGM はキャンセルし、復帰時は resumeBgm が false を返すことで呼び出し側に最初から再生し直させる
      this.bgmToken++;
      this.loadingBgm = null;
      return;
    }
    this.pausedBgm = { file: this.bgm.file, node: this.bgm, at: this.pause(this.bgm.source) };
    this.bgm = null;
  }

  /** 一時停止中の BGM の停止位置（秒、一時停止中でなければ null）。 */
  get pausedBgmAt(): number | null {
    return this.pausedBgm?.at ?? null;
  }

  /** 一時停止中の BGM を再開する（一時停止中の曲がなければ false）。 */
  resumeBgm(): boolean {
    const p = this.pausedBgm;
    if (!p) return false;
    this.stopBgm(0);
    this.bgm = { ...p.node, file: p.file, source: this.resume(p.node, p.at) };
    return true;
  }

  /** 指定チャンネル（省略時は全再生中チャンネル）の効果音を一時停止する。 */
  pauseSe(channel?: string): void {
    for (const c of channel === undefined ? [...this.se.keys()] : [channel]) {
      const node = this.se.get(c);
      if (!node) continue;
      this.se.delete(c);
      this.pausedSe.set(c, { node, at: this.pause(node.source) });
    }
  }

  /** 一時停止中の効果音を再開し、再開したチャンネル名の一覧を返す。 */
  resumeSe(channel?: string): string[] {
    const resumed: string[] = [];
    for (const c of channel === undefined ? [...this.pausedSe.keys()] : [channel]) {
      const p = this.pausedSe.get(c);
      if (!p) continue;
      this.stopSe(c, 0);
      resumed.push(c);
      const node: Voice = { ...p.node, source: this.resume(p.node, p.at) };
      this.se.set(c, node);
      node.source.addEventListener("ended", () => {
        if (this.se.get(c) === node) this.se.delete(c);
      });
    }
    return resumed;
  }

  setBgmVolume(volume: number, fadeMs: number): void {
    const node = this.bgm ?? this.pausedBgm?.node;
    if (node) this.ramp(node.gain, volume, fadeMs);
  }

  setSeVolume(channel: string | undefined, volume: number, fadeMs: number): void {
    for (const [c, node] of this.se) if (channel === undefined || c === channel) this.ramp(node.gain, volume, fadeMs);
  }

  /** 現在再生中の非ループ BGM が終了するまで待機する（ループ BGM または未再生時は即時解決）。 */
  waitBgm(): Promise<void> {
    return this.ended(this.bgm ? [this.bgm.source] : []);
  }

  /** 指定チャンネル（省略時は全チャンネル）の非ループ効果音が終了するまで待機する。 */
  waitSe(channel?: string): Promise<void> {
    return this.ended([...this.se].filter(([c]) => channel === undefined || c === channel).map(([, n]) => n.source));
  }

  private ended(sources: Source[]): Promise<void> {
    const once = sources.filter((s) => !s.loop);
    return Promise.all(once.map((s) => new Promise<void>((resolve) => s.addEventListener("ended", () => resolve(), { once: true })))).then(() => undefined);
  }

  private ramp(gain: GainNode, volume: number, fadeMs: number): void {
    const now = this.context.currentTime;
    const target = Math.max(0, Math.min(1, volume / 100));
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    if (fadeMs > 0) gain.gain.linearRampToValueAtTime(target, now + fadeMs / 1000);
    else gain.gain.setValueAtTime(target, now);
  }

  /** 現在再生中の BGM ファイル名と再生位置（秒）を返す（未再生時は undefined）。 */
  bgmSample(): { file: string; position: number } | undefined {
    const progress = this.bgmProgress();
    return this.bgm && progress ? { file: this.bgm.file, position: progress.position } : undefined;
  }

  bgmProgress(): { position: number; duration: number } | null {
    const node = this.bgm;
    if (node?.source instanceof StreamSource) return { position: node.source.position, duration: node.source.duration };
    const meta = node ? this.playing.get(node.source) : undefined;
    return node && meta ? { position: this.positionOf(node.source), duration: meta.buffer.duration } : null;
  }

  /** 再生中の BGM を指定秒数 at へシークする（音楽室のシークバー操作用）。 */
  seekBgm(at: number): void {
    const node = this.bgm;
    if (node?.source instanceof StreamSource) {
      const s = node.source;
      void s.play(Math.max(0, Math.min(at, s.duration - 0.05))).catch((e: unknown) => console.warn("BGM の位置を移せません", e));
      return;
    }
    const meta = node ? this.playing.get(node.source) : undefined;
    if (!node || !meta) return;
    node.source.stop();
    this.bgm = { ...node, source: this.resume(node, Math.max(0, Math.min(at, meta.buffer.duration - 0.05))) };
  }

  /** 音源を停止し、停止時点の再生位置（秒）を返す。 */
  private pause(source: Source): number {
    if (source instanceof StreamSource) return source.pause();
    const at = this.positionOf(source);
    source.stop();
    return at;
  }

  /** 音源の現在再生位置（秒）を算出する（ループ区間を周回済みの場合は区間内に折り返した位置を返す）。 */
  private positionOf(source: Source): number {
    if (source instanceof StreamSource) return source.position;
    const meta = this.playing.get(source);
    if (!meta) return 0;
    const at = meta.offset + (this.context.currentTime - meta.startedAt) * meta.rate;
    if (!meta.loop) return Math.min(at, meta.buffer.duration);
    const start = source.loopStart;
    const end = source.loopEnd > start ? source.loopEnd : meta.buffer.duration;
    return at < end ? at : start + ((at - start) % (end - start));
  }

  /** 一時停止した位置 at（秒）から既存のゲイン・フィルタ構成を維持したまま再生を再開する。 */
  private resume(node: Voice, at: number): Source {
    if (node.source instanceof StreamSource) {
      // ストリーミング音源は同一の <audio> 要素を停止位置から再開する
      void node.source.play(at).catch(() => undefined);
      return node.source;
    }
    const meta = this.playing.get(node.source)!;
    const source = this.context.createBufferSource();
    source.buffer = meta.buffer;
    source.loop = meta.loop;
    source.loopStart = node.source.loopStart;
    source.loopEnd = node.source.loopEnd;
    source.playbackRate.value = meta.rate;
    source.connect(node.input);
    source.start(0, at);
    this.playing.set(source, { ...meta, startedAt: this.context.currentTime, offset: at });
    return source;
  }

  /** 音声ファイル全体を取得する。 */
  private async fetchWhole(url: string): Promise<ArrayBuffer> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} ${r.url}`);
    return r.arrayBuffer();
  }

  /** タグの寿命をデコード済み音源に合わせ、過去の全曲の URL は保持しない。 */
  private readonly loopTags = new WeakMap<AudioBuffer, { start?: number; end?: number }>();

  private load(url: string, bus: Bus, probe?: Probe): Promise<AudioBuffer> {
    // 同時に先読み・再生されても同じ ArrayBuffer を 2 回デコードしない。キャッシュにあれば受信分は解放する。
    const received = probe?.data;
    if (probe?.data) delete probe.data;
    return this.buffers[bus === "ambience" ? "sound" : bus].get(url, async () => {
      const data = received ?? await this.fetchWhole(url);
      // decodeAudioData に渡すと ArrayBuffer が detach される場合があるため、先にループタグを解析する
      const tags = received && probe?.ranged ? probe.tags : readLoopTags(data);
      const buffer = await this.context.decodeAudioData(data);
      if (tags) this.loopTags.set(buffer, tags);
      return buffer;
    });
  }
}

/** AudioBuffer の推定メモリ使用量（バイト: フレーム数 × チャンネル数 × Float32 の 4 バイト）。 */
function bufferBytes(b: AudioBuffer): number {
  return b.length * b.numberOfChannels * 4;
}

/** 音源の再生長（秒）を返す。 */
function durationOf(source: Source): number {
  return source instanceof StreamSource ? source.duration : (source.buffer?.duration ?? 0);
}

/** @bgm / @se のコマンドパラメータ（ミリ秒単位のループ位置、-100〜100 の pan 等）を AudioPlayer 用の PlayOptions（秒単位、-1〜1）に変換する。 */
export function playOptions(a: Record<string, Value>): PlayOptions {
  const filter = argFilter(a);
  return {
    ...stageSound({
      ...(typeof a["loop-start"] === "number" ? { loopStart: a["loop-start"] } : {}),
      ...(typeof a["loop-end"] === "number" ? { loopEnd: a["loop-end"] } : {}),
      ...(a.bus === "ambience" ? { ambience: true } : {}),
      ...(typeof a.pan === "number" ? { pan: a.pan } : {}),
      ...(typeof a.rate === "number" ? { rate: a.rate } : {}),
    }),
    ...(filter ? { filter } : {}),
    ...(typeof a["filter-fade"] === "number" ? { filterFadeMs: a["filter-fade"] } : {}),
  };
}

/** コマンドパラメータの filter / filter-strength から SoundFilter を生成する（"none" または未指定時は null）。 */
export function argFilter(a: Record<string, Value>): SoundFilter | null {
  return typeof a.filter === "string" ? soundFilter({ type: a.filter, strength: typeof a["filter-strength"] === "number" ? a["filter-strength"] : 100 }) : null;
}

/** セーブ状態に記録された SoundOptions を AudioPlayer 用の PlayOptions に変換する。 */
export function stageSound(o: SoundOptions): PlayOptions {
  const out: PlayOptions = {};
  if (o.ambience) out.ambience = true;
  if (o.loopStart !== undefined) out.loopStart = o.loopStart / 1000;
  if (o.loopEnd !== undefined) out.loopEnd = o.loopEnd / 1000;
  if (o.pan) out.pan = o.pan / 100;
  if (o.rate !== undefined && o.rate !== 1) out.rate = o.rate;
  const filter = soundFilter(o.filter);
  if (filter) out.filter = filter;
  return out;
}
