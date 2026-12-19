import { cleanCss } from "@liminalia/lang";
import { button as uiButton, type UiSoundKind } from "../ui-parts.ts";
import { TEXT } from "./strings.ts";
import { runScreenScript, type ScreenScriptApi } from "./screen-script.ts";

/**
 * 画面テンプレート（HTML フラグメント）のパース・サニタイズおよび data-* 属性へのデータ・イベントバインド処理（docs/design/screen-templates.md）。
 * 標準システム画面（system/screens/*.ts）とプロジェクト側で上書きしたカスタムテンプレート（liminalia.json の ui.templates）の両方で同一仕様を使用する。
 *
 * テンプレート構造:
 * - `<template data-part="名前" data-version="番号">` の集合で構成し、画面全体は `part="screen"`、リスト行などは個別パートとして `data-item="パート名"` から参照する。
 * - `<style>` 要素はその画面を初めて表示するタイミングでドキュメントへ注入される。
 *
 * バインド属性:
 *   data-role="ok|cancel|close|..."  クリック・キー決定時のアクション（ボタン化・フォーカス・UI 効果音を自動付与）
 *   data-field="名前"                動的な表示テキストを挿入
 *   data-text="キー"                 標準 UI 文言（strings.ts の TEXT キー、WebPlugin.texts の上書き反映）を挿入
 *   data-list="名前" data-item="パート"  配列要素ごとにパートを生成して展開（<template data-list> の場合はラッパー要素を作らずその位置へ展開）
 *   data-if="名前"                   値が空（未定義 / "" / 0 / false）の場合に要素ごと DOM から除去
 *   data-attr-<属性>="名前"          対象属性へ値を設定（aria-label / src / alt 等。on* 等の危険な属性は拒否）
 *   data-sound="select|cancel|page|choice|none"  押下時の効果音種別を data-role の既定値から上書き
 *   data-autofocus                   画面オープン時の初期フォーカス対象に指定
 *
 * エンジン側の状態は `data-lm-*` 属性（data-lm-disabled / data-lm-read / data-lm-selected 等）として反映され、CSS から参照できる。
 * テンプレート HTML は使用前にサニタイズし、script 等の危険な要素・on* イベント属性・外部 URL を除去する。
 */

/** パース済みの画面テンプレート（パート名 → <template> 要素、パートごとのバージョン番号、注入用 CSS 文字列配列）。 */
export interface ScreenTemplate {
  readonly parts: ReadonlyMap<string, HTMLTemplateElement>;
  /** パート名 → バージョン番号（data-version。プロジェクト側のテンプレートでは複製元となった標準テンプレートのバージョンを表す）。 */
  readonly versions: ReadonlyMap<string, number>;
  readonly styles: readonly string[];
}

/** パート描画時にバインドするデータ（リストの1行分にも同じ構造を使用）。 */
export interface TemplateData {
  /** フィールド値マップ（data-field / data-if / data-attr-* で参照）。 */
  fields?: Readonly<Record<string, string | number | undefined>>;
  /**
   * data-role 名 → 押下時のハンドラ（押された要素を引数に渡す。画面スクリプトの api.press 経由では引数なし）。
   * 値が null の role は「現在の環境・状態では利用不可」とみなし、該当要素を DOM から除去する（Web 版でのメニュー「終了」など）。
   */
  roles?: Readonly<Record<string, ((el?: HTMLElement) => void) | null>>;
  /** data-role 名 → 無効化フラグ（<button> 要素の場合は disabled 属性も付与する）。 */
  disabled?: Readonly<Record<string, boolean>>;
  /** data-if 判定用の真偽値マップ（fields より優先して評価される）。 */
  show?: Readonly<Record<string, boolean>>;
  /** ルート要素へ付与する状態属性マップ（true は空属性 data-lm-<名前>、文字列はその値、false / undefined は属性削除）。 */
  state?: Readonly<Record<string, boolean | string | undefined>>;
  /** data-list 名 → 展開するアイテム配列のマップ。 */
  lists?: Readonly<Record<string, readonly TemplateItem[]>>;
  /** リスト要素個別のパート名指定（省略時は親の data-item を使用。同一リスト内に画像選択肢などの異なるパートを混在させる場合に使用）。 */
  part?: string;
  /** 画面の結果値を確定して閉じるコールバック（画面スクリプトの api.result 用。確認ダイアログでは true が「はい」）。 */
  result?: (value: unknown) => void;
}

