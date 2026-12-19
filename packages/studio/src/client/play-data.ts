import { PLAY_DATA_PAGE, type PlayDataCleared } from "../protocol.ts";
import { gameOrigin, gameUrl } from "./game-origin.ts";

/**
 * 「テストプレイのセーブデータを削除…」（メニューおよび `⌘K` コマンド）。
 * テストプレイはゲーム用オリジン上で動作するため、同オリジンの専用ページ（`@liminalia/web` の `play-data.html`）を非表示 iframe で開いてストレージ削除を実行し、削除キー数を受け取る。
 * デスクトップ版 Studio のアプリケーションメニューにも同等の項目がある（`studio-desktop` の `projects.ts`、テストプレイウィンドウを閉じてから削除）。
 */

const TIMEOUT = 15_000;

export function clearGamePlayData(projectId: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    const done = (fn: () => void) => {
      clearTimeout(timer);
      window.removeEventListener("message", listen);
      frame.remove();
      fn();
    };
    const listen = (e: MessageEvent<PlayDataCleared>) => {
      if (e.source !== frame.contentWindow || e.origin !== gameOrigin() || e.data?.type !== "liminalia:play-data-cleared") return;
      const { count, error } = e.data;
      done(() => (count === null ? reject(new Error(error ?? "")) : resolve(count)));
    };
    const timer = setTimeout(() => done(() => reject(new Error("timeout"))), TIMEOUT);
    window.addEventListener("message", listen);
    frame.src = gameUrl(`${PLAY_DATA_PAGE}?${new URLSearchParams({ project: projectId })}`);
    document.body.append(frame);
  });
}
