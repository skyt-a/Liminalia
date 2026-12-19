import type { ChoiceLook } from "@liminalia/runtime";
import type { AssetKind } from "../dom-host.ts";
import { outerAttributes, type ScreenTemplates, type TemplateItem } from "./template.ts";

export interface ChoiceViewOptions {
  options: readonly string[];
  looks?: readonly (ChoiceLook | null)[] | undefined;
  /** 各選択肢の分岐先が既読か。 */
  read: readonly boolean[];
  /** 指定インデックスの選択肢が選択不可か（`locked=true` 指定、またはロールバック時の非選択項目ロック）。 */
  locked(i: number): boolean;
  /** 制限時間（ミリ秒。`0` なら制限なし）。 */
  time: number;
  asset(kind: AssetKind, path: string): string;
  choose(i: number): void;
}

/** 描画された選択肢ビュー。`buttons` は各選択ボタン要素（`data-role="choose"`）、`remove` はレイヤーのクリーンアップ関数。 */
export interface ChoiceView {
  buttons: HTMLElement[];
  remove(): void;
}

/** 選択肢の外観に応じたテンプレートパーツ名（画像ボタン、透明クリッカブルエリア、通常テキストボタン）を返す。 */
const partOf = (look: ChoiceLook | null): string => (look?.image ? "option-image" : look?.width !== undefined && look.height !== undefined ? "option-area" : "option");

/**
 * HTML テンプレート（標準または `ui.templates.choice`）から選択肢 UI を生成し、ステージの選択肢レイヤー（`.choices`）へ配置する。
 * テンプレートの最外殻要素のクラス・属性を `.choices` レイヤーへ転写し、子要素をレイヤー内に展開する（`remove()` で復元・破棄）。
 * 制限時間がある場合はタイマーゲージ用の `--choice-time` を設定し、`remove()` 時に画面スクリプトの `dispose` も実行する。
 */
export function showChoices(templates: ScreenTemplates, layer: HTMLElement, o: ChoiceViewOptions): ChoiceView {
  const items: TemplateItem[] = o.options.map((text, i) => {
    const look = o.looks?.[i] ?? null;
    return {
      part: partOf(look),
      fields: { text, image: look?.image ? o.asset("images", look.image) : "", index: i + 1 },
      roles: { choose: () => o.choose(i) },
      disabled: { choose: o.locked(i) },
      state: { read: !!o.read[i] },
    };
  });
  // 画面スクリプト（`ui/screens/choice/choice.js`）には配置先の `layer` をルートとして渡す。`api.result(index)` で 0 始まりインデックスの選択肢を確定できる
  const view = templates.screen("choice", { fields: { timer: o.time > 0 ? o.time : "" }, lists: { options: items }, result: (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < o.options.length && !o.locked(v) && o.choose(v) }, layer);
  const root = view.el;
  // テンプレート最外殻要素のクラスと属性をレイヤーへ付与する（レイヤー既存の属性は上書きしない）。
  // 最外殻が `<form>` の場合に内部コントロールの `id` / `name` で DOM プロパティが遮蔽されるのを避けるため `outerAttributes` を使用する（`template.ts`）
  const outer = outerAttributes(root);
  const classes = outer.find(([name]) => name === "class")?.[1] ?? "";
  const added: string[] = [...new Set(classes.split(/\s+/))].filter((c) => c !== "" && !layer.classList.contains(c));
  layer.classList.add(...added);
  const attrs: [string, string | null][] = [];
  for (const [name, value] of outer) {
    if (name === "class" || name === "id") continue;
    attrs.push([name, layer.getAttribute(name)]);
    layer.setAttribute(name, value);
  }
  if (o.time > 0) layer.style.setProperty("--choice-time", `${o.time}ms`);
  layer.append(...root.childNodes);
  const buttons = view.items("options").map((row, i) => {
    const b = row.matches("[data-role=choose]") ? row : (row.querySelector<HTMLElement>("[data-role=choose]") ?? row);
    // 既存 CSS（`.choices > button.is-read` / `.is-locked`）との互換クラスを付与する
    if (o.read[i]) b.classList.add("is-read");
    if (o.locked(i)) b.classList.add("is-locked");
    look(b, o.looks?.[i] ?? null, o.asset);
    return b;
  });
  return {
    buttons,
    remove() {
      view.dispose();
      layer.classList.remove(...added);
      for (const [name, before] of attrs) {
        if (before === null) layer.removeAttribute(name);
        else layer.setAttribute(name, before);
      }
      layer.style.removeProperty("--choice-time");
    },
  };
}

/** シナリオで指定された選択肢ごとの外観パラメータ（`hover=` 画像、座標、サイズ、カスタムカーソル、`tip=`）をボタン要素に適用する。 */
function look(b: HTMLElement, l: ChoiceLook | null, asset: (kind: AssetKind, path: string) => string): void {
  if (!l) return;
  const img = b.querySelector("img");
  if (l.image && l.hover && img) {
    const hover = asset("images", l.hover);
    const normal = asset("images", l.image);
    b.addEventListener("mouseenter", () => (img.src = hover));
    b.addEventListener("mouseleave", () => (img.src = normal));
  }
  if (l.x !== undefined || l.y !== undefined) Object.assign(b.style, { position: "absolute", left: `${l.x ?? 0}px`, top: `${l.y ?? 0}px` });
  if (l.width !== undefined) b.style.width = `${l.width}px`;
  if (l.height !== undefined) b.style.height = `${l.height}px`;
  // 調査ポイント向け: ホバー時のカスタムカーソル（ホットスポットは中央 16,16）とツールチップ文言を設定する
  if (l.cursor) b.style.cursor = `url("${asset("images", l.cursor)}") 16 16, pointer`;
  if (l.tip) {
    b.dataset.tip = l.tip;
    b.classList.add("has-tip");
    if (!b.getAttribute("aria-label") && !b.textContent) b.setAttribute("aria-label", l.tip);
  }
}
