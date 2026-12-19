import type { StageMessage } from "../../protocol.ts";

type Show = Extract<StageMessage, { type: "liminalia:stage-show" }>;
type Preview = Show | Extract<StageMessage, { type: "liminalia:stage-still" }>;

/**
 * プレビューが本文を再解析している間は次の下書きを 1 件だけ保持する。
 * 通常の移動・静止画・連続再生は即座に送る。応答しない拡張画面でも停止させない。
 */
export function draftQueue(post: (msg: Preview) => void) {
  let sent: string | undefined;
  let sentAt = 0;
  let next: Show | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    next = undefined;
    sent = undefined;
  }
  function send(msg: Preview) {
    if (msg.type === "liminalia:stage-show" && msg.draft && msg.source && !msg.sequence) {
      if (sent !== undefined) {
        next = msg;
        timer ??= setTimeout(advance, Math.max(0, 250 - (performance.now() - sentAt)));
        return;
      }
      sent = msg.source;
      sentAt = performance.now();
    } else reset();
    post(msg);
  }
  function advance() {
    const queued = next;
    reset();
    if (queued) send(queued);
  }
  return {
    send,
    reset,
    /** 表示がすでに古いときは、変数や現在地を巻き戻さない。 */
    shown(source?: string): boolean {
      if (sent === undefined) return true;
      if (sent !== source) return false;
      const latest = !next;
      advance();
      return latest;
    },
    flush() {
      if (next) advance();
    },
  };
}
