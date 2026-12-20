import { STUDIO_LANGUAGE_HEADER } from "@liminalia/studio/protocol";
import { english, mobileErrorEn } from "../lang.ts";
import { MOBILE_API, type PluginBundle, type PluginDecision, type PluginsInfo, type SaveProblem, type SessionInfo } from "../protocol.ts";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  // 英語 UI 表示時は、Service Worker 内の開発サーバーが返すエラーメッセージも英語で要求する
  const headers: Record<string, string> = english ? { [STUDIO_LANGUAGE_HEADER]: "en" } : {};
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`${MOBILE_API}${path}`, init);
  } catch (e) {
    // Service Worker が停止しており通信できない場合などはオフライン種別のエラーとして投げる
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { kind: "offline" });
  }
  // レスポンスボディが JSON でない場合は HTTP ステータスコードをエラーメッセージとする
  const data = (await res.json().catch(() => null)) as { error?: string; kind?: string; retryAt?: number | null } | null;
  const error = data?.error ?? `${res.status}`;
  // kind と retryAt をエラーオブジェクトに付与し、./problem.ts で画面表示文言と復旧アクションに変換する
  if (!res.ok) throw Object.assign(new Error(english ? mobileErrorEn(error) : error), { status: res.status, kind: data?.kind ?? null, retryAt: data?.retryAt ?? null });
  return data as T;
}

export const mobileApi = {
  editor: () => call<{ folderSession: string; draftScope: string }>("GET", "/editor"),
  session: () => call<SessionInfo>("GET", "/session"),
  openSample: () => call<{ ok: true }>("POST", "/open-sample", {}),
  openFolder: () => call<{ ok: true }>("POST", "/open-folder", {}),
  rescan: (all: boolean) => call<{ changed: number }>("POST", `/rescan${all ? "?all=1" : ""}`, {}),
  plugins: () => call<PluginsInfo>("GET", "/plugins"),
  pluginConsent: (decision: PluginDecision) => call<{ ok: true }>("POST", "/plugins/consent", decision),
  saveBundle: (bundle: PluginBundle) => call<{ error: string | null }>("POST", "/plugins/bundle", bundle),
  bundleFailed: (stamp: string) => call<{ ok: true }>("POST", "/plugins/bundle-failed", { stamp }),
  saving: () => call<{ problem: SaveProblem | null }>("GET", "/saving"),
  flush: () => call<{ problem: SaveProblem | null }>("POST", "/flush", {}),
};