/** リスト1項目分のバインドデータ。 */
export type TemplateItem = TemplateData;

/** レンダリング済みのテンプレートパートインスタンス。 */
export interface TemplateView {
  readonly el: HTMLElement;
  /** data-autofocus が指定された要素（存在しない場合は null）。 */
  readonly autofocus: HTMLElement | null;
  /** 指定 data-list 内に現在展開されている各アイテムのルート要素配列を返す。 */
  items(list: string): readonly HTMLElement[];
  /**
   * 指定 data-list の中身を再生成して差し替える（タブ切り替えで内容が変化する画面など用）。
   * リスト内にフォーカスがあった場合は同じインデックスの項目（要素数が減った場合は末尾項目）へフォーカスを維持する。
   */
  list(list: string, items: readonly TemplateItem[]): void;
  /**
   * パート直下のフィールド値（data-field および data-attr-*。リスト項目内部は対象外）のみを部分更新する。
   * 指定されたキーのみ書き換え、未指定キーは既存値を維持する（検索ヒット件数のリアルタイム更新などに使用。data-if で除去済みの要素は復活させない）。
   */
  update(fields: TemplateData["fields"]): void;
}

/** レンダリング済みの画面全体ビュー（"screen" パート）。クローズ時に dispose() を呼んで画面スクリプトのクリーンアップを実行する。 */
export interface ScreenView extends TemplateView {
  dispose(): void;
}

/** data-role 名ごとの既定 UI 効果音マップ（キャンセル系は cancel、ページ・タブ切り替えは page、選択肢は choice、その他は select）。 */
const ROLE_SOUND: Readonly<Record<string, UiSoundKind>> = { cancel: "cancel", close: "cancel", back: "cancel", page: "page", "next-page": "page", "prev-page": "page", tab: "page", choose: "choice" };

// ---- HTML / CSS / URL のサニタイズ ----

/** テンプレート内で使用を禁止する要素セレクタ（スクリプト実行、外部リソース読み込み、フレーム埋め込み等）。 */
const BLOCKED = "script, iframe, frame, frameset, object, embed, applet, link, meta, base, portal, noscript";
/** URL 値を取る HTML / SVG 属性名の集合。 */
const URL_ATTRS = new Set(["href", "xlink:href", "src", "srcset", "action", "formaction", "poster", "background", "ping", "data", "lowsrc", "dynsrc"]);
/** ページ内アンカー（#...）のみ許可するリンク属性名の集合（<a> / <area> / SVG <a> / MathML href 等）。 */
const LINK_ATTRS = new Set(["href", "xlink:href"]);
/**
 * 常に除去する危険な属性パターン（イベントハンドラ、インラインフレーム文書、遷移ターゲット、フォーム送信先、ping）。
 * 静的 HTML 属性および data-attr-* による動的付与の両方で拒否する（ping は同一オリジン開発サーバー API や外部への POST 送信を防ぐため相対 URL でも禁止）。
 */
const UNSAFE_ATTR = /^(on|srcdoc$|target$|formtarget$|action$|formaction$|ping$)/i;

/**
 * URL 文字列をブラウザの URL パーサと同等に正規化する（前後の制御文字・空白と、文字列途中のタブ・改行を除去）。
 * "&#1;javascript:" や "java&#9;script:" のような難読化スキームを確実に検出するため、判定前に必ず通す。
 */
export function urlForm(value: string): string {
  return value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "").replace(/[\t\n\r]/g, "");
}

