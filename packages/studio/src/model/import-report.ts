import type { ImportReportKind, ImportReportSummary } from "../protocol.ts";

/** プロジェクト直下（またはシナリオ親フォルダ）に出力されるインポートレポートのファイル名とインポート元種別の対応一覧。 */
export const IMPORT_REPORT_FILES: readonly { readonly file: string; readonly kind: ImportReportKind }[] = [
  { file: "import-report.md", kind: "tyrano" },
  { file: "renpy-import-report.md", kind: "renpy" },
  { file: "ink-import-report.md", kind: "ink" },
  { file: "yarn-import-report.md", kind: "yarn" },
  { file: "twine-import-report.md", kind: "twine" },
];

type Section = "none" | "manual" | "errors" | "mismatch" | "unmapped" | "generic" | "missingAssets" | "assets";

const MORE_RE = /^ほか\s*(\d+)\s*件$/;
const COUNT_TAIL_RE = /:\s*(\d+)\s*$/;

function classifyH2(heading: string): Section {
  if (heading === "手作業が必要な箇所") return "manual";
  if (heading === "構文エラー" || heading === "コマンドのチェックエラー" || heading === "命令の検査エラー") return "errors";
  if (heading.startsWith("本文の不一致")) return "mismatch";
  if (heading.startsWith("対応表に無いタグとコマンド")) return "unmapped";
  if (heading.startsWith("未対応のタグ")) return "generic";
  if (heading === "素材") return "assets";
  return "none";
}

function classifyH3(heading: string, parent: Section): Section {
  if (parent !== "assets") return "none";
  if (heading === "インポート元に見つからなかった素材" || heading.startsWith("インポート元のフォルダ外を指していた素材")) {
    return "missingAssets";
  }
  return "none";
}

function trailingCount(bullet: string): number {
  const m = COUNT_TAIL_RE.exec(bullet);
  if (!m) return 1;
  const n = Number.parseInt(m[1]!, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/**
 * インポートレポート（`import-report.md` / `<kind>-import-report.md`）の Markdown を解析し、
 * 手動対応項目・エラー・未対応タグ・不足素材の残件数と先頭項目の抜粋を抽出する。
 * AI が対応完了した箇条書き項目をレポートから削除した際も残件数が正しく減るよう、冒頭の集計表ではなく各セクションの箇条書き行を直接数える。
 */
export function parseImportReport(file: string, kind: ImportReportKind, markdown: string, maxItems = 10): ImportReportSummary {
  let h2: Section = "none";
  let section: Section = "none";

  const manual: string[] = [];
  const errors: string[] = [];
  const mismatches: string[] = [];
  const unmapped: { text: string; count: number }[] = [];
  const generic: { text: string; count: number }[] = [];
  const missingAssets: string[] = [];
  let extraCount = 0;

  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("## ")) {
      h2 = classifyH2(line.slice(3).trim());
      section = h2;
      continue;
    }
    if (line.startsWith("### ")) {
      section = classifyH3(line.slice(4).trim(), h2);
      continue;
    }
    if (!line.startsWith("- ")) continue;
    const item = line.slice(2).trim();
    if (!item) continue;

    const more = MORE_RE.exec(item);
    if (more && section !== "none" && section !== "assets") {
      extraCount += Number.parseInt(more[1]!, 10);
      continue;
    }

    switch (section) {
      case "manual":
        manual.push(item);
        break;
      case "errors":
        errors.push(item);
        break;
      case "mismatch":
        mismatches.push(`本文の不一致: ${item}`);
        break;
      case "unmapped":
        unmapped.push({ text: `未対応: ${item}`, count: trailingCount(item) });
        break;
      case "generic":
        generic.push({ text: `未対応タグ: ${item}`, count: trailingCount(item) });
        break;
      case "missingAssets":
        missingAssets.push(`不足素材: ${item}`);
        break;
      case "assets":
        if (item.startsWith("素材はコピーしていません")) missingAssets.push(item);
        break;
      default:
        break;
    }
  }

  const unmappedTotal = unmapped.reduce((sum, x) => sum + x.count, 0);
  // TyranoScript の未定義汎用タグ（@タグ名）は構文チェックエラー側にも計上されるため、エラーが存在する場合は件数の二重計上を避ける
  const genericTotal = errors.length > 0 ? 0 : generic.reduce((sum, x) => sum + x.count, 0);
  const count = manual.length + errors.length + mismatches.length + unmappedTotal + genericTotal + missingAssets.length + extraCount;

  const items = [
    ...manual,
    ...errors,
    ...mismatches,
    ...unmapped.map((x) => x.text),
    ...generic.map((x) => x.text),
    ...missingAssets,
  ].slice(0, maxItems);

  return { file, kind, count, items };
}
