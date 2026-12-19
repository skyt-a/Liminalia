/**
 * lim shot --video の映像フレーム補間、音声タイムライン同期、選択肢の自動選択ロジック（DOM やファイル I/O に非依存）。
 * - FrameFeeder: 画面更新時のみ届く可変間隔のキャプチャ画像を、固定フレームレート（FPS）のフレーム列に変換する
 * - AudioAligner: ブラウザ側から届くタイムスタンプ付き PCM 音声を、セグメント開始時刻基準のサンプル位置に整列する（不足区間は無音補填、重複区間は破棄）
 * - VideoChooser: シナリオ選択肢および画面側の選択候補（RenderContext.offer）の自動選択を担う（--choose 指定、回避対象の選択肢・エンディングのスキップ、同一選択肢への再訪時の巡回選択に対応）
 */

/** 出力動画のフレームレート（FPS）。 */
export const VIDEO_FPS = 30;

/** キャプチャされた 1 フレーム（t は Date.now 基準のタイムスタンプ［ミリ秒］）。 */
interface Shot {
  t: number;
  data: Buffer;
}

/**
 * 画面更新時のみ届くキャプチャ画像を、固定フレームレートの動画フレーム列に変換する。
 * 各フレーム時刻までに届いた最新の画像を採用する（それ以前に画像がない場合は最初の画像を使用）。
 * セグメントをまたいでも同一インスタンスを維持し、セグメントごとの開始時刻と出力済みフレーム数で管理する。
 */
export class FrameFeeder {
  private shots: Shot[] = [];

  constructor(private readonly fps = VIDEO_FPS) {}

  /** キャプチャ画像を追加する。 */
  push(t: number, data: Buffer): void {
    const last = this.shots.at(-1);
    // タイムスタンプが前後して到着した場合は時刻順に挿入する
    if (last && t < last.t) {
      const i = this.shots.findIndex((s) => s.t > t);
      this.shots.splice(i, 0, { t, data });
      return;
    }
    this.shots.push({ t, data });
  }

  /** フレームが 1 枚以上到着しているか。 */
  get ready(): boolean {
    return this.shots.length > 0;
  }

  /** start（ミリ秒）から written フレーム出力済みの状態で、until（ミリ秒）までに出力すべきフレーム列を返す。 */
  take(start: number, written: number, until: number): Buffer[] {
    const out: Buffer[] = [];
    if (this.shots.length === 0) return out;
    let j = 0;
    for (let k = written; ; k++) {
      const at = start + (k * 1000) / this.fps;
      if (at > until) break;
      while (j + 1 < this.shots.length && this.shots[j + 1]!.t <= at) j++;
      out.push(this.shots[j]!.data);
    }
    // 出力し終えた古いフレームは破棄する（現在表示中の最新フレームは残す）
    if (j > 0) this.shots = this.shots.slice(j);
    return out;
  }
}

/** 1 サンプルフレーム（全チャンネル分）のバイト数。 */
const bytesPerFrame = (channels: number) => channels * 2;

/**
 * ブラウザ側から届く PCM 音声（符号付き 16bit リトルエンディアン、インターリーブ形式）を、セグメント開始時刻（start［ミリ秒］）基準のサンプル位置に整列する。
 * 到着データの位置が出力済み位置より tolerance（サンプル数）を超えて先なら無音で埋め、手前なら重複分を破棄する。
 * tolerance 以内の微小なジッタはそのまま連続出力して音切れを防ぎ、AudioContext とシステム時計のドリフトも tolerance を超えた時点で補正する。
 */
export class AudioAligner {
  /** 出力済みサンプルフレーム数（1 チャンネルあたり）。 */
  written = 0;
  /** セグメント終了位置のサンプルフレーム数（limit で設定され、これ以降の音声は出力しない）。 */
  private end = Infinity;

  constructor(
    private readonly rate: number,
    private readonly channels: number,
    private readonly start: number,
    private readonly tolerance = Math.round(rate * 0.06),
  ) {}

  /** 時刻 t（ミリ秒）に対応する、セグメント開始からのサンプルフレーム位置を返す。 */
  position(t: number): number {
    return Math.round(((t - this.start) / 1000) * this.rate);
  }

  private silence(frames: number): Buffer {
    return Buffer.alloc(frames * bytesPerFrame(this.channels));
  }

  /** セグメント終了時刻（ミリ秒）を設定する。これ以降の音声データは切り捨てる。 */
  limit(end: number): void {
    this.end = this.position(end);
  }

