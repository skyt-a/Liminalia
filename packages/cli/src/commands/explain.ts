import { DIAGNOSTIC_CODES_EN, typoDistance } from "@liminalia/lang";
import { DIAGNOSTIC_DOCS } from "../diagnostic-docs.ts";
import { DIAGNOSTIC_EXAMPLES } from "../diagnostic-examples.ts";

const SEVERITY_EN: Readonly<Record<string, string>> = { エラー: "error", 警告: "warning", 情報: "info" };

/** フォーマット仕様ドキュメント（docs/design/format.md）の公式 Web URL。リポジトリ外で CLI を利用するユーザーにも参照先として案内する。 */
const FORMAT_DOC = "https://liminalia.skyta.dev/docs/design/format/";
const FORMAT_DOC_EN = "https://liminalia.skyta.dev/en/docs/design/format/";

/** 重大度の日本語表記を英語に変換する（例: "エラー、警告" → "error, warning"）。 */
function severityEn(text: string): string {
  return text
    .split("、")
    .map((s) => SEVERITY_EN[s.trim()] ?? s.trim())
    .join(", ");
}

/** 定義済みの全診断コード一覧を返す（日本語ドキュメント表と英語定義の両方を統合）。 */
export function knownCodes(): string[] {
  return [...new Set([...Object.keys(DIAGNOSTIC_DOCS), ...Object.keys(DIAGNOSTIC_CODES_EN)])].sort();
}

/** 編集距離が近い既知の診断コードを探す（タイポ時の候補提示用）。 */
export function nearCode(code: string): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const c of knownCodes()) {
    const d = typoDistance(code, c);
    if (d < bestDistance) [best, bestDistance] = [c, d];
  }
  return best !== null && bestDistance <= Math.max(2, Math.floor(code.length / 3)) ? best : null;
}

/** 指定した診断コードの詳細説明テキスト（重大度、概要、悪い例と修正例、ドキュメント節、関連コード）を生成する。未知のコードなら null を返す。 */
export function explainText(code: string, language: "ja" | "en" = "ja"): string | null {
  const doc = DIAGNOSTIC_DOCS[code];
  const en = DIAGNOSTIC_CODES_EN[code];
  if (!doc && !en) return null;
  const example = DIAGNOSTIC_EXAMPLES[code];
  const indent = (text: string) =>
    text
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n");
  const out: string[] = [];
  if (language === "en") {
    out.push(`${code}${doc?.severity ? ` (${severityEn(doc.severity)})` : ""}`, en ?? doc!.summary);
    if (example) out.push("", "Example:", indent(example.bad), "Fixed:", indent(example.good));
    if (doc) out.push("", `Docs: ${FORMAT_DOC_EN}, section ${doc.section.split(".")[0]}`);
    if (doc && doc.related.length > 0) out.push(`Related: ${doc.related.join(", ")}`);
    return out.join("\n");
  }
  out.push(`${code}${doc?.severity ? `（${doc.severity}）` : ""}`, doc?.summary ?? en!);
  if (example) out.push("", "書き方の例:", indent(example.bad), "直した形:", indent(example.good));
  if (doc) out.push("", `資料: ${FORMAT_DOC} の「${doc.section.split(" / ").join("」の「")}」`);
  if (doc && doc.related.length > 0) out.push(`同じ表の行の code: ${doc.related.join("、")}`);
  return out.join("\n");
}

/**
 * lim explain [コード] [--lang en] — 診断コードの説明・具体例・修正方法を表示する。コード省略時は全一覧を表示し、プロジェクト外でも実行できる。
 * 未知のコードが指定された場合は綴りの近い候補を提示して false を返す。
 */
export function runExplain(code: string | undefined, language: "ja" | "en" = "ja"): boolean {
  if (code === undefined) {
    for (const c of knownCodes()) {
      const doc = DIAGNOSTIC_DOCS[c];
      console.log(`${c.padEnd(28)} ${language === "en" ? (DIAGNOSTIC_CODES_EN[c] ?? "") : (doc?.summary ?? DIAGNOSTIC_CODES_EN[c] ?? "")}`);
    }
    return true;
  }
  const text = explainText(code, language);
  if (text !== null) {
    console.log(text);
    return true;
  }
  const near = nearCode(code);
  console.error(language === "en" ? `lim explain: there's no code ${code}${near ? ` (did you mean ${near}?)` : ""}` : `lim explain: ${code} という code はありません${near ? `（${near} のことですか？）` : ""}`);
  return false;
}
