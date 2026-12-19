import { normalizeBooleanArgs } from "@liminalia/lang";
import {
  assetReferences,
  chapterOf,
  extraAssetReferences,
  inlineAssetSites,
  isVariablePath,
  itemAssetReferences,
  renameVariableInLine,
  replaceArgumentValue,
  TARGET_FUNCTIONS,
  uiAssetReferences,
  variableUses,
  type Cast,
  type ChapterInfo,
  type CommandSpec,
  type Inline,
  type Registry,
  type Script,
  type Statement,
  type TranslationEntry,
  type TranslationFile,
  type UiConfig,
  type VoiceLock,
  type VoiceLockEntry,
} from "@liminalia/lang";
import { commandSiteAt, indentOf, inlineCommands, namedArgs, type CommandSite } from "@liminalia/lang/line-syntax";
import type { StudioState } from "./protocol.ts";
import type { TranslationMoves } from "./label-follow.ts";

/**
 * 識別子のリネーム（変数、キャラクター、話者、アセット、シナリオファイル、マクロ）に伴う `.lim` シナリオおよび設定ファイルのテキスト書き換えロジック（UI・ファイル I/O 非依存）。
 * Studio 開発サーバー（server/manage.ts、`lim rename` CLI も経由）と VS Code 拡張（packages/vscode の rename.ts）から利用され、ファイル書き込みと失敗時のロールバックは呼び出し側が担う。
 * なお、シーン（ラベル）名変更は `label-rename.ts` と `label-follow.ts` で扱う。
 *
 * シナリオ書き換えはいずれも行数を変えず、変更された行番号を `changed` に返す。翻訳キーと `voice-lock.json` のキーは原文テキストから生成されるため、
 * 本文が変化した行については呼び出し側で `label-follow.ts` の `translationMoves` / `voiceLockMoves` および `moveTranslationEntries` を使ってキーを付け替える。
 */

/** コマンド名からコマンド仕様を引くリゾルバ（組込コマンド、プラグインコマンド、`@define` マクロを含む）。 */
export type SpecOf = (name: string) => CommandSpec | undefined;

/** 単一シナリオの書き換え結果。`changed` は変更された行番号（1 始まり）、`left` は自動書き換えできなかった参照の行番号。 */
export interface ScriptRewrite {
  text: string;
  changed: number[];
  left: number[];
}

/** マクロ（`@define`）名として使用可能な識別子パターン（パーサと同一）。 */
export const MACRO_NAME = /^[a-z][a-z0-9-]*$/;

/** 構文予約語の一覧（マクロ名としては使用不可、`@liminalia/lang` の check.ts と同一）。 */
export const FLOW_KEYWORDS: ReadonlySet<string> = new Set(["if", "elif", "else", "end", "while", "with", "content", "choice", "define", "script", "set", "let", "jump", "call", "return", "use"]);

/** マクロ名として使用できない名前であればエラーメッセージを返す（使用可能なら null）。`commands` には組込およびプラグインのコマンド集合を渡す。 */
export function macroNameProblem(name: string, commands: { has(name: string): boolean }): string | null {
  if (!MACRO_NAME.test(name)) return `マクロの名前に使えるのは英小文字、数字、- だけです（英小文字で始めます）: ${name}`;
  if (FLOW_KEYWORDS.has(name)) return `@${name} は予約語なので、マクロの名前にできません`;
  if (commands.has(name)) return `@${name} は組み込みかプラグインのコマンドと同じ名前です`;
  return null;
}

/** キャラクター ID および話者名として使用できない名前であればエラーメッセージを返す（使用可能なら null）。 */
export function castNameProblem(name: string): string | null {
  return name.trim() !== name || name === "" || /[\s"=()#@]/.test(name) ? `名前として使えません: ${name}` : null;
}

function visit(body: readonly Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) visit(b.body, fn);
    if (s.kind === "define") visit(s.body, fn);
  }
}

/** 変更された行のみを検出し、書き換え後テキストと変更行リストをまとめた `ScriptRewrite` を生成する。 */
function finish(text: string, lines: string[], left: number[] = []): ScriptRewrite {
  const old = text.split("\n");
  const changed: number[] = [];
  lines.forEach((l, i) => {
    if (l !== old[i]) changed.push(i + 1);
  });
  return { text: changed.length > 0 ? lines.join("\n") : text, changed, left };
}

// ---- シナリオ内の識別子出現位置（VS Code の参照検索でも共用） ----

/** シナリオ内の識別子出現位置（`line` は 1 始まり、`start` / `end` は行内の 0 始まり文字オフセットで `end` は非包含）。 */
export interface NameSite {
  line: number;
  start: number;
  end: number;
}

/** 本文インライン要素（台詞・地の文・選択肢）の中に指定名のインラインコマンド `{@…}` が含まれるか判定する。 */
function hasInlineCommand(content: readonly Inline[], name: string | null): boolean {
  return content.some((n) => (n.kind === "command" && (name === null || n.name === name)) || ("children" in n && hasInlineCommand(n.children, name)));
}

