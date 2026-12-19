import { createMemo, For, Show } from "solid-js";
import { isConsult } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import { metaText } from "./agents-list.tsx";
import type { AgentsSession } from "./agents-session.tsx";
import { ACTIVE, BLIND_HUE, clock, hue, isHidden, stopwatch, whoOf } from "./agents-shared.ts";
import { phaseOf } from "./agents-thread.tsx";
import { approvalGroups, isFixedAsk, needsReview, pendingApprovals, sections, threadTitle, type ApprovalAsk, type Thread, type ThreadStatus } from "./model/agent-threads.ts";
import { targetChips } from "./model/agent-targets.ts";
import { targetsSummary } from "./agents-thing.tsx";
import { jobViews, planChildren, planParent, type JobView } from "./model/agent-plan.ts";
import { openMenu } from "./menu.tsx";
import { S } from "./strings.ts";

/**
 * 「AI」タブのホーム画面に表示する要対応・進行中スレッドのサマリーカード一覧。新規依頼の入力欄下部に 2 列グリッドで配置する。
 * スレッド詳細を開かずにその場で承認応答・シナリオ上での差分確認・実行中止が行え、「開く」で該当スレッドの会話画面へ遷移する。
 * - 承認待ち: 要求種別・件数と「許可」「拒否」ボタンを表示（作業コピー外へのアクセス等は詳細確認が必要なためここでは即時応答不可）
 * - 確認待ち: チェック結果と変更行数、「シナリオで確認」ボタンを表示
 * - 作業中: エージェント名、経過時間、現在のフェーズ、対象スコープ、中止ボタンを表示
 */

/** カードに代表表示するタスクを選択する（承認待ち → レビュー待ち → 実行中の優先順で先頭のものを返す）。 */
function cardCase(th: Thread, status: ThreadStatus): AgentTaskView {
  const list = th.turns.at(-1)!.list;
  const want = status.kind === "waiting" ? list.find((t) => t.status === "waiting") : status.kind === "review" ? list.find(needsReview) : list.find((t) => ACTIVE.has(t.status));
  return want ?? list[0]!;
}

