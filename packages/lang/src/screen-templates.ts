import type { Diagnostic } from "./ast.ts";
import { typoDistance } from "./check.ts";
import { cleanCss } from "./css-urls.ts";

/**
 * プロジェクトに登録された画面 HTML テンプレート（liminalia.json の ui.templates）と画面スクリプト（.js）の検証（docs/design/screen-templates.md）。
 * lim check、Studio のチェック、VS Code 拡張、MCP サーバーから @liminalia/sdk の projectDiagnostics 経由で呼び出される。
 *
 * 各画面のスキーマ（パーツ構成、有効な data-role / data-field 値、必須 data-role、競合するプラグインフック）はここにはハードコードせず、
 * 標準テンプレートを保持する @liminalia/web（system/screens/）側で StandardScreen として定義し、呼び出し元から注入する（lang から web へは依存しない）。
 * 新しい画面をテンプレート化した際は StandardScreen 定義を追加するだけで検証対象になり、パーツ名とバージョンは標準テンプレート HTML から抽出する。
 *
 * Node.js やモバイル版 Service Worker でも動作するよう、ブラウザ DOM に依存せず独自パーサーで解析する。
 * トップレベルの `<template data-part>` をパーツとし、`<template>` 外は `<style>` のみ有効とするルールやサニタイズ対象は、Web プレイヤー（@liminalia/web の system/template.ts）と同一に揃えている。
 */

/** 標準システム画面 1 つ分のテンプレート検証ルール（@liminalia/web の system/screens/<画面>.ts で定義）。 */
export interface StandardScreen {
  /** 標準テンプレートの HTML 文字列（パーツ名とバージョンはここから抽出する）。 */
  template: string;
  /** 操作トリガー（data-role）として有効な値の一覧。 */
  roles: readonly string[];
  /** data-role の値として有効なプレフィックス一覧（"jump:" など。該当プレフィックスで始まる値は未知の role 警告を出さない）。 */
  rolePrefixes?: readonly string[];
  /** 画面バインディング項目（data-field）の有効な名前一覧（リスト項目内のフィールドも含む）。 */
  fields: readonly string[];
  /** 必須 data-role のグループ一覧（各グループにつき最低 1 つの role が存在すればよい。close / cancel / ok 等の閉じる操作も含む）。 */
  required: readonly (readonly string[])[];
  /** この画面を上書きする WebPlugin のフック名一覧（"screens.confirm", "system", "title" など）。 */
  replacedBy: readonly string[];
  /** 入力コントロールと紐付ける設定キー名一覧（data-setting、コンフィグ画面専用）。"custom." で始まるプロジェクト独自設定は常に許可される。 */
  settings?: readonly string[];
}

/** 画面テンプレート検証用のエンジン定義一式（@liminalia/web の screenTemplateRules が生成）。 */
export interface ScreenTemplateRules {
  /** 画面名（ui.templates のキー）から標準画面ルールへのマップ（テンプレート対応画面のみ）。 */
  screens: Readonly<Record<string, StandardScreen>>;
  /** data-text に指定可能な標準 UI 文言キー一覧（"confirm.yes" など）。 */
  textKeys: readonly string[];
}

/** プラグインの "./web" エントリから抽出した画面差し替え情報（@liminalia/project の pluginScreens が生成）。 */
export interface PluginScreens {
  /** 診断メッセージに表示するプラグイン名（liminalia.json の plugins の記述値）。 */
  plugin: string;
  /** プラグインが差し替える画面フック名一覧（"screens.confirm", "system", "title" など）。 */
  replaces: readonly string[];
  /** テーマ名ごとの差し替えフック名マップ（ui.system.preset で該当テーマが選択されている場合のみ有効）。 */
  themes?: Readonly<Record<string, readonly string[]>>;
}

export interface ScreenTemplateCheckInput {
  /** liminalia.json の ui.templates の設定値（形式エラーは checkUi の bad-ui で報告済みの前提で、有効なエントリのみ検証する）。 */
  templates: unknown;
  rules: ScreenTemplateRules;
  /** プロジェクトルートからの相対パスでファイルを読み込む関数（存在しない・読み込めない場合は null）。 */
  read: (file: string) => string | null;
  plugins?: readonly PluginScreens[];
  /** liminalia.json の ui.system.preset（選択中のテーマ名）。 */
  preset?: string;
}