/** 安全な URL か判定する（相対パス、# アンカー、SVG 以外の data:image/*、blob: のみ許可し、javascript: / http: 等のスキームや // / \\\\ 始まりの外部参照を拒否）。 */
export function safeUrl(value: string): boolean {
  const url = urlForm(value);
  // "/" "?" "#" より前に ":" が現れる場合はスキーム指定とみなし、許可リスト以外を拒否する
  if (/^[^/?#]*:/.test(url)) return /^data:image\/(?!svg)/i.test(url) || /^blob:/i.test(url);
  // ブラウザはバックスラッシュをスラッシュと同様に解釈するため、"\\\\host" や "/\\host" もプロトコル相対 URL として拒否する
  return !/^[/\\]{2}/.test(url);
}

/** 同一ページ内のフラグメントリンク（# 始まり）か判定する。 */
export function pageLink(value: string): boolean {
  return urlForm(value).startsWith("#");
}

/** data-attr-* で動的設定を禁止する危険な URL スキームか判定する（javascript: / vbscript: および SVG を含む非ラスター画像の data: URI）。 */
export function unsafeUrl(value: string): boolean {
  return /^(javascript|vbscript):|^data:(?!image\/(?!svg))/i.test(urlForm(value));
}

/**
 * CSS テキストから外部通信やスクリプト実行を伴う記述（@import、外部 URL の url() / image-set()、旧ブラウザの expression / -moz-binding）を除去する。
 * CSS エスケープや引用符を考慮したトークン解析（@liminalia/lang の css-urls.ts）を使用し、除去後の再結合によるバイパスも防ぐ。
 */
export function safeCss(css: string): string {
  return cleanCss(css, safeUrl).css;
}

/**
 * data-attr-* で URL 属性に設定可能な値か判定する。
 * 静的テンプレートで許可される URL（相対パス、#、ラスター画像の data:、blob:）に加え、現在のページと同一プロトコル・同一ホストの絶対 URL
 * （Studio プレビューのキャッシュバスター付きアセット URL やデスクトップ版の liminalia://game/... 等）を許可する。
 * カスタムスキーム（liminalia: / app:）では URL.origin が "null" になるため、protocol と host の一致で判定する。
 */
export function attrUrl(value: string, base: string): boolean {
  if (unsafeUrl(value)) return false;
  if (safeUrl(value)) return true;
  try {
    const url = new URL(urlForm(value), base);
    const page = new URL(base);
    return url.protocol === page.protocol && url.host === page.host && url.host !== "";
  } catch {
    // URL としてパースできない不正な文字列は拒否する
    return false;
  }
}

/**
 * DOM Clobbering 耐性を持たせた Element / Node プロトタイプメソッド群。
 * <form> 要素では子孫の <input name="attributes"> 等によって form.attributes / getAttribute / removeAttribute / remove 等が上書きされ、
 * サニタイズ漏れ（on* 属性の残存など）を引き起こすため、サニタイズと属性書き込みでは要素プロパティを直接参照せずこのラッパー経由で操作する。
 * DOM 非存在環境（Node.js 単体テスト）でもモジュールを読み込めるよう初回呼び出し時に遅延初期化する。
 */
interface ElementApi {
  names(el: Element): string[];
  get(el: Element, name: string): string | null;
  set(el: Element, name: string, value: string): void;
  unset(el: Element, name: string): void;
  remove(el: Element): void;
  localName(el: Element): string;
  setText(el: Element, text: string): void;
  /** el 配下で selector に一致する子孫要素配列を返す（el 自身は含まない）。 */
  find(el: Element, selector: string): Element[];
  listen(el: Element, type: string, fn: (e: Event) => void): void;
}
let elementApi: ElementApi | undefined;
function dom(): ElementApi {
  if (elementApi) return elementApi;
  const p = Element.prototype;
  const localName = Object.getOwnPropertyDescriptor(p, "localName")!.get!;
  const textContent = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!.set!;
  const { getAttributeNames, getAttribute, setAttribute, removeAttribute, remove, querySelectorAll } = p;
  const { addEventListener } = EventTarget.prototype;
  elementApi = {
    names: (el) => Reflect.apply(getAttributeNames, el, []) as string[],
    get: (el, name) => Reflect.apply(getAttribute, el, [name]) as string | null,
    set: (el, name, value) => Reflect.apply(setAttribute, el, [name, value]),
    unset: (el, name) => Reflect.apply(removeAttribute, el, [name]),
    remove: (el) => Reflect.apply(remove, el, []),
    localName: (el) => Reflect.apply(localName, el, []) as string,
    setText: (el, text) => Reflect.apply(textContent, el, [text]),
    find: (el, selector) => [...(Reflect.apply(querySelectorAll, el, [selector]) as NodeListOf<Element>)],
    listen: (el, type, fn) => Reflect.apply(addEventListener, el, [type, fn]),
  };
  return elementApi;
}

function sanitize(root: DocumentFragment | Element): void {
  const d = dom();
  for (const bad of root.querySelectorAll(BLOCKED)) d.remove(bad);
  for (const el of root.querySelectorAll("*")) {
    for (const attr of d.names(el)) {
      const value = d.get(el, attr) ?? "";
      const name = attr.toLowerCase();
      // 危険なイベント・フォーム遷移属性や外部リンクを除去する（リンク先はページ内の # アンカーのみ許可）
      if (UNSAFE_ATTR.test(name)) d.unset(el, attr);
      else if (LINK_ATTRS.has(name)) {
        if (!pageLink(value)) d.unset(el, attr);
      } else if (URL_ATTRS.has(name) && !(name === "srcset" ? value.split(",").every((s) => safeUrl(s.trim())) : safeUrl(value))) d.unset(el, attr);
      else if (name === "style") d.set(el, "style", safeCss(value));
    }
    // SVG の <animate> / <set> による href 属性の動的書き換えを除去する
    if (/^(animate|set)$/i.test(d.localName(el)) && /href/i.test(d.get(el, "attributeName") ?? "")) d.remove(el);
  }
  for (const style of root.querySelectorAll("style")) style.textContent = safeCss(style.textContent ?? "");
  for (const t of root.querySelectorAll("template")) sanitize(t.content);
  // インデント用の改行のみで構成される要素間の空白テキストノードを除去する（インラインボタン間の意図しない隙間を防ぎつつ、<pre> / <textarea> 内は維持）
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const blank: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/^\s*\n\s*$/.test(n.nodeValue ?? "") && !n.parentElement?.closest("pre, textarea")) blank.push(n as Text);
  for (const n of blank) n.remove();
}

/**
 * 生成したパートのルート要素から安全な属性ペア一覧を取得する（選択肢コンテナなど既存要素へルート属性を転写する用途）。
 * ルートが <form> の場合の DOM Clobbering を防ぐため el.attributes や el.classList を直接参照せず dom() 経由で読み取り、
 * 念のため危険属性の除外と style 属性のサニタイズを再度適用する。
 */
export function outerAttributes(el: Element): [name: string, value: string][] {
  const d = dom();
  const out: [string, string][] = [];
  for (const name of d.names(el)) {
    if (UNSAFE_ATTR.test(name)) continue;
    const value = d.get(el, name) ?? "";
    out.push([name, name.toLowerCase() === "style" ? safeCss(value) : value]);
  }
  return out;
}

// ---- テンプレートのパースとマージ ----

/** テンプレート HTML 文字列をパースし、各パートとスタイルを抽出・サニタイズして返す（<template data-part> と <style> 以外のトップレベル要素は無視）。 */
export function parseTemplate(html: string): ScreenTemplate {
  const holder = document.createElement("template");
  holder.innerHTML = html;
  const parts = new Map<string, HTMLTemplateElement>();
  const versions = new Map<string, number>();
  const styles: string[] = [];
  for (const node of holder.content.children) {
    if (node instanceof HTMLTemplateElement && node.dataset.part) {
      sanitize(node.content);
      parts.set(node.dataset.part, node);
      const v = Number(node.dataset.version);
      if (Number.isFinite(v)) versions.set(node.dataset.part, v);
    } else if (node.localName === "style") styles.push(safeCss(node.textContent ?? ""));
  }
  return { parts, versions, styles };
}

/** 標準テンプレートにプロジェクト側のテンプレートをパート単位でマージする（一部パートのみ上書きした場合、残りのパートは標準テンプレートを使用）。 */
export function mergeTemplates(base: ScreenTemplate, over: ScreenTemplate | undefined): ScreenTemplate {
  if (!over) return base;
  return { parts: new Map([...base.parts, ...over.parts]), versions: new Map([...base.versions, ...over.versions]), styles: [...base.styles, ...over.styles] };
}

/**
 * プロジェクト側のテンプレートパートのうち、複製元の標準テンプレートより data-version が古いものを検出する。
 * 制作者への警告自体は CLI の lim check（template-outdated ルール）で行うため、ランタイムバンドルからは呼び出されない。
 */
export function staleParts(standard: ScreenTemplate, author: ScreenTemplate): { part: string; from: number | undefined; now: number }[] {
  const out: { part: string; from: number | undefined; now: number }[] = [];
  for (const part of author.parts.keys()) {
    const now = standard.versions.get(part);
    const from = author.versions.get(part);
    if (now !== undefined && (from === undefined || from < now)) out.push({ part, from, now });
  }
  return out;
}

// ---- DOM レンダリングとバインディング ----

/** ドット区切りのキーパス（"confirm.yes" 等）で標準 UI 文言を取得する。文字列以外の値や未定義キーは undefined を返す。 */
export function textAt(key: string): string | undefined {
  let v: unknown = TEXT;
  for (const k of key.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" ? v : undefined;
}

/** 要素の状態属性（data-lm-<名前>）を設定または削除する。 */
export function setState(el: HTMLElement, name: string, value: boolean | string | undefined): void {
  const attr = `data-lm-${name}`;
  if (value === false || value === undefined) el.removeAttribute(attr);
  else el.setAttribute(attr, value === true ? "" : value);
}

/** el 自身および配下要素のうち selector に一致するものを返す（ただし既に展開済みの子リストアイテム内部は除外する）。 */
function own(el: HTMLElement, selector: string): HTMLElement[] {
  const inItem = (e: HTMLElement) => {
    const item = e.closest<HTMLElement>("[data-lm-item-of]");
    return item !== null && item !== el && el.contains(item);
  };
  return [el, ...el.querySelectorAll<HTMLElement>(selector)].filter((e) => e.matches(selector) && (e === el || !inItem(e)));
}

/** data-if の参照値が空（undefined / false / "" / 0）かどうかを判定する。 */
function empty(data: TemplateData, name: string): boolean {
  const v = data.show?.[name] ?? data.fields?.[name];
  return v === undefined || v === false || v === "" || v === 0;
}

/** リストデータ配列から各アイテムの DOM 要素を生成する。 */
function renderItems(t: ScreenTemplate, name: string, fallback: string | undefined, items: readonly TemplateItem[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const d of items) {
    const part = d.part ?? fallback;
    if (!part) continue;
    const v = renderPart(t, part, d);
    v.el.setAttribute("data-lm-item-of", name);
    out.push(v.el);
  }
  return out;
}

/** data-list の差し込み位置（コンテナ要素または <template data-list> 置換用のコメントノード）と現在展開中の行要素配列。 */
interface ListSlot {
  at: HTMLElement | Comment;
  item: string | undefined;
  rows: HTMLElement[];
}

/**
 * 指定パートの DOM を生成してデータとイベントをバインドする（パート直下が単一要素でない場合は `<div class="lm-template">` でラップする）。
 * 未定義の data-role はクリック可能な外観のまま無動作とし、開発サーバー実行時のみコンソールに警告を出す。
 */
export function renderPart(t: ScreenTemplate, part: string, data: TemplateData = {}): TemplateView {
  const tpl = t.parts.get(part);
  // バンドルサイズ削減のため詳細なエラー文は開発サーバー実行時（import.meta.hot）のみ出力する
  if (!tpl) throw new Error(import.meta.hot ? `画面の型に部品 ${part} がありません` : part);
  const fragment = tpl.content.cloneNode(true) as DocumentFragment;
  const elements = [...fragment.children];
  let el: HTMLElement;
  if (elements.length === 1 && elements[0] instanceof HTMLElement) el = elements[0];
  else {
    el = document.createElement("div");
    el.className = "lm-template";
    el.append(fragment);
  }
  // 条件不成立の data-if 要素は内部バインドを行う前に DOM から除去する
  for (const e of own(el, "[data-if]")) if (e !== el && empty(data, e.dataset.if!)) e.remove();
  // 子リストを先に展開する（展開された各アイテム内の属性はそのアイテム自身のデータでバインドされる）
  const slots = new Map<string, ListSlot>();
  for (const list of own(el, "[data-list]")) {
    const name = list.dataset.list!;
    const rows = renderItems(t, name, list.dataset.item, data.lists?.[name] ?? []);
    if (list instanceof HTMLTemplateElement) {
      // <template data-list> の場合はラッパー要素を作らずその位置へ直接展開する（.choices > button 等の直接の子セレクタを維持するため）
      const at = document.createComment(` ${name} `);
      list.replaceWith(at, ...rows);
      slots.set(name, { at, item: list.dataset.item, rows });
    } else {
      list.replaceChildren(...rows);
      slots.set(name, { at: list, item: list.dataset.item, rows });
    }
  }
  fill(el, data);
  stopSubmit(el);
  let fields = data.fields;
  return {
    el,
    autofocus: own(el, "[data-autofocus]")[0] ?? null,
    items: (name) => slots.get(name)?.rows ?? [],
    list(name, items) {
      const slot = slots.get(name);
      if (!slot) return;
      const active = document.activeElement;
      const at = slot.rows.findIndex((r) => r.contains(active));
      const rows = renderItems(t, name, slot.item, items);
      for (const r of slot.rows) r.remove();
      if (slot.at instanceof Comment) slot.at.after(...rows);
      else slot.at.append(...rows);
      slot.rows = rows;
      const next = at >= 0 ? rows[Math.min(at, rows.length - 1)] : undefined;
      if (next) (next.matches("[data-role], [tabindex]") ? next : (next.querySelector<HTMLElement>("[data-role], [tabindex]") ?? next)).focus({ preventScroll: true });
    },
    update(more) {
      fields = { ...fields, ...more };
      values(el, fields);
    },
  };
}

/**
 * パート内の <form> 要素によるページ遷移送信を抑止する（要素自体は残し、method="dialog" のみ許可する）。
 * submit ボタンや入力欄での Enter、requestSubmit() によってゲームページが意図せずリロードされるのを防ぎつつ、submit イベント自体は画面スクリプトで購読可能にする。
 * 子要素を別コンテナへ移動する画面（選択肢レイヤー等）でも有効になるよう各 form 要素へ個別に登録し、DOM Clobbering 回避のため dom() 経由で操作する。
 */
function stopSubmit(el: HTMLElement): void {
  const d = dom();
  const forms = d.localName(el) === "form" ? [el, ...d.find(el, "form")] : d.find(el, "form");
  for (const form of forms)
    d.listen(form, "submit", (e) => {
      // method="dialog"（送信ボタン側の formmethod を優先）はページ遷移せず <dialog> を閉じるだけなので preventDefault しない
      const submitter = (e as SubmitEvent).submitter;
      const method = (submitter ? d.get(submitter, "formmethod") : null) ?? d.get(form, "method");
      if (method?.trim().toLowerCase() !== "dialog") e.preventDefault();
    });
}

/** data-field のテキストおよび data-attr-* の属性値を要素へ反映する。 */
function values(el: HTMLElement, fields: TemplateData["fields"]): void {
  // <form> の DOM Clobbering を回避するため要素プロパティを直接参照せず dom() を使用する
  const d = dom();
  for (const e of own(el, "[data-field]")) {
    const v = fields?.[d.get(e, "data-field")!];
    d.setText(e, v === undefined ? "" : String(v));
  }
  for (const e of own(el, "*")) {
    for (const attr of d.names(e)) {
      if (!attr.startsWith("data-attr-")) continue;
      const name = attr.slice("data-attr-".length);
      const v = fields?.[d.get(e, attr) ?? ""];
      if (!name || UNSAFE_ATTR.test(name)) continue;
      const out = attrValue(name, v, document.baseURI);
      if (out === null) d.unset(e, name);
      else d.set(e, name, out);
    }
  }
}

/** data-attr-* で設定する属性値を検証・サニタイズして返す（設定不可の場合は null。base は URL 解決用の基準 URI）。 */
export function attrValue(name: string, v: string | number | undefined, base: string): string | null {
  if (v === undefined || v === "") return null;
  const value = String(v);
  const lower = name.toLowerCase();
  // リンク属性はページ内の # アンカーのみ許可し、その他の URL 属性は安全な相対・data・blob URL または同一ホストの絶対 URL のみ許可する
  if (LINK_ATTRS.has(lower)) return pageLink(value) ? value : null;
  if (lower === "srcset") return value.split(",").every((s) => attrUrl(s.trim().split(/\s+/)[0] ?? "", base)) ? value : null;
  if (URL_ATTRS.has(lower)) return attrUrl(value, base) ? value : null;
  // 動的な style 属性値も静的 style と同様に CSS サニタイズを通す
  if (lower === "style") return safeCss(value);
  return value;
}

function fill(el: HTMLElement, data: TemplateData): void {
  const mine = (selector: string) => own(el, selector);
  for (const e of mine("[data-text]")) {
    const s = textAt(e.dataset.text!);
    if (s !== undefined) e.textContent = s;
  }
  values(el, data.fields);
  for (const e of mine("[data-role]")) {
    const role = e.dataset.role!;
    const action = data.roles?.[role];
    // role ハンドラに null が指定された要素（現在利用不可のメニュー項目など）は要素ごと DOM から除去する
    if (action === null && e !== el) {
      e.remove();
      continue;
    }
    if (e instanceof HTMLButtonElement && !e.hasAttribute("type")) e.type = "button";
    if (!action && import.meta.hot) console.warn(`画面の型の data-role="${role}" は、この画面では働きません`);
    const off = data.disabled?.[role] === true;
    if (off && e instanceof HTMLButtonElement) e.disabled = true;
    const named = e.dataset.sound;
    // 未知の効果音名は playSound 側で無視される
    const sound: UiSoundKind | false = named === "none" ? false : ((named as UiSoundKind | undefined) || (ROLE_SOUND[role] ?? "select"));
    uiButton(e, { onPress: () => action?.(e), sound, disabled: off });
  }
  for (const [name, value] of Object.entries(data.state ?? {})) setState(el, name, value);
}

// ---- 画面単位のテンプレートレジストリ ----

/**
 * 画面別のテンプレート管理クラス。標準テンプレート（画面名 → HTML 文字列）の上にプロジェクトのカスタムテンプレート（ui.templates）をマージして保持する。
 * 各画面の `<style>` はその画面を初めて描画する際にドキュメントへ注入し、開発サーバーでテンプレートが更新された際は差し替える。
 */
export class ScreenTemplates {
  private readonly cache = new Map<string, ScreenTemplate>();
  private readonly styled = new Set<string>();
  private author: Readonly<Record<string, string>> = {};

  private standard: Readonly<Record<string, string>>;

  constructor(standard: Readonly<Record<string, string>>) {
    this.standard = standard;
  }

  /** 標準テンプレートを追加登録する（ビルド版では初期同梱の confirm 以外を初回オープン時に遅延登録する。system/standard-templates.ts）。 */
  addStandard(more: Readonly<Record<string, string>>): void {
    this.standard = { ...this.standard, ...more };
    for (const name of Object.keys(more)) this.cache.delete(name);
  }

  /** プロジェクト側のカスタムテンプレートマップ（画面名 → HTML 文字列）を更新する。 */
  setAuthor(templates: Readonly<Record<string, string>> | undefined): void {
    const next = templates ?? {};
    if (JSON.stringify(next) === JSON.stringify(this.author)) return;
    this.author = next;
    this.cache.clear();
    for (const s of document.querySelectorAll("style[data-lm-template]")) s.remove();
    this.styled.clear();
  }

  /**
   * 画面スクリプトの api.perform から呼び出されるシステムアクション実行ハンドラ（system/default.ts の初期化時に設定）。
   * 未設定時は api.perform が常に false を返す。
   */
  perform: ((action: string) => boolean) | undefined;

  /** 指定画面にプロジェクト側のカスタムテンプレート（一部パートのみの上書きを含む）が登録されているか判定する。 */
  hasAuthor(name: string): boolean {
    return typeof this.author[name] === "string";
  }

  /** 指定画面のマージ済みテンプレートを取得する（標準・カスタムともに未登録の場合は undefined）。 */
  get(name: string): ScreenTemplate | undefined {
    const hit = this.cache.get(name);
    if (hit) return hit;
    const std = this.standard[name];
    const mine = this.author[name];
    if (std === undefined && mine === undefined) return undefined;
    const t = mergeTemplates(std !== undefined ? parseTemplate(std) : { parts: new Map(), versions: new Map(), styles: [] }, mine !== undefined ? parseTemplate(mine) : undefined);
    this.cache.set(name, t);
    return t;
  }

  /** 指定画面の指定パートを描画し、未注入のテンプレート `<style>` があればドキュメントへ追加する。 */
  render(name: string, part: string, data: TemplateData = {}): TemplateView {
    const t = this.get(name);
    if (!t) throw new Error(import.meta.hot ? `画面 ${name} の型がありません` : name);
    if (!this.styled.has(name)) {
      this.styled.add(name);
      if (t.styles.length > 0) {
        const style = document.createElement("style");
        style.dataset.lmTemplate = name;
        style.textContent = t.styles.join("\n");
        document.head.append(style);
      }
    }
    return renderPart(t, part, data);
  }

  /**
   * 画面全体（"screen" パート）を生成し、カスタム画面スクリプト（system/screen-script.ts）が存在すれば要素と API を渡して実行する。
   * 画面クローズ時は返却された ScreenView.dispose() を呼んでスクリプトのクリーンアップを実行すること。
   * host はスクリプトへ渡すルート要素の上書き指定（生成要素の子ノードを既存の選択肢コンテナ等へ移し替える画面で使用）。
   */
  screen(name: string, data: TemplateData = {}, host?: HTMLElement): ScreenView {
    const view = this.render(name, "screen", data);
    const press = (role: string): boolean => {
      const action = data.roles?.[role];
      if (!action) return false;
      action();
      return true;
    };
    const api: ScreenScriptApi = {
      version: 1,
      screen: name,
      values: Object.freeze({ ...data.fields }),
      press,
      close: () => void (press("close") || press("cancel") || press("back")),
      result: (value) => (data.result ? data.result(value) : void press(value === true ? "ok" : "close")),
      render: (part, item = {}) => this.render(name, part, item).el,
      text: textAt,
      perform: (action) => this.perform?.(action) ?? false,
    };
    return { ...view, dispose: runScreenScript(name, host ?? view.el, api) };
  }

}
