import { STANDARD_TEMPLATES } from "./index.ts";
import { STANDARD_SCREENS } from "./rules.ts";

/**
 * テンプレートでカスタマイズ可能な標準画面のリファレンス表生成（docs/screens.md および英語版の <!-- screen-templates:start/end --> 区間用）。
 * packages/web/scripts/screen-catalog.ts がドキュメント更新に使用し、test/screen-catalog.test.ts が実装との一致を検証する（ランタイム非依存・DOM 不使用）。
 */

/** 各画面テンプレートの表示名（ドキュメント表の見出し用）。 */
const NAMES: Readonly<Record<string, { ja: string; en: string }>> = {
  confirm: { ja: "確認", en: "Confirmation" },
  menu: { ja: "メニュー", en: "Menu" },
  help: { ja: "操作説明", en: "Controls help" },
  ending: { ja: "エンディング画面", en: "Ending screen" },
  choice: { ja: "選択肢", en: "Choices" },
  saveload: { ja: "セーブとロード", en: "Save and load" },
  backlog: { ja: "バックログ", en: "Log" },
  title: { ja: "タイトル", en: "Title" },
  config: { ja: "コンフィグ", en: "Settings" },
};

const code = (s: string) => `\`${s}\``;

/** テンプレート HTML 文字列から data-part 名と data-version 番号の一覧を抽出する。 */
export function templateParts(html: string): { part: string; version: number }[] {
  return [...html.matchAll(/<template\b[^>]*\bdata-part="([\w-]+)"[^>]*\bdata-version="(\d+)"/g)].map((m) => ({ part: m[1]!, version: Number(m[2]) }));
}

/** テンプレート対応画面の一覧表を Markdown 形式で生成する。 */
export function screenTemplatesMarkdown(lang: "ja" | "en"): string {
  const sep = lang === "ja" ? "、" : ", ";
  const rules = STANDARD_SCREENS;
  const head = lang === "ja" ? ["画面", "ui.templates のキー", "部品（バージョン）", "押すと起きること（data-role）", "値（data-field、data-if、data-attr-*）"] : ["Screen", "Key in ui.templates", "Parts (version)", "Actions (data-role)", "Values (data-field, data-if, data-attr-*)"];
  const rows = Object.keys(STANDARD_TEMPLATES).map((id) => {
    const r = rules[id]!;
    const parts = templateParts(STANDARD_TEMPLATES[id]!).map((p) => `${code(p.part)} ${p.version}`);
    // menu 画面は全システムアクション名を role として受け付けるため、個別列挙せず SYSTEM_ACTIONS としてまとめて表記する
    const roles = id === "menu" ? [lang === "ja" ? "システムの操作の名前（`SYSTEM_ACTIONS`）" : "system action names (`SYSTEM_ACTIONS`)", ...r.roles.filter((x) => x === "close" || x === "open").map(code)] : r.roles.map(code);
    const cells = [NAMES[id]?.[lang] ?? id, code(id), parts.join(sep), roles.join(sep), r.fields.map(code).join(sep)];
    return `| ${cells.join(" | ")} |`;
  });
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows].join("\n");
}

/** ドキュメント内のマーカー間を最新のテンプレート一覧表で置換して返す（マーカーが無い場合は null）。 */
export function withScreenTemplates(doc: string, lang: "ja" | "en"): string | null {
  const start = "<!-- screen-templates:start -->";
  const end = "<!-- screen-templates:end -->";
  const a = doc.indexOf(start);
  const b = doc.indexOf(end);
  if (a < 0 || b < a) return null;
  return `${doc.slice(0, a + start.length)}\n${screenTemplatesMarkdown(lang)}\n${doc.slice(b)}`;
}
