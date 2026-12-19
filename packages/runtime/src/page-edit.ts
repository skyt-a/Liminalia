import type { Program } from "./program.ts";
import { check, pageKeys, parse, voiceLines, type CommandSpec, type Diagnostic, type Registry, type Script, type Statement } from "@liminalia/lang";

/**
 * Studio の連続入力で、独立した本文 1 行だけが変わった場合に限り解析済みの他の行を共有する。
 * 本文の判定は本来のパーサーを使う。位置、既読、ボイス用の索引は通常どおり作り直す。
 */
export function parsePageEdit(previous: Script, before: string, after: string, speakers: readonly string[]): Script | null {
  if (before === after) return previous;
  let prefix = 0;
  const length = Math.min(before.length, after.length);
  while (prefix < length && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  const start = prefix ? before.lastIndexOf("\n", prefix - 1) + 1 : 0;
  const newline = before.indexOf("\n", prefix);
  const end = newline < 0 ? before.length : newline;
  const nextEnd = end + after.length - before.length;
  if (nextEnd < prefix || before.slice(end) !== after.slice(nextEnd)) return null;
  // SlicedString が各改稿時点の全文を保ち続けないよう、共有する構文木には独立した行を渡す。
  if (nextEnd - start > 4096) return null;
  const edited = after.slice(start, nextEnd).split("").join("");
  if (edited.includes("\n") || (start && edited.startsWith("\uFEFF"))) return null;

  let line = 1;
  for (let i = 0; i < start; line++) i = before.indexOf("\n", i) + 1;
  const index = previous.body.findIndex((s) => s.line === line);
  const original = previous.body[index];
  if (!original || (original.kind !== "say" && original.kind !== "prose")) return null;
  if (previous.diagnostics.some((d) => d.line === line)) return null;
  const parsed = parse(edited, previous.file, { speakers });
  const row = parsed.body[0];
  if (!row || parsed.body.length !== 1 || parsed.diagnostics.length || row.kind !== original.kind) return null;
  if (row.id !== original.id || row.content.some((part) => part.kind !== "text")) return null;
  if (row.kind === "say" && (row.name || original.kind !== "say" || row.speaker !== original.speaker)) return null;
  const body = previous.body.slice();
  body[index] = { ...row, line };
  return { ...previous, body };
}

// applyCommandDefaults が作り直すのは仕様本体、params、上書きしたパラメータの 3 層のみ。
function sameFields(a: object, b: object, except?: string): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) =>
    Object.hasOwn(b, key) && (key === except || Reflect.get(a, key) === Reflect.get(b, key)));
}

function sameCommandSpec(a: CommandSpec, b: CommandSpec): boolean {
  if (a === b) return true;
  if (!sameFields(a, b, "params")) return false;
  const keys = Object.keys(a.params), next = Object.keys(b.params);
  return keys.length === next.length && keys.every((key, i) => key === next[i]
    && (a.params[key] === b.params[key] || sameFields(a.params[key]!, b.params[key]!)));
}

/** Runtime を作り直した場合もコマンドの仕様と順序が同じときに限り、検査結果を共有する。 */
export function sameDiagnosticRegistry(before: Registry | undefined, current: Registry): boolean {
  if (!before || before.size !== current.size) return false;
  if (before === current) return true;
  const specs = before.entries();
  for (const [name, spec] of current) {
    const prior = specs.next().value;
    if (!prior || prior[0] !== name || !sameCommandSpec(prior[1], spec)) return false;
  }
  return true;
}

// 半角コロンを含む英文の台詞は、同じ話者名の出現回数で他の行の診断も変わる。
function plainPage(row: Statement): boolean {
  return (row.kind === "prose" || (row.kind === "say" && !row.name))
    && row.content.every((part) => part.kind === "text" && !part.text.includes(":"));
}

/** parsePageEdit で差し替えた 1 行だけを検査。診断が増減し得る場合は順序を含めて全体検査に任せる。 */
export function reusePageDiagnostics(before: Script, edited: Script, found: readonly Diagnostic[], registry: Registry): boolean {
  if (edited.body.length !== before.body.length) return false;
  let changed = -1;
  for (let i = 0; i < edited.body.length; i++) {
    if (edited.body[i] === before.body[i]) continue;
    if (changed >= 0) return false;
    changed = i;
  }
  const row = edited.body[changed];
  const original = before.body[changed];
  if (!row || !original || row.line !== original.line || !plainPage(row) || !plainPage(original)) return false;
  if (found.some((d) => d.line === row.line)) return false;
  return check({ file: edited.file, body: [row], diagnostics: [] }, { registry, punctuation: false }).length === 0;
}

/** parsePageEdit が受理した最上位の本文 1 行だけを再コンパイルする。旧 Runtime の命令列は変更しない。 */
export function buildPageEdit(before: Script, edited: Script, previous: Program): Program | null {
  const row = edited.body.find((s, i) => s !== before.body[i]);
  if (!row || (row.kind !== "prose" && row.kind !== "say")) return null;
  const index = previous.main.instructions.findIndex((ins) => ins.line === row.line && ins.op === "say");
  const original = previous.main.instructions[index];
  if (original?.op !== "say" || original.name) return null;
  const instructions = previous.main.instructions.slice();
  instructions[index] = { ...original, content: row.content };
  // 既読キーは直後のページと重複連番にも影響する。地の文はボイス連番には影響しない。
  const voiceKeys = row.kind === "prose" || row.id ? previous.voiceKeys : new Map(voiceLines(edited).map((l) => [l.line, l.key]));
  return { ...previous, main: { ...previous.main, instructions }, pageKeys: editedPageKeys(edited, row, previous.pageKeys), voiceKeys };
}

/** 既読キーが変わるのは本文と次ページ。分岐・マクロ境界や重複採番は全体計算へ戻す。 */
function editedPageKeys(script: Script, row: Statement, previous: ReadonlyMap<number, string>): Map<number, string> {
  const index = script.body.indexOf(row);
  if (index < 0) return pageKeys(script);
  const near = (step: -1 | 1) => {
    for (let i = index + step; i >= 0 && i < script.body.length; i += step) {
      const s = script.body[i]!;
      if (s.kind === "say" || s.kind === "prose") return s;
      if (s.kind === "if" || s.kind === "define") return null;
    }
    return undefined;
  };
  const left = near(-1), right = near(1);
  if (left === null || right === null) return pageKeys(script);
  const local = pageKeys({ ...script, body: [...(left ? [left] : []), row, ...(right ? [right] : [])] });
  if (left) local.delete(left.line);
  const conflicts = new Set<string>();
  for (const [line, key] of local) {
    const old = previous.get(line);
    if (!old || old.includes("-") || key.includes("-")) return pageKeys(script);
    conflicts.add(key);
    conflicts.add(`${old}-2`);
  }
  for (const key of previous.values()) if (conflicts.has(key)) return pageKeys(script);
  const result = new Map(previous);
  for (const [line, key] of local) result.set(line, key);
  return result;
}
