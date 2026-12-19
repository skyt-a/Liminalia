import { renameSync, writeFileSync } from "node:fs";
import { applyFix, applyLinesFix, type Diagnostic } from "@liminalia/lang";
import { countEn } from "./english.ts";

/**
 * 診断結果に含まれる自動修正（fix: delete-line / replace / replace-lines）をシナリオテキストへ一括適用する（lim check --fix および MCP の apply_fixes で使用）。
 * 行削除で上方の行番号がずれないよう末尾の行から順に適用する。列位置付きの replace は同一行内で範囲が重ならない限り右から複数適用でき、
 * それ以外の修正は 1 行につき 1 件まで適用する。競合して見送った修正は left に加算する（再実行で適用可能）。
 * テキストが変化していて対象箇所が一致しない修正はスキップし、行末の \r（CRLF）は維持する。
 */
export function applyFixesToText(text: string, diagnostics: readonly Diagnostic[]): { text: string; applied: (Diagnostic & { result: string | null })[]; left: number } {
  const rows = text.split("\n");
  /** 適用済みの診断と修正後の行テキスト（行を削除した場合は null）。 */
  const applied: (Diagnostic & { result: string | null })[] = [];
  /** 修正済みの行番号（1 始まり）→ 行単位の修正を適用した場合は "line"、列指定の replace のみの場合は適用範囲の左端オフセット。 */
  const touched = new Map<number, number | "line">();
  let left = 0;
  const ordered = [...diagnostics].filter((x) => x.fix).sort((a, b) => b.line - a.line || (b.column ?? 0) - (a.column ?? 0));
  for (const d of ordered) {
    const fix = d.fix!;
    const index = d.line - 1;
    if (fix.kind === "replace-lines") {
      const span = fix.lines.length;
      if ([...Array(span).keys()].some((k) => touched.has(d.line + k))) {
        left++;
        continue;
      }
      const bare = rows.slice(index, index + span).map((r) => r.replace(/\r$/, ""));
      const r = applyLinesFix(bare, 0, fix);
      if (!r) continue;
      const cr = rows[index]!.endsWith("\r") ? "\r" : "";
      rows.splice(index, r.count, r.text + cr);
      for (let k = 0; k < span; k++) touched.set(d.line + k, "line");
      applied.push({ ...d, result: r.text });
      continue;
    }
    const row = rows[index];
    if (row === undefined) continue;
    const before = touched.get(d.line);
    // 列指定のある replace のみ、同一行の既存修正より左側の範囲に追加適用できる
    const partial = fix.kind === "replace" && d.column !== undefined;
    if (before === "line" || (before !== undefined && !partial)) {
      left++;
      continue;
    }
    const cr = row.endsWith("\r") ? "\r" : "";
    const r = applyFix(cr ? row.slice(0, -1) : row, fix, d.column);
    // 同一パス内の先行する修正で対象文字列が一致しなくなった場合も、未適用（left）として次回実行に回す
    if (!r) {
      if (before !== undefined) left++;
      continue;
    }
    if (!r.remove && before !== undefined && r.at + r.length > before) {
      left++;
      continue;
    }
    touched.set(d.line, partial && !r.remove ? r.at : "line");
    if (r.remove) rows.splice(index, 1);
    else rows[index] = r.text + cr;
    applied.push({ ...d, result: r.remove ? null : r.text });
  }
  return { text: rows.join("\n"), applied: applied.reverse(), left };
}

/** 適用された自動修正の記録（file は拡張子付きのシナリオファイル名）。 */
export interface FixedPlace {
  file: string;
  line: number;
  code: string;
}

/**
 * プロジェクトのシナリオ群（files: シナリオ名 → 内容）に対し、codes に含まれる診断コードの自動修正を適用してファイルへ書き戻す（lim check --fix 用）。
 * UTF-8 として読み込めなかったファイル（encodings に記録されたもの）は書き換えない。paths はシナリオ名からファイルパスへのマップ。適用結果の一覧を返す。
 */
export function applyFixesToFiles(files: ReadonlyMap<string, { text: string }>, paths: ReadonlyMap<string, string>, encodings: ReadonlyMap<string, string>, diagnostics: readonly Diagnostic[], codes: ReadonlySet<string>): FixedPlace[] & { left?: number } {
  const fixed: FixedPlace[] & { left?: number } = [];
  let left = 0;
  for (const [name, { text }] of files) {
    const path = paths.get(name);
    if (!path || encodings.has(name)) continue;
    const r = applyFixesToText(text, diagnostics.filter((d) => d.file === name && codes.has(d.code)));
    left += r.left;
    if (r.applied.length === 0) continue;
    writeFileSync(`${path}.tmp`, r.text);
    renameSync(`${path}.tmp`, path);
    for (const d of r.applied) fixed.push({ file: `${name}.lim`, line: d.line, code: d.code });
  }
  if (left > 0) fixed.left = left;
  return fixed;
}

/** 自動修正の適用結果を標準出力へ表示する（lim check --fix 用。このあとに修正後の再チェック結果を表示する）。left は範囲が競合して見送った修正件数。 */
export function printFixed(fixed: readonly FixedPlace[] & { left?: number }, codes: readonly string[], language: string): void {
  const en = language === "en";
  if (fixed.left) console.log(en ? `${countEn(fixed.left, "fix", "fixes")} overlapped another fix in the same place and weren't applied. Run lim check --fix again to apply them` : `同じ所に重なる直し方が ${fixed.left} 件あり、当てませんでした。もう一度 lim check --fix で当てます`);
  if (fixed.length === 0) {
    console.log(en ? `No fixes to apply for ${codes.join(", ")}` : `${codes.join("、")} の当てられる直し方はありませんでした`);
    return;
  }
  for (const f of fixed) console.log(en ? `Fixed: ${f.file}:${f.line} [${f.code}]` : `直しました: ${f.file}:${f.line} [${f.code}]`);
  console.log(en ? `Applied ${countEn(fixed.length, "fix", "fixes")}. Checking again:\n` : `${fixed.length} か所を直しました。直したあとの検査:\n`);
}
