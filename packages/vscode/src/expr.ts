import { ENGINE_VARIABLES, FUNCTION_ARITY, FUNCTION_DOCS, FUNCTION_DOCS_EN, FUNCTION_USAGE, FUNCTION_USAGE_EN, variableUses, type ItemsConfig } from "@liminalia/lang";
import { indentOf, optionSite, type Block } from "@liminalia/lang/line-syntax";
import type { CompletionItem, Hover, Range } from "vscode-languageserver";
import type { Lang } from "./actions.ts";
import type { LimProject } from "./model.ts";

/**
 * 条件式・代入式・埋め込み式（@if / @elif / @while / @set / @let / @return の式、パラメータの (…)、本文の {= …}）内のコード補完とホバー説明。
 * 変数（シナリオ内で使用中の変数、liminalia.json の variables 初期値、エンジン提供の組み込み変数）、組み込み関数、
 * item("…") のアイテム名（liminalia.json の items）、および visits("…") / read("…") のジャンプ先を提示する。
 */

const CompletionKind = { Function: 3, Variable: 6, Module: 9, Keyword: 14, Reference: 18, Value: 12 } as const;
const InsertTextFormat = { PlainText: 1, Snippet: 2 } as const;

const range = (line: number, start: number, end: number): Range => ({ start: { line, character: start }, end: { line, character: end } });

/** 変数のルート名前空間（save はセーブデータの状態参照用で読み取り専用）。 */
const ROOTS: readonly { name: string; doc: string; docEn: string }[] = [
  { name: "game", doc: "ゲームの変数（セーブに入る）", docEn: "Game variables (saved with the game)" },
  { name: "system", doc: "全セーブ共通の変数", docEn: "Variables shared by all saves" },
  { name: "temp", doc: "一時的な変数（セーブに入らない）", docEn: "Temporary variables (not saved)" },
  { name: "save", doc: "セーブの様子（読むだけ。save.version など）", docEn: "Save information (read only, such as save.version)" },
];

const WORDS = {
  ja: {
    variable: "変数",
    engine: "エンジンが値を入れる変数",
    initial: (v: string) => `初期値 \`${v}\`（liminalia.json の variables）`,
    noInitial: "初期値なし（liminalia.json の variables に無い）",
    uses: (w: number, r: number) => `書く所 ${w}、読む所 ${r}`,
    function: "式の関数",
    item: "持ち物",
    itemMissing: (k: string) => `持ち物 ${k} は liminalia.json の items にありません`,
    label: (f: string, l: number) => `${f} ${l} 行目`,
  },
  en: {
    variable: "Variable",
    engine: "A variable the engine sets",
    initial: (v: string) => `Initial value \`${v}\` (variables in liminalia.json)`,
    noInitial: "No initial value (not in variables in liminalia.json)",
    uses: (w: number, r: number) => `Written in ${w} ${w === 1 ? "place" : "places"}, read in ${r} ${r === 1 ? "place" : "places"}`,
    function: "Expression function",
    item: "Item",
    itemMissing: (k: string) => `The item ${k} isn't in items in liminalia.json`,
    label: (f: string, l: number) => `${f} line ${l}`,
  },
};

/** 式内でのカーソル位置の文脈。string は文字列リテラル "…" の内部（callee はその文字列を第1引数にとる関数名）、word は識別子入力中を表す。 */
export type ExprSite =
  | { kind: "string"; callee: string | null; start: number; end: number; value: string; prefix: string }
  | { kind: "word"; start: number; end: number; text: string; call: boolean };