function RequestCard(props: { ses: AgentsSession; thread: Thread; status: ThreadStatus }) {
  const ses = props.ses;
  const th = () => props.thread;
  const st = () => props.status;
  const task = createMemo(() => cardCase(th(), st()));
  const list = () => th().turns.at(-1)!.list;
  const hidden = () => isHidden(task(), ses.revealed());
  const who = () => whoOf(task(), hidden(), Math.max(0, list().indexOf(task())));
  /** 単一案ならエージェント名、複数案の並列比較なら案ラベル（案 A など）を返す。 */
  const name = () => (list().length > 1 ? who().letter : who().name);
  const agentHue = () => String(hidden() ? BLIND_HUE : hue(task().agent.id));
  /** アセット・キャラクター・画面パーツを対象とした依頼の場合、その対象名を返す。 */
  const thing = () => ses.pane.thingAsk(th().id);
  const open = () => {
    ses.selectThread(th().id);
    ses.setSelCase(task().id);
  };
  /** 承認待ちタスクの先頭承認グループ（同一種別の読み取り要求は一括応答用にグループ化）。 */
  const asks = createMemo<ApprovalAsk[]>(() => (st().kind === "waiting" ? (approvalGroups(pendingApprovals(task()))[0] ?? []) : []));
  const askText = () => {
    const a = asks()[0];
    if (!a) return "";
    const kind = S.agents.approvalKinds[a.kind ?? "tool"] ?? S.agents.approvalKinds.tool!;
    return asks().length > 1 ? S.agents.approvalAlert(kind, asks().length, "") : kind;
  };
  const allowOf = (x: ApprovalAsk) => x.options.find((o) => o.kind === "allow_once") ?? x.options.find((o) => o.kind === "allow_always");
  const rejectOf = (x: ApprovalAsk) => x.options.find((o) => o.kind === "reject_once") ?? x.options.find((o) => o.kind === "reject_always");
  const answer = (pick: (x: ApprovalAsk) => { id: string } | undefined) => {
    for (const x of asks()) {
      const o = pick(x);
      if (o) void ses.act(task(), "answer", { approval: x.id, option: o.id });
    }
  };
  /** ホームカード上からワンクリック応答を許可する承認要求か（外部アクセス等の固定確認対象は詳細確認を必須とするため除外）。 */
  const answerable = () => !ses.src.api.phoneLan && asks().length > 0 && !asks().some(isFixedAsk) && asks().every((x) => allowOf(x)?.kind === "allow_once" && rejectOf(x)?.kind === "reject_once");
  const added = () => task().changes.reduce((n, c) => n + c.added, 0);
  const removed = () => task().changes.reduce((n, c) => n + c.removed, 0);
  const cancel = () => (isConsult(task()) ? ses.consultHost.cancel(task()) : void ses.act(task(), "cancel"));
  const openMap = () => {
    open();
    ses.src.openMap?.();
  };
  /** 分割実行プランの各サブタスク状態一覧（通常の単発依頼では空配列）。 */
  const jobs = createMemo(() => {
    const parent = planParent(th());
    return parent ? jobViews(parent, planChildren(th(), parent), ses.src.scenes()) : [];
  });
  const title = () => threadTitle(th(), S.agents.consulting.actions, S.agents.character.title, ses.pane.threadMeta(th().id));
  return (
    <article
      class={["agents-rc", `is-${st().kind}`]}
      data-thread={th().id}
      style={{ "--agent-hue": agentHue() }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, ses.threadMenu(th()));
      }}
    >
      <b class="agents-rc-title" title={title()}>
        {title()}
      </b>
      <Show when={st().kind === "waiting"}>
        <div class="agents-rc-row">
          <span class="agents-chip sm wr agent">
            <i class="agents-dot" aria-hidden="true" />
            {S.agents.pane.caseState(name(), S.agents.status.waiting!)}
          </span>
          <span class="agents-note agents-rc-note">{askText()}</span>
        </div>
        <div class="agents-rc-row">
          <Show when={answerable()}>
            <button type="button" class="primary agents-rc-allow" onClick={() => answer(allowOf)}>
              {asks().length > 1 ? S.agents.pane.approveN(asks().length) : S.agents.approve}
            </button>
            <Show when={task().agent.options?.approvals !== "all"}>
              <button
                type="button"
                class="ghost agents-rc-allow-all"
                title={S.agents.approvalHints.all}
                onClick={() => void ses.act(task(), "set-approval", { approvalLevel: "all" })}
              >
                {S.agents.allowAllRest}
              </button>
            </Show>
            <button type="button" class="ghost danger agents-rc-reject" onClick={() => answer(rejectOf)}>
              {S.agents.reject}
            </button>
          </Show>
          <span class="spacer" />
          <button type="button" class="ghost agents-rc-open" onClick={() => open()}>
            {S.agents.openFile}
          </button>
        </div>
      </Show>
      <Show when={st().kind === "review"}>
        <div class="agents-rc-row">
          <span class="agents-pill ac">{S.agents.status.ready}</span>
          <Show when={task().gate}>{(g) => <span class={["agents-pill", g().ok ? "ok" : g().error || g().check.errors > 0 ? "err" : "warn"]}>{g().ok ? S.agents.gateOk : S.agents.gateNotOk}</span>}</Show>
          <span class="agents-time">{`+${added()} −${removed()}`}</span>
        </div>
        <div class="agents-rc-row">
          <button
            type="button"
            class="primary agents-rc-review"
            onClick={() => {
              open();
              ses.showInline(task());
            }}
          >
            {S.agents.pane.reviewInScript}
          </button>
          <span class="spacer" />
          <button type="button" class="ghost agents-rc-open" onClick={() => open()}>
            {S.agents.openFile}
          </button>
        </div>
      </Show>
      <Show when={st().kind === "running" || st().kind === "plan"}>
        <div class="agents-rc-row">
          <Show when={st().kind === "plan"} fallback={
            <span class="agents-chip sm agent">
              <i class="agents-dot" aria-hidden="true" />
              {name()}
            </span>
          }>
            <span class="agents-chip sm">{S.agents.pane.planChip}</span>
          </Show>
          {/* 分割実行プランの場合はサブタスクごとの進行状況をタグで並べる（実行中サブタスクは担当エージェント色で表示） */}
          <JobTags jobs={jobs()} fallback={task().agent.id} />
          <Show when={jobs().length > 0}>
            <span class="spacer" />
          </Show>
          <span class="agents-time">{stopwatch(Math.max(0, clock() - Date.parse(th().turns.at(-1)!.created)))}</span>
          <Show when={jobs().length === 0}>
            <span class="spacer" />
            <span class="agents-note agents-rc-note">{st().kind === "plan" ? metaText(st()) : phaseOf(task(), hidden())}</span>
          </Show>
        </div>
        <Show when={st().kind === "running" || (st().kind === "plan" && ACTIVE.has(task().status))}>
          <div class="agent-progress-bar" aria-hidden="true" />
        </Show>
        <div class="agents-rc-row">
          <span class="agents-note mono agents-rc-note">{targetsSummary(targetChips(th().turns[0]!.list[0]!, thing())) || S.agents.noTarget}</span>
          <span class="spacer" />
          <Show when={st().kind === "running" && (isConsult(task()) || task().capabilities?.cancel)}>
            <button type="button" class="ghost agents-rc-cancel" onClick={() => cancel()}>
              {S.agents.cancel}
            </button>
          </Show>
          {/* 分割実行中は担当範囲をストーリーマップ上で確認できる導線ボタンを表示する */}
          <Show when={st().kind === "plan" && ses.src.openMap}>
            <button type="button" class="ghost agents-rc-map" onClick={openMap}>
              {S.agents.plan.openMap}
            </button>
          </Show>
          <button type="button" class="ghost agents-rc-open" onClick={() => open()}>
            {S.agents.openFile}
          </button>
        </div>
      </Show>
      {/* 分割実行プランが承認待ちやレビュー待ちに移行した後も、サブタスク状態一覧とストーリーマップ導線を表示する */}
      <Show when={st().kind !== "plan" && st().kind !== "running" && jobs().length > 0}>
        <div class="agents-rc-row agents-rc-plan">
          <JobTags jobs={jobs()} fallback={task().agent.id} />
          <span class="spacer" />
          <Show when={ses.src.openMap}>
            <button type="button" class="ghost agents-rc-map" onClick={openMap}>
              {S.agents.plan.openMap}
            </button>
          </Show>
        </div>
      </Show>
    </article>
  );
}

