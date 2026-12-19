import { SCRIPT_FORMAT } from "@liminalia/lang";

/**
 * 新規プロジェクト作成時の設定ファイル初期化ユーティリティ（lim new およびモバイル版 Studio の新規作成で共通利用。fs 非依存でブラウザでも動作）。
 */

/**
 * 設定用 JSON Schema（packages/project/schemas）の公開ベース URL（site/scripts/prepare-schemas.mjs が配置）。
 * 新規作成する liminalia.json、cast.json、および lim i18n が生成する翻訳ファイルの先頭 "$schema" に設定し、VS Code 拡張未導入のエディタや AI ツールでも補完できるようにする。
 */
export const SCHEMA_BASE_URL = "https://liminalia.skyta.dev/schemas/";

/** 指定した設定種別の JSON Schema URL を返す。 */
export function schemaUrl(name: "liminalia" | "cast" | "lang"): string {
  return `${SCHEMA_BASE_URL}${name}.schema.json`;
}

/**
 * テンプレート（templates/default 等）から新規プロジェクト用の liminalia.json オブジェクトを生成する。
 * 先頭に $schema、id、title、version（テンプレートにある場合）、format（現行の SCRIPT_FORMAT）をこの順で配置し、テンプレートの各項目とマージする。
 * format が省略されたプロジェクトはフォーマットバージョン 1 として扱われる。
 */
export function newProjectConfig(template: Readonly<Record<string, unknown>>, o: { id: string; title: string }): Record<string, unknown> {
  const head = { $schema: schemaUrl("liminalia"), id: o.id, title: o.title, ...(template.version !== undefined ? { version: template.version } : {}), format: SCRIPT_FORMAT };
  return { ...head, ...template, ...head };
}

/**
 * JSON テキストの先頭に "$schema" プロパティを挿入する（既に "$schema" がある場合はそのまま返す）。既存のキー順やインデントを保ち、最初の { の直後に行を追加する。
 */
export function withSchemaText(raw: string, url: string): string {
  const json = JSON.parse(raw) as Record<string, unknown>;
  if (!json || typeof json !== "object" || Array.isArray(json) || "$schema" in json) return raw;
  const m = /^\{\r?\n([ \t]*)/.exec(raw);
  const empty = Object.keys(json).length === 0;
  return m && !empty ? raw.replace(/^\{(\r?\n)([ \t]*)/, (_, nl: string, indent: string) => `{${nl}${indent}"$schema": ${JSON.stringify(url)},${nl}${indent}`) : `${JSON.stringify({ $schema: url, ...json }, null, 2)}\n`;
}
