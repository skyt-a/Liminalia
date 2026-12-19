import type { AudioPlayer } from "./audio.ts";

/**
 * Studio 埋め込みプレビュー（`?studio=1`）の一時停止・ミュート制御。`main.ts` が Studio からのメッセージ
 * （`stage-pause`, `stage-resume`, `stage-mute`）を受けて呼び出す。
 *
 * 一時停止中は現在の描画状態を維持したまま、時間経過で進行する処理をすべて凍結する:
 * - 音声: `AudioPlayer` の `AudioContext` を `suspend` し（BGM・SE は再開時に停止位置から継続）、`<audio>` / `<video>` 要素を `pause()` する
 * - アニメーション: ドキュメント内の Web Animations および CSS アニメーション／トランジションを一時停止する（停止後に新規開始されたものも含む）
 * - タイマー（文字送り、オート、`@wait`、プラグイン演出など）: `setTimeout` と `requestAnimationFrame` を `TimerGate` でラップし、
 *   停止中に発火時刻を迎えたコールバックをキューに保留して再開時に順次実行する（`setInterval` は停止中のティックをスキップ）
 * - ユーザー入力: ステージクリックやキー入力でシナリオが進行しないよう入力イベントを遮断する（`blockInputWhilePaused`）
 * システム画面の実装に依存しないため、プラグインでシステム画面を差し替えたプロジェクトでも同様に機能する。
 */

type Callback = (...args: unknown[]) => void;

/** `TimerGate` がラップするタイマー API 群（本番では `window`、テストではモックタイマーを渡す）。 */
export interface Timers {
  setTimeout(handler: Callback, ms?: number, ...args: unknown[]): number;
  clearTimeout(id: number | undefined): void;
  setInterval(handler: Callback, ms?: number, ...args: unknown[]): number;
  clearInterval(id: number | undefined): void;
  requestAnimationFrame(cb: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
}

/**
 * 一時停止可能なタイマーラッパー。停止中に発火した `setTimeout` / `requestAnimationFrame` コールバックを実行せず保留し、
 * `resume()` 時に発火順で実行する。`setInterval` は停止中の呼び出しをスキップし、保留中のコールバックも `clearTimeout` / `cancelAnimationFrame` で解除できる。
 * ラップ前のネイティブタイマー（`real`）は停止しないため、プレイヤー自身の内部制御（メッセージ応答など）に使用できる。
 */
export class TimerGate {
  private stopped = false;
  /** 一時停止中に発火して保留されたコールバック（`"t<id>"` または `"f<id>"` → 実行関数。`Map` の挿入順で保持）。 */
  private readonly held = new Map<string, () => void>();
  private seq = 0;
  readonly timers: Timers;

  constructor(
    readonly real: Timers,
    private readonly now: () => number = () => performance.now(),
  ) {
    const gate = this;
    this.timers = {
      setTimeout(handler, ms, ...args) {
        if (typeof handler !== "function") return real.setTimeout(handler, ms, ...args);
        const id: number = real.setTimeout(() => {
          if (gate.stopped) gate.held.set(`t${id}`, () => handler(...args));
          else handler(...args);
        }, ms);
        return id;
      },
      clearTimeout(id) {
        gate.held.delete(`t${id}`);
        real.clearTimeout(id);
      },
      setInterval(handler, ms, ...args) {
        if (typeof handler !== "function") return real.setInterval(handler, ms, ...args);
        return real.setInterval(() => {
          if (!gate.stopped) handler(...args);
        }, ms);
      },
      clearInterval(id) {
        real.clearInterval(id);
      },
      requestAnimationFrame(cb) {
        const id: number = real.requestAnimationFrame((time) => {
          if (gate.stopped) gate.held.set(`f${id}`, () => cb(gate.now()));
          else cb(time);
        });
        return id;
      },
      cancelAnimationFrame(id) {
        gate.held.delete(`f${id}`);
        real.cancelAnimationFrame(id);
      },
    };
  }

  get paused(): boolean {
    return this.stopped;
  }

  /** 現在保留中のコールバック数（テスト検証用）。 */
  get pending(): number {
    return this.held.size;
  }

