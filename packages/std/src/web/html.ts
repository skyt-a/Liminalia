import { HTML_ATTRIBUTES, HTML_TAGS, styleLoadsUrl } from "@liminalia/lang";
import type { Value } from "@liminalia/runtime";
import { ui, type RenderContext, type Renderer } from "@liminalia/web";
import * as H from "../commands/html.ts";
import "./html.css";
import { fadeIn, fadeOutAndRemove, imageLayer, layerItems, registerLayerItem } from "./image.ts";

/**
 * @html / @html-hide の描画処理。
 * 展開済みの HTML 文字列を DOMParser でパースし、@liminalia/lang の html.ts と同一の許可タグ・属性ホワイトリストでサニタイズしてから DOM に挿入する
 * （構文チェック未通過のシナリオや改ざんされたセーブデータからでもスクリプト実行を防ぐ）。src 属性はプロジェクトの images アセットとして解決する。
 */

type Args = Record<string, Value>;

const num = (v: Value | undefined, d = 0): number => (typeof v === "number" ? v : d);
const EXTERNAL_URL = /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * インライン style 属性値を拒否すべきか判定する（外部リソース読み込みや javascript: スキームを含むもの）。
 * CSS エスケープ（\\75rl( など）を含む url() / image-set() も @liminalia/lang の styleLoadsUrl（lim check の html-external-url と共通）で検出する。
 */
export function unsafeStyle(value: string): boolean {
  return styleLoadsUrl(value) || /javascript\s*:/i.test(value);
}

/** 式展開済みの HTML 文字列をサニタイズし、許可されたタグと属性のみを持つ DocumentFragment を生成する。 */
export function sanitizeHtml(ctx: Pick<RenderContext, "asset">, html: string): DocumentFragment {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, "text/html");
  const out = document.createDocumentFragment();
  const copy = (from: Node, into: Node) => {
    for (const child of from.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        into.appendChild(document.createTextNode(child.textContent ?? ""));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const source = child as Element;
      const tag = source.tagName.toLowerCase();
      // 許可リスト外のタグは子孫テキストも含めて丸ごと除外する（<script> 内のコード文字列などが露出しないようにする）
      if (!HTML_TAGS.has(tag)) continue;
      const el = document.createElement(tag);
      for (const attr of source.attributes) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on") || !HTML_ATTRIBUTES.has(name)) continue;
        const value = attr.value;
        if (/javascript\s*:/i.test(value)) continue;
        if (name === "src") {
          if (value.trim() === "" || EXTERNAL_URL.test(value)) continue;
          el.setAttribute("src", ctx.asset("images", value.trim()));
          continue;
        }
        if (name === "style" && unsafeStyle(value)) continue;
        el.setAttribute(name, value);
      }
      if (tag === "button") el.setAttribute("type", "button");
      copy(source, el);
      into.appendChild(el);
    }
  };
  copy(doc.body, out);
  return out;
}

/** ステージ状態の HtmlItem からレイヤー配置用の DOM 要素を構築する。 */
export function buildHtml(ctx: RenderContext, item: H.HtmlItem): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "lim-html";
  el.style.left = `${item.x}px`;
  el.style.top = `${item.y}px`;
  if (item.width !== null) el.style.width = `${item.width}px`;
  if (item.height !== null) el.style.height = `${item.height}px`;
  if (item.name) el.dataset.name = item.name;
  // name 未指定の要素をクリック待ち中のセーブデータから再開した際に識別できるよう、元 HTML をデータ属性に保持する
  el.dataset.html = item.html;
  el.append(sanitizeHtml(ctx, item.html));
  return el;
}

registerLayerItem("html", async (ctx, item) => buildHtml(ctx, item as unknown as H.HtmlItem));

/** 置換対象となる既存の同一 HTML 要素を探す（name 指定時は同名要素、未指定時は名前なしで同一 HTML を持つ要素）。 */
function sameItems(ctx: RenderContext, item: H.HtmlItem): HTMLElement[] {
  const all = ["fg0", "fg1", "fg2"].flatMap((l) => layerItems(ctx, l)).filter((el) => el.classList.contains("lim-html"));
  return all.filter((el) => (item.name !== "" ? el.dataset.name === item.name : el.dataset.html === item.html && el.dataset.name === undefined));
}

async function showHtml(ctx: RenderContext, a: Args, wait: boolean): Promise<Value | void> {
  const item = H.htmlItem(a, typeof a.html === "string" ? a.html : "");
  for (const old of sameItems(ctx, item)) old.remove();
  const el = buildHtml(ctx, item);
  imageLayer(ctx, typeof a.layer === "string" ? a.layer : "fg2").append(el);
  const shown = fadeIn(ctx, el, num(a.time));
  const jumps = [...el.querySelectorAll<HTMLElement>("[data-jump]")];
  if (!wait) return;
  await shown;
  if (jumps.length === 0) return;
  // data-jump 付き要素のクリックを待機し、クリックされた要素のジャンプ先ターゲットを返す（遷移自体はコマンド実行側が行う）
  el.dataset.waiting = "";
  return new Promise<Value>((resolve) => {
    const handles = jumps.map((j) =>
      ui.button(j, {
        onPress: () => {
          for (const h of handles) h.dispose();
          delete el.dataset.waiting;
          resolve(j.dataset.jump ?? "");
        },
      }),
    );
  });
}

async function hideHtml(ctx: RenderContext, a: Args, wait: boolean): Promise<void> {
  const name = typeof a.name === "string" ? a.name : "";
  const els = ["fg0", "fg1", "fg2"].flatMap((l) => layerItems(ctx, l)).filter((el) => el.classList.contains("lim-html") && (name === "" || el.dataset.name === name));
  const done = fadeOutAndRemove(ctx, els, num(a.time));
  if (wait) await done;
}

export const renderers: Record<string, Renderer> = {
  html: (ctx, a, wait) => showHtml(ctx, a, wait),
  "html-hide": (ctx, a, wait) => hideHtml(ctx, a, wait),
};