/** 分割実行プランのサブタスクごとの状態タグ一覧を描画する。 */
function JobTags(props: { jobs: readonly JobView[]; fallback: string }) {
  return (
    <For each={props.jobs}>
      {(v) =>
        v.state === "running" || v.state === "approval" ? (
          <span class="agents-chip sm agent agents-rc-job" style={{ "--agent-hue": String(hue(v.child?.agent.id ?? props.fallback)) }} data-job={v.index}>
            <i class="agents-dot" aria-hidden="true" />
            {S.agents.plan.jobState(v.index + 1, S.agents.plan.state[v.state] ?? v.state)}
          </span>
        ) : (
          <span class={["agents-pill agents-rc-job", v.state === "ready" ? "ac" : v.state === "adopted" ? "ok" : v.state === "failed" || v.state === "blocked" ? "err" : ""]} data-job={v.index}>
            {S.agents.plan.jobState(v.index + 1, S.agents.plan.state[v.state] ?? v.state)}
          </span>
        )
      }
    </For>
  );
}

export function AiHomeCards(props: { ses: AgentsSession }) {
  const activeKind = (k: ThreadStatus["kind"]) => k === "waiting" || k === "review" || k === "running" || k === "plan";
  const groups = createMemo(() =>
    sections(props.ses.threads(), props.ses.threadMeta())
      .filter((g) => g.section === "pinned" || g.section === "active")
      .map((g) => ({ ...g, items: g.items.filter((x) => activeKind(x.status.kind)) }))
      .filter((g) => g.items.length > 0),
  );
  return (
    <For each={groups()} keyed={(g) => g.section}>
      {(g) => (
        <section class={`agents-rcs is-${g().section}`} aria-label={S.agents.pane.sections[g().section]}>
          <h2 class="agents-rcs-head">
            <b>{S.agents.pane.sections[g().section]}</b>
            <span class="agents-sec-count">{g().items.length}</span>
          </h2>
          <div class="agents-rc-grid">
            <For each={g().items} keyed={(x) => x.thread.id}>
              {(x) => <RequestCard ses={props.ses} thread={x().thread} status={x().status} />}
            </For>
          </div>
        </section>
      )}
    </For>
  );
}
