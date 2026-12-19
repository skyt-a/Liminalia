import type { DiagnosticFix, ReplaceLinesFix } from "./ast.ts";
import { parseArgs, printLiteral } from "./args.ts";

/** 行の前後の空白を除き連続する空白を1つに正規化する（delete-line 修正案の text との一致判定用）。 */
export const squeezeLine = (line: string) => line.trim().replace(/\s+/g, " ");

/**
 * 単一行に対する修正案（DiagnosticFix）を適用する。
 * - delete-line: 行全体を削除する（{ remove: true }）。
 * - replace: 置換後の行テキストと元の行内での変更範囲（at, length）を返す。
 * 診断時点から行内容が変わっており適用できない場合は null を返す。
 * column（1始まり）が指定された場合はその桁位置に対応する find のみを対象とし（findAt）、同一行内の別箇所にある同一文字列は誤置換しない。
 */
export function applyFix(line: string, fix: DiagnosticFix, column?: number): { remove: true } | { remove: false; text: string; at: number; length: number } | null {
  if (fix.kind === "delete-line") return squeezeLine(line) === fix.text ? { remove: true } : null;
  // 複数行にまたがる修正案は applyLinesFix 側で処理する
  if (fix.kind === "replace-lines") return null;
  if (fix.find === "") return null;
  const at = column !== undefined ? findAt(line, fix.find, column) : line.indexOf(fix.find);
  if (at < 0) return null;
  return { remove: false, text: line.slice(0, at) + fix.with + line.slice(at + fix.find.length), at, length: fix.find.length };
}

/**
 * 診断の桁位置（column、1始まり）に対応する find の開始インデックスを返す（見つからない場合は -1）。
 * find の範囲が対象桁を含むか、対象桁から始まる1トークン（"…" や (…) の外側の空白または } まで）の内部で始まる一致箇所のみを採用する（先頭の空白は除外）。
 * 後続の別コマンドにある同一文字列（例: `{@flash fade=1s}と{@bg x fade=1s}` の後半）にはマッチさせない。
 */
export function findAt(line: string, find: string, column: number): number {
  const target = column - 1;
  const lead = find.length - find.trimStart().length;
  const end = wordEnd(line, target);
  for (let s = line.indexOf(find); s >= 0; s = line.indexOf(find, s + 1)) {
    const head = s + lead;
    if (s <= target && target < s + find.length) return s;
    if (head >= target && head < end) return s;
  }
  return -1;
}

/** line の start から始まるトークンの終端位置（"…" や (…) の外側にある空白または } の位置）を返す。 */
function wordEnd(line: string, start: number): number {
  let i = Math.max(0, start);
  let quoted = false;
  let depth = 0;
  while (i < line.length && (quoted || depth > 0 || (line[i] !== " " && line[i] !== "\t" && line[i] !== "}"))) {
    if (quoted && line[i] === "\\") i++;
    else if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line[i] === "(") depth++;
    else if (!quoted && line[i] === ")") depth--;
    i++;
  }
  return Math.max(i, start + 1);
}

/** コマンド行を正規化した形式（コマンド名と再フォーマット済みパラメータ列。空白、引用符、時間表記の揺れを統一したもの）を返す。コマンド行でなければ null。 */
export function commandShape(line: string): string | null {
  const m = /^@([a-z][a-z0-9-]*)(?:[ \t]+(.*))?$/.exec(line.trim());
  if (!m) return null;
  const { args, errors } = parseArgs(m[2] ?? "", 1);
  if (errors.some((e) => e.severity !== "warning")) return null;
  return [`@${m[1]}`, ...args.map((a) => `${a.key === null ? "" : `${a.key}=`}${printLiteral(a.value)}`)].join(" ");
}

/**
 * 複数行にまたがる修正案（replace-lines）を、行配列 rows の index 行目（0始まり）から適用する。
 * 置換対象の行数（count）と置換後の1行テキスト（インデントは先頭行を維持）を返す。行内容が変化しており一致しない場合は null。
 */
export function applyLinesFix(rows: readonly string[], index: number, fix: ReplaceLinesFix): { count: number; text: string } | null {
  if (index < 0 || index + fix.lines.length > rows.length) return null;
  for (let k = 0; k < fix.lines.length; k++) if (commandShape(rows[index + k]!) !== fix.lines[k]) return null;
  const indent = /^[ \t]*/.exec(rows[index]!)![0];
  return { count: fix.lines.length, text: indent + fix.with };
}