/** コマンド（行コマンドまたは本文内の `{@…}`）が存在する行番号（1 始まり）の集合を返す。`name` 指定時は該当コマンド名のみに絞る。 */
function commandLines(script: Script, name: string | null): Set<number> {
  const out = new Set<number>();
  visit(script.body, (s) => {
    if (s.kind === "command" && (name === null || s.name === name)) out.add(s.line);
    else if ((s.kind === "say" || s.kind === "prose") && hasInlineCommand(s.content, name)) out.add(s.line);
    else if (s.kind === "choice") for (const o of s.options) if (hasInlineCommand(o.content, name)) out.add(o.line);
  });
  return out;
}

/** 1 行内のコマンド（行頭 `@` コマンドまたは本文内 `{@…}`）の出現位置リストを返す（`@script` / `@html` 本体の行には使用しない）。 */
function sitesOfLine(line: string): CommandSite[] {
  const indent = indentOf(line);
  if (line[indent] === "@") {
    const site = commandSiteAt(line, indent, "root");
    return site ? [site] : [];
  }
  return inlineCommands(line);
}

/** パラメータ値の文字範囲（`"…"` で囲まれている場合は引用符を除いた内側）と文字列値を返す。 */
function valueRange(line: string, token: { start: number; end: number; valueStart: number }): { start: number; end: number; value: string } {
  const raw = line.slice(token.valueStart, token.end);
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return { start: token.valueStart + 1, end: token.end - 1, value: raw.slice(1, -1) };
  return { start: token.valueStart, end: token.end, value: raw };
}

/**
 * キャラクター（`cast` 型パラメータ）の出現位置一覧を返す。行コマンドおよび本文内 `{@…}` のリテラル指定値（`"…"` は内側）が対象。
 * `specOf` が `@define` マクロの仕様を返す場合はマクロ呼び出しのパラメータも走査する。
 */
export function castSites(text: string, script: Script, specOf: SpecOf, name: string): NameSite[] {
  const lines = text.split("\n");
  const out: NameSite[] = [];
  for (const n of [...commandLines(script, null)].sort((a, b) => a - b)) {
    const line = lines[n - 1] ?? "";
    for (const site of sitesOfLine(line)) {
      const spec = specOf(site.name);
      if (!spec) continue;
      for (const [param, { token }] of namedArgs(site.args, spec.positional)) {
        if (spec.params[param]?.type.kind !== "cast") continue;
        const v = valueRange(line, token);
        if (v.value === name) out.push({ line: n, start: v.start, end: v.end });
      }
    }
  }
  return out;
}

/** 台詞行の先頭にある話者名の出現位置一覧を返す。 */
export function speakerSites(text: string, script: Script, name: string): NameSite[] {
  const lines = text.split("\n");
  const out: NameSite[] = [];
  visit(script.body, (s) => {
    if (s.kind !== "say" || s.speaker !== name) return;
    const line = lines[s.line - 1] ?? "";
    const lead = /^\s*/.exec(line)![0].length;
    if (line.startsWith(name, lead)) out.push({ line: s.line, start: lead, end: lead + name.length });
  });
  return out;
}

/** 変数の出現位置一覧を返す（式、`@set`、`{= …}`、変数型パラメータ、`game.x.y` のプレフィックス `game.x` を含む）。 */
export function variableSites(text: string, script: Script, registry: Registry, name: string): NameSite[] {
  const lines = text.split("\n");
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{ID_Continue}_.])${esc}(?![\\p{ID_Continue}_])`, "gu");
  const out: NameSite[] = [];
  for (const n of [...new Set(variableUses(script, registry).filter((u) => u.path === name).map((u) => u.line))].sort((a, b) => a - b)) {
    for (const m of (lines[n - 1] ?? "").matchAll(pattern)) out.push({ line: n, start: m.index!, end: m.index! + name.length });
  }
  return out;
}

/** マクロ名の出現位置一覧を返す（`@define` 宣言、行コマンド呼び出し、本文内 `{@…}`、`@with` ブロック指定）。 */
export function macroSites(text: string, script: Script, name: string): NameSite[] {
  const lines = text.split("\n");
  const out: NameSite[] = [];
  const at = new Set<number>(commandLines(script, name));
  visit(script.body, (s) => {
    if ((s.kind === "define" && s.name === name) || (s.kind === "if" && s.with?.name === name)) at.add(s.line);
  });
  for (const n of [...at].sort((a, b) => a - b)) {
    const line = lines[n - 1] ?? "";
    const indent = indentOf(line);
    const head = /^@(define|with)([ \t]+)([a-z][a-z0-9-]*)/.exec(line.slice(indent));
    if (head && head[3] === name) {
      const start = indent + 1 + head[1]!.length + head[2]!.length;
      out.push({ line: n, start, end: start + name.length });
      continue;
    }
    for (const site of sitesOfLine(line)) if (site.name === name) out.push({ line: n, start: site.nameStart, end: site.nameEnd });
  }
  return out;
}

/** 出現位置リストを末尾側から逆順に `to` へ置換した行配列を返す。 */
function replaceSites(text: string, sites: readonly NameSite[], to: string): string[] {
  const lines = text.split("\n");
  for (const s of [...sites].sort((a, b) => b.line - a.line || b.start - a.start)) {
    const line = lines[s.line - 1] ?? "";
    lines[s.line - 1] = line.slice(0, s.start) + to + line.slice(s.end);
  }
  return lines;
}

// ---- シナリオのテキスト書き換え ----

/** シナリオ内の変数名を一括置換する。 */
export function rewriteVariableInScript(text: string, script: Script, registry: Registry, from: string, to: string): ScriptRewrite {
  const lines = text.split("\n");
  for (const n of new Set(variableUses(script, registry).filter((u) => u.path === from).map((u) => u.line))) lines[n - 1] = renameVariableInLine(lines[n - 1] ?? "", from, to);
  return finish(text, lines);
}

/** シナリオ内のキャラクター ID（`cast` 型パラメータ、本文内 `{@…}` を含む）を一括置換する。名前に空白や `"` は含まれないため、引用符付き指定は内側のみ置換する。 */
export function rewriteCastInScript(text: string, script: Script, specOf: SpecOf, from: string, to: string): ScriptRewrite {
  return finish(text, replaceSites(text, castSites(text, script, specOf, from), to));
}

