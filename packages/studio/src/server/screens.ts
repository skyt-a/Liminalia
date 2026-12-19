import type { ScreenTemplateRules } from "@liminalia/lang";
import type { ScreenInfo } from "../protocol.ts";

/**
 * 標準画面一覧とプレビュー可否テーブル（GET /screens、Studio の「ゲームの画面」タブ用）。
 * Studio サーバーはクライアント描画層を直接 import しないため、起動元（`web/vite.config.ts`・スマホ版 Service Worker）から `@liminalia/web` の `screenPreviewTable` を注入する。
 */
let table: readonly ScreenInfo[] = [];

export function setScreenTable(next: readonly ScreenInfo[]): void {
  table = next;
}

export function screenTable(): readonly ScreenInfo[] {
  return table;
}

/**
 * 標準画面のテンプレート規則（`ui.templates` の構文チェック・パーツコピー用、`@liminalia/web/screen-rules` の `screenTemplateRules`）。
 * 起動元（`web/vite.config.ts`・スマホ版 Service Worker・`lim mcp`）から注入する（`lim check` と同一の診断結果を出すために必須）。
 */
let rules: ScreenTemplateRules | null = null;

export function setScreenTemplateRules(next: ScreenTemplateRules): void {
  rules = next;
}

export function screenTemplateRules(): ScreenTemplateRules | null {
  return rules;
}