  /** 到着した音声チャンク（end は末尾サンプルの時刻［ミリ秒］）を整列し、書き出すバッファ配列を返す。 */
  chunk(end: number, pcm: Buffer): Buffer[] {
    const size = bytesPerFrame(this.channels);
    let data = pcm.subarray(0, pcm.length - (pcm.length % size));
    let frames = data.length / size;
    if (frames === 0) return [];
    let at = this.position(end) - frames;
    // セグメント終了位置を超える末尾データを切り捨てる
    if (at + frames > this.end) {
      const keep = this.end - at;
      if (keep <= 0) return [];
      data = data.subarray(0, keep * size);
      frames = keep;
    }
    // セグメント開始位置より前の先頭データを切り捨てる
    if (at < 0) {
      if (at + frames <= 0) return [];
      data = data.subarray(-at * size);
      frames += at;
      at = 0;
    }
    const gap = at - this.written;
    const out: Buffer[] = [];
    if (gap > this.tolerance) out.push(this.silence(gap));
    else if (gap < -this.tolerance) {
      const drop = -gap;
      if (drop >= frames) return [];
      data = data.subarray(drop * size);
    }
    out.push(data);
    for (const b of out) this.written += b.length / size;
    return out;
  }

  /** until（ミリ秒）まで音声が未到着の区間を無音データで埋める（無音区間や AudioContext 停止中に対応）。 */
  fill(until: number): Buffer | null {
    const target = Math.min(this.position(until), this.end);
    if (target <= this.written) return null;
    const frames = target - this.written;
    this.written = target;
    return this.silence(frames);
  }
}

/** 選択肢の自動選択状態（--resume 時に引き継ぐ）。 */
export interface ChooserState {
  /** 消費済みの --choose 指定数。 */
  used: number;
  /** 同一の選択肢セット（ラベル配列）に遭遇した回数。 */
  seen: Record<string, number>;
  /** 回避条件によりスキップした回数。 */
  avoided: number;
}

/** 選択肢の選択結果。 */
export interface ChoicePick {
  index: number;
  /** 回避対象の選択肢を避けて別の項目を選んだかどうか。 */
  avoided: boolean;
}

/**
 * シナリオ選択肢および画面側の選択候補（RenderContext.offer）の自動選択ロジック。
 * - --choose 指定（0 始まりのインデックスまたは部分一致テキスト）を順に使用する（指定された場合は回避対象でもそのまま選ぶ）。該当しなければ通常の選択へフォールバックする。
 * - --choose を使い切った後は、同一の選択肢セットに再訪するたび次の有効項目を巡回選択する（初回は先頭、2 回目は 2 番目…）。ループ構造で同じ選択肢を選び続けるのを防ぐ。
 * - 巡回選択時、回避テキストを含む項目や回避対象エンディングにしか到達しないジャンプ先（traps）は、他に選択可能な項目があれば避ける。
 */
export class VideoChooser {
  private readonly state: ChooserState;

  constructor(
    private readonly choose: readonly (number | string)[],
    private readonly avoid: { choices: readonly string[]; traps: ReadonlySet<string> } = { choices: [], traps: new Set() },
    state?: ChooserState,
  ) {
    this.state = state ? structuredClone(state) : { used: 0, seen: {}, avoided: 0 };
  }

  /** 再開用に現在の選択状態のディープコピーを返す。 */
  snapshot(): ChooserState {
    return structuredClone(this.state);
  }

  get avoided(): number {
    return this.state.avoided;
  }

  /** 選択項目を 1 つ選ぶ。options の選択不可項目は null、targets は各選択肢のジャンプ先（不明な場合は null）。 */
  pick(options: readonly (string | null)[], targets: readonly (string | null)[] | null = null): ChoicePick {
    const enabled = options.flatMap((t, i) => (t === null ? [] : [i]));
    if (enabled.length === 0) return { index: 0, avoided: false };
    const key = options.map((t) => t ?? "").join("\u0000");
    const n = this.state.seen[key] ?? 0;
    this.state.seen[key] = n + 1;
    if (this.state.used < this.choose.length) {
      const want = this.choose[this.state.used++];
      if (typeof want === "number" && enabled.includes(want)) return { index: want, avoided: false };
      if (typeof want === "string") {
        const hit = enabled.find((i) => options[i]!.includes(want));
        if (hit !== undefined) return { index: hit, avoided: false };
      }
    }
    const first = enabled[n % enabled.length]!;
    // ジャンプ先が判明している全項目が traps に該当する場合は、traps 回避を無効化する（ジャンプ先不明の項目ばかりを選び続けるのを防ぐため）
    const known = enabled.filter((i) => typeof targets?.[i] === "string");
    const allTrapped = known.length > 0 && known.every((i) => this.avoid.traps.has(targets![i]!));
    const bad = (i: number) => this.avoid.choices.some((a) => a !== "" && options[i]!.includes(a)) || (!allTrapped && typeof targets?.[i] === "string" && this.avoid.traps.has(targets[i]!));
    if (!bad(first)) return { index: first, avoided: false };
    const at = enabled.indexOf(first);
    for (let k = 1; k < enabled.length; k++) {
      const i = enabled[(at + k) % enabled.length]!;
      if (!bad(i)) {
        this.state.avoided++;
        return { index: i, avoided: true };
      }
    }
    return { index: first, avoided: false };
  }
}