  pause(): void {
    this.stopped = true;
  }

  /** 保留中のコールバックを発火順に実行する。途中で例外が発生しても残りのコールバックを実行したうえで最後に再スローする。 */
  resume(): void {
    this.stopped = false;
    const calls = [...this.held.values()];
    this.held.clear();
    for (const [i, call] of calls.entries()) {
      // 実行したコールバック内で再度 pause された場合は、未実行の残りを再び保留キューへ戻す
      if (this.stopped) {
        for (const rest of calls.slice(i)) this.held.set(`r${++this.seq}`, rest);
        return;
      }
      try {
        call();
      } catch (e) {
        this.real.setTimeout(() => {
          throw e;
        }, 0);
      }
    }
  }

  /** `window` のグローバルタイマー関数をラップ版に置き換える。 */
  install(win: Window): void {
    Object.assign(win, this.timers);
  }
}

/** `window` にバインドしたネイティブタイマー関数群を取得する。 */
export function windowTimers(win: Window): Timers {
  return {
    setTimeout: win.setTimeout.bind(win) as Timers["setTimeout"],
    clearTimeout: win.clearTimeout.bind(win),
    setInterval: win.setInterval.bind(win) as Timers["setInterval"],
    clearInterval: win.clearInterval.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  };
}

/** 一時停止中に遮断する DOM 入力イベント種別。 */
const INPUT_EVENTS = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel", "touchstart", "touchend", "keydown", "keyup"] as const;

/**
 * 一時停止中はステージへのユーザー入力（クリック、キー、ホイール等）をキャプチャフェーズで遮断し、意図しないページ送りを防ぐ。
 * システム画面やプラグインのリスナーより先に登録するため初期化前に呼び出す。
 * Studio 側のショートカットキー（`⌘` / `Ctrl` + `Shift` 系および `Esc`）のみ親連携用に通過させる。
 */
export function blockInputWhilePaused(win: Window, gate: TimerGate): void {
  const block = (e: Event) => {
    if (!gate.paused) return;
    if (e instanceof KeyboardEvent && (((e.metaKey || e.ctrlKey) && e.shiftKey) || e.key === "Escape")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of INPUT_EVENTS) win.addEventListener(type, block, { capture: true, passive: false });
}

/** 一時停止後に動的追加された要素でも CSS アニメーションが動き出さないようにする強制停止スタイル。 */
const FREEZE_CSS = "*, *::before, *::after { animation-play-state: paused !important; }";

/** ステージ全体の一時停止・再開コントローラ（`TimerGate` に加え、音声とアニメーションの凍結を管理）。 */
export class StageFreeze {
  private readonly animations = new Set<Animation>();
  private readonly media = new Set<HTMLMediaElement>();
  private style: HTMLStyleElement | null = null;

  constructor(
    private readonly gate: TimerGate,
    private readonly audio: AudioPlayer,
  ) {
    // 一時停止中に新規開始された Web Animations やメディア再生も即座に一時停止させる
    const animate = Element.prototype.animate;
    const freeze = this;
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
      const a = animate.apply(this, args);
      if (freeze.paused) freeze.hold(a);
      return a;
    };
    const later = () => {
      if (this.paused) this.holdAnimations();
    };
    document.addEventListener("transitionrun", later, true);
    document.addEventListener("animationstart", later, true);
    // `play` イベントはバブリングしないためキャプチャフェーズで捕捉する
    document.addEventListener(
      "play",
      (e) => {
        if (this.paused && e.target instanceof HTMLMediaElement) this.holdMedia(e.target);
      },
      true,
    );
  }

  get paused(): boolean {
    return this.gate.paused;
  }

  pause(): void {
    if (this.paused) return;
    this.gate.pause();
    void this.audio.context.suspend().catch(() => undefined);
    this.style = document.createElement("style");
    this.style.textContent = FREEZE_CSS;
    document.head.append(this.style);
    this.holdAnimations();
    for (const m of document.querySelectorAll("audio, video")) if (m instanceof HTMLMediaElement && !m.paused) this.holdMedia(m);
  }

  resume(): void {
    if (!this.paused) return;
    this.style?.remove();
    this.style = null;
    for (const a of this.animations) if (a.playState === "paused") a.play();
    this.animations.clear();
    for (const m of this.media) if (m.isConnected) void m.play().catch(() => undefined);
    this.media.clear();
    void this.audio.context.resume().catch(() => undefined);
    this.gate.resume();
  }

  private holdAnimations(): void {
    for (const a of document.getAnimations()) this.hold(a);
  }

  private hold(a: Animation): void {
    if (a.id === "lim-studio-camera") return;
    if (a.playState !== "running" && a.pending !== true) return;
    a.pause();
    this.animations.add(a);
  }

  private holdMedia(m: HTMLMediaElement): void {
    m.pause();
    this.media.add(m);
  }
}

/**
 * ステージ音声のミュートコントローラ。`AudioPlayer` のマスター出力をミュートし、`<audio>` / `<video>` 要素（後から再生開始されるものも含む）を `muted = true` にする。
 * 解除時はこのクラスがミュート変更した要素のみ元の `muted` 状態へ復元する。
 */
export class StageMute {
  private muted = false;
  /** ミュート適用時に変更したメディア要素と、変更前の `muted` 値のマップ。 */
  private readonly changed = new Map<HTMLMediaElement, boolean>();

