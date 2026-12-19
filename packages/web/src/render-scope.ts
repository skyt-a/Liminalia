/**
 * 演出リソースの自動クリーンアップスコープ（`RenderContext.scope`）。
 * 単発演出（コマ送り、反転アニメーション、点滅など）が使用するタイマー、`requestAnimationFrame`、DOM 要素、イベントリスナーを一括保持し、
 * ロード（画面再構築）やスキップ開始時にエンジン側で自動破棄する。
 */
export interface EffectScope {
  /** スコープ破棄時に abort されるシグナル（`fetch` 等に渡す）。 */
  readonly signal: AbortSignal;
  /** 破棄済みか（`sleep` 復帰後に後続処理を打ち切る判定などに使用）。 */
  readonly disposed: boolean;
  /** `setTimeout` と同等（スコープ破棄後は発火しない）。実時間で待機するため、スキップ連動の演出待機には `sleep` を使う。 */
  setTimeout(fn: () => void, ms: number): number;
  /** `setInterval` と同等（スコープ破棄時に自動停止）。 */
  setInterval(fn: () => void, ms: number): number;
  /** このスコープの `setTimeout` / `setInterval` で登録したタイマーを解除する。 */
  clearTimer(id: number): void;
  /** `requestAnimationFrame` と同等（スコープ破棄後は発火しない）。 */
  requestAnimationFrame(fn: (now: number) => void): number;
  /** 毎フレーム `fn` を呼び出す。`false` を返すかスコープが破棄されると停止する。 */
  frame(fn: (now: number) => boolean | void): void;
  /** DOM 要素を登録し、スコープ破棄時に自動で `remove()` する（渡した要素をそのまま返す）。 */
  add<T extends Element>(el: T): T;
  /** イベントリスナーを登録し、スコープ破棄時に自動解除する。 */
  listen(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions): void;
  /** スコープ破棄時に実行するクリーンアップ関数を登録する（付与した CSS クラスの解除など。LIFO 順で実行）。 */
  defer(fn: () => void): void;
  /**
   * 演出用の非同期待機。スキップ中やクリック早送り中は待機せず即座に解決し、待機中に早送りされた場合もその場で解決する。
   * スコープ破棄時にも解決するため、再開後は `disposed` を確認して後続処理を制御する。
   */
  sleep(ms: number): Promise<void>;
  /** クリックで演出が早送りされたときに呼ばれるコールバックを登録する（スコープ破棄時に解除）。 */
  onFastForward(finish: () => void): void;
  /** スコープを即座に破棄して全リソースを解放する（演出完了時に呼ぶ。複数回呼んでも安全）。 */
  dispose(): void;
}

/** `EffectScope` 生成時のオプション。 */
export interface EffectScopeOptions {
  /** スキップ開始時にもスコープを破棄せず維持するか（ロード時は常に破棄。デフォルトは `false`）。 */
  keepOnSkip?: boolean;
}

/** `RenderScope` がレンダラ本体から受け取るホスト機能。 */
export interface ScopeHost {
  /** 実効演出時間を計算する（スキップ中・早送り中は `0` を返す）。 */
  effectTime(ms: number): number;
  onFastForward(finish: () => void): () => void;
}

/** `EffectScope` の実装クラス。 */
export class RenderScope implements EffectScope {
  private readonly controller = new AbortController();
  private readonly timers = new Set<number>();
  private readonly intervals = new Set<number>();
  private readonly frames = new Set<number>();
  private readonly nodes = new Set<Element>();
  private readonly cleanups: (() => void)[] = [];
  private readonly sleepers = new Set<() => void>();

  constructor(
    private readonly host: ScopeHost,
    readonly options: EffectScopeOptions,
    private readonly forget: (scope: RenderScope) => void,
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get disposed(): boolean {
    return this.controller.signal.aborted;
  }

  setTimeout(fn: () => void, ms: number): number {
    if (this.disposed) return 0;
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      if (!this.disposed) fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  setInterval(fn: () => void, ms: number): number {
    if (this.disposed) return 0;
    const id = window.setInterval(() => {
      if (!this.disposed) fn();
    }, ms);
    this.intervals.add(id);
    return id;
  }

  clearTimer(id: number): void {
    if (this.timers.delete(id)) clearTimeout(id);
    if (this.intervals.delete(id)) clearInterval(id);
  }

  requestAnimationFrame(fn: (now: number) => void): number {
    if (this.disposed) return 0;
    const id = window.requestAnimationFrame((now) => {
      this.frames.delete(id);
      if (!this.disposed) fn(now);
    });
    this.frames.add(id);
    return id;
  }

  frame(fn: (now: number) => boolean | void): void {
    const step = (now: number) => {
      if (fn(now) !== false) this.requestAnimationFrame(step);
    };
    this.requestAnimationFrame(step);
  }

  add<T extends Element>(el: T): T {
    if (this.disposed) el.remove();
    else this.nodes.add(el);
    return el;
  }

  listen(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions): void {
    if (this.disposed) return;
    target.addEventListener(type, listener, options);
    this.cleanups.push(() => target.removeEventListener(type, listener, options));
  }

  defer(fn: () => void): void {
    if (this.disposed) fn();
    else this.cleanups.push(fn);
  }

  sleep(ms: number): Promise<void> {
    const time = this.host.effectTime(ms);
    if (this.disposed || time <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        this.sleepers.delete(done);
        resolve();
      };
      const timer = window.setTimeout(done, time);
      const off = this.host.onFastForward(done);
      this.sleepers.add(done);
    });
  }

  onFastForward(finish: () => void): void {
    if (this.disposed) return;
    this.cleanups.push(this.host.onFastForward(finish));
  }

  dispose(): void {
    if (this.disposed) return;
    this.controller.abort();
    for (const id of this.timers) clearTimeout(id);
    for (const id of this.intervals) clearInterval(id);
    for (const id of this.frames) cancelAnimationFrame(id);
    this.timers.clear();
    this.intervals.clear();
    this.frames.clear();
    for (const fn of this.cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch (e) {
        console.warn("演出の片付けに失敗しました", e);
      }
    }
    for (const el of this.nodes) el.remove();
    this.nodes.clear();
    for (const wake of [...this.sleepers]) wake();
    this.forget(this);
  }
}
