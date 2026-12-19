import { parseExpr, type Expr } from "@liminalia/lang";
import { display, truthy, type Runtime, type StageState } from "@liminalia/runtime";
import type { Renderer, RenderContext, Restorer } from "@liminalia/web";
import { hudSegments, readHud, type HudButton, type HudItem, type HudText } from "../commands/hud.ts";
import "./hud.css";

/**
 * 常駐 UI（@hud-button / @hud-text）の描画処理。
 * メッセージウィンドウより上・暗転マスクより下（hud レイヤー最背面）に配置し、ステージ状態（stage.extra の "std.hud"）から描画する。
 * if= 条件式と {= 式} 展開は現在の Runtime で評価し、変数変更時にマイクロタスク単位でまとめて再評価する。
 * ボタンはクリック待ち中および選択肢表示中に実行でき、system.callScene でサブルーチンを呼び出して復帰後に元の待機状態を復元する。
 * キーボード・ゲームパッド操作にも対応し、ルートに data-lm-play-nav（プレイ中の十字キー選択対象）、key= 指定ボタンに data-lm-key（ショートカットキー）を付与する。
 * 文字サイズはプレイヤー設定（--lm-text-scale）に追従し、ウィンドウ非表示中・暗転中・章扉や全画面動画再生中は非表示になる。言語変更時は再翻訳して再描画する。
 */

/** ステージ要素ごとの HUD 管理状態。 */
interface Hud {
  root: HTMLDivElement;
  items: HudItem[];
  els: Map<string, HTMLElement>;
  runtime: Runtime | null;
  unwatch: (() => void) | null;
  queued: boolean;
}

const huds = new WeakMap<HTMLElement, Hud>();

function hudOf(ctx: RenderContext): Hud {
  let hud = huds.get(ctx.stage);
  if (!hud) {
    const root = document.createElement("div");
    root.className = "lim-hud";
    // 本編プレイ中に矢印キー・十字キーで HUD 内のボタンへフォーカス移動できるようにする（web の input.ts の PLAY_NAV）
    root.dataset.lmPlayNav = "";
    hud = { root, items: [], els: new Map(), runtime: null, unwatch: null, queued: false };
    huds.set(ctx.stage, hud);
  }
  // hud レイヤーの最背面に配置する（維持中のカットインより下に置き、暗転や章扉の間はレイヤーごと隠れるようにする）
  if (!hud.root.isConnected) ctx.layers.hud.prepend(hud.root);
  return hud;
}

const exprs = new Map<string, Expr | null>();
function expr(src: string): Expr | null {
  let e = exprs.get(src);
  if (e === undefined) {
    try {
      e = parseExpr(src);
    } catch {
      console.warn(`常駐の表示の式を読めません: ${src}`);
      e = null;
    }
    exprs.set(src, e);
  }
  return e;
}

/** 条件式・埋め込み式を評価する（非プレイ中、パース失敗、評価エラー時は fallback を返す）。 */
function evaluate(runtime: Runtime | null, src: string, fallback: unknown): unknown {
  const e = expr(src);
  if (!runtime || !e) return fallback;
  try {
    return runtime.eval(e);
  } catch {
    return fallback;
  }
}

/** テキスト内の {= 式} プレースホルダを現在の評価値で展開する。 */
function fill(runtime: Runtime | null, text: string): string {
  let out = "";
  let at = 0;
  for (const seg of hudSegments(text)) {
    out += text.slice(at, seg.start) + display(evaluate(runtime, seg.source, "") as never);
    at = seg.end;
  }
  return out + text.slice(at);
}

const keyOf = (item: HudItem) => `${item.kind}:${item.name}`;

