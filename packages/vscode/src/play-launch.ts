import { PLAY_FROM_ROUTE, STUDIO_API, type PlayFromOffer } from "@liminalia/editor/protocol";
import type { PlayFromResult } from "./play-from.ts";

/**
 * 「ここからテストプレイ」で開くプレイヤー URL を構築する（VS Code API 非依存のモジュール）。
 * 言語サーバーが構築したセーブデータ（PlayFromResult）を Studio 開発サーバーへ送信し（POST STUDIO_API/play-from）、
 * 返された中継ページ（localStorage にセーブを書き込んでから `/?play=1&from=<id>&start=<シーン>` へ遷移する）を開く。
 * 送信に失敗した場合（非対応の古い開発サーバーなど）やセーブデータがない場合は、シーン先頭から変数を初期値にして
 * カーソル行のページまで早送りする URL（`?start=&skip=`）にフォールバックする。
 */

/** カーソル行からのテストプレイ開始位置（言語サーバーの liminalia/playTarget リクエストの応答）。 */
export interface PlayAt {
  root: string;
  /** シナリオ名（拡張子なし）。 */
  file: string;
  /** 開始シーン指定（`ファイル#ラベル`、最初のラベルより前の行なら `ファイル`）。 */
  start: string;
  /** シーン先頭からカーソル行までにスキップするページ数。 */
  skip: number;
}

/** シーン先頭から開始してカーソル行のページまで早送りするプレイヤー URL を組み立てる。 */
export function playerUrl(studio: { url: string }, at: Pick<PlayAt, "start" | "skip">): string {
  return `${studio.url}/?start=${encodeURIComponent(at.start)}&skip=${at.skip}`;
}

/** ブラウザで開くプレイヤー URL と、セーブデータを開発サーバーへ引き渡せたかどうかを返す。 */
export async function playUrl(studio: { url: string }, at: PlayAt, built: PlayFromResult | null, fetchImpl: typeof fetch = fetch): Promise<{ url: string; handedOver: boolean }> {
  if (built) {
    try {
      const offer: PlayFromOffer = { save: built.save, file: at.file, line: built.line };
      const res = await fetchImpl(`${studio.url}${STUDIO_API}${PLAY_FROM_ROUTE}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(offer) });
      const id = res.ok ? ((await res.json()) as { id?: unknown }).id : undefined;
      if (typeof id === "string") {
        const q = new URLSearchParams({ id, start: at.start, skip: String(at.skip) });
        return { url: `${studio.url}${STUDIO_API}${PLAY_FROM_ROUTE}?${q}`, handedOver: true };
      }
    } catch {
      // 開発サーバーへの送信に失敗した場合は早送り URL にフォールバックする
    }
  }
  return { url: playerUrl(studio, at), handedOver: false };
}
