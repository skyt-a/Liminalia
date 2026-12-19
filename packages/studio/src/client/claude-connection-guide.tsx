import { Show } from "solid-js";
import { S } from "./strings.ts";

/** Claude 連携案内コンポーネント。料金に関する注意事項は折りたたみ状態でも確認でき、Studio 側で認証情報は保持・取得しない。 */
export function ClaudeConnectionGuide(props: { expanded?: boolean; acp?: boolean }) {
  const t = S.agents.claudeGuide;
  return (
    <div class="claude-guide">
      <p>{t.billing}</p>
      <details open={props.expanded}>
        <summary>{props.acp ? t.acpTitle : t.title}</summary>
        <p>{props.acp ? t.acpSetup : t.setup}</p>
        <p>{t.key}</p>
        <Show when={!props.acp}><p>{t.check}</p></Show>
        <div class="agents-row wrap">
          <a href="https://code.claude.com/docs/en/authentication" target="_blank" rel="noopener noreferrer">{t.authLink}</a>
          <a href="https://platform.claude.com/" target="_blank" rel="noopener noreferrer">{t.consoleLink}</a>
        </div>
      </details>
    </div>
  );
}