/** シナリオ内の台詞行頭の話者名を一括置換する。 */
export function rewriteSpeakerInScript(text: string, script: Script, from: string, to: string): ScriptRewrite {
  return finish(text, replaceSites(text, speakerSites(text, script, from), to));
}

/** シナリオ内のマクロ名（`@define` 宣言、呼び出し、本文内 `{@…}`、`@with`）を一括置換する。 */
export function rewriteMacroInScript(text: string, script: Script, from: string, to: string): ScriptRewrite {
  return finish(text, replaceSites(text, macroSites(text, script, from), to));
}

/** アセットパス比較用の Unicode NFC 正規化（濁点等の結合文字表現を統一する、`assetNameResolver` と同じ扱い）。 */
const assetKey = (path: string) => path.normalize("NFC");

/** インライン記述用のアセット名フォーマット（空白、`"`、`\`、`{`、`}` を含む場合や `(` で始まる場合は `JSON.stringify` でクォートする）。 */
const inlineValue = (value: string) => (value !== "" && !/[\s"\\{}]/.test(value) && !value.startsWith("(") ? value : JSON.stringify(value));

/**
 * シナリオ内のアセット参照パスを `moves`（旧パス → 新パス）に従って書き換える。式指定など自動書き換えできない参照行は `left` に返す。
 * 本文内のインラインコマンド（`{@se x.wav}`）やインライン画像（`{img …}`）は行テキストから再走査して置換する。`macros` にはプロジェクトの `@define` 仕様マップを渡す。
 */
export function rewriteAssetInScript(text: string, script: Script, registry: Registry, kind: string, moves: ReadonlyMap<string, string>, macros?: ReadonlyMap<string, CommandSpec>): ScriptRewrite {
  const to = new Map([...moves].map(([a, b]) => [assetKey(a), b]));
  const refs = assetReferences(script, registry, macros).filter((r) => r.folder === kind && to.has(assetKey(r.path)));
  const lines = text.split("\n");
  const left: number[] = [];
  const inline = new Set<number>();
  // 同一行内に複数参照がある場合に文字位置（column）がずれないよう、末尾側のパラメータから順に書き換える
  for (const r of refs.sort((a, b) => b.line - a.line || b.column - a.column)) {
    // 本文内のインラインコマンド・インライン画像、および @staff-roll 内の {img …} を含む行は後段で行テキストから再検索して置換する
    if (r.form === "inline-command" || r.form === "inline-image" || r.form === "staff-roll-image") {
      inline.add(r.line);
      continue;
    }
    // @html 内の <img src="…">: column はパス先頭を指す
    if (r.form === "html-image") {
      const line = lines[r.line - 1] ?? "";
      const next = to.get(assetKey(r.path))!;
      if (line.startsWith(r.path, r.column - 1) && !/["'<>]/.test(next)) lines[r.line - 1] = line.slice(0, r.column - 1) + next + line.slice(r.column - 1 + r.path.length);
      else left.push(r.line);
      continue;
    }
    const next = replaceArgumentValue(lines[r.line - 1] ?? "", r.column, to.get(assetKey(r.path))!, r.path);
    if (next === null) left.push(r.line);
    else lines[r.line - 1] = next;
  }
  for (const n of inline) {
    const next = rewriteInlineAssets(lines[n - 1] ?? "", registry, kind, moves, macros);
    if (next === null) left.push(n);
    else lines[n - 1] = next;
  }
  return finish(text, lines, [...new Set(left)].sort((a, b) => a - b));
}

/**
 * 1 行のテキスト（シナリオ行または翻訳テキスト）に含まれるインラインコマンド（`{@se x.wav}`）およびインライン画像（`{img …}`）のアセット名を書き換える。
 * 対象が存在しない場合、または書き換え不能な名前（`{img …}` に空白や波括弧を含む名前など）の場合は null を返す。
 */
export function rewriteInlineAssets(line: string, registry: Registry, kind: string, moves: ReadonlyMap<string, string>, macros?: ReadonlyMap<string, CommandSpec>): string | null {
  const to = new Map([...moves].map(([a, b]) => [assetKey(a), b]));
  const sites = inlineAssetSites(line, registry, macros).filter((site) => site.folder === kind && to.has(assetKey(site.path)));
  // {img …} 構文ではパスに空白や波括弧を含められないため自動書き換え対象外とする
  if (sites.length === 0 || sites.some((site) => site.form === "inline-image" && /[\s{}]/.test(to.get(assetKey(site.path))!))) return null;
  return [...sites].reverse().reduce((l, site) => {
    const next = to.get(assetKey(site.path))!;
    return l.slice(0, site.start) + (site.form === "inline-image" ? next : inlineValue(next)) + l.slice(site.end);
  }, line);
}

/** シナリオ内の特定アセット参照の出現位置一覧を返す（VS Code の参照検索用。リテラル位置が特定できない場合は行頭を指す）。 */
export function assetSites(text: string, script: Script, registry: Registry, kind: string, path: string): NameSite[] {
  const lines = text.split("\n");
  const want = assetKey(path);
  const out: NameSite[] = [];
  const inlineLines = new Set<number>();
  for (const r of assetReferences(script, registry)) {
    if (r.folder !== kind || assetKey(r.path) !== want) continue;
    const line = lines[r.line - 1] ?? "";
    if (r.form === "inline-command" || r.form === "inline-image" || r.form === "staff-roll-image") {
      if (inlineLines.has(r.line)) continue;
      inlineLines.add(r.line);
      const sites = inlineAssetSites(line, registry).filter((site) => site.folder === kind && assetKey(site.path) === want);
      if (sites.length === 0) out.push({ line: r.line, start: 0, end: 0 });
      for (const site of sites) out.push({ line: r.line, start: site.start, end: site.end });
      continue;
    }
    const at = line.indexOf(r.path, Math.max(0, r.column - 1));
    const found = at >= 0 ? at : line.indexOf(r.path);
    out.push(found >= 0 ? { line: r.line, start: found, end: found + r.path.length } : { line: r.line, start: 0, end: 0 });
  }
  return out;
}

/**
 * シナリオファイル名 `from` を参照しているジャンプ先・インポート先を `to` に書き換える
 * （`@jump`, `@call`, `@use`, 選択肢, `target` 型パラメータ, 本文内 `{@…}` のパラメータ, 式中の `visits("ファイル#ラベル")` / `read("ファイル")` が対象）。
 */
export function rewriteFileInScript(text: string, script: Script, specOf: SpecOf, from: string, to: string): ScriptRewrite {
  const lines = text.split("\n");
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const at = (n: number, pattern: RegExp) => {
    const line = lines[n - 1];
    if (line !== undefined) lines[n - 1] = line.replace(pattern, (_m, head: string) => head + to);
  };
  visit(script.body, (s) => {
    if ((s.kind === "jump" || s.kind === "call") && s.target.file === from) at(s.line, new RegExp(`(@(?:jump|call)\\s+)${esc}(?=#|\\s|$)`));
    if (s.kind === "use" && s.file === from) at(s.line, new RegExp(`(@use\\s+)${esc}(?=\\s|$)`));
    if (s.kind === "choice") for (const o of s.options) if (o.target.file === from) at(o.line, new RegExp(`( -> )${esc}(?=#|\\s|$)`));
    if (s.kind === "command") {
      const spec = specOf(s.name);
      if (!spec) return;
      let pos = 0;
      const edits: { column: number; value: string; next: string }[] = [];
      for (const a of normalizeBooleanArgs(spec, s.args)) {
        const key = a.key ?? spec.positional[pos++];
        if (!key || spec.params[key]?.type.kind !== "target" || a.value.kind !== "string") continue;
        const v = a.value.value;
        if (v === from || v.startsWith(`${from}#`)) edits.push({ column: a.column, value: v, next: to + v.slice(from.length) });
      }
      for (const e of edits.sort((a, b) => b.column - a.column)) {
        const next = replaceArgumentValue(lines[s.line - 1] ?? "", e.column, e.next, e.value);
        if (next !== null) lines[s.line - 1] = next;
      }
    }
  });
  const renamed = (v: string) => (v === from || v.startsWith(`${from}#`) ? to + v.slice(from.length) : null);
  // 台詞・地の文・選択肢テキスト内のインラインコマンド {@…} にある target 型パラメータ（例: `{@cutin x target=ファイル#ラベル}`）
  for (const n of [...commandLines(script, null)].sort((a, b) => a - b)) {
    const line = lines[n - 1] ?? "";
    const edits: { start: number; end: number; next: string }[] = [];
    for (const site of inlineCommands(line)) {
      const spec = specOf(site.name);
      if (!spec) continue;
      for (const [param, { token }] of namedArgs(site.args, spec.positional)) {
        if (spec.params[param]?.type.kind !== "target") continue;
        const v = valueRange(line, token);
        const next = renamed(v.value);
        if (next !== null) edits.push({ start: v.start, end: v.end, next });
      }
    }
    lines[n - 1] = edits.sort((a, b) => b.start - a.start).reduce((l, e) => l.slice(0, e.start) + e.next + l.slice(e.end), line);
  }
  // 式内のターゲット参照関数（visits("ファイル#ラベル"), read("ファイル") など。条件式、@set、{= …}、コマンドの if=(…) や式パラメータを含む）
  for (const n of expressionLines(script)) {
    const line = lines[n - 1];
    if (line === undefined) continue;
    lines[n - 1] = line.replace(TARGET_CALL, (whole, head: string, literal: string) => {
      let value: unknown;
      try {
        value = JSON.parse(literal);
      } catch {
        // JSON 文字列リテラルとしてパースできない場合は書き換えない
        return whole;
      }
      const next = typeof value === "string" ? renamed(value) : null;
      return next === null ? whole : `${head}${JSON.stringify(next)}`;
    });
  }
  return finish(text, lines);
}

/** 式内でジャンプ先文字列を第 1 引数にとる組込関数呼び出し（`@liminalia/lang` の `TARGET_FUNCTIONS`）にマッチする正規表現。 */
const TARGET_CALL = new RegExp(`(\\b(?:${[...TARGET_FUNCTIONS].join("|")})\\(\\s*)("(?:\\\\.|[^"\\\\])*")`, "g");

/** シナリオ内で式を記述できる行番号の一覧を収集する（`@if` / `@elif`, `@set`, `@let`, `@function`, `@return`, コマンド行, 台詞・地の文・選択肢, `@jump` / `@call`。コメントや `@script` / `@html` 内は除外）。 */
function expressionLines(script: Script): number[] {
  const out = new Set<number>();
  visit(script.body, (s) => {
    if (s.kind === "if") {
      for (const b of s.branches) if (b.condition) out.add(b.line);
    } else if (s.kind === "choice") for (const o of s.options) out.add(o.line);
    else if (s.kind !== "label" && s.kind !== "script" && s.kind !== "define") out.add(s.line);
  });
  return [...out].sort((a, b) => a - b);
}

// ---- liminalia.json ----

/** 設定オブジェクト内の条件式文字列（`"if"` プロパティ）に含まれる変数名を置換する。変更があれば true を返す。 */
function renameInConditions(node: unknown, from: string, to: string): boolean {
  if (!node || typeof node !== "object") return false;
  let changed = false;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "if" && typeof v === "string") {
      const next = renameVariableInLine(v, from, to);
      if (next !== v) {
        (node as Record<string, unknown>)[k] = next;
        changed = true;
      }
    } else if (renameInConditions(v, from, to)) changed = true;
  }
  return changed;
}

/**
 * `liminalia.json` 内の変数名を書き換える（`variables` の初期値キーと、`ui` / `extra` 内の `"if"` 条件式。`temp.` 変数は初期値を持たない）。変更があれば true を返す。
 */
export function rewriteConfigVariable(raw: Record<string, unknown>, from: string, to: string): boolean {
  let changed = false;
  const vars = raw.variables as Record<string, unknown> | undefined;
  if (vars && typeof vars === "object" && from in vars) {
    const initial = vars[from];
    const next = { ...vars };
    delete next[from];
    if (!to.startsWith("temp.")) next[to] = initial;
    raw.variables = next;
    changed = true;
  }
  for (const key of ["ui", "extra"]) if (renameInConditions(raw[key], from, to)) changed = true;
  return changed;
}

/**
 * `liminalia.json` の `ui` / `extra` / `items` 内にある対象カテゴリ（`kind`）のアセット参照を `moves` に従って書き換え、変更した設定パス（`"ui.title.background"` など）の一覧を返す。
 * アセット参照かどうかの判定は、一時マーカー文字列に差し替えたうえで `uiAssetReferences` 等が該当カテゴリのアセットとして検出するかで検証する（同名の無関係な文字列項目を誤置換しないため）。
 */
export function rewriteConfigAssets(raw: Record<string, unknown>, kind: string, moves: ReadonlyMap<string, string>): string[] {
  const MARK = "\u0000liminalia-rename\u0000";
  const refs = () => [...uiAssetReferences(raw.ui as UiConfig | undefined), ...extraAssetReferences(raw.extra as Parameters<typeof extraAssetReferences>[0]), ...itemAssetReferences(raw.items)];
  const where: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      const v = obj[key];
      if (typeof v === "string") {
        const next = moves.get(v);
        if (next === undefined) continue;
        obj[key] = MARK;
        const hit = refs().find((r) => r.folder === kind && r.path === MARK);
        obj[key] = hit ? next : v;
        if (hit) where.push(hit.where);
      } else walk(v);
    }
  };
  for (const key of ["ui", "extra", "items"]) walk(raw[key]);
  return where;
}

/**
 * `liminalia.json` 内のシナリオファイル `from` への参照を `to` に書き換え、変更した設定パスの一覧を返す
 * （`entry`, `afterLoad`, `extra.replay` / `extra.chapters` の `target`, `extra.flowchart.titles` キー, ジャンプ先変数の初期値, `chapters[].files` の非ワイルドカード指定, `scenes` キー, `check.sound.quiet`）。
 * ワイルドカード指定は書き換えず、リネームによりマッチ結果が変わる箇所は `configFileLeft` で検出する。
 */
export function rewriteConfigFile(raw: Record<string, unknown>, from: string, to: string, variables: ReadonlySet<string>): string[] {
  const where: string[] = [];
  const next = (v: unknown) => (typeof v !== "string" ? null : v === from ? to : v.startsWith(`${from}#`) ? to + v.slice(from.length) : null);
  // チャプター定義のシナリオファイル一覧（完全一致のみ書き換え）
  for (const c of Array.isArray(raw.chapters) ? (raw.chapters as { id?: unknown; files?: unknown }[]) : []) {
    if (!c || typeof c !== "object" || !Array.isArray(c.files) || !c.files.includes(from)) continue;
    c.files = c.files.map((p) => (p === from ? to : p));
    where.push(`chapters.${String(c.id ?? "")}.files`);
  }
  // シーン別設定（キーが `ファイル` または `ファイル#ラベル`）および意図的に無音扱いとするシーン一覧
  const scenes = raw.scenes;
  if (scenes && typeof scenes === "object" && !Array.isArray(scenes) && Object.keys(scenes).some((k) => next(k) !== null)) {
    raw.scenes = Object.fromEntries(Object.entries(scenes).map(([k, v]) => [next(k) ?? k, v]));
    where.push("scenes");
  }
  const sound = (raw.check as { sound?: { quiet?: unknown } } | undefined)?.sound;
  if (sound && typeof sound === "object" && Array.isArray(sound.quiet) && sound.quiet.some((q) => next(q) !== null)) {
    sound.quiet = sound.quiet.map((q) => next(q) ?? q);
    where.push("check.sound.quiet");
  }
  for (const key of ["entry", "afterLoad"]) {
    const v = next(raw[key]);
    if (v !== null) {
      raw[key] = v;
      where.push(key);
    }
  }
  const extra = raw.extra as { replay?: { id?: string; target?: unknown }[]; chapters?: { id?: string; target?: unknown }[]; flowchart?: { titles?: Record<string, string> } } | undefined;
  for (const [name, list] of [["replay", extra?.replay], ["chapters", extra?.chapters]] as const) {
    for (const item of Array.isArray(list) ? list : []) {
      const v = next(item?.target);
      if (v !== null) {
        item.target = v;
        where.push(`extra.${name}.${item.id ?? ""}`);
      }
    }
  }
  const titles = extra?.flowchart && typeof extra.flowchart === "object" ? extra.flowchart.titles : undefined;
  if (titles && Object.keys(titles).some((k) => next(k) !== null)) {
    extra!.flowchart!.titles = Object.fromEntries(Object.entries(titles).map(([k, v]) => [next(k) ?? k, v]));
    where.push("extra.flowchart.titles");
  }
  const vars = raw.variables as Record<string, unknown> | undefined;
  for (const [path, value] of Object.entries(vars ?? {})) {
    const v = variables.has(path) ? next(value) : null;
    if (v === null) continue;
    vars![path] = v;
    where.push(`variables.${path}`);
  }
  return where;
}

/**
 * シナリオファイル名を `from` から `to` へ変更した際、`chapters[].files` のワイルドカード指定（`part*` など）によって所属チャプターから外れる、
 * または別チャプターに移ってしまう箇所（例: `"chapters.ch2.files: part*"`）を検出する。`raw` には `rewriteConfigFile` 実行前のオブジェクトを渡す。
 */
export function configFileLeft(raw: Record<string, unknown>, from: string, to: string): string[] {
  const chapters = Array.isArray(raw.chapters) ? (raw.chapters as ChapterInfo[]).filter((c) => c && typeof c === "object") : [];
  const before = chapterOf(chapters, from);
  if (!before || before.files?.includes(from)) return [];
  const after = chapterOf(chapters, to);
  if (after === before) return [];
  const patterns = (before.files ?? []).filter((p) => typeof p === "string" && p.includes("*") && chapterOf([{ ...before, files: [p] }], from) !== null);
  return patterns.map((p) => `chapters.${String(before.id ?? "")}.files: ${p}`);
}

/** システムボイス設定（`ui.systemVoice`）の担当キャラクター ID（`character`）を書き換える。変更があれば true を返す。 */
function renameVoiceCharacter(node: unknown, from: string, to: string): boolean {
  if (!node || typeof node !== "object") return false;
  let changed = false;
  for (const v of Object.values(node as Record<string, unknown>)) {
    if (v && typeof v === "object" && !Array.isArray(v) && (v as { character?: unknown }).character === from) {
      (v as { character: string }).character = to;
      changed = true;
    } else if (renameVoiceCharacter(v, from, to)) changed = true;
  }
  return changed;
}

/** `liminalia.json` 内のキャラクター ID 参照（`ui.systemVoice` の `character`）を書き換える。変更があれば true を返す。 */
export function rewriteConfigCast(raw: Record<string, unknown>, from: string, to: string): boolean {
  return renameVoiceCharacter((raw.ui as { systemVoice?: unknown } | undefined)?.systemVoice, from, to);
}

/** `liminalia.json` 内のマクロ名（`commandDefaults` のキー）をプロパティ順を保って書き換える。変更があれば true を返す。 */
export function rewriteConfigMacro(raw: Record<string, unknown>, from: string, to: string, keep = false): boolean {
  const defaults = raw.commandDefaults;
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults) || !(from in defaults) || to in defaults) return false;
  // keep: true の場合は他ファイルに同名マクロが残るため、旧キーを残したまま新キーへ設定を複製する
  raw.commandDefaults = keep
    ? { ...defaults, [to]: structuredClone((defaults as Record<string, unknown>)[from]) }
    : Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k === from ? to : k, v]));
  return true;
}

