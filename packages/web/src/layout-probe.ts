import { appearanceKey, AUTO_POSITION, baseVariant, uiSpace, type Cast } from "@liminalia/lang";
import type { StageState } from "@liminalia/runtime";
import type { LayoutItem, LayoutRect, LayoutReport } from "@liminalia/studio/protocol";
import type { RenderContext } from "./dom-host.ts";

/**
 * Studio の「ゲームの設定」レイアウト編集（プレビュー用プレイヤー ?ui-preview=page|choice&layout=1）で使用する配置計測ユーティリティ。
 * 配置変更可能な要素（メッセージウィンドウ、名前欄、顔ウィンドウ、選択肢、クイックメニュー、立ち絵、常駐 HUD）のビューポート上の矩形と現在設定値を返す。
 * 設定値は ui 設定と同じ座標系（UI 要素は UI 基準座標 px、立ち絵と HUD はステージ論理座標 px）で返し、
 * CSS zoom（非基準解像度プロジェクト）やステージ縮小率に依存しないようビューポート上の実測矩形比から換算する。
 */

/** 要素が画面上に可視状態（非ゼロ矩形かつ非透明）で表示されているか判定する。 */
function shown(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
}

const rectOf = (r: DOMRect): LayoutRect => ({ x: r.left, y: r.top, width: r.width, height: r.height });
const round = (n: number) => Math.round(n);

/** 複数の DOMRect を包含する外接矩形を算出する。 */
function union(rects: readonly DOMRect[]): DOMRect {
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

export function layoutReport(ctx: RenderContext, state: StageState | null | undefined, cast: Cast): LayoutReport {
  const stage = ctx.stage.getBoundingClientRect();
  const space = uiSpace(ctx.screen);
  // ビューポート CSS px から UI 基準座標 px / ステージ論理座標 px への換算係数
  const kUi = stage.width > 0 ? space.width / stage.width : 1;
  const kStage = stage.width > 0 ? ctx.screen.width / stage.width : 1;
  const items: LayoutItem[] = [];
  const px = (v: string) => parseFloat(v) || 0;

  const message = ctx.message.root;
  const messageShown = shown(message) && !message.classList.contains("nvl") && !message.classList.contains("balloon");
  const box = message.getBoundingClientRect();
  if (messageShown) {
    items.push({
      id: "message",
      kind: "message",
      rect: rectOf(box),
      values: { x: round((box.left - stage.left) * kUi), y: round((box.top - stage.top) * kUi), width: round(box.width * kUi), height: round(box.height * kUi) },
    });
    // 名前欄と顔ウィンドウはメッセージウィンドウのボーダー内側の左上を原点とする相対座標
    const border = getComputedStyle(message);
    const inner = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { r, x: round((r.left - box.left) * kUi - px(border.borderLeftWidth) - px(cs.marginLeft)), y: round((r.top - box.top) * kUi - px(border.borderTopWidth) - px(cs.marginTop)) };
    };
    const name = ctx.message.name;
    if (shown(name)) {
      const n = inner(name);
      items.push({ id: "name", kind: "name", rect: rectOf(n.r), values: { x: n.x, y: n.y } });
    }
    const face = message.querySelector<HTMLElement>(":scope > .face");
    if (shown(face)) {
      const f = inner(face);
      items.push({ id: "face", kind: "face", rect: rectOf(f.r), values: { x: f.x, y: f.y, width: round(f.r.width * kUi), height: round(f.r.height * kUi) } });
    }
  }

  const buttons = [...ctx.stage.querySelectorAll<HTMLElement>(":scope > .choices > button")].filter(shown);
  const choices = ctx.stage.querySelector<HTMLElement>(":scope > .choices");
  if (buttons.length > 0 && choices) {
    const all = union(buttons.map((b) => b.getBoundingClientRect()));
    const top = choices.getBoundingClientRect().top;
    // ui.choice.y は .choices コンテナ上端から先頭ボタンのマージン上端までのオフセットに対応する
    const margin = px(getComputedStyle(buttons[0]!).marginTop);
    items.push({ id: "choices", kind: "choices", rect: rectOf(all), values: { y: round((all.top - top) * kUi - margin), width: round(all.width * kUi) } });
  }

  const bar = ctx.stage.querySelector<HTMLElement>(".lm-menubar");
  if (shown(bar)) {
    const r = bar.getBoundingClientRect();
    items.push({ id: "menuBar", kind: "menuBar", rect: rectOf(r), values: { x: round((r.left - stage.left) * kUi), y: round((r.top - stage.top) * kUi) } });
  }

  for (const el of ctx.layers.sprites.querySelectorAll<HTMLElement>(":scope > .sprite[data-who]")) {
    const who = el.dataset.who!;
    const sprite = state?.sprites[who];
    const entry = cast[who];
    if (!sprite || !entry || !shown(el)) continue;
    const appearance = appearanceKey(entry, sprite.appearance);
    const set = entry.appearances?.[appearance];
    const variant = sprite.variant.split("+")[0] || baseVariant(set) || "";
    const v = set?.variants[variant];
    if (!v) continue;
    const img = el.querySelector<HTMLImageElement>(":scope > img");
    const r = el.getBoundingClientRect();
    items.push({
      id: `sprite:${who}`,
      kind: "sprite",
      rect: rectOf(r),
      // 配置枠の左上座標（ステージ論理 px）。ドラッグ中の一時オフセット（translate）は含めない
      values: { x: round(px(el.style.left)), y: round(px(el.style.top)) },
      sprite: {
        who,
        appearance,
        variant,
        at: sprite.at,
        framed: !!v.frame,
        natural: { width: img?.naturalWidth || round(r.width * kStage), height: img?.naturalHeight || round(r.height * kStage) },
        movable: !sprite.autoLayout && sprite.at !== AUTO_POSITION && sprite.x === undefined && sprite.y === undefined,
      },
    });
  }
  // 常駐 HUD 要素（std の @hud-button / @hud-text。hud レイヤー配下に data-hud 名で配置され、位置・サイズはステージ論理 px）
  for (const el of ctx.layers.hud.querySelectorAll<HTMLElement>(":scope > .lim-hud > [data-hud]")) {
    const button = el.classList.contains("lim-hud-button");
    if (!button && !el.classList.contains("lim-hud-text")) continue;
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    const name = el.dataset.hud!;
    const size = button ? { width: round(px(el.style.width) || r.width * kStage), height: round(px(el.style.height) || r.height * kStage) } : {};
    items.push({ id: `hud:${button ? "button" : "text"}:${name}`, kind: button ? "hudButton" : "hudText", rect: rectOf(r), values: { x: round(px(el.style.left)), y: round(px(el.style.top)), ...size }, hud: name });
  }
  return { type: "liminalia:layout-report", stage: rectOf(stage), screen: { ...ctx.screen }, uiScale: ctx.uiScale, items };
}