// ---- HTML テンプレートの簡易パーサー（DOM 非依存） ----

/** 内容を持たない HTML 空要素（void elements）。 */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** 内部を HTML タグとしてパースしない生テキスト要素（raw text elements）。 */
const RAW = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "noembed", "noframes"]);

interface Attr {
  name: string;
  value: string;
}

interface Tag {
  name: string;
  attrs: Attr[];
  line: number;
  /** <style> および <script> の内部テキスト。 */
  text?: string;
  /** 内部テキストの開始行番号。 */
  textLine?: number;
}

/** テンプレートの 1 パーツ（最上位の <template> 要素）。 */
interface Part {
  /** data-part 属性値（未指定時は null）。 */
  name: string | null;
  version: number | undefined;
  line: number;
  /** パーツ内の全要素（ネストした <template> 内の要素も含む）。 */
  tags: Tag[];
}

interface ParsedTemplate {
  parts: Part[];
  /** 最上位 <template> の外側に置かれた <style> 要素一覧。 */
  styles: Tag[];
}

function lineAt(text: string, offset: number, from: { offset: number; line: number }): number {
  let line = from.line;
  for (let i = from.offset; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  from.offset = offset;
  from.line = line;
  return line;
}

const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseAttrs(source: string): Attr[] {
  const out: Attr[] = [];
  for (const m of source.matchAll(ATTR)) out.push({ name: m[1]!.toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? "" });
  return out;
}

/** テンプレート HTML を解析し、検証に必要な要素・属性・行番号を抽出する。 */
export function readScreenTemplate(html: string): ParsedTemplate {
  const parts: Part[] = [];
  const styles: Tag[] = [];
  const at = { offset: 0, line: 1 };
  let depth = 0;
  let current: Part | null = null;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const close = /^<\/([a-zA-Z][\w-]*)[^>]*>/.exec(html.slice(lt));
    if (close) {
      if (close[1]!.toLowerCase() === "template" && depth > 0) {
        depth--;
        if (depth === 0) current = null;
      }
      i = lt + close[0].length;
      continue;
    }
    const open = /^<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(html.slice(lt));
    if (!open) {
      i = lt + 1;
      continue;
    }
    const name = open[1]!.toLowerCase();
    const tag: Tag = { name, attrs: parseAttrs(open[2]!), line: lineAt(html, lt, at) };
    i = lt + open[0].length;
    if (RAW.has(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, i);
      const stop = end < 0 ? html.length : end;
      tag.text = html.slice(i, stop);
      tag.textLine = lineAt(html, i, at);
      const gt = end < 0 ? -1 : html.indexOf(">", end);
      i = gt < 0 ? html.length : gt + 1;
    }
    if (name === "template") {
      if (depth === 0) {
        const part = tag.attrs.find((a) => a.name === "data-part")?.value.trim();
        const v = tag.attrs.find((a) => a.name === "data-version")?.value;
        const version = v !== undefined && /^\s*\d+\s*$/.test(v) ? Number(v) : undefined;
        current = { name: part ? part : null, version, line: tag.line, tags: [] };
        parts.push(current);
      } else current?.tags.push(tag);
      depth++;
      continue;
    }
    if (current) current.tags.push(tag);
    else if (name === "style") styles.push(tag);
    if (VOID.has(name) || open[0].endsWith("/>")) continue;
  }
  return { parts, styles };
}

// ---- Web プレイヤーのサニタイズ対象（@liminalia/web の system/template.ts の sanitize と同一仕様） ----

const BLOCKED = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "link", "meta", "base", "portal", "noscript"]);
const URL_ATTRS = new Set(["href", "xlink:href", "src", "srcset", "action", "formaction", "poster", "background", "ping", "data", "lowsrc", "dynsrc"]);
const LINK_ATTRS = new Set(["href", "xlink:href"]);
/** 常に除去される属性（web の UNSAFE_ATTR と同一。ping は相対 URL であっても除去される）。 */
const DROPPED_ATTRS = new Set(["srcdoc", "target", "formtarget", "action", "formaction", "ping"]);