// ---- cast.json ----

/**
 * `cast.json` 内のキャラクター ID または話者名を書き換える。
 * `kind` が `"cast"` の場合はキャラクターのキー名を変更し（従来のキー名がそのまま話者名として使われていた場合は `speaker` を補って話者名を維持する）、
 * `"speaker"` の場合は `speakers` 配列および該当話者名を持つキャラクターの `speaker` を更新する。
 */
export function renameInCast(cast: Cast, file: { speakers: string[] }, kind: "cast" | "speaker", from: string, to: string): void {
  if (kind === "cast") {
    const entries = Object.entries(cast);
    for (const k of Object.keys(cast)) delete cast[k];
    for (const [k, v] of entries) {
      if (k === from && v.speaker === undefined && file.speakers.includes(from)) v.speaker = from;
      cast[k === from ? to : k] = v;
    }
    return;
  }
  file.speakers = file.speakers.map((s) => (s === from ? to : s));
  for (const [k, v] of Object.entries(cast)) {
    if (v.speaker === from || (v.speaker === undefined && k === from)) v.speaker = to;
    // ID と表示名（speaker）が同一になった場合は冗長な speaker プロパティを削除する（ID と表示名を両方同じ名前にリネームした場合など）
    if (v.speaker === k && file.speakers.includes(k)) delete v.speaker;
  }
}