/** 常駐 HUD 要素を指定した位置・サイズ（ステージ論理 px）にライブ反映する（キーは "button:<名前>" / "text:<名前>"、ファイル保存は行わない）。 */
export function placeHud(ctx: RenderContext, places: Record<string, Partial<LayoutRect>>): void {
  for (const el of ctx.layers.hud.querySelectorAll<HTMLElement>(":scope > .lim-hud > [data-hud]")) {
    const p = places[`${el.classList.contains("lim-hud-button") ? "button" : "text"}:${el.dataset.hud}`];
    if (!p) continue;
    if (p.x !== undefined) el.style.left = `${p.x}px`;
    if (p.y !== undefined) el.style.top = `${p.y}px`;
    if (p.width !== undefined) el.style.width = `${p.width}px`;
    if (p.height !== undefined) el.style.height = `${p.height}px`;
  }
}

/** ドラッグ操作中の立ち絵をステージ論理 px のオフセットで一時移動してプレビューする（未指定キャラクターのオフセットは解除し、保存は行わない）。 */
export function nudgeSprites(ctx: RenderContext, offsets: Record<string, { dx: number; dy: number }>): void {
  for (const el of ctx.layers.sprites.querySelectorAll<HTMLElement>(":scope > .sprite[data-who]")) {
    const o = offsets[el.dataset.who!];
    if (o) el.style.translate = `${o.dx}px ${o.dy}px`;
    else el.style.removeProperty("translate");
  }
}
