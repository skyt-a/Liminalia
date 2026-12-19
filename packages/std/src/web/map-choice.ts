import type { Value } from "@liminalia/runtime";
import { dataText, systemText, type RenderContext, type Renderer, type ScreenHandle } from "@liminalia/web";
import { INVESTIGATION_FILE } from "../commands/investigate.ts";
import { mapSelection, type ChoiceMap } from "../commands/map-choice.ts";
import { srcWithFallback } from "./fallback.ts";
import "./map-choice.css";

/**
 * @map-choice（マップ選択画面）の描画処理。
 * マップ背景上に各地点のピンボタンを配置し、選択中地点の名前・画像・説明を詳細パネルに表示して決定ボタンで選択結果を返す。
 * 標準システム画面のクラス（lm-screen-title / lm-button）と CSS 変数を使うためテーマのスタイルが反映される。
 * キーボードの矢印キーやゲームパッドの十字キーで地点間を移動し、Enter / A ボタンで決定できる。
 */

const english = () => (document.documentElement.lang || "").toLowerCase().startsWith("en");
/** 現在の表示言語に応じたテキストを返す（英語表示かつ英語フィールドがあればそれを使い、なければ data/investigation.json の翻訳または原文を返す）。 */
const pick = (ja: string | undefined, en: string | undefined) => (english() && en ? en : dataText(INVESTIGATION_FILE, ja ?? ""));
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** マップ選択画面のシステム文言を取得する（プロジェクト側の UI 文言定義 mapChoice.* で上書き可能）。 */
const tx = (k: "go" | "hint") => systemText().mapChoice[k];

/** マップ選択画面の DOM を構築する（ランタイム描画およびテストから共用）。 */
export function buildMapChoice(ctx: Pick<RenderContext, "asset" | "screen">, map: ChoiceMap, o: { visible: readonly string[]; locked: readonly string[]; selected: string; answer(id: string): void }): HTMLElement {
  const root = el("div", "lm-map-choice");
  root.dataset.panel = map.panel ?? "right";
  const stage = el("div", "lm-map-choice-stage");
  const bg = el("img", "lm-map-choice-bg");
  bg.alt = "";
  // 図鑑のマップと同様に backgrounds/ を優先し、なければ旧配置の images/ にフォールバックする
  srcWithFallback(bg, [ctx.asset("backgrounds", map.background), ctx.asset("images", map.background)]);
  stage.append(bg);
  const confirm = map.confirm !== false;
  const panel = el("aside", "lm-map-choice-panel");
  const title = pick(map.title, map.titleEn);
  if (title) panel.append(el("h2", "lm-screen-title lm-map-choice-title", title));
  const prompt = pick(map.prompt, map.promptEn);
  if (prompt) panel.append(el("p", "lm-map-choice-prompt", prompt));
  const detail = el("div", "lm-map-choice-detail");
  detail.setAttribute("aria-live", "polite");
  const go = el("button", "lm-button lm-map-choice-go", tx("go"));
  go.type = "button";
  panel.append(detail, ...(confirm ? [go] : []));
  root.append(stage, panel);
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  const spots = map.spots.filter((s) => o.visible.includes(s.id));
  let selected: string | null = null;
  const buttons = spots.map((s) => {
    const b = el("button", "lm-map-choice-spot");
    b.type = "button";
    b.dataset.spot = s.id;
    const label = pick(s.label, s.labelEn);
    b.append(el("span", "lm-map-choice-mark"), el("span", "lm-map-choice-label", label));
    b.setAttribute("aria-label", label);
    if (o.locked.includes(s.id)) {
      b.dataset.locked = "true";
      b.setAttribute("aria-disabled", "true");
    }
    b.style.left = pct(s.rect.x, ctx.screen.width);
    b.style.top = pct(s.rect.y, ctx.screen.height);
    b.style.width = pct(s.rect.width, ctx.screen.width);
    b.style.height = pct(s.rect.height, ctx.screen.height);
    b.addEventListener("focus", () => select(s.id));
    b.addEventListener("pointerenter", () => select(s.id));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      select(s.id);
      if (!confirm) choose();
      else if (s.id !== o.selected) o.answer(mapSelection(s.id));
    });
    stage.append(b);
    return b;
  });
  const select = (id: string) => {
    const s = spots.find((x) => x.id === id);
    if (!s) return;
    selected = id;
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.spot === id));
    const out: HTMLElement[] = [el("h3", "lm-map-choice-name", pick(s.label, s.labelEn))];
    if (s.image) {
      const img = el("img", "lm-map-choice-image");
      img.alt = "";
      img.src = ctx.asset("images", s.image);
      out.push(img);
    }
    for (const para of pick(s.desc, s.descEn).split(/\n+/).filter((x) => x !== "")) out.push(el("p", "lm-map-choice-desc", para));
    // ロック中の地点はその理由テキストを追加表示し、決定ボタンを無効化する
    if (o.locked.includes(id)) for (const para of pick(s.lockedDesc, s.lockedDescEn).split(/\n+/).filter((x) => x !== "")) out.push(el("p", "lm-map-choice-locked", para));
    detail.replaceChildren(...out);
    go.disabled = o.locked.includes(id);
  };
  const choose = () => {
    if (selected === null || o.locked.includes(selected)) return;
    o.answer(selected);
  };
  go.addEventListener("click", (e) => {
    e.stopPropagation();
    choose();
  });
  root.addEventListener("click", (e) => e.stopPropagation());
  if (spots.length > 0) select(o.selected);
  else {
    detail.append(el("p", "lm-map-choice-desc", tx("hint")));
    go.disabled = true;
  }
  return root;
}

