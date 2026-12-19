import { STUDIO_PLUGIN_API, STUDIO_PLUGIN_HEADER } from "../protocol.ts";
import type { StudioContext, StudioServerInit } from "../plugin.ts";
import { ApiError, readStream, languageHeader } from "./api.ts";

/** Studio プラグイン画面に渡す、該当プラグイン専用の開発サーバー API クライアント（`ctx.server` / `ctx.stream`）を生成する。 */
export function pluginServer(plugin: string | null): Pick<StudioContext, "server" | "stream"> {
  const call = async (path: string, init: StudioServerInit, accept: string): Promise<Response> => {
    if (plugin === null) throw new Error("この画面はプロジェクトのプラグインのものではないため、開発サーバー側の API を呼べません");
    if (!path.startsWith("/")) throw new Error(`パスは / で始めます: ${path}`);
    // Studio の表示言語ヘッダーを付与し、サーバー側のエラーメッセージ言語も揃える
    const headers: Record<string, string> = { ...languageHeader(), [STUDIO_PLUGIN_HEADER]: "1", Accept: accept };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${STUDIO_PLUGIN_API}/${plugin}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new ApiError(res.status, typeof data?.error === "string" ? data.error : `${res.status}`);
    }
    return res;
  };

  return {
    async server<T>(path: string, init: StudioServerInit = {}): Promise<T> {
      const res = await call(path, init, "application/json");
      const text = await res.text();
      return (text === "" ? undefined : JSON.parse(text)) as T;
    },
    stream<T>(path: string, init: StudioServerInit = {}): AsyncIterable<T> {
      return {
        async *[Symbol.asyncIterator]() {
          // イテレータを抜けた際は即座に `fetch` を中断し、サーバー側ハンドラの `req.signal` へ伝播させる
          const abort = new AbortController();
          const stop = () => abort.abort();
          if (init.signal?.aborted) return;
          init.signal?.addEventListener("abort", stop);
          try {
            const res = await call(path, { ...init, signal: abort.signal }, "application/x-ndjson");
            yield* readStream<T>(res);
          } catch (e) {
            // 呼び出し側からの明示的な中断（abort）時は例外にせず正常終了する
            if (abort.signal.aborted && !(e instanceof ApiError)) return;
            throw e;
          } finally {
            init.signal?.removeEventListener("abort", stop);
            abort.abort();
          }
        },
      };
    },
  };
}
