import { forwardClass, forwardFunction } from "./host.ts";
import type * as Running from "@liminalia/editor/running";
import type * as Server from "@liminalia/studio/server-plugin";

/**
 * Studio 開発サーバー拡張プラグイン（プラグインの "./studio-server" エントリ）向け API 定義。
 * 定義ヘルパーと型を公開し、StudioServerError および findRunningStudio は開発サーバー側のホスト実装へ転送する。
 */

/** Studio 開発サーバープラグインを定義する型ヘルパー関数。 */
export function defineStudioServerPlugin(plugin: Server.StudioServerPlugin): Server.StudioServerPlugin {
  return plugin;
}

/** API ルートハンドラ内で投げると、指定の HTTP ステータスとメッセージでレスポンスを返す例外クラス。 */
export const StudioServerError = forwardClass<typeof Server.StudioServerError>("studio-server", "StudioServerError");
/** 指定プロジェクトを開いて稼働中の Studio（開発サーバー）インスタンスを検索する。 */
export const findRunningStudio = forwardFunction<typeof Running.findRunningStudio>("studio-server", "findRunningStudio");

export type { ConsultSession, StudioAgents, StudioRequest, StudioRoute, StudioServerContext, StudioServerPlugin } from "@liminalia/studio/server-plugin";
export type { AgentOption, AgentProtocol } from "@liminalia/editor/agent-types";
export type { RunningStudio } from "@liminalia/editor/running";
