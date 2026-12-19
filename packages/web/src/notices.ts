import { TEXT } from "./system/strings.ts";

/**
 * スタック型の通知表示マネージャ（RenderContext.notify および std の @notify）。
 * - 同時表示上限（max）を超えた場合は最古の通知から早期に退場させる
 * - 同一キー（既定は本文テキスト）の通知が表示中であれば新規追加せず既存通知を再表示する（表示時間を延長し data-lm-count を加算）
 * - 全画面演出（host.coverUi）中はキューに保留し、解除後に少しずつ時間差を付けて表示する
 * - スキップ中は表示時間を 1/10 に短縮し、ロード（ステージ再構築）時にすべて消去する
 * 外観は CSS（.lm-notice, data-kind, data-lm-state）または WebPlugin.screens.toast で要素ごとカスタマイズできる。
 */
export interface NoticeOptions {
  /** 通知種別（info / success / warning / error、またはプロジェクト独自の識別名）。要素の data-kind と .lm-notice--<種別> クラスに反映される（既定は info）。 */
  kind?: string;
  /** 通知の見出し（任意）。 */
  title?: string;
  /** 表示時間（ミリ秒、既定 3000）。 */
  time?: number;
  /** 表示開始までの遅延時間（ミリ秒、既定 0）。 */
  delay?: number;
  /** 表示時に再生する効果音ファイル（se フォルダからの相対パス）。 */
  se?: string;
  /** 重複通知を 1 件に集約するための識別キー（既定は通知テキスト）。 */
  key?: string;
  /** 同時表示数の上限（既定 3、この通知を追加する時点で評価される）。 */
  max?: number;
  /** カスタム通知レンダラ（WebPlugin.screens.toast）に渡す追加パラメータ（@notify ではコマンドパラメータがそのまま渡る）。 */
  args?: Readonly<Record<string, unknown>>;
}

/** カスタム通知レンダラ（WebPlugin.screens.toast）に渡されるデータ。 */
export interface ToastApi {
  text: string;
  kind: string;
  title: string | null;
  /** 追加パラメータ（@notify のコマンドパラメータがそのまま格納され、プロジェクト独自の指定値を参照できる）。 */
  args: Readonly<Record<string, unknown>>;
}

export interface NoticeHost {
  /** 通知要素をマウントするレイヤーを返す。 */
  layer(): HTMLElement;
  skipping(): boolean;
  /** 全画面演出によって UI が覆われているか。 */
  covered(): boolean;
  onCoverChange(listener: () => void): () => void;
  playSe(file: string): void;
  /** カスタム通知レンダラを返す（WebPlugin.screens.toast）。 */
  look(): ((api: ToastApi) => HTMLElement) | undefined;
}

interface Item {
  el: HTMLElement;
  key: string;
  timers: number[];
  leaving: boolean;
  count: number;
}

const EXIT_MS = 320;
const PENDING_MAX = 8;

export class Notices {
  private readonly items: Item[] = [];
  private readonly pending: { text: string; o: NoticeOptions }[] = [];
  private box: HTMLElement | null = null;
  private watching: (() => void) | null = null;

  constructor(private readonly host: NoticeHost) {}

  /** 通知を表示する（UI カバー中は保留キューに追加）。 */
  show(text: string, o: NoticeOptions = {}): void {
    if (this.host.covered()) {
      this.pending.push({ text, o });
      while (this.pending.length > PENDING_MAX) this.pending.shift();
      this.watchCover();
      return;
    }
    const mag = this.host.skipping() ? 10 : 1;
    const hold = Math.max(0, Math.round((o.time ?? 3000) / mag));
    const delay = Math.max(0, Math.round((o.delay ?? 0) / mag));
    const key = o.key ?? text;
    const same = this.items.find((it) => !it.leaving && it.key === key);
    if (same) {
      same.timers.forEach(clearTimeout);
      same.count++;
      same.el.setAttribute("data-lm-count", String(same.count));
      same.timers = [window.setTimeout(() => this.leave(same), hold)];
      return;
    }
    const max = Math.max(1, Math.floor(o.max ?? 3));
    const alive = this.items.filter((it) => !it.leaving);
    while (alive.length >= max) this.leave(alive.shift()!);
    const kind = o.kind || "info";
    const look = this.host.look();
    const el = look ? look({ text, kind, title: o.title ?? null, args: o.args ?? {} }) : this.build(text, kind, o.title ?? null);
    el.classList.add("lm-notice", `lm-notice--${kind.replace(/[^A-Za-z0-9_-]/g, "_")}`);
    el.dataset.kind = kind;
    el.setAttribute("data-lm-state", "enter");
    el.setAttribute("data-lm-count", "1");
    const item: Item = { el, key, timers: [], leaving: false, count: 1 };
    this.items.push(item);
    this.container().append(el);
    item.timers.push(
      window.setTimeout(() => {
        el.setAttribute("data-lm-state", "in");
        if (o.se) this.host.playSe(o.se);
        item.timers.push(window.setTimeout(() => this.leave(item), hold));
      }, Math.max(delay, 16)),
    );
  }

  /** 表示中および保留中の全通知を消去する（ロード時などに呼ばれる）。 */
  clear(): void {
    this.pending.length = 0;
    for (const it of this.items.splice(0)) {
      it.timers.forEach(clearTimeout);
      it.el.remove();
    }
  }

  private container(): HTMLElement {
    const layer = this.host.layer();
    if (!this.box || this.box.parentElement !== layer) {
      this.box = document.createElement("div");
      this.box.className = "lm-notices";
      this.box.setAttribute("aria-live", "polite");
      this.box.setAttribute("role", "status");
      layer.append(this.box);
    }
    return this.box;
  }

  private build(text: string, kind: string, title: string | null): HTMLElement {
    const el = document.createElement("div");
    if (title) {
      const h = document.createElement("div");
      h.className = "lm-notice-title";
      h.textContent = title;
      el.append(h);
    }
    const p = document.createElement("div");
    p.className = "lm-notice-text";
    p.textContent = text;
    el.append(p);
    const label = kind === "info" ? "" : (TEXT.a11y.noticeKinds[kind] ?? "");
    const body = title ? `${title} ${text}` : text;
    el.setAttribute("aria-label", label ? TEXT.a11y.notice(label, body) : body);
    return el;
  }

  private leave(it: Item): void {
    if (it.leaving) return;
    it.leaving = true;
    it.timers.forEach(clearTimeout);
    it.el.setAttribute("data-lm-state", "out");
    it.timers = [
      window.setTimeout(() => {
        it.el.remove();
        const i = this.items.indexOf(it);
        if (i >= 0) this.items.splice(i, 1);
      }, this.host.skipping() ? 40 : EXIT_MS),
    ];
  }

  private watchCover(): void {
    if (this.watching) return;
    this.watching = this.host.onCoverChange(() => {
      if (this.host.covered()) return;
      this.watching?.();
      this.watching = null;
      this.pending.splice(0).forEach((p, i) => window.setTimeout(() => this.show(p.text, p.o), i * 120));
    });
  }
}
