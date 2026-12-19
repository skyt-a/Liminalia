/** AI アシスタント向けの Studio インストール・MCP 接続手順の英語版エンドポイント（/en/setup.md、本文は data/setup.ts）。 */
import type { APIRoute } from "astro";
import { markdownResponse } from "../../data/markdown";
import { setupMarkdown } from "../../data/setup";

export const GET: APIRoute = () => markdownResponse(setupMarkdown("en"));