/** `cast.json` 内の立ち絵画像パス（`image` および口パク・まばたき用フレーム画像）を `moves` に従って書き換える。変更があれば true を返す。 */
export function moveCastImages(cast: Cast, moves: ReadonlyMap<string, string>): boolean {
  let changed = false;
  for (const entry of Object.values(cast)) {
    for (const a of Object.values(entry.appearances ?? {})) {
      for (const v of Object.values(a.variants ?? {})) {
        const image = moves.get(v.image);
        if (image) {
          v.image = image;
          changed = true;
        }
        for (const part of ["lip", "blink"] as const) {
          const list = v[part];
          if (!list?.some((p) => moves.has(p))) continue;
          v[part] = list.map((p) => moves.get(p) ?? p);
          changed = true;
        }
      }
    }
  }
  return changed;
}

// ---- 翻訳ファイルと voice-lock.json ----

/** `"ファイル名:…"` 形式のキーを持つテーブルに対し、先頭のファイル名部分を `from` から `to` に書き換える。 */
export function renameKeyFile<T>(table: Record<string, T>, from: string, to: string): Record<string, T> {
  return Object.fromEntries(Object.entries(table).map(([k, v]) => [k.slice(0, k.lastIndexOf(":")) === from ? `${to}${k.slice(k.lastIndexOf(":"))}` : k, v]));
}

