import { createEffect } from "solid-js";
import type { AgentTaskView } from "../protocol.ts";
import { S } from "./strings.ts";

/**
 * AI の思考過程（thought イベント）の折りたたみ表示コンポーネント。
 * 実行中は展開状態で最新の思考テキスト末尾へ自動追従し、完了後は折りたたんで後から振り返れるようにする。
 * 匿名比較（マスク）中はモデル名や固有の口調が露出するのを防ぐため呼び出し側で非表示にする。
 */

/** 直近の思考イベントのテキストを返す（存在しない場合は `""`）。 */
export function lastThoughtOf(t: Pick<AgentTaskView, "events">): string {
  for (let i = t.events.length - 1; i >= 0; i--) {
    const e = t.events[i]!;
    if (e.type === "thought" && e.text.trim()) return e.text.trim();
  }
  return "";
}

/** すべての思考イベントのテキストを連結して返す（存在しない場合は `""`）。 */
export function allThoughtsOf(t: Pick<AgentTaskView, "events">): string {
  const parts: string[] = [];
  for (const e of t.events) {
    if (e.type === "thought" && e.text.trim()) parts.push(e.text.trim());
  }
  return parts.join("\n\n");
}

export function ThoughtBox(props: { text: string; live: boolean }) {
  let body: HTMLDivElement | undefined;
  let stick = true;
  createEffect(
    () => (props.live ? props.text : ""),
    (text) => {
      if (text && body && stick) body.scrollTop = body.scrollHeight;
    },
  );
  return (
    <details class={["agent-thought", { "is-live": props.live }]} open={props.live}>
      <summary class="agent-thought-head">{S.agents.thought}</summary>
      <div
        class="agent-thought-body"
        ref={body}
        onScroll={() => {
          if (body) stick = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
        }}
      >
        {props.text}
      </div>
    </details>
  );
}
