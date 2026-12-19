import type { ServerResponse } from "node:http";
import type { StreamLine } from "../protocol.ts";
import { localizedError } from "./errors-en.ts";

/**
 * 長時間実行エンドポイントの応答を 1 行ずつ逐次送信する NDJSON ストリーミング補助（`application/x-ndjson`、各行は `StreamLine`）。
 * サーバープラグインのストリーミングルート（`plugin-host.ts`）やパフォーマンス計測（POST /profile）で使用し、クライアント側は `api.ts` の `readStream` で受信する。
 */

/** レスポンス送信完了前にクライアント接続が切断された際に発火する `AbortSignal` を生成する。 */
export function closeSignal(res: ServerResponse): AbortSignal {
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });
  return abort.signal;
}

/**
 * 例外オブジェクトから HTTP ステータスコードを取り出す（400〜599 の整数 `status` プロパティがあれば採用し、それ以外は 500）。
 * `@liminalia/studio` に直接依存しない外部プラグインでも `status` 付き Error を投げれば同様に扱われる。
 */
export function statusOf(e: unknown): number {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

/** 非同期イテレータの各要素を NDJSON で順次書き出す。クライアント切断時はイテレータをクローズ（`finally` 実行）し、例外発生時は `error` 行を返して 500 系なら `onError` にも通知する。 */
export async function streamLines(res: ServerResponse, items: AsyncIterable<unknown>, signal: AbortSignal, onError: (e: unknown) => void): Promise<void> {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.flushHeaders();
  const line = (l: StreamLine) => res.write(`${JSON.stringify(l)}\n`);
  const it = items[Symbol.asyncIterator]();
  try {
    while (!signal.aborted) {
      const next = await it.next();
      if (next.done) break;
      line({ event: next.value });
    }
  } catch (e) {
    if (!signal.aborted) {
      const status = statusOf(e);
      if (status >= 500) onError(e);
      line({ error: localizedError(res, e instanceof Error ? e.message : String(e)), status });
    }
  } finally {
    if (signal.aborted) await it.return?.().catch(() => undefined);
    res.end();
  }
}