/** ブラウザの URL 解釈に合わせて前後空白・制御文字と途中のタブ・改行を除去する（web の urlForm と同一）。 */
function urlForm(value: string): string {
  return value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "").replace(/[\t\n\r]/g, "");
}

/** 許可される URL かを判定する（web の safeUrl と同一: 相対パス、`#`、SVG を除く `data:image/`、`blob:` のみ許可し、外部スキームや `//`、`\\` 始まりは拒否）。 */
function safeUrl(value: string): boolean {
  const url = urlForm(value);
  if (/^[^/?#]*:/.test(url)) return /^data:image\/(?!svg)/i.test(url) || /^blob:/i.test(url);
  return !/^[/\\]{2}/.test(url);
}

/** 属性値内の数値文字参照および URL 構成に関わる名前付き文字参照をデコードする（大文字・小文字の区別も含めブラウザの属性値解釈と揃える）。 */
const NAMED: Readonly<Record<string, string>> = { Tab: "\t", NewLine: "\n", colon: ":", sol: "/", bsol: "\\", num: "#", quest: "?", period: ".", amp: "&", AMP: "&", quot: '"', QUOT: '"', apos: "'", lt: "<", LT: "<", gt: ">", GT: ">", nbsp: "\u00a0" };
function decodeRefs(value: string): string {
  return value.replace(/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));?/g, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
    if (name !== undefined) return whole.endsWith(";") ? (NAMED[name] ?? whole) : whole;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
  });
}

/** CSS 内でサニタイズ除去される記述（@import、外部 URL の url() / image-set()、expression、-moz-binding）と CSS 内の相対行番号（0 始まり）を返す（css-urls.ts）。 */
function unsafeCss(css: string): { what: string; line: number }[] {
  return cleanCss(css, safeUrl).removed;
}

/** 要素からサニタイズ時に除去される対象の説明リストを返す（警告メッセージの先頭表示用）。 */
function unsafeOf(tag: Tag): string[] {
  if (BLOCKED.has(tag.name)) return [`<${tag.name}>`];
  const out: string[] = [];
  for (const { name, value } of tag.attrs) {
    if (name.startsWith("on") || DROPPED_ATTRS.has(name)) out.push(`${tag.name} の ${name} 属性`);
    else if (LINK_ATTRS.has(name)) {
      // リンク属性（href, xlink:href）は要素種別を問わずページ内アンカー（#...）のみ許可
      if (!urlForm(decodeRefs(value)).startsWith("#")) out.push(`${tag.name} の ${name} 属性（${value.trim()}）`);
    } else if (URL_ATTRS.has(name) && !(name === "srcset" ? decodeRefs(value).split(",").every((s) => safeUrl(s.trim())) : safeUrl(decodeRefs(value)))) out.push(`${tag.name} の ${name} 属性（${value.trim()}）`);
    else if (name === "style") for (const u of unsafeCss(decodeRefs(value))) out.push(`${tag.name} の style 属性の ${u.what}`);
  }
  if (/^(animate|set)$/i.test(tag.name) && /href/i.test(tag.attrs.find((a) => a.name === "attributename")?.value ?? "")) out.push(`<${tag.name}>`);
  return out;
}

// ---- テンプレート・画面スクリプトの検証 ----

