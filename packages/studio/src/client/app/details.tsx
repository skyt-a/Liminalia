import { For, Show } from "solid-js";
import type { Diagnostic } from "@liminalia/lang";
import { diagnosticText } from "../diagnostic-text.ts";
import { S } from "../strings.ts";

/** シナリオヘッダーの文字数内訳ポップオーバー本体（説明行を段落として並べる）。 */
export function CharsDetails(props: { lines: readonly string[] }) {
  return <For each={[...props.lines]}>{(text) => <p>{text}</p>}</For>;
}

/** 開いているファイルの診断リスト表示（行順。項目クリックで該当行へジャンプする）。 */
export function ProblemDetails(props: { problems: readonly Diagnostic[]; open(d: Diagnostic): void }) {
  return (
    <>
      <p class="ed-status-popover-help">{S.statusProblems.info}</p>
      <div class="ed-problem-list">
        <Show when={props.problems.length > 0} fallback={<p>{S.statusProblems.empty}</p>}>
          <For each={[...props.problems]}>
            {(d) => (
              <button type="button" class="ed-problem-item" onClick={() => props.open(d)}>
                <span class={["sev-chip", `is-${d.severity}`]}>{S.severity[d.severity] ?? d.severity}</span>
                <span class="ed-problem-body">
                  <span class="ed-problem-line">{S.statusProblems.location(d.line)}</span>
                  <span>{diagnosticText(d).message}</span>
                </span>
              </button>
            )}
          </For>
        </Show>
      </div>
    </>
  );
}

/** 同一オリジン URL のファイルをブラウザにダウンロードさせる（非表示の a 要素を一時生成してクリックを発火する）。 */
export function downloadUrl(url: string, name: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
}
