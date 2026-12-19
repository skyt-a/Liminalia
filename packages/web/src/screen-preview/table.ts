/**
 * 標準画面一覧を Node 環境から参照するためのエントリポイント（`lim shot --screens` や MCP の `list_screens` / `screen_shot` が使用）。
 * DOM 依存モジュールを含まず、ビルド成果物にもバンドルされない。
 */
export { screenPreviewTable } from "./samples.ts";
export { SYSTEM_SCREEN_VARS } from "../system/screen-catalog.ts";
