import { createMemo, createSignal, For, Show } from "solid-js";
import { phoneCanAnswer } from "../phone-agents.ts";
import type { AgentsPane } from "./agents-shared.ts";
import type { AgentTaskView } from "../protocol.ts";
import type { TaskActs } from "./agents-actions.ts";
import { DiffGroups } from "./agents-diff.tsx";
import { diffHunks } from "./model/agent-diff.ts";
import { isFixedAsk, shownPath, type ApprovalAsk } from "./model/agent-threads.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";
import { recordText } from "./record-text.ts";

/**
 * エージェントからの承認要求カード（会話タイムライン内のタスクカードおよび承認受信箱で共用。受信箱ではコンパクト見出し＋リスクバッジ付きで表示）。
 * 要求内容の見出し、対象詳細（実行コマンド、ファイルパス、編集差分）、および応答ボタン群を表示する。
 *
 * - 読み取り要求は同一ルールキーのものを 1 カードにグループ化する（`group`: N 件まとめて許可／拒否）。
 * - 作業コピー外へのアクセス（外部パス参照やネットワーク通信）は警告色カードとし、単発の「許可」「拒否」のみ表示する（自動許可ルールとして記憶しない）。
 * - 「この依頼の間は許可」は Studio 側でリクエスト単位の承認ルールとして記憶する（エージェント固有の永続許可オプションは表示しない）。
 * - アダプタから編集内容のプレビューが提供されている場合のみ「差分を見る」を展開表示する。
 */
