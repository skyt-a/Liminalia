import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

/**
 * 承認イベントに添付する編集差分プレビュー用データ（UI の「差分を見る」で before / after から差分を生成する）。
 * アダプタごとの形式差分をここで吸収する。before と after はそれぞれ最大 EDIT_MAX 文字まで（超過時は省略）。
 * path は作業コピーからの相対パス（作業コピー外の場合は絶対パスのまま）。
 */
export const EDIT_MAX = 20_000;

export type EditProposal = { path: string; before: string; after: string };

/** 作業コピーからの相対パス（/ 区切り）に変換する。作業コピー外の場合は絶対パスのまま返す。 */
export function shortPath(cwd: string, path: string): string {
  if (!isAbsolute(path)) return path.split("\\").join("/");
  const rel = relative(cwd, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split("\\").join("/") : path;
}

/**
 * 編集差分プレビュー用データを生成する。長文の場合は before / after で共通する先頭・末尾の行を削り（前後 2 行のコンテキストは残す）、
 * それでも EDIT_MAX を超える場合は null を返す（before と after を別々に切り詰めると差分表示や変更件数が崩れるため）。
 */
export function proposal(cwd: string, path: string, before: string, after: string): EditProposal | null {
  const p = shortPath(cwd, path);
  if (before.length <= EDIT_MAX && after.length <= EDIT_MAX) return { path: p, before, after };
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const from = Math.max(0, head - 2);
  const cut = Math.max(0, tail - 2);
  const x = a.slice(from, a.length - cut).join("\n");
  const y = b.slice(from, b.length - cut).join("\n");
  return x.length <= EDIT_MAX && y.length <= EDIT_MAX ? { path: p, before: x, after: y } : null;
}

/** 作業コピー内ファイルの現在のテキストを返す（未作成、サイズ超過、作業コピー外の場合は空文字列）。 */
export function currentText(cwd: string, path: string): string {
  const abs = isAbsolute(path) ? path : join(cwd, path);
  const rel = relative(cwd, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return "";
  try {
    if (!existsSync(abs) || statSync(abs).size > EDIT_MAX * 4) return "";
    return readFileSync(abs, "utf8");
  } catch {
    // 読み取れないファイル（権限不足やバイナリ等）は空ファイルからの差分として扱う
    return "";
  }
}

/**
 * 単一ファイルの unified diff（Codex の fileChange diff 等）を変更前後のテキストペアに変換する（ハンク間の省略行は含めない）。
 * ハンクヘッダ（@@）がない場合は新規追加ファイルの全文として扱う。
 */
export function unifiedToPair(diff: string): { before: string; after: string } {
  const lines = diff.split("\n");
  if (!lines.some((l) => l.startsWith("@@"))) return { before: "", after: diff };
  const before: string[] = [];
  const after: string[] = [];
  let inHunk = false;
  for (const l of lines) {
    if (l.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk || l.startsWith("\\")) continue;
    if (l.startsWith("+")) after.push(l.slice(1));
    else if (l.startsWith("-")) before.push(l.slice(1));
    else {
      before.push(l.slice(1));
      after.push(l.slice(1));
    }
  }
  return { before: before.join("\n"), after: after.join("\n") };
}