/** 編集距離が最も近い候補名を返す（タイポの修正ヒント用）。 */
function nearest(word: string, names: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const n of names) {
    const d = typoDistance(word.toLowerCase(), n.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return best !== undefined && bestD <= Math.max(1, Math.floor(word.length / 3)) ? best : undefined;
}

const quoteList = (names: readonly string[]) => names.map((n) => `"${n}"`).join("、");

// ---- 画面スクリプトの検証（docs/design/screen-templates.md「画面の JS」） ----

/**
 * 画面スクリプトが第 2 引数で受け取る api オブジェクトのプロパティ名一覧（@liminalia/web の ScreenScriptApi と同一であることを web 側のテストで検証）。
 * API を追加した際は、ここ・ScreenScriptApi・ドキュメントを同時に更新する。
 */
export const SCREEN_SCRIPT_API = ["version", "screen", "values", "press", "close", "result", "render", "text", "perform"] as const;

/** ui.templates に登録された対象画面の HTML ファイルパスを返す（プロジェクト内の相対 .html パスのみ有効、それ以外は null）。 */
function registeredTemplate(templates: unknown, screen: string): string | null {
  const file = templates && typeof templates === "object" && !Array.isArray(templates) ? (templates as Record<string, unknown>)[screen] : undefined;
  return typeof file === "string" && /\.html$/i.test(file) && !/^([\\/]|[a-z]:)/i.test(file) && !file.split(/[\\/]/).includes("..") ? file.replace(/\\/g, "/") : null;
}

/** 対象画面のテンプレート HTML パスを返す（ui.templates に登録がなければデフォルトの `ui/screens/<画面>/<画面>.html`）。 */
export function screenTemplateFile(templates: unknown, screen: string): string {
  return registeredTemplate(templates, screen) ?? `ui/screens/${screen}/${screen}.html`;
}

/** 対象画面のスクリプトファイルパスを返す（テンプレート HTML と同じパスの拡張子 `.js`）。 */
export function screenScriptFile(templates: unknown, screen: string): string {
  return screenTemplateFile(templates, screen).replace(/\.html$/i, ".js");
}

/** 行番号を維持したまま JS コメントを空白に置換する（文字列リテラル内の // 等は区別しない簡易検査用）。 */
function blankComments(js: string): string {
  return js.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
}

function checkScriptFile(screen: string, file: string, js: string, std: StandardScreen): Diagnostic[] {
  const out: Diagnostic[] = [];
  const code = blankComments(js);
  const lineOf = (index: number) => (code.slice(0, index).match(/\n/g) ?? []).length + 1;
  if (!/\bexport\s+default\b|\bas\s+default\b/.test(code)) {
    out.push({ severity: "warning", code: "template-script-export", message: `画面 ${screen} の JavaScript に export default がありません（読み込んでも動きません）`, file, line: 1, hint: "export default function (screen, api) { … } と書きます" });
  }
  const known: readonly string[] = SCREEN_SCRIPT_API;
  for (const m of code.matchAll(/\bapi\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    const name = m[1]!;
    if (known.includes(name)) continue;
    const near = nearest(name, known);
    out.push({ severity: "warning", code: "template-script-unknown", message: `api.${name} は画面の api にありません`, file, line: lineOf(m.index), hint: near ? `${near} のことですか？` : `利用可能な api: ${known.join("、")}` });
  }
  for (const m of code.matchAll(/\bapi\s*\.\s*press\s*\(\s*(["'`])([^"'`]*)\1/g)) {
    const role = m[2]!;
    if (std.roles.includes(role)) continue;
    const near = nearest(role, std.roles);
    out.push({ severity: "warning", code: "template-script-unknown", message: `api.press("${role}") は画面 ${screen} では働きません`, file, line: lineOf(m.index), hint: near ? `${near} のことですか？` : `使える値: ${std.roles.join("、")}` });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** プロジェクトの画面テンプレート（liminalia.json の ui.templates）と画面スクリプト（.js）を検証する。 */
export function checkScreenTemplates(input: ScreenTemplateCheckInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  // 画面スクリプトの検証（ui.templates への登録がなくても既定パスに .js があれば検証する）
  for (const [screen, std] of Object.entries(input.rules.screens)) {
    const file = screenScriptFile(input.templates, screen);
    const js = input.read(file);
    if (js !== null) out.push(...checkScriptFile(screen, file, js, std));
  }
  const { templates, rules } = input;
  if (!templates || typeof templates !== "object" || Array.isArray(templates)) return out;
  const config = (code: string, severity: Diagnostic["severity"], message: string, hint?: string) => out.push({ severity, code, message, file: "liminalia.json", line: 1, ...(hint ? { hint } : {}) });
  const textKeys = new Set(rules.textKeys);
  for (const [screen, file] of Object.entries(templates as Record<string, unknown>)) {
    // パス形式の不正（.html 以外やプロジェクト外参照）は checkUi の bad-ui で報告済みのためスキップ
    if (typeof file !== "string" || !/\.html$/i.test(file) || /^([\\/]|[a-z]:)/i.test(file) || file.split(/[\\/]/).includes("..")) continue;
    const std = rules.screens[screen];
    if (!std) {
      const near = nearest(screen, Object.keys(rules.screens));
      config("template-unknown-screen", "warning", `ui.templates.${screen} は、テンプレートで作れる画面ではありません（使われません）`, near ? `${near} のことですか？` : `テンプレートで作れる画面: ${Object.keys(rules.screens).join("、")}`);
      continue;
    }
    // プラグイン側の画面差し替え（screens.* 等）がテンプレートより優先される（複数プラグインがある場合は後勝ち）
    let by: string | undefined;
    for (const p of input.plugins ?? []) {
      const theme = input.preset !== undefined ? p.themes?.[input.preset] : undefined;
      const hit = std.replacedBy.find((k) => p.replaces.includes(k));
      const themed = std.replacedBy.find((k) => theme?.includes(k));
      if (themed) by = `プラグイン ${p.plugin} のテーマ ${input.preset} の ${themed}`;
      else if (hit) by = `プラグイン ${p.plugin} の ${hit}`;
    }
    if (by) config("template-overridden", "warning", `ui.templates.${screen} は使われません。${by} が先です`, "テンプレートを使うなら、プラグインからその画面を外します");
    const path = file.replace(/\\/g, "/");
    const html = input.read(path);
    if (html === null) {
      config("template-missing", "error", `ui.templates.${screen} のファイル ${path} がありません`);
      continue;
    }
    out.push(...checkTemplateFile(screen, path, html, std, textKeys));
  }
  return out;
}

function checkTemplateFile(screen: string, file: string, html: string, std: StandardScreen, textKeys: ReadonlySet<string>): Diagnostic[] {
  const out: Diagnostic[] = [];
  const at = (line: number, code: string, severity: Diagnostic["severity"], message: string, hint?: string) => out.push({ severity, code, message, file, line, ...(hint ? { hint } : {}) });
  const standard = readScreenTemplate(std.template);
  const stdParts = new Map(standard.parts.filter((p) => p.name !== null).map((p) => [p.name!, p]));
  const mine = readScreenTemplate(html);
  const roles = new Set(std.roles);
  const fields = new Set(std.fields);
  // パーツ単位で標準テンプレートにプロジェクト側パーツを上書きマージする（Web プレイヤーの mergeTemplates と同一）
  const merged = new Map(stdParts);
  for (const p of mine.parts) if (p.name !== null && stdParts.has(p.name)) merged.set(p.name, p);
  // <style> 内のサニタイズ対象（パーツ内の <style> も含む）を該当行番号で報告する
  const styleIssues = (tag: Tag) => {
    if (tag.name === "style" && tag.text !== undefined) for (const u of unsafeCss(tag.text)) at((tag.textLine ?? tag.line) + u.line, "template-unsafe", "warning", `<style> の ${u.what} は外されます（動きません）`, UNSAFE_HINT);
  };
  for (const style of mine.styles) styleIssues(style);
  // パーツも <style> も含まれないファイルは実質的に無視され標準画面のまま動作するため、記述漏れや別ファイルの誤指定として警告する
  if (mine.parts.length === 0 && mine.styles.length === 0) {
    at(1, "template-unknown-part", "warning", `パーツ（<template data-part>）も <style> も無いため、このファイルは使われません（画面 ${screen} は標準のまま動きます）`, `パーツの名前: ${[...stdParts.keys()].join("、")}`);
  }
  for (const part of mine.parts) {
    if (part.name === null) {
      at(part.line, "template-unknown-part", "warning", "data-part の無い <template> は使われません", `パーツの名前: ${[...stdParts.keys()].join("、")}`);
      continue;
    }
    const known = stdParts.get(part.name);
    if (!known) {
      const near = nearest(part.name, stdParts.keys());
      at(part.line, "template-unknown-part", "warning", `パーツ ${part.name} は画面 ${screen} にありません（使われません）`, near ? `${near} のことですか？` : `パーツの名前: ${[...stdParts.keys()].join("、")}`);
      continue;
    }
    // コピー元のテンプレートバージョンが現在の標準テンプレートより古い場合
    if (known.version !== undefined && (part.version === undefined || part.version < known.version)) {
      at(
        part.line,
        "template-outdated",
        "warning",
        part.version === undefined ? `パーツ ${part.name} に data-version がありません（標準の現在のバージョンは ${known.version} です）` : `パーツ ${part.name} は標準のバージョン ${part.version} からコピーしたもので、標準の現在のバージョンは ${known.version} です`,
        `lim screens diff ${screen} で標準テンプレートの変更点を確認して反映し、data-version を現在のバージョンにします`,
      );
    }
    for (const tag of part.tags) {
      for (const u of unsafeOf(tag)) at(tag.line, "template-unsafe", "warning", `${u} は外されます（動きません）`, UNSAFE_HINT);
      styleIssues(tag);
      const attr = (name: string) => tag.attrs.find((a) => a.name === name)?.value;
      const role = attr("data-role");
      if (role !== undefined && !roles.has(role) && !(std.rolePrefixes ?? []).some((p) => role.startsWith(p))) unknown(tag.line, "data-role", role, std.roles);
      const field = attr("data-field");
      if (field !== undefined && !fields.has(field)) unknown(tag.line, "data-field", field, std.fields);
      const text = attr("data-text");
      if (text !== undefined && !textKeys.has(text)) unknown(tag.line, "data-text", text, [...textKeys]);
      const setting = attr("data-setting");
      if (setting !== undefined && !setting.startsWith("custom.") && !std.settings?.includes(setting)) unknown(tag.line, "data-setting", setting, [...(std.settings ?? []), "custom.*"]);
      const list = attr("data-list");
      if (list !== undefined) {
        const item = attr("data-item");
        if (item === undefined || item.trim() === "") at(tag.line, "template-list-item", "error", `data-list="${list}" に data-item がありません（一覧の一行を作れません）`, "一行にするパーツの名前を data-item に書きます");
        else if (!merged.has(item)) at(tag.line, "template-list-item", "error", `data-item のパーツ ${item} がありません（一覧の一行を作れません）`, `パーツの名前: ${[...merged.keys()].join("、")}`);
      }
    }
  }
  // 必須 data-role の存在チェック（標準パーツとプロジェクト側パーツをマージした最終構成全体で判定）
  const has = new Set([...merged.values()].flatMap((p) => p.tags.flatMap((t) => t.attrs.filter((a) => a.name === "data-role").map((a) => a.value))));
  const screenPart = mine.parts.find((p) => p.name !== null && stdParts.has(p.name));
  if (screenPart) {
    const line = (mine.parts.find((p) => p.name === "screen") ?? screenPart).line;
    for (const group of std.required) {
      if (group.some((r) => has.has(r))) continue;
      if (group.length === 1) at(line, "template-missing-role", "error", `画面 ${screen} のテンプレートに data-role="${group[0]}" の要素がありません`, `押す要素に data-role="${group[0]}" を付けます`);
      else at(line, "template-missing-role", "error", `画面 ${screen} のテンプレートに閉じる手段（data-role の ${quoteList(group)} のどれか）がありません`, "閉じるボタンに data-role=\"close\" を付けます");
    }
  }
  return out.sort((a, b) => a.line - b.line);

  function unknown(line: number, attr: string, value: string, names: readonly string[]): void {
    const near = nearest(value, names);
    at(line, "template-unknown-value", "warning", `${attr}="${value}" は画面 ${screen} では働きません`, near ? `${near} のことですか？` : attr === "data-text" ? "標準の文言キー（confirm.yes など）を書きます" : `使える値: ${names.join("、")}`);
  }
}

const UNSAFE_HINT = "テンプレートの中では JavaScript と外部の読み込みを使えません。動きは画面の JavaScript（テンプレートと同じ名前の .js）かプラグインの screens.* で、画像は素材のパスで書きます";