export function ApprovalBox(props: { pane: AgentsPane; approval: ApprovalAsk; group?: readonly ApprovalAsk[]; task: AgentTaskView; act: TaskActs; compact?: boolean }) {
  const items = () => (props.group && props.group.length > 0 ? props.group : [props.approval]);
  const a = () => items()[0]!;
  const kind = () => S.agents.approvalKinds[a().kind ?? "tool"] ?? S.agents.approvalKinds.tool!;
  const command = () => a().kind === "command";
  const fixed = () => isFixedAsk(a());
  /**
   * 詳細行に表示する対象パス一覧（作業コピーからの相対パス）。コマンド実行は専用コード欄、編集提案は差分欄で表示するためここから除外する。
   */
  const hasPaths = createMemo(() => items().some((x) => !command() && !x.edit && (x.paths?.length ?? 0) > 0));
  const lines = createMemo(() => {
    const out = items().flatMap((x) => {
      if (command() || x.edit) return [];
      if (x.paths && x.paths.length > 0) return x.paths.map((p) => shownPath(p, props.task.workcopy?.path));
      if (x.kind === "read") return [recordText(x.title)];
      return (x.detail ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    });
    return [...new Set(out)];
  });
  const count = () => Math.max(items().length, a().edit ? 1 : lines().length);
  /** 「編集を毎回確認」モードで発生した通常の編集確認かどうか（確認理由バッジの表示判定用）。 */
  const asking = () => a().kind === "edit" && !fixed() && props.task.agent.options?.approvals === "ask";
  const remote = props.pane.src.api.phoneLan;
  const onComputer = () => {
    if (!remote) return false;
    const ctx = props.task.workcopy ? { workcopy: props.task.workcopy.path, scenario: props.pane.state()?.scenario ?? "scenario" } : null;
    return items().some((x) => x.risk?.level === "outside" || !phoneCanAnswer(x, ctx));
  };
  const allowOf = (x: ApprovalAsk) => x.options.find((o) => o.kind === "allow_once") ?? (!remote ? x.options.find((o) => o.kind === "allow_always") : undefined);
  const rejectOf = (x: ApprovalAsk) => x.options.find((o) => o.kind === "reject_once") ?? x.options.find((o) => o.kind === "reject_always");
  /** 「この依頼の間は許可」を表示可能か（ローカル操作かつ固定確認対象外で、ルールキーと allow_once 選択肢を持つ場合。「編集を毎回確認」設定時は記憶しない）。 */
  const rememberable = () => !remote && !fixed() && !asking() && (a().keys?.length ?? 0) > 0 && items().every((x) => allowOf(x)?.kind === "allow_once");
  const allowLabel = () => items().some((x) => allowOf(x)?.kind === "allow_always") ? S.agents.allowPersistent : count() > 1 ? S.agents.pane.approveN(count()) : S.agents.approve;
  const answer = (pick: (x: ApprovalAsk) => { id: string } | undefined, remember = false) => {
    items().forEach((x, i) => {
      const o = pick(x);
      // 1 件目の応答でリクエスト単位ルールを登録すれば残りはサーバー側で即座に自動承認される（既に解決済みの要求への後続応答は無視される）
      if (o) void props.act(props.task, "answer", { approval: x.id, option: o.id, ...(remember && i === 0 ? { remember: "request" as const } : {}) });
    });
  };
  const [diffOpen, setDiffOpen] = createSignal(false);
  const [cmdOpen, setCmdOpen] = createSignal(false);
  const description = () => a().description?.trim() ?? "";
  const commandText = () => a().command ?? recordText(a().title);
  const longCommand = () => command() && (commandText().split("\n").length > 8 || commandText().length > 400);
  const hunks = createMemo(() => {
    const e = a().edit;
    return e && items().length === 1 ? diffHunks(e.before, e.after) : [];
  });
  const added = () => hunks().reduce((n, h) => n + h.added, 0);
  const removed = () => hunks().reduce((n, h) => n + h.removed, 0);
  /** リスク判定バッジ（外部アクセス等の固定確認対象は赤、作業コピー内と判定できた要求はコンパクト表示時のみ緑、判定不能時は非表示）。 */
  const riskChip = () => {
    const level = a().risk?.level;
    if (fixed() && level) return { cls: "err", text: S.agents.approvalRisk[level] ?? "" };
    if (props.compact && level === "inside") return { cls: "ok", text: S.agents.approvalRisk.inside! };
    return null;
  };
  return (
    <div class={["agent-approval agents-appr", { "agents-appr-risk": fixed() }]} role="alert">
      <div class="agents-appr-head">
        <Icon name={fixed() ? "warning" : a().kind === "edit" ? "edit" : command() ? "terminal" : "lock"} />
        <b>{fixed() ? S.agents.approvalOutside(command()) : props.compact ? kind() : S.agents.approvalAsk(kind())}</b>
        <Show when={count() > 1}>
          <span class="agents-pill warn">{S.agents.pane.itemCount(count())}</span>
        </Show>
        <Show when={asking()}>
          <span class="spacer" />
          <span class="agents-chip square agents-appr-chip">{S.agents.pane.askEveryTime}</span>
        </Show>
        <Show when={!asking() && riskChip()}>
          {(chip) => (
            <>
              <span class="spacer" />
              <span class={`agents-chip agents-appr-chip ${chip().cls}`}>{chip().text}</span>
            </>
          )}
        </Show>
      </div>
      <Show when={command()}>
        <Show when={description()}>
          <p class="agents-appr-desc">{description()}</p>
        </Show>
        <div class={["agents-code mono", { "is-clamped": longCommand() && !cmdOpen() }]}>{commandText()}</div>
        <Show when={longCommand()}>
          <button type="button" class="ghost agents-appr-more" aria-expanded={cmdOpen() ? "true" : "false"} onClick={() => setCmdOpen(!cmdOpen())}>
            {cmdOpen() ? S.agents.fold : S.agents.unfold}
          </button>
        </Show>
      </Show>
      <Show when={!command() && lines().length === 0 && !a().edit}>
        <p class="agent-approval-title">{recordText(a().title)}</p>
      </Show>
      <Show when={a().edit && items().length === 1 ? a().edit : null}>
        {(e) => {
          const path = () => shownPath(e().path, props.task.workcopy?.path);
          return (
            <div class="agents-appr-edit">
              <span class="mono" title={path()}>
                {middleTruncated(path())}
              </span>
              <span class="agents-pill ok">{`+${added()}`}</span>
              <span class="agents-pill err">{`−${removed()}`}</span>
            </div>
          );
        }}
      </Show>
      <Show when={lines().length > 0}>
        <ul class="agents-paths mono">
          <For each={lines()}>{(line) => <li title={line}>{hasPaths() ? middleTruncated(line, lines()) : line}</li>}</For>
        </ul>
      </Show>
      <Show when={diffOpen() && hunks().length > 0}>
        <div class="agents-appr-diff">
          <DiffGroups groups={hunks()} sceneName={() => undefined} speakers={[]} colors={{}} />
        </div>
      </Show>
      <Show when={!onComputer()} fallback={<span class="agents-note">{S.agents.phone.macOnly}</span>}>
        <Show
          when={!fixed()}
          fallback={
            <div class="agent-approval-actions">
              <button type="button" onClick={() => answer(allowOf)}>
                {allowLabel()}
              </button>
              <Show when={!remote && allowOf(a()) && props.task.agent.options?.approvals !== "all"}>
                <button
                  type="button"
                  class="agents-appr-all"
                  title={S.agents.approvalHints.all}
                  onClick={() => void props.act(props.task, "set-approval", { approvalLevel: "all" })}
                >
                  {S.agents.allowAllRest}
                </button>
              </Show>
              <button type="button" class="danger" onClick={() => answer(rejectOf)}>
                {items().some((x) => rejectOf(x)?.kind === "reject_always") ? S.agents.denyPersistent : S.agents.reject}
              </button>
              <span class="agents-appr-note">{S.agents.approvalNoRemember}</span>
            </div>
          }
        >
          <div class="agent-approval-actions">
            <Show when={allowOf(a())}>
              <button type="button" class="primary" onClick={() => answer(allowOf)}>
                {allowLabel()}
              </button>
            </Show>
            <Show when={rememberable()}>
              <button type="button" class="agents-appr-remember" onClick={() => answer(allowOf, true)}>
                {a().kind === "read" ? S.agents.allowReadRequest : S.agents.allowAlways}
              </button>
            </Show>
            <Show when={!remote && allowOf(a()) && props.task.agent.options?.approvals !== "all"}>
              <button
                type="button"
                class="agents-appr-all"
                title={S.agents.approvalHints.all}
                onClick={() => void props.act(props.task, "set-approval", { approvalLevel: "all" })}
              >
                {S.agents.allowAllRest}
              </button>
            </Show>
            <Show when={hunks().length > 0}>
              <button type="button" class="ghost agents-appr-diff-open" aria-expanded={diffOpen() ? "true" : "false"} onClick={() => setDiffOpen(!diffOpen())}>
                {diffOpen() ? S.agents.approvalDiffClose : S.agents.approvalDiff}
              </button>
            </Show>
            <Show when={rejectOf(a())}>
              <button type="button" class="ghost danger" onClick={() => answer(rejectOf)}>
                {items().some((x) => rejectOf(x)?.kind === "reject_always") ? S.agents.denyPersistent : S.agents.reject}
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}
