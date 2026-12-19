import type { AgentTaskView } from "../protocol.ts";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { gameUrl } from "./game-origin.ts";
import { S } from "./strings.ts";

/**
 * AI 提案（作業コピー）を用いたテストプレイ起動ユーティリティ。
 * ゲーム画面はプレイヤー側オリジンで開き、提案のシナリオは作業コピーから取得する（`GET agents/draft`）。
 * レビューカードの「ここからテストプレイ」では、作業コピー内の指定行（または数行前の区切り）から開始する一時セーブデータを
 * 開発サーバーで生成し（`POST agents/play`）、`?play=1&draft=<id>&from=<一時セーブID>&start=<シーン>` で起動する。
 */

/**
 * テストプレイ用プレイヤー URL を組み立てる。`draft` が null の場合は現在のプロジェクト本体を実行する。
 * 開始位置は `target` 指定があれば該当シーン、なければ「はじめから」となり、`start`（`ファイル` または `ファイル#ラベル`）を渡した場合はそちらを優先する（並列比較ビュー用）。
 * `from` を渡した場合はサーバーに一時保存された指定行直前のセーブ状態から開始する。
 */
export function playUrl(draft: string | null, target?: AgentTaskView["target"], autostart = false, entry?: string, start?: string, from?: string): string {
  const q = new URLSearchParams({ play: "1" });
  // 並列比較等で埋め込む際は「クリックで開始」オーバーレイを省略して即時開始させる
  if (autostart) q.set("autostart", "1");
  if (draft) q.set("draft", draft);
  if (from) q.set("from", from);
  if (start) q.set("start", start);
  else if (target) q.set("start", target.label ? `${target.file}#${target.label}` : target.file);
  else if (entry) q.set("start", entry);
  return gameUrl(`/?${q}`);
}

export interface DraftPlayHost {
  api: Pick<Api, "agentPlay">;
  notify(text: string): void;
  /** テストプレイ画面を開くコールバック（プレイヤーの `?play=1&...` クエリを受け取る。省略時は新規ブラウザタブで開く）。 */
  openPlay?(query: URLSearchParams): void;
}

/**
 * 提案の作業コピーを使って指定箇所からの「ここからテストプレイ」を起動する。
 * 指定行（または直前の区切り）からの一時セーブをサーバーで生成して開き、途中開始できない行（`@define` 内など）はシーン先頭から開始する。
 */
export async function playDraft(host: DraftPlayHost, task: Pick<AgentTaskView, "id" | "target">, at?: { file: string; line?: number }): Promise<void> {
  try {
    const res = await host.api.agentPlay(task.id, at);
    const q = new URLSearchParams({ draft: task.id });
    if (res.from) q.set("from", res.from);
    if (res.start) q.set("start", res.start);
    if (!res.from && (at?.line !== undefined || task.target?.line !== undefined)) {
      const fallback = res.start.includes("#") ? `#${res.start.split("#")[1]}` : `${res.file}.lim`;
      host.notify(S.nav.playFallback(fallback));
    }
    if (host.openPlay) host.openPlay(q);
    else window.open(playUrl(task.id, task.target, false, undefined, res.start, res.from ?? undefined), "liminalia-play");
  } catch (e) {
    host.notify(S.nav.playFailed(errorText(e)));
  }
}
