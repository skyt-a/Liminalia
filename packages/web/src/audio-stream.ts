/**
 * 長尺 BGM 用のストリーミング再生ソース。
 * HTMLAudioElement で逐次ストリーミング再生しつつ MediaElementAudioSourceNode で Web Audio グラフへ接続し、定位・音量・フェード・フィルタを適用する。
 * 曲全体を AudioBuffer に一括デコード（4分曲で約 90MB）せずにメモリ消費を抑える。
 *
 * AudioBufferSourceNode と互換のインターフェース（loop / loopStart / loopEnd / playbackRate / stop(when) / "ended" イベント）を提供し、
 * イントロ付きループ区間がある場合は 10ms 間隔の監視で loopEnd 到達時に loopStart へシークする（区間指定なしループは <audio> 標準の loop を使用）。
 */
export class StreamSource extends EventTarget {
  readonly buffer = null;
  loop = false;
  loopStart = 0;
  /** ループ終端秒数（0 の場合は曲末尾まで）。 */
  loopEnd = 0;
  readonly el: HTMLAudioElement;
  private readonly node: MediaElementAudioSourceNode;
  private watcher: ReturnType<typeof setInterval> | null = null;
  private released = false;
  private endedSent = false;
  readonly playbackRate: { value: number };

  constructor(
    private readonly context: AudioContext,
    url: string,
  ) {
    super();
    const el = new Audio();
    el.preload = "auto";
    // AudioBufferSourceNode と同様に再生速度変更時にピッチも変化させる
    (el as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false;
    el.src = url;
    this.el = el;
    this.node = context.createMediaElementSource(el);
    this.playbackRate = {
      get value() {
        return el.playbackRate;
      },
      set value(v: number) {
        el.playbackRate = v;
      },
    };
    el.addEventListener("ended", () => {
      if (this.released) return;
      // ループ終端が曲末尾（LOOPSTART のみ指定）の場合は ended イベント時点で loopStart へシーク再開する
      if (this.loop) void this.play(this.loopStart).catch(() => undefined);
      else this.finish();
    });
  }

  connect(destination: AudioNode): void {
    this.node.connect(destination);
  }

  /** 曲の総再生時間（秒、メタデータ未取得時は 0）。 */
  get duration(): number {
    return Number.isFinite(this.el.duration) ? this.el.duration : 0;
  }

  /** 現在の再生位置（秒）。 */
  get position(): number {
    return this.el.currentTime;
  }

  /** 指定秒数 at から再生を開始する（読み込み失敗や自動再生制限時は例外を送出）。 */
  async play(at = 0): Promise<void> {
    const el = this.el;
    if (el.readyState < HTMLMediaElement.HAVE_METADATA) {
      await new Promise<void>((resolve, reject) => {
        const ok = () => (off(), resolve());
        const ng = () => (off(), reject(el.error ?? new Error("音声を読み込めません")));
        const off = () => {
          el.removeEventListener("loadedmetadata", ok);
          el.removeEventListener("error", ng);
        };
        el.addEventListener("loadedmetadata", ok);
        el.addEventListener("error", ng);
      });
    }
    if (this.released) return;
    el.loop = this.loop && this.loopStart <= 0 && this.loopEnd <= 0;
    el.currentTime = Math.max(0, Math.min(at, this.duration || at));
    await el.play();
    if (this.released) {
      el.pause();
      return;
    }
    this.watch();
  }

  /** 再生を一時停止し、停止時点の再生位置（秒）を返す（再開時は play(at) を呼ぶ）。 */
  pause(): number {
    this.unwatch();
    this.el.pause();
    return this.el.currentTime;
  }

  /** AudioContext 時刻 when（省略時は即時）に再生を停止してリソースを解放し、AudioBufferSourceNode と同じく "ended" を発火する。 */
  stop(when?: number): void {
    const wait = when === undefined ? 0 : (when - this.context.currentTime) * 1000;
    if (wait > 0) setTimeout(() => this.release(), wait);
    else this.release();
  }

  private release(): void {
    if (this.released) return;
    this.released = true;
    this.unwatch();
    this.el.pause();
    this.node.disconnect();
    // メディアバッファを解放する
    this.el.removeAttribute("src");
    this.el.load();
    this.finish();
  }

  private finish(): void {
    if (this.endedSent) return;
    this.endedSent = true;
    this.dispatchEvent(new Event("ended"));
  }

  /** カスタムループ区間（loopEnd > 0）が設定されている場合に終端到達をポーリング監視する。 */
  private watch(): void {
    this.unwatch();
    if (!this.loop || this.loopEnd <= 0) return;
    this.watcher = setInterval(() => {
      const el = this.el;
      const end = this.loopEnd;
      if (el.paused || end <= this.loopStart) return;
      // ポーリング間隔分の超過誤差を引き継いで loopStart 付近へシークする
      if (el.currentTime >= end - 0.005) el.currentTime = this.loopStart + Math.max(0, el.currentTime - end);
    }, 10);
  }

  private unwatch(): void {
    if (this.watcher !== null) clearInterval(this.watcher);
    this.watcher = null;
  }
}