/** シナリオファイル名変更時に、翻訳ファイル（`lines` / `stale`）のキーに含まれるファイル名部分を更新して既存の翻訳を引き継ぐ。 */
export function renameTranslationFileKeys(file: TranslationFile, from: string, to: string): TranslationFile {
  return { ...file, ...(file.lines ? { lines: renameKeyFile(file.lines, from, to) } : {}), ...(file.stale ? { stale: renameKeyFile(file.stale, from, to) } : {}) };
}

/** 翻訳ファイル内の話者名翻訳テーブル（`speakers`）のキーと、各エントリの参考話者名（`speaker`）を更新する。 */
export function renameTranslationSpeaker(file: TranslationFile, from: string, to: string): TranslationFile {
  const fix = (table: Record<string, TranslationEntry> | undefined) => table && Object.fromEntries(Object.entries(table).map(([k, e]) => [k, e.speaker === from ? { ...e, speaker: to } : e]));
  const speakers = file.speakers && from in file.speakers && !(to in file.speakers) ? Object.fromEntries(Object.entries(file.speakers).map(([k, v]) => [k === from ? to : k, v])) : file.speakers;
  return { ...file, ...(speakers ? { speakers } : {}), ...(file.lines ? { lines: fix(file.lines)! } : {}), ...(file.stale ? { stale: fix(file.stale)! } : {}) };
}

