import { createMemo, For, Show } from "solid-js";
import type { TaskActs } from "./agents-actions.ts";
import { ApprovalBox } from "./agents-approval.tsx";
import { BLIND_HUE, clock, isHidden, stopwatch, whoOf, type AgentsPane } from "./agents-shared.ts";
import { approvalGroups, inboxCount, threadRules, threadTitle, type InboxEntry } from "./model/agent-threads.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * 全スレッド横断の承認待ち受信箱ビュー。承認待ち状態のタスクを一覧表示し、ここから一括で許可・拒否の応答を行える。
 * 右サイドバーの AI ペインではペイン内、「AI」タブでは会話エリアに表示する（「戻る」ボタンで閉じる）。
 * 各項目には依頼タイトル、エージェントタグ（匿名比較中は解除までマスク）、待機時間、要求詳細を並べ、
 * フッターに現在表示中の依頼で有効な一時許可ルール（「この依頼の間は許可」で登録したもの、×で解除可能）を表示する。
 */
export function InboxView(props: { pane: AgentsPane; entries: InboxEntry[]; act: TaskActs; open(entry: InboxEntry): void; close(): void; /** AI 設定の「権限と承認」セクションを開くコールバック（未指定時はボタン非表示）。 */ openPerms?: () => void }) {
  /** 同一ターン内に複数案が存在する場合のみバッジに案ラベル（A, B…）を併記するための判定。 */
  const many = (e: InboxEntry) => e.thread.turns.some((turn) => turn.list.includes(e.task) && turn.list.length > 1);
  /** 受信箱に表示されているタスクに紐づく依頼単位の一時承認ルール一覧（同一タスクの重複は除外）。 */
  const rules = createMemo(() => {
    const seen = new Set<string>();
    return props.entries.flatMap((e) => {
      if (seen.has(e.thread.id)) return [];
      seen.add(e.thread.id);
      return threadRules(e.thread);
    });
  });
  /** 承認ルールの対象スコープ表示名を返す（workcopy / unknown は操作種別名、コマンドや MCP ツールは個別キー名）。 */
  const ruleText = (r: { kind: string; key: string }) => (r.key === "workcopy" || r.key === "unknown" ? (S.agents.approvalKinds[r.kind] ?? r.key) : r.key);
  let foot: HTMLDivElement | undefined;
  return (
    <>
      <section class="agents-inbox" aria-label={S.agents.pane.inbox.title}>
        <div class="agents-inbox-head">
          <button type="button" class="ghost icon-btn agents-inbox-close" title={S.aiCol.listTitle} aria-label={S.aiCol.listTitle} onClick={() => props.close()}>
            <Icon name="back" />
          </button>
          <b class="agents-phd-title">{S.agents.pane.inbox.title}</b>
          <Show when={inboxCount(props.entries) > 0}>
            <span class="agents-sec-count is-wait">{inboxCount(props.entries)}</span>
          </Show>
          <span class="spacer" />
          <Show when={rules().length > 0}>
            <button
              type="button"
              class="ghost agents-inbox-rules"
              onClick={() => {
                foot?.scrollIntoView({ block: "nearest" });
                foot?.querySelector("button")?.focus();
              }}
            >
              {S.agents.approvalRulesCount(rules().length)}
            </button>
          </Show>
        </div>
        <div class="agents-inbox-body">
          <For each={props.entries} keyed={(e) => e.task.id} fallback={<p class="agents-note">{S.agents.pane.inbox.empty}</p>}>
            {(e) => {
              const hidden = () => isHidden(e().task, props.pane.revealed());
              const who = () => whoOf(e().task, hidden(), e().index);
              return (
                <div class="agents-inbox-item">
                  <div class="agents-inbox-item-head" style={{ "--agent-hue": String(hidden() ? BLIND_HUE : who().hue) }}>
                    <i class="agents-dot is-wait" aria-hidden="true" />
                    <button type="button" class="agents-inbox-title" title={S.agents.pane.inbox.goCase} onClick={() => props.open(e())}>
                      {threadTitle(e().thread, S.agents.consulting.actions, S.agents.character.title, props.pane.threadMeta(e().thread.id))}
                    </button>
                    <span class="agents-chip agent">
                      <i class="agents-dot" aria-hidden="true" />
                      {many(e()) ? who().title : who().name}
                    </span>
                    <time class="agents-time">{stopwatch(clock() - Date.parse(e().task.created))}</time>
                  </div>
                  <For each={approvalGroups(e().asks)} keyed={(g) => g[0]!.id}>
                    {(g) => <ApprovalBox pane={props.pane} approval={g()[0]!} group={g()} task={e().task} act={props.act} compact />}
                  </For>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={rules().length > 0 || props.openPerms}>
          <div class="agents-inbox-foot" ref={(el) => {
            foot = el;
          }}>
            <Show when={rules().length > 0}>
              <span class="agents-lbl">{S.agents.approvalRules}</span>
            </Show>
            <For each={rules()} keyed={(r) => r.rule.id}>
              {(r) => (
                <span class="agents-chip square agents-inbox-rule">
                  <span>{S.agents.approvalRuleRequest}</span>
                  <span>{ruleText(r().rule)}</span>
                  <button type="button" class="ghost agents-inbox-rule-remove" aria-label={S.agents.approvalRuleRemove} title={S.agents.approvalRuleRemove} onClick={() => void props.act(r().task, "rule-remove", { rule: r().rule.id })}>
                    <Icon name="close" />
                  </button>
                </span>
              )}
            </For>
            <span class="spacer" />
            <Show when={props.openPerms}>
              <button type="button" class="ghost agents-inbox-perms" onClick={() => props.openPerms?.()}>
                {S.agents.approvalPerms}
              </button>
            </Show>
          </div>
        </Show>
      </section>
    </>
  );
}
