import { createSignal, For, Show, untrack } from "solid-js";
import type { Draft } from "./agents-draft.ts";
import type { AgentsPane, ProjectSuggestion } from "./agents-shared.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

const ICONS = { import: "file", problems: "warning", unreached: "clock", comments: "comment", todos: "lines", variants: "lines" } as const;

/**
 * 新規依頼画面に表示する「プロジェクトの状態からの提案」リスト。
 * 構文チェックの問題、全ルートテストの未到達行、未解決レビューコメント、TODO コメント、表記ゆれ候補などを取得し、
 * 該当項目がある種別のみ 1 行ずつ表示する。クリックすると件数と先頭数件の抜粋をプロンプト入力欄に展開する（送信はユーザーが行う）。
 */
/** プロジェクト状態の提案項目から依頼・相談用のプロンプト本文を組み立てる。 */
export function suggestionPrompt(s: ProjectSuggestion): string {
  const head = s.kind === "import" ? S.agents.pane.suggest.import.prompt(s.count, s.file ?? "import-report.md") : S.agents.pane.suggest[s.kind].prompt(s.count);
  const rest = Math.max(0, s.count - s.items.length);
  return [head, ...s.items.map((i) => `- ${i}`), ...(rest > 0 ? [`- ${S.agents.pane.suggest.more(rest)}`] : [])].join("\n");
}

export function applySuggestion(d: Draft, s: ProjectSuggestion): void {
  d.clearPins();
  d.setTarget(null);
  d.setPrompt(suggestionPrompt(s));
  d.focusPrompt.run();
}

export function Suggestions(props: { pane: AgentsPane; draft: Draft }) {
  const [list, setList] = createSignal<ProjectSuggestion[]>([]);
  untrack(() => void props.pane.src.suggestions().then(setList, () => setList([])));
  return (
    <Show when={list().length > 0}>
      <section class="agents-suggest" aria-label={S.agents.pane.suggest.title}>
        <div class="agents-suggest-head">
          <b>{S.agents.pane.suggest.title}</b>
          <span class="spacer" />
          <span class="agents-note">{S.agents.pane.suggest.sub}</span>
        </div>
        <For each={list()}>
          {(s) => (
            <div class="agents-sug" data-kind={s.kind}>
              <span class="agents-sug-icon">
                <Icon name={ICONS[s.kind]} />
              </span>
              <div class="agents-sug-text">
                <span>{S.agents.pane.suggest[s.kind].title(s.count)}</span>
                <span class="agents-note">{S.agents.pane.suggest[s.kind].sub}</span>
              </div>
              <button type="button" class="agents-sug-action" onClick={() => applySuggestion(props.draft, s)}>
                {S.agents.pane.suggest[s.kind].action}
              </button>
            </div>
          )}
        </For>
      </section>
    </Show>
  );
}