/**
 * 本文書き換えによって原文が変わった行の翻訳キーを新キーへ付け替え、翻訳文自体にも `rewrite`（訳文内の `{= 変数}` や `{@マクロ}` の置換）を適用する。
 * 変更がない場合は null を返す。
 */
export function moveTranslationEntries(file: TranslationFile, moves: TranslationMoves, rewrite: (text: string) => string = (t) => t): TranslationFile | null {
  if (moves.size === 0) return null;
  const move = (table: Record<string, TranslationEntry>): Record<string, TranslationEntry> =>
    Object.fromEntries(
      Object.entries(table).map(([k, e]) => {
        const m = moves.get(k);
        if (!m) return [k, e];
        const contexts = e.contexts ? Object.fromEntries(Object.entries(e.contexts).map(([c, v]) => [c, rewrite(v)])) : undefined;
        return [m.key, { ...e, source: m.source, text: rewrite(e.text), ...(contexts ? { contexts } : {}) }];
      }),
    );
  const next: TranslationFile = { ...file, ...(file.lines ? { lines: move(file.lines) } : {}), ...(file.stale ? { stale: move(file.stale) } : {}) };
  return JSON.stringify(next) === JSON.stringify(file) ? null : next;
}

/** シナリオファイル名変更時に、`voice-lock.json` のキー（`"ファイル名:v…"`）のファイル名部分をボイス番号を維持したまま更新する。 */
export function renameVoiceLockFileKeys(lock: VoiceLock, from: string, to: string): VoiceLock {
  return { ...lock, lines: renameKeyFile(lock.lines ?? {}, from, to), ...(lock.retired ? { retired: renameKeyFile(lock.retired, from, to) } : {}) };
}

