import type { AiEnv } from "../model/agent-mode.ts";
import type { StudioApp } from "./context.ts";

/** 現在の画面状態から AI 利用可否の判定条件を構築する（model/agent-mode.ts の aiAvailable / phoneAgentsAvailable 用。lan は ?lan=1 で接続したスマートフォンを示す）。 */
export function aiEnv(app: Pick<StudioApp, "store" | "tools">): AiEnv {
  return { restricted: app.store.project.peek()?.restricted === true, mobile: !!app.tools.env.mobile, lan: new URLSearchParams(location.search).get("lan") === "1" };
}
