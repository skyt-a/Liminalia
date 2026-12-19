/**
 * 診断コード解説（lim explain）のデータ抽出モジュール。docs/design/format.md 内の診断コード一覧テーブル（"code" 列を持つ表）から、各コードの重要度・概要・所属セクションを抽出する。
 * ドキュメントを単一の参照元（Single Source of Truth）とするため、lim explain が参照する @liminalia/lang の DIAGNOSTIC_DOCS はこのモジュールから生成される
 * （`npx tsx packages/cli/scripts/diagnostic-docs.ts` で再生成し、乖離がないことを test/explain.test.ts で検証する）。
 */
export interface DiagnosticDoc {
  /** 重要度（"エラー", "警告", "情報" など。「エラー、警告」のように複数並ぶ場合もある）。 */
  severity: string;
  /** 診断内容の概要（Markdown テーブル上の説明文。インラインコードのバッククォートはそのまま保持する）。 */
  summary: string;
  /** ドキュメント上の見出しパス（"9. 構文チェック / 確かめること / 構文" など）。 */
  section: string;
  /** テーブルの同一行に併記されている関連診断コード一覧。 */
  related: string[];
}

export function diagnosticDocsFromMarkdown(md: string): Record<string, DiagnosticDoc> {
  const out: Record<string, DiagnosticDoc> = {};
  const lines = md.split("\n");
  let h2 = "";
  let h3 = "";
  let group = "";
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) fence = !fence;
    if (fence) continue;
    if (line.startsWith("## ")) [h2, h3, group] = [line.slice(3).trim(), "", ""];
    else if (line.startsWith("### ")) [h3, group] = [line.slice(4).trim(), ""];
    else if (/^\*\*[^*]+\*\*$/.test(line.trim())) group = line.trim().slice(2, -2);
    if (!line.trimStart().startsWith("|")) continue;
    const header = cells(line);
    const codeAt = header.indexOf("code");
    // ヘッダー行の直後が Markdown テーブルの区切り行（|---|）である場合のみ対象とする
    if (codeAt < 0 || !/^\s*\|[\s|:-]+\|\s*$/.test(lines[i + 1] ?? "")) continue;
    const severityAt = header.indexOf("重さ");
    const summaryAt = header.length - 1;
    for (i += 2; i < lines.length && lines[i]!.trimStart().startsWith("|"); i++) {
      const row = cells(lines[i]!);
      const codes = [...(row[codeAt] ?? "").matchAll(/`([a-z][a-z0-9-]*)`/g)].map((m) => m[1]!);
      const severity = severityAt >= 0 ? (row[severityAt] ?? "") : "";
      // ルール形式の表（先頭列がルール名で重要度列がない表）では、先頭列の項目名を概要の先頭に付加する
      const summary = (codeAt > 0 && severityAt < 0 ? `${row[0]}: ${row[summaryAt]}` : (row[summaryAt] ?? "")).replace(/\\\|/g, "|");
      const section = [h2, h3, group].filter((x) => x !== "").join(" / ");
      for (const code of codes) {
        if (out[code]) continue;
        out[code] = { severity, summary, section, related: codes.filter((c) => c !== code) };
      }
    }
    i--;
  }
  return out;
}

/** Markdown テーブルの 1 行をセル配列に分割する（エスケープされた \| は区切りとして扱わない）。 */
function cells(line: string): string[] {
  const parts: string[] = [];
  let cur = "";
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") {
      cur += "\\|";
      i++;
    } else if (body[i] === "|") {
      parts.push(cur.trim());
      cur = "";
    } else cur += body[i];
  }
  parts.push(cur.trim());
  return parts;
}

/** 自動生成ファイル（packages/cli/src/diagnostic-docs.ts）の TypeScript ソースコードを生成する。 */
export function renderDiagnosticDocs(docs: Readonly<Record<string, DiagnosticDoc>>): string {
  const sorted = Object.fromEntries(Object.entries(docs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `// 自動生成ファイル（直接編集しないこと）。docs/design/format.md の診断コード一覧から npx tsx packages/cli/scripts/diagnostic-docs.ts で再生成する。
import type { DiagnosticDoc } from "./diagnostic-docs-source.ts";

export const DIAGNOSTIC_DOCS: Readonly<Record<string, DiagnosticDoc>> = ${JSON.stringify(sorted, null, 2)};
`;
}