  constructor(private readonly audio: AudioPlayer) {
    const onMedia = (e: Event) => {
      if (this.muted && e.target instanceof HTMLMediaElement) this.mute(e.target);
    };
    document.addEventListener("play", onMedia, true);
    document.addEventListener("loadstart", onMedia, true);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  set(muted: boolean): void {
    this.muted = muted;
    this.audio.setMuted(muted);
    if (muted) {
      for (const m of document.querySelectorAll("audio, video")) if (m instanceof HTMLMediaElement) this.mute(m);
    } else {
      for (const [m, before] of this.changed) m.muted = before;
      this.changed.clear();
    }
  }

  private mute(m: HTMLMediaElement): void {
    if (!this.changed.has(m)) this.changed.set(m, m.muted);
    m.muted = true;
  }
}

/**
 * Studio でファイルを巡回しても、過去の全章をプレビューに残さない。
 * 短い章の数と長編の文字数の双方で制限する。編集中の 1 章は常に保持する。
 */
export class PreviewCache<T extends { source: string }> extends Map<string, T> {
  private units = 0;

  constructor(private readonly limit: number, private readonly maxUnits: number, readonly incrementalText = false) {
    super();
  }

  override get(file: string): T | undefined {
    const value = super.get(file);
    if (value) {
      super.delete(file);
      super.set(file, value);
    }
    return value;
  }

  override set(file: string, value: T): this {
    this.delete(file);
    this.units += value.source.length;
    super.set(file, value);
    while (this.size > 1 && (this.size > this.limit || this.units > this.maxUnits)) {
      this.delete(this.keys().next().value!);
    }
    return this;
  }

  override delete(file: string): boolean {
    const old = super.get(file);
    if (!old) return false;
    this.units -= old.source.length;
    return super.delete(file);
  }

  override clear(): void {
    this.units = 0;
    super.clear();
  }
}

/**
 * Studio プレビュー用のシナリオテキストキャッシュ。
 * HMR のない環境（ビルド済みデスクトップ版 Studio 等）でも古いシナリオを参照しないよう、
 * ファイルパスと非空のコンテンツハッシュ（`source`）が一致した場合のみキャッシュを返す。
 */
export class StudioSourceCache {
  private readonly entries = new PreviewCache<{ source: string; hash: string }>(64, 2_000_000);

  get(file: string, sourceFile: string, sourceHash: string): string | null {
    if (!sourceHash || file !== sourceFile) return null;
    const cached = this.entries.get(file);
    return cached && cached.hash === sourceHash ? cached.source : null;
  }

  set(file: string, text: string, sourceFile: string, sourceHash: string): void {
    if (file === sourceFile && sourceHash) {
      this.entries.set(file, { source: text, hash: sourceHash });
    } else {
      this.entries.delete(file);
    }
  }

  invalidate(file?: string): void {
    if (file) this.entries.delete(file);
    else this.entries.clear();
  }
}