/** 行内のインデックス from から offset までを式とみなしてカーソル位置の文脈を判定する。 */
function siteIn(line: string, from: number, offset: number): ExprSite {
  let quote = -1;
  for (let i = from; i < offset; i++) {
    const c = line[i];
    if (quote >= 0) {
      if (c === "\\") i++;
      else if (c === '"') quote = -1;
    } else if (c === '"') quote = i;
  }
  if (quote >= 0) {
    let end = offset;
    while (end < line.length && line[end] !== '"') end += line[end] === "\\" ? 2 : 1;
    const callee = /([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*$/.exec(line.slice(from, quote))?.[1] ?? null;
    return { kind: "string", callee, start: quote + 1, end: Math.min(end, line.length), value: line.slice(quote + 1, Math.min(end, line.length)), prefix: line.slice(quote + 1, offset) };
  }
  const before = /[\p{L}\p{N}_.]*$/u.exec(line.slice(from, offset))![0];
  const after = /^[\p{L}\p{N}_]*/u.exec(line.slice(offset))![0];
  const end = offset + after.length;
  return { kind: "word", start: offset - before.length, end, text: line.slice(offset - before.length, end), call: /^\s*\(/.test(line.slice(end)) };
}

/** カーソルが括弧式 (…) の内部にあるかを判定する。from から offset までの文字列リテラル外の括弧ネストが1以上なら、最内括弧の開始直後の位置を返す。 */
function openParen(line: string, from: number, offset: number): number | null {
  const stack: number[] = [];
  let quoted = false;
  for (let i = from; i < offset; i++) {
    const c = line[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "(") stack.push(i + 1);
    else if (c === ")") stack.pop();
  }
  return stack.length > 0 ? stack[0]! : null;
}

/** カーソルが本文の式展開 {= …} の内部にあるかを判定し、内部であれば式の開始位置を返す。 */
function openValue(line: string, offset: number): number | null {
  let start: number | null = null;
  for (let i = 0; i < offset; i++) {
    const c = line[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (start === null && c === "{" && line[i + 1] === "=") {
      start = i + 2;
      i++;
    } else if (start !== null && c === "}") start = null;
  }
  return start;
}

/** カーソルが式の内部にあればその文脈情報を返す（式外の場合は null）。 */
export function exprSiteAt(line: string, offset: number, block: Block): ExprSite | null {
  if (block === "script") return null;
  const indent = indentOf(line);
  const head = line.slice(indent);
  if (head.startsWith("//") || (block === "root" && head.startsWith("#"))) return null;
  if (block === "root" && head.startsWith("@")) {
    const kw = /^@(if|elif|while|set|let|return)(?=\s)/.exec(head);
    const from = kw ? indent + kw[0].length + 1 : null;
    if (from !== null && offset >= from) return siteIn(line, from, offset);
    const paren = openParen(line, indent, offset);
    return paren !== null ? siteIn(line, paren, offset) : null;
  }
  if (block === "choice") {
    const option = optionSite(line);
    if (option && offset > option.arrow) {
      const paren = openParen(line, option.arrow, offset);
      return paren !== null ? siteIn(line, paren, offset) : null;
    }
  }
  // 本文の式展開 {= …} およびインラインコマンド内の括弧式 {@… (…)}
  const value = openValue(line, offset);
  if (value !== null) return siteIn(line, value, offset);
  const at = line.lastIndexOf("{@", offset);
  const close = at >= 0 ? line.indexOf("}", at) : -1;
  if (at >= 0 && (close < 0 || close >= offset)) {
    const paren = openParen(line, at, offset);
    if (paren !== null) return siteIn(line, paren, offset);
  }
  return null;
}

/** プロジェクト内で使用されている変数一覧（シナリオ内での参照・代入と liminalia.json の variables 初期値）を集計する。 */
export function knownVariables(project: LimProject): Map<string, { initial?: unknown; writes: number; reads: number }> {
  const out = new Map<string, { initial?: unknown; writes: number; reads: number }>();
  const get = (path: string) => {
    let v = out.get(path);
    if (!v) out.set(path, (v = { writes: 0, reads: 0 }));
    return v;
  };
  const initial = project.input.config?.variables;
  if (initial && typeof initial === "object") for (const [path, value] of Object.entries(initial as Record<string, unknown>)) get(path).initial = value;
  for (const script of project.scripts().values()) {
    for (const u of variableUses(script, project.registry)) {
      const v = get(u.path);
      if (u.write) v.writes++;
      else v.reads++;
    }
  }
  return out;
}

function items(project: LimProject): ItemsConfig {
  const raw = project.input.config?.items;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as ItemsConfig) : {};
}

const usageOf = (name: string, lang: Lang) => (lang === "en" ? FUNCTION_USAGE_EN[name] : FUNCTION_USAGE[name]) ?? [`${name}()`];
const docOf = (name: string, lang: Lang) => (lang === "en" ? FUNCTION_DOCS_EN[name] : FUNCTION_DOCS[name]) ?? "";

/** 式内の補完候補を返す。targets は visits("…") や read("…") の引数に出すジャンプ先候補の生成関数（features.ts の targetCompletions）。 */
export function exprCompletions(project: LimProject, lineNo: number, site: ExprSite, lang: Lang, targets: (prefix: string, r: Range) => CompletionItem[]): CompletionItem[] {
  const w = WORDS[lang];
  if (site.kind === "string") {
    const r = range(lineNo, site.start, site.end);
    if (site.callee === "item") {
      return Object.entries(items(project)).map(([key, def]) => ({
        label: key,
        kind: CompletionKind.Value,
        detail: `${w.item}: ${def.name}`,
        ...(def.description ? { documentation: def.description } : {}),
        textEdit: { range: r, newText: key },
      }));
    }
    if (site.callee === "visits" || site.callee === "read") return targets(site.prefix, r);
    return [];
  }
  const r = range(lineNo, site.start, site.end);
  const text = site.text;
  const variables = knownVariables(project);
  for (const name of ENGINE_VARIABLES) if (!variables.has(name)) variables.set(name, { writes: 0, reads: 0 });
  const variableItems = (): CompletionItem[] =>
    [...variables].map(([path, v]) => ({
      label: path,
      kind: CompletionKind.Variable,
      detail: ENGINE_VARIABLES.has(path) ? w.engine : v.initial !== undefined ? w.initial(JSON.stringify(v.initial)) : w.variable,
      sortText: `0${path}`,
      textEdit: { range: r, newText: path },
    }));
  if (text.includes(".")) return variableItems();
  const out: CompletionItem[] = [];
  for (const root of ROOTS) out.push({ label: root.name, kind: CompletionKind.Module, detail: lang === "en" ? root.docEn : root.doc, sortText: `1${root.name}`, textEdit: { range: r, newText: `${root.name}.` }, command: { title: "", command: "editor.action.triggerSuggest" } });
  for (const [name, [min]] of Object.entries(FUNCTION_ARITY)) {
    const usage = usageOf(name, lang);
    out.push({
      label: name,
      kind: CompletionKind.Function,
      detail: usage.join(" / "),
      documentation: docOf(name, lang),
      sortText: `2${name}`,
      insertTextFormat: InsertTextFormat.Snippet,
      // 直後に呼び出しの開き括弧がすでにある場合は関数名のみ挿入する
      textEdit: { range: r, newText: site.call ? name : min === 0 ? `${name}()` : name === "item" || name === "visits" || name === "read" || name === "chosen" ? `${name}("$1")` : `${name}($1)` },
      ...(name === "item" || name === "visits" || name === "read" ? { command: { title: "", command: "editor.action.triggerSuggest" } } : {}),
    });
  }
  for (const k of ["true", "false", "null"]) out.push({ label: k, kind: CompletionKind.Keyword, sortText: `3${k}`, textEdit: { range: r, newText: k } });
  return [...variableItems(), ...out];
}

/** 式内のホバー説明を返す（組み込み関数、変数、item("…") のアイテム、visits("…") / read("…") のジャンプ先）。 */
export function exprHover(project: LimProject, lineNo: number, site: ExprSite, lang: Lang, resolveTarget: (text: string) => { file: string; line: number } | null): Hover | null {
  const w = WORDS[lang];
  if (site.kind === "string") {
    const r = range(lineNo, site.start, site.end);
    if (site.callee === "item") {
      const def = items(project)[site.value];
      return { range: r, contents: { kind: "markdown", value: def ? `**${w.item}: ${def.name}**${def.description ? `\n\n${def.description}` : ""}` : w.itemMissing(site.value) } };
    }
    if (site.callee === "visits" || site.callee === "read") {
      const place = resolveTarget(site.value);
      return place ? { range: r, contents: { kind: "markdown", value: `\`${site.value}\` — ${w.label(place.file, place.line)}` } } : null;
    }
    return null;
  }
  const word = site.text;
  if (word === "") return null;
  const r = range(lineNo, site.start, site.end);
  if (site.call && Object.hasOwn(FUNCTION_ARITY, word)) {
    return { range: r, contents: { kind: "markdown", value: `**${word}** — ${w.function}\n\n\`\`\`lim\n${usageOf(word, lang).join("\n")}\n\`\`\`\n\n${docOf(word, lang)}` } };
  }
  const m = /^(game|system|temp)\.[\p{ID_Start}_][\p{ID_Continue}_]*/u.exec(word);
  if (!m) return null;
  const path = m[0];
  const v = knownVariables(project).get(path);
  const lines = [`**${path}** — ${ENGINE_VARIABLES.has(path) ? w.engine : w.variable}`];
  if (!ENGINE_VARIABLES.has(path)) lines.push("", v?.initial !== undefined ? w.initial(JSON.stringify(v.initial)) : w.noInitial);
  if (v) lines.push("", w.uses(v.writes, v.reads));
  return { range: range(lineNo, site.start, site.start + path.length), contents: { kind: "markdown", value: lines.join("\n") } };
}