function buildButton(ctx: RenderContext, item: HudButton): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "lim-hud-button";
  b.dataset.hud = item.name;
  Object.assign(b.style, { left: `${item.x}px`, top: `${item.y}px` });
  if (item.width !== undefined) b.style.width = `${item.width}px`;
  if (item.height !== undefined) b.style.height = `${item.height}px`;
  if (item.image) {
    const img = document.createElement("img");
    img.src = ctx.asset("images", item.image);
    img.alt = "";
    img.draggable = false;
    b.append(img);
    if (item.hover) {
      const normal = img.src;
      const hover = ctx.asset("images", item.hover);
      b.addEventListener("pointerenter", () => (img.src = hover));
      b.addEventListener("pointerleave", () => (img.src = normal));
      b.addEventListener("focus", () => (img.src = hover));
      b.addEventListener("blur", () => (img.src = normal));
    }
    if (item.label) b.setAttribute("aria-label", item.label);
  } else b.textContent = item.label ?? item.name;
  // key= のショートカットキー属性とスクリーンリーダー用の aria-keyshortcuts を設定する
  if (item.key) {
    b.dataset.lmKey = item.key;
    b.setAttribute("aria-keyshortcuts", item.key.length === 1 ? item.key.toUpperCase() : item.key);
  }
  // ボタンクリックがステージへの読み進めクリックとして伝播しないように止める
  b.addEventListener("pointerdown", (e) => e.stopPropagation());
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    // 呼び出し先シーンの本文を Enter / Space 等で読み進められるようボタンからフォーカスを外す
    b.blur();
    void ctx.system?.callScene(item.call);
  });
  return b;
}

function buildText(item: HudText): HTMLElement {
  const el = document.createElement("div");
  el.className = "lim-hud-text";
  el.dataset.hud = item.name;
  Object.assign(el.style, { left: `${item.x}px`, top: `${item.y}px` });
  if (item.width !== undefined) el.style.width = `${item.width}px`;
  // プレイヤーの文字サイズ設定に追従する（ui.screen.textScale が "message" の場合は --lm-text-scale が 1 になる）
  if (item.size !== undefined) el.style.fontSize = `calc(${item.size}px * var(--lm-text-scale, 1))`;
  if (item.color) el.style.color = item.color;
  if (item.align) el.style.textAlign = item.align;
  return el;
}

/** 状態配列に合わせて DOM 要素を差分更新し、式の評価値を反映する。 */
function render(ctx: RenderContext, items: HudItem[]): void {
  const hud = hudOf(ctx);
  hud.items = items;
  const want = new Set(items.map(keyOf));
  for (const [key, el] of hud.els) {
    if (want.has(key)) continue;
    el.remove();
    hud.els.delete(key);
  }
  for (const item of items) {
    const key = keyOf(item);
    const sig = JSON.stringify(item);
    let el = hud.els.get(key);
    if (el && el.dataset.sig !== sig) {
      el.remove();
      el = undefined;
    }
    if (!el) {
      el = item.kind === "button" ? buildButton(ctx, item) : buildText(item);
      el.dataset.sig = sig;
      hud.els.set(key, el);
    }
    // 状態の定義順（後から追加した要素が前面）になるよう並べ直す
    hud.root.append(el);
  }
  watch(ctx, hud);
  refresh(hud);
}

/** 各要素の if= 表示条件と {= 式} テキストを現在の変数値で再評価する。 */
function refresh(hud: Hud): void {
  for (const item of hud.items) {
    const el = hud.els.get(keyOf(item));
    if (!el) continue;
    el.hidden = item.if !== undefined && !truthy(evaluate(hud.runtime, item.if, false) as never);
    if (item.kind === "text") el.textContent = fill(hud.runtime, item.text);
  }
}

/** アクティブな Runtime の変数変更イベントを購読する（Runtime が切り替わった場合は張り直す）。 */
function watch(ctx: RenderContext, hud: Hud): void {
  const runtime = ctx.system?.controller.runtime ?? null;
  if (runtime === hud.runtime) return;
  hud.unwatch?.();
  hud.runtime = runtime;
  hud.unwatch =
    runtime?.onVariableChange((_path) => {
      if (hud.queued) return;
      hud.queued = true;
      queueMicrotask(() => {
        hud.queued = false;
        if (hud.runtime === runtime) refresh(hud);
      });
    }) ?? null;
}

const sync: Renderer = (ctx, _a, _wait, stage) => render(ctx, readHud(stage.extra));

export const renderers: Record<string, Renderer> = {
  "hud-button": sync,
  "hud-button-off": sync,
  "hud-text": sync,
  "hud-text-off": sync,
};

/** セーブデータのロード・巻き戻し・タイトル復帰時にステージ状態から HUD を復元する。 */
export const restorers: Restorer[] = [(ctx: RenderContext, stage: StageState) => render(ctx, readHud(stage.extra))];

/** 表示言語の切り替え時に翻訳し直されたテキスト（@hud-text の text、@hud-button の label）で差分再描画する。 */
export const relocalizers: Restorer[] = [(ctx: RenderContext, stage: StageState) => render(ctx, readHud(stage.extra))];
