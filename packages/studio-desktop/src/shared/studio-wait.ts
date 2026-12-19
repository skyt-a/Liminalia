/**
 * プロジェクトウィンドウで Studio 画面へ遷移する前に、開発サーバーの `STUDIO_API/project` が応答可能になるまでポーリング待機するロジック。
 *
 * 初回オープン時（新規作成直後など）は開発サーバー起動後も Vite の依存事前バンドルやプロジェクト読み込みに 10 秒以上かかる場合があるため、
 * 固定時間で打ち切ってエラー画面に落とすのではなく、開発サーバーが生存している限り短いタイムアウト付きリクエストを繰り返して応答完了次第すぐ開く。
 * 待機を終了するのは、ウィンドウクローズやサーバー再起動（`alive()` が false）またはサーバーが明示的な HTTP エラー応答を返した場合のみ。
 */

/** 待機結果。ready は Studio 画面への遷移可能、failed は開発サーバーが HTTP エラーを返した状態（status とエラーメッセージ付き）。 */
export type StudioWait = { kind: "ready" } | { kind: "failed"; status: number; error: string | null };

/** ポーリングで使用する最小限の fetch 関数シグネチャ（単体テストでのモック差し替え用）。 */
export type StudioFetch = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface StudioWaitOptions {
  fetch: StudioFetch;
  /** 待機を継続すべきかを返すコールバック（ウィンドウクローズや開発サーバー再起動時は false）。 */
  alive(): boolean;
  /** 1 回のリクエストあたりのタイムアウト時間（ミリ秒。超過時は中断してリトライする）。 */
  attemptMs?: number;
  /** 接続失敗またはタイムアウト後に次のリクエストを送るまでの待機間隔（ミリ秒）。 */
  retryMs?: number;
  /** 待機開始からこの時間（ミリ秒）を経過した際に `onSlow` を一度だけ呼び出すしきい値（ログ記録や UI 案内用）。 */
  slowMs?: number;
  onSlow?(waited: number): void;
  /** 現在時刻取得関数（テスト用モック差し替え可）。 */
  now?(): number;
  sleep?(ms: number): Promise<void>;
}

export const STUDIO_ATTEMPT_MS = 15_000;
export const STUDIO_RETRY_MS = 500;
export const STUDIO_SLOW_MS = 10_000;

/** `url`（`STUDIO_API/project`）が正常応答するまでポーリング待機する（`alive()` が false になった場合は null を返す）。 */
export async function waitForStudio(url: string, o: StudioWaitOptions): Promise<StudioWait | null> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  let told = false;
  while (o.alive()) {
    try {
      const r = await o.fetch(url, { signal: AbortSignal.timeout(o.attemptMs ?? STUDIO_ATTEMPT_MS) });
      if (r.ok) return { kind: "ready" };
      // サーバーエラー応答の JSON ボディに error メッセージが含まれていれば抽出して返す
      const body = (await r.json().catch(() => null)) as { error?: unknown } | null;
      return { kind: "failed", status: r.status, error: typeof body?.error === "string" ? body.error : null };
    } catch {
      // 接続失敗またはタイムアウト時は、開発サーバーが稼働中である限り次のループで再試行する
    }
    if (!told && o.onSlow && now() - started >= (o.slowMs ?? STUDIO_SLOW_MS)) {
      told = true;
      o.onSlow(now() - started);
    }
    if (!o.alive()) break;
    await sleep(o.retryMs ?? STUDIO_RETRY_MS);
  }
  return null;
}