/** `voice-lock.json` 内の各エントリの話者名（`speaker`）を更新する（キー自体の付け替えは `label-follow.ts` の `moveVoiceLock` で先に行う）。 */
export function renameVoiceLockSpeaker(lock: VoiceLock, from: string, to: string): VoiceLock {
  const fix = (table: Record<string, VoiceLockEntry>) => Object.fromEntries(Object.entries(table).map(([k, e]) => [k, e.speaker === from ? { ...e, speaker: to } : e]));
  return { ...lock, lines: fix(lock.lines ?? {}), ...(lock.retired ? { retired: fix(lock.retired) } : {}) };
}

// ---- .liminalia/studio.json ----

/** Studio メタデータ（`.liminalia/studio.json`）内のブレークポイント条件式に含まれる変数名を書き換える。変更がなければ null を返す。 */
export function renameStateVariable(st: StudioState, from: string, to: string): StudioState | null {
  if (!st.breakpoints?.some((b) => b.cond !== undefined && renameVariableInLine(b.cond, from, to) !== b.cond)) return null;
  return { ...st, breakpoints: st.breakpoints.map((b) => (b.cond === undefined ? b : { ...b, cond: renameVariableInLine(b.cond, from, to) })) };
}

/** Studio メタデータ内のキャラクター ID（顔グラフィック切り出し設定 `faces` とキャラクターメモ `castNotes` のキー）を書き換える。変更がなければ null を返す。 */
export function renameStateCast(st: StudioState, from: string, to: string): StudioState | null {
  if (!st.faces?.[from] && !st.castNotes?.[from]) return null;
  const rename = <T>(table: Record<string, T> | undefined) => (table && from in table ? Object.fromEntries(Object.entries(table).map(([k, v]) => [k === from ? to : k, v])) : table);
  const faces = rename(st.faces);
  const notes = rename(st.castNotes);
  return { ...st, ...(faces ? { faces } : {}), ...(notes ? { castNotes: notes } : {}) };
}

/** Studio メタデータ内の立ち絵画像パス（顔位置マーカー `heads` のキー）を `characters` アセットのリネームに合わせて書き換える。変更がなければ null を返す。 */
export function renameStateAssets(st: StudioState, moves: ReadonlyMap<string, string>): StudioState | null {
  if (!st.heads || !Object.keys(st.heads).some((k) => moves.has(k))) return null;
  return { ...st, heads: Object.fromEntries(Object.entries(st.heads).map(([k, v]) => [moves.get(k) ?? k, v])) };
}

/** Studio メタデータ内のシナリオファイル名（ブックマーク、ブレークポイント、前回開いていた位置、フローチャート座標、シーンマーカー）を書き換える。 */
export function renameStateFile(st: StudioState, from: string, to: string): StudioState {
  const moveId = (id: string) => (id === from ? to : id.startsWith(`${from}#`) ? to + id.slice(from.length) : id);
  const next = { ...st };
  if (next.bookmarks?.[from]) next.bookmarks = Object.fromEntries(Object.entries(next.bookmarks).map(([k, v]) => [k === from ? to : k, v]));
  if (next.breakpoints) next.breakpoints = next.breakpoints.map((b) => (b.file === from ? { ...b, file: to } : b));
  if (next.lastOpen?.file === from) next.lastOpen = { ...next.lastOpen, file: to };
  if (next.mapPositions) next.mapPositions = Object.fromEntries(Object.entries(next.mapPositions).map(([k, v]) => [moveId(k), v]));
  if (next.sceneMarks) next.sceneMarks = Object.fromEntries(Object.entries(next.sceneMarks).map(([k, v]) => [moveId(k), v]));
  return next;
}

/** 有効な変数パス形式（`game.名前` / `system.名前` / `temp.名前`）か判定する。 */
export { isVariablePath };