/** 自動録画（lim shot --video）時に地点の説明パネルを表示してから決定するまでの待機時間（ms）。 */
const POINT_MS = 900;

/**
 * 自動テスト・自動録画用の選択肢リストを生成する（表示中の地点順、ロック中の地点は target: null）。
 * 選ばれた地点にフォーカスを当てて説明パネルを表示し、一定時間見せてから決定する。
 */
function mapChoiceOffer(
  ctx: Pick<RenderContext, "delay">,
  map: ChoiceMap,
  routes: readonly { id: string; label: string; target: string | null }[],
  root: () => HTMLElement | null,
  commit: (id: string) => void,
) {
  const byId = new Map(routes.map((route) => [route.id, route]));
  const spots = map.spots.filter((spot) => root()?.querySelector(`.lm-map-choice-spot[data-spot="${CSS.escape(spot.id)}"]`));
  return {
    options: spots.map((s) => byId.get(s.id)?.label ?? null),
    targets: spots.map((s) => byId.get(s.id)?.target ?? null),
    async choose(i: number) {
      const spot = spots[i];
      const el = root();
      const button = spot && el?.querySelector<HTMLButtonElement>(`.lm-map-choice-spot[data-spot="${CSS.escape(spot.id)}"]`);
      if (!spot || !button || !byId.has(spot.id)) return;
      if (map.confirm === false) {
        button.click();
        return;
      }
      // 対象地点を選択して詳細パネルを表示し、少し待機してから決定する
      button.focus({ preventScroll: true });
      await ctx.delay(POINT_MS);
      if (el?.isConnected) commit(spot.id);
    },
  };
}

export const renderers: Record<string, Renderer> = {
  "map-choice": async (ctx: RenderContext, args: Record<string, Value>) => {
    const map = args.map as unknown as ChoiceMap;
    // カスタム画面を開けない環境（ヘッドレス等）では null を返してコマンド側の自動選択に委ねる
    if (!map || !ctx.system) return null;
    const shown = {
      visible: Array.isArray(args.visible) ? (args.visible as string[]) : map.spots.map((s) => s.id),
      locked: Array.isArray(args.locked) ? (args.locked as string[]) : [],
      selected: String(args.selected ?? ""),
    };
    // 表示中もメニュー・セーブ・バックログ・コンフィグを開けるようにする（セーブ位置はこのコマンドになり、ロードするとマップ選択に戻る）
    const handle: ScreenHandle<string> = ctx.system.openScreen<string>((h) => buildMapChoice(ctx, map, { ...shown, answer: (id) => h.close(id) }), { name: "map-choice", allowMenu: true });
    // hud: true 指定時はマップ選択中も常駐 HUD テキストを前面に表示する（data-lm-hud）
    if (map.hud) handle.el.dataset.lmHud = "true";
    // 自動テスト・自動録画向けに通常の選択肢と同じ offer フックを登録する
    const routes = args.routes as unknown as { id: string; label: string; target: string | null }[];
    const withdraw = ctx.offer?.(mapChoiceOffer(ctx, map, routes, () => handle.el, (id) => handle.close(id)));
    return (await handle.result.finally(() => withdraw?.())) ?? null;
  },
};
