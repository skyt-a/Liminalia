import { createMemo, createSignal, For, Show } from "solid-js";
import { PLAN_PARALLEL_MAX, type PlanJob } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import type { TaskActs } from "./agents-actions.ts";
import { ApprovalBox } from "./agents-approval.tsx";
import { AssetsEntry } from "./agents-assets.tsx";
import { DiffGroups } from "./agents-diff.tsx";
import type { Draft } from "./agents-draft.ts";
import { GateBadges } from "./agents-review.tsx";
import { clock, elapsed, hue, type AgentsPane } from "./agents-shared.ts";
import { errorText } from "./errors.ts";
import { diffHunks, type DiffHunk } from "./model/agent-diff.ts";
import { jobViews, planChildren, planCounts, planOverlaps, planWaitsForYou, scenesByFile, type JobView } from "./model/agent-plan.ts";
import { pendingApprovals, type Thread } from "./model/agent-threads.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * 計画・分割実行（親エージェントによるサブタスク分割、docs/design/ai-mode.md 第 10 章 1）の UI コンポーネント群。
 * - PlanStart: 新規依頼の入力欄下部に配置する「計画して分割実行」開始セクション
 * - PlanView（中央ペイン）: 親エージェントが分割したサブタスク一覧。確認フェーズでは内容を編集でき、承認すると各サブタスクが個別の作業コピーで並列実行される
 * - PlanSummary（右ペイン）: 完了したサブタスク群の統合変更セット、担当範囲の重複、マージ順序、個別確認および一括反映を行うパネル
 */

/** 新規依頼の入力欄下部に配置する分割実行開始バー。入力中のプロンプト・対象スコープ・選択エージェントを使って親エージェントにサブタスク分割を実行させる。 */
export function PlanStart(props: { pane: AgentsPane; draft: Draft; started(task: AgentTaskView): void }) {
  const [busy, setBusy] = createSignal(false);
  const can = () => props.draft.prompt().trim() !== "" && props.draft.picked().length > 0 && !props.draft.consultBlocked() && !busy();
  const start = async () => {
    const id = props.draft.picked()[0];
    if (!id) return;
    const values = Object.fromEntries(Object.entries(props.draft.picks()[id]?.[0] ?? {}).filter(([, v]) => v !== ""));
    const t = props.draft.target();
    setBusy(true);
    try {
      const { excerpt: _excerpt, ...target } = t ?? { file: "" };
      const task = await props.pane.src.api.startPlan({ prompt: props.draft.prompt().trim(), agent: Object.keys(values).length > 0 ? { id, options: values } : id, ...(t ? { target } : {}) });
      props.draft.setPrompt("");
      await props.pane.reload();
      props.started(task);
    } catch (e) {
      props.pane.src.notify(S.agents.plan.entryFailed(errorText(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" class="ghost agents-plan-entry" data-act="plan-entry" title={S.agents.plan.entryTitle} disabled={!can()} onClick={() => void start()}>
      <Icon name="split" />
      {S.agents.plan.entry}
    </button>
  );
}

/** サブタスクの担当エージェント表示名を返す（実行開始後は子タスク記録の名前、未開始時は個別指定エージェントまたは親エージェントの名前）。 */
function agentName(pane: AgentsPane, parent: AgentTaskView, v: JobView): string {
  if (v.child) return v.child.agent.label ? `${v.child.agent.name} ${v.child.agent.label}` : v.child.agent.name;
  const id = v.job.agent?.id ?? parent.agent.id;
  return pane.state()?.agents.find((a) => a.id === id)?.name ?? parent.agent.name;
}

/** サブタスクの担当スコープ表示文字列を返す（例: 「start.lim 42〜70 行」、行範囲が未確定ならシーン名またはファイル全体）。 */
function scopeText(v: JobView): string {
  const s = v.job.scope;
  if (v.range) return S.agents.plan.scopeRange(s.file, v.range[0], v.range[1]);
  return s.scenes?.length ? S.agents.plan.scopeScenes(s.file, s.scenes.map((x) => `#${x}`).join(" ")) : S.agents.plan.scopeWhole(s.file);
}

const nos = (list: readonly number[]): string => list.map((n) => S.agents.plan.jobNo(n + 1)).join(S.agents.plan.sep);

/** 分割実行プランの中央ビュー（サブタスク一覧の確認・編集・実行進捗表示）。 */
export function PlanView(props: { pane: AgentsPane; thread: Thread; parent: AgentTaskView; act: TaskActs }) {
  const plan = () => props.parent.plan!;
  /**
   * 編集中のプラン下書き（サブタスク配列と同時実行上限数）。UI 操作時は即座にローカル下書きを更新して画面に反映し、開発サーバーへは直列に送信する
   * （サーバー応答待ちの間に入力値が旧データで巻き戻るのを防ぎ、連続編集も順番どおり保持するため）。
   * 未送信のローカル編集がある間のみ `edited` を保持し、送信完了後はサーバー記録を参照する。`mirror` はイベントハンドラ内から同期参照するための最新スナップショット。
   */
  type Draft = { jobs: PlanJob[]; parallel: number };
  const [edited, setEdited] = createSignal<Draft | null>(null);
  const recorded = (): Draft => ({ jobs: plan().jobs, parallel: plan().parallel });
  const local = createMemo<Draft>(() => edited() ?? recorded());
  let mirror: Draft | null = null;
  /** 現在の最新プランデータ（ローカル編集中なら `mirror`、それ以外はサーバー記録）。イベントハンドラ内から参照する。 */
  const now = (): Draft => mirror ?? recorded();
  let dirty = false;
  let sending: Promise<void> | null = null;
  /** ローカル下書きを破棄してサーバー側の記録に同期し直す（未送信の変更がなくなった時点で呼ぶ）。 */
  const resync = () => {
    mirror = null;
    setEdited(null);
  };
  /** ローカルのサブタスク配列に、サーバー側で実行開始済みの子タスク ID（`task`）を引き継いで付与する（実行開始済みジョブの task ID が欠落するとサーバー側で更新拒否されるため）。 */
  const withTasks = (jobs: PlanJob[]): PlanJob[] => jobs.map((j, i) => (j.task || !plan().jobs[i]?.task ? j : { ...j, task: plan().jobs[i]!.task! }));
  const views = createMemo(() => jobViews({ ...props.parent, plan: { ...plan(), jobs: local().jobs, parallel: local().parallel } }, planChildren(props.thread, props.parent), props.pane.src.scenes()));
  const overlaps = createMemo(() => planOverlaps(local().jobs));
  const [editing, setEditing] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const api = () => props.pane.src.api;
  /** 未開始のサブタスクを編集可能なフェーズか（確認待ち・実行中・一時停止中）。 */
  const editable = () => plan().phase === "review" || plan().phase === "running" || plan().phase === "paused";
  async function send(): Promise<void> {
    setBusy(true);
    try {
      while (dirty) {
        dirty = false;
        const sent = now();
        await api().updatePlan(props.parent.id, { jobs: withTasks(sent.jobs), parallel: sent.parallel });
      }
    } catch (e) {
      dirty = false;
      props.pane.src.notify(S.agents.plan.saveFailed(errorText(e)));
      await props.pane.reload();
      resync();
    } finally {
      setBusy(false);
    }
  }
  /** 未送信の編集内容をすべて直列にサーバーへ送信し、完了後にタスク記録を再取得してサーバー状態と同期する（送信中に開始された子タスク ID も取り込む）。 */
  const drain = (): void => {
    if (sending) return;
    sending = send().then(async () => {
      sending = null;
      if (dirty) return drain();
      await props.pane.reload();
      if (!dirty && !sending) resync();
    });
  };
  /** 編集内容をローカル下書きに反映し、サーバーへの非同期送信キューを起動する。 */
  const commit = (next: Draft) => {
    mirror = next;
    setEdited(next);
    dirty = true;
    drain();
  };
  /** 進行中のプラン更新リクエストがすべて完了するまで待機する（実行開始前に最新の編集内容を確定させるため）。 */
  const settle = async () => {
    while (sending) await sending;
  };
  const operate = async (work: () => Promise<unknown>, onError: (reason: string) => string) => {
    setBusy(true);
    try {
      await settle();
      await work();
    } catch (e) {
      props.pane.src.notify(onError(errorText(e)));
    } finally {
      setBusy(false);
    }
    await props.pane.reload();
  };
  const replace = (index: number, next: PlanJob) => commit({ ...now(), jobs: now().jobs.map((j, i) => (i === index ? next : j)) });
  const remove = (index: number) =>
    commit({
      ...now(),
      jobs: now()
        .jobs
        .filter((_, i) => i !== index)
        // 削除したサブタスクより後ろのインデックスを参照している依存番号（after）を詰め直す
        .map((j) => {
          if (!j.after) return j;
          const after = j.after.filter((a) => a !== index).map((a) => (a > index ? a - 1 : a));
          const { after: _old, ...rest } = j;
          return after.length > 0 ? { ...rest, after } : rest;
        }),
    });
  /** 新規サブタスクを追加する（まだどのサブタスクも担当していない最初のシーンを初期スコープとし、プロンプトは親依頼の文面を初期値にする）。 */
  const add = () => {
    const jobs = now().jobs;
    const used = new Set(jobs.flatMap((j) => (j.scope.scenes ?? []).map((s) => `${j.scope.file}#${s}`)));
    const whole = new Set(jobs.filter((j) => !j.scope.scenes?.length).map((j) => j.scope.file));
    const free = props.pane.src.scenes().find((s) => !used.has(`${s.file}#${s.label}`) && !whole.has(s.file));
    if (!free) return props.pane.src.notify(S.agents.plan.addNone);
    setEditing(true);
    commit({ ...now(), jobs: [...jobs, { title: `#${free.label}`, scope: { file: free.file, scenes: [free.label] }, prompt: props.parent.prompt }] });
  };
  const target = () => props.parent.target;
  return (
    <div class="agents-thread agents-plan" data-plan={plan().phase}>
      <div class="agents-plan-head">
        <h1 class="agents-title">{props.parent.prompt}</h1>
        <div class="agents-chips">
          <Show when={target()}>{(t) => <span class="agents-chip sm on">{t().label ? `${t().file}.lim #${t().label}` : S.agents.plan.scopeWhole(t().file)}</span>}</Show>
          <span class="agents-chip sm">{S.agents.plan.requestChip}</span>
          <span class="agents-chip sm">{S.agents.pane.planChip}</span>
          <span class="agents-chip sm agent" style={{ "--agent-hue": String(hue(props.parent.agent.id)) }}>
            <i class="agents-dot" aria-hidden="true" />
            {S.agents.plan.parentChip(props.parent.agent.label ? `${props.parent.agent.name} ${props.parent.agent.label}` : props.parent.agent.name)}
          </span>
        </div>
      </div>

      <Show when={plan().shared}>
        <details class="agents-plan-sec" open={plan().phase === "review"}>
          <summary>{S.agents.plan.summary.shared}</summary>
          <p class="agents-note">{plan().shared}</p>
        </details>
      </Show>
      <Show when={plan().phase === "planning"}>
        <p class="agents-note agents-plan-note" data-note="planning">
          {S.agents.plan.planning}
        </p>
      </Show>
      <Show when={plan().phase === "failed"}>
        <p class="agents-note is-error agents-plan-note" data-note="failed">
          {S.agents.plan.failedNote(props.parent.error ?? "")}
        </p>
      </Show>

      <Show when={local().jobs.length > 0}>
        <div class="agents-plan-bar">
          <b>{S.agents.plan.title}</b>
          <span class="agents-note" data-note="parallel">{S.agents.plan.parallelChip(local().parallel)}</span>
          <span class="spacer" />
          <Show when={editable()}>
            <button type="button" class="ghost" data-act="plan-edit" aria-pressed={editing() ? "true" : "false"} onClick={() => setEditing(!editing())}>
              {editing() ? S.agents.plan.editDone : S.agents.plan.edit}
            </button>
          </Show>
        </div>

        {/* 現在のフェーズ案内（確認待ち・一時停止中・中止済み。通常実行中は非表示） */}
        <Show when={plan().phase === "review" || plan().phase === "paused" || plan().phase === "stopped"}>
          <p class="agents-note agents-plan-note" data-note={plan().phase}>
            {plan().phase === "review" ? S.agents.plan.reviewNote : plan().phase === "paused" ? S.agents.plan.pausedNote : S.agents.plan.stoppedNote}
          </p>
        </Show>
        <Show when={planWaitsForYou(plan().phase)}>
          <div class="agents-plan-confirm">
            <button type="button" class="primary" data-act="plan-start" disabled={busy() || overlaps().length > 0 || local().jobs.length === 0} onClick={() => void operate(() => api().startPlanJobs(props.parent.id), S.agents.plan.startFailed)}>
              {plan().phase === "paused" ? S.agents.plan.resume : S.agents.plan.start}
            </button>
            <Show when={overlaps()[0]}>{(pair) => <span class="agents-pill err" data-note="overlap">{S.agents.plan.overlapAlert(pair()[0] + 1, pair()[1] + 1)}</span>}</Show>
          </div>
        </Show>

        <For each={views()} keyed={(v) => v.index}>
          {(v) => <JobCard pane={props.pane} parent={props.parent} v={v()} editing={editing()} act={props.act} replace={(job) => replace(v().index, job)} remove={() => remove(v().index)} jobs={local().jobs} />}
        </For>

        <div class="agents-plan-foot">
          <Show when={editable()}>
            <button type="button" class="ghost" data-act="plan-add" onClick={add}>
              <Icon name="plus" />
              {S.agents.plan.add}
            </button>
          </Show>
          <span class="spacer" />
          <Show when={editable()}>
            <label class="agents-plan-parallel">
              <span class="agents-note">{S.agents.plan.parallel}</span>
              <select aria-label={S.agents.plan.parallel} data-act="plan-parallel" disabled={busy()} onChange={(e) => commit({ ...now(), parallel: Number(e.currentTarget.value) })}>
                <For each={Array.from({ length: PLAN_PARALLEL_MAX }, (_, i) => i + 1)}>
                  {(n) => (
                    <option value={String(n)} selected={n === local().parallel}>
                      {n}
                    </option>
                  )}
                </For>
              </select>
            </label>
          </Show>
        </div>
        <PlanReviewCard pane={props.pane} thread={props.thread} parent={props.parent} act={props.act} />
      </Show>
    </div>
  );
}

/** 分割実行プランが進行中で「全体を中止」ボタンを表示すべき状態かを判定する。 */
export const planStoppable = (parent: AgentTaskView): boolean => parent.plan?.phase === "running" || parent.plan?.phase === "merging";

function PlanIssues(props: { parent: AgentTaskView }) {
  const s = S.agents.plan.summary;
  const issues = () => props.parent.plan?.merge?.issues ?? [];
  return (
    <Show when={issues().length > 0}>
      <details class="agents-plan-sec" data-sec="continuity" open>
        <summary>{s.continuity(issues().length)}</summary>
        <For each={issues()}>
          {(issue) => (
            <p class="agents-note">
              <b>{issue.file}.lim:{issue.line}</b>{" "}
              {issue.kind === "stage" ? s.stageChange(issue.name, issue.before, issue.after) : issue.kind === "variable" ? s.missingVariable(issue.name) : s.missingTarget(issue.name)}
            </p>
          )}
        </For>
      </details>
    </Show>
  );
}

/**
 * 会話タイムライン内のサブタスク一覧下部に表示する「まとめて確認」サマリーカード。
 * 担当範囲の重複警告、完了サブタスクのインライン差分確認導線、および一括反映ボタンを提供する
 * （統合差分のファイル別詳細やマージ順序は右ペインの PlanSummary に表示し、アセット変更がある場合は素材画面での確認導線も表示する）。
 */
function PlanReviewCard(props: { pane: AgentsPane; thread: Thread; parent: AgentTaskView; act: TaskActs }) {
  const s = S.agents.plan.summary;
  const plan = () => props.parent.plan!;
  const views = createMemo(() => jobViews(props.parent, planChildren(props.thread, props.parent), props.pane.src.scenes()));
  const overlaps = createMemo(() => planOverlaps(plan().jobs));
  const first = () => views().find((v) => v.state === "ready");
  const finished = () => plan().phase === "done" && props.parent.status === "ready";
  const merge = () => plan().merge;
  const openFirst = () => {
    const child = first()?.child;
    if (!child) return;
    props.pane.selectCase(child.id);
    props.pane.showInline(child);
  };
  return (
    <section class="agents-plan-card" data-phase={plan().phase} aria-label={s.title}>
      <div class="agents-plan-card-head">
        <b>{s.title}</b>
        <span class="spacer" />
        <span class={["agents-pill", overlaps().length > 0 ? "err" : "ok"]} data-pill={overlaps().length > 0 ? "overlap" : "no-overlap"}>
          {overlaps().length > 0 ? s.hasOverlap : s.noOverlap}
        </span>
      </div>
      {/* 自動マージで競合したサブタスクおよび担当スコープ外を変更したサブタスクの警告（該当がある場合のみ表示） */}
      <For each={merge()?.conflicts ?? []}>{(c) => <span class="agents-note" data-note="conflict">{s.conflictNote(c.job + 1, c.path)}</span>}</For>
      <For each={merge()?.outside ?? []}>{(o) => <span class="agents-note" data-note="outside">{s.outsideNote(o.job + 1, o.path, o.lines)}</span>}</For>
      <PlanIssues parent={props.parent} />
      <div class="agents-plan-card-acts">
        <button type="button" class={finished() ? "" : "primary"} data-act="plan-review-inline" disabled={!first()} onClick={openFirst}>
          {first() ? s.review(first()!.index + 1) : s.reviewNone}
        </button>
        <button type="button" class={finished() ? "primary" : ""} data-act="plan-adopt-inline" title={s.adoptAllTitle} disabled={!finished()} onClick={() => void props.act(props.parent, "adopt")}>
          {s.adoptAll}
        </button>
        <AssetsEntry pane={props.pane} task={props.parent} />
      </div>
    </section>
  );
}

/** 単一サブタスクのカード表示（通し番号／完了アイコン、タスク名、担当スコープとエージェント、進行ステータス・所要時間・変更行数。編集中はフォームに切り替わる）。 */
function JobCard(props: { pane: AgentsPane; parent: AgentTaskView; v: JobView; jobs: readonly PlanJob[]; editing: boolean; act: TaskActs; replace(job: PlanJob): void; remove(): void }) {
  const v = () => props.v;
  const a = S.agents.plan;
  const [retrying, setRetrying] = createSignal(false);
  const done = () => v().state === "ready" || v().state === "adopted";
  const canRetry = () => !props.editing && !retrying() && (v().state === "failed" || v().state === "cancelled") && props.parent.plan?.phase !== "planning" && props.parent.status !== "adopted" && props.parent.status !== "discarded";
  const retry = async () => {
    if (!canRetry()) return;
    setRetrying(true);
    try {
      await props.pane.src.api.retryPlanJob(props.parent.id, v().index);
      await props.pane.reload();
    } catch (e) {
      props.pane.src.notify(a.retryFailed(errorText(e)));
    } finally {
      setRetrying(false);
    }
  };
  const open = () => {
    const c = v().child;
    if (!c) return;
    props.pane.selectCase(c.id);
    props.pane.showInline(c);
  };
  const changing = () => props.editing && !v().child;
  const time = () => {
    const c = v().child;
    if (!c) return "";
    if (v().state === "running" || v().state === "approval") return elapsed(clock() - Date.parse(c.created));
    return v().delta ? a.delta(v().delta!.added, v().delta!.removed) : "";
  };
  const approvals = () => (v().child ? pendingApprovals(v().child!) : []);
  /** 先行サブタスクの完了待ち状態か（既に実行中・承認待ち・完了済みのサブタスクでは非表示）。 */
  const waits = () => (v().job.after?.length ?? 0) > 0 && !done() && v().state !== "running" && v().state !== "approval";
  return (
    <div class={["agents-job", `is-${v().state}`]} data-job={v().index} data-state={v().state} style={{ "--agent-hue": String(hue(v().child?.agent.id ?? v().job.agent?.id ?? props.parent.agent.id)) }}>
      <span class="agents-job-no">{done() ? <Icon name="check" /> : v().index + 1}</span>
      <div class="agents-job-main">
        <Show when={!changing()} fallback={<JobEditor pane={props.pane} parent={props.parent} job={v().job} index={v().index} jobs={props.jobs} replace={props.replace} remove={props.remove} />}>
          <b class="agents-job-title">{v().job.title}</b>
          <span class="agents-note">{[scopeText(v()), agentName(props.pane, props.parent, v()), waits() ? a.after(nos(v().job.after!)) : ""].filter((x) => x !== "").join(a.gap)}</span>
          <Show when={v().state === "running" || v().state === "approval"}>
            <div class="agents-job-prog" aria-hidden="true">
              <i />
            </div>
          </Show>
          <Show when={approvals().length > 0}>
            <For each={approvals()} keyed={(x) => x.id}>
              {(ask) => <ApprovalBox pane={props.pane} approval={ask()} task={v().child!} act={props.act} compact />}
            </For>
          </Show>
        </Show>
      </div>
      <div class="agents-job-side">
        <span class={["agents-pill", v().state === "ready" || v().state === "adopted" ? "ok" : v().state === "failed" || v().state === "blocked" ? "err" : v().state === "approval" ? "warn" : v().state === "running" ? "on" : ""]} data-pill={v().state}>
          {a.state[v().state] ?? v().state}
        </span>
        <Show when={canRetry()}>
          <button type="button" class="ghost" data-act="job-retry" disabled={retrying()} onClick={() => void retry()}>
            {a.retryJob}
          </button>
        </Show>
        <span class="agents-note agents-job-time">{time()}</span>
        <Show when={v().child}>
          <button type="button" class="ghost agents-job-open" data-act="job-open" title={a.open(v().index + 1)} aria-label={a.open(v().index + 1)} onClick={open}>
            <Icon name="chevron" />
          </button>
        </Show>
      </div>
    </div>
  );
}

/** 未開始サブタスクの編集フォーム（タスク名、対象ファイル、担当シーン、指示プロンプト、担当エージェント、先行依存サブタスク）。 */
function JobEditor(props: { pane: AgentsPane; parent: AgentTaskView; job: PlanJob; index: number; jobs: readonly PlanJob[]; replace(job: PlanJob): void; remove(): void }) {
  const a = S.agents.plan.editor;
  const files = createMemo(() => scenesByFile(props.pane.src.scenes()));
  const scenes = () => files().get(props.job.scope.file) ?? [];
  const agents = () => (props.pane.state()?.agents ?? []).filter((x) => x.found && x.protocol !== "cli");
  const set = (change: Partial<PlanJob>) => props.replace({ ...props.job, ...change });
  const toggleScene = (label: string, on: boolean) => {
    const now = props.job.scope.scenes ?? [];
    const next = on ? [...now, label] : now.filter((x) => x !== label);
    set({ scope: { file: props.job.scope.file, ...(next.length > 0 ? { scenes: next } : {}) } });
  };
  /** サブタスク個別の担当エージェントを更新する（空文字は親タスクと同じエージェントを使用）。 */
  const chooseAgent = (id: string) => {
    const { agent: _old, ...rest } = props.job;
    props.replace(id === "" ? rest : { ...rest, agent: { id } });
  };
  const toggleAfter = (n: number, on: boolean) => {
    const now = props.job.after ?? [];
    const next = (on ? [...now, n] : now.filter((x) => x !== n)).sort((x, y) => x - y);
    const { after: _old, ...rest } = props.job;
    props.replace(next.length > 0 ? { ...rest, after: next } : rest);
  };
  return (
    <div class="agents-job-edit">
      <label>
        <span class="agents-note">{a.title}</span>
        <input type="text" data-field="title" value={props.job.title} onChange={(e) => e.currentTarget.value.trim() !== "" && set({ title: e.currentTarget.value.trim() })} />
      </label>
      <label>
        <span class="agents-note">{a.file}</span>
        <select data-field="file" onChange={(e) => set({ scope: { file: e.currentTarget.value } })}>
          <For each={[...files().keys()]}>
            {(f) => (
              <option value={f} selected={f === props.job.scope.file}>
                {f}.lim
              </option>
            )}
          </For>
        </select>
      </label>
      <div class="agents-job-scenes" role="group" aria-label={a.scenes}>
        <span class="agents-note">{a.scenes}</span>
        <button type="button" class={["agents-chip", { on: !props.job.scope.scenes?.length }]} aria-pressed={!props.job.scope.scenes?.length ? "true" : "false"} onClick={() => set({ scope: { file: props.job.scope.file } })}>
          {a.whole}
        </button>
        <For each={scenes()}>
          {(label) => {
            const on = () => props.job.scope.scenes?.includes(label) === true;
            return (
              <button type="button" class={["agents-chip", { on: on() }]} data-scene={label} aria-pressed={on() ? "true" : "false"} onClick={() => toggleScene(label, !on())}>
                {`#${label}`}
              </button>
            );
          }}
        </For>
      </div>
      <label>
        <span class="agents-note">{a.prompt}</span>
        <textarea data-field="prompt" rows="3" value={props.job.prompt} onChange={(e) => e.currentTarget.value.trim() !== "" && set({ prompt: e.currentTarget.value.trim() })} />
      </label>
      <label>
        <span class="agents-note">{a.agent}</span>
        <select data-field="agent" onChange={(e) => chooseAgent(e.currentTarget.value)}>
          <option value="" selected={!props.job.agent}>
            {a.parentAgent}
          </option>
          <For each={agents()}>
            {(x) => (
              <option value={x.id} selected={props.job.agent?.id === x.id}>
                {x.name}
              </option>
            )}
          </For>
        </select>
      </label>
      <Show when={props.index > 0}>
        <div class="agents-job-scenes" role="group" aria-label={a.after}>
          <span class="agents-note">{a.after}</span>
          <For each={Array.from({ length: props.index }, (_, i) => i)}>
            {(n) => {
              const on = () => props.job.after?.includes(n) === true;
              return (
                <button type="button" class={["agents-chip", { on: on() }]} data-after={n} aria-pressed={on() ? "true" : "false"} onClick={() => toggleAfter(n, !on())}>
                  {S.agents.plan.jobNo(n + 1)}
                </button>
              );
            }}
          </For>
        </div>
      </Show>
      <button type="button" class="ghost danger agents-job-remove" data-act="job-remove" onClick={() => props.remove()}>
        {a.remove}
      </button>
    </div>
  );
}

/** 統合変更セット内の 1 ファイル行（追加・削除行数を表示し、クリックで差分を展開）。 */
function MergedFile(props: { pane: AgentsPane; parent: AgentTaskView; file: AgentTaskView["changes"][number]; siblings: readonly string[] }) {
  const [groups, setGroups] = createSignal<DiffHunk[] | null>(null);
  const [open, setOpen] = createSignal(false);
  const toggle = () => {
    setOpen(!open());
    if (open() || groups()) return;
    void props.pane.src.api.agentDiff(props.parent.id, props.file.path).then(
      (p) => setGroups(diffHunks(p.mine ?? "", p.theirs ?? "")),
      () => setGroups([]),
    );
  };
  return (
    <div class="agents-merge-file" data-file={props.file.path}>
      <button type="button" class="ghost agents-merge-row" aria-expanded={open() ? "true" : "false"} title={S.agents.plan.summary.diff} onClick={toggle}>
        <span class="mono agents-frow-text" title={props.file.path}>{middleTruncated(props.file.path, props.siblings)}</span>
        <span class="agents-pill ok">{`+${props.file.added}`}</span>
        <span class="agents-pill err">{`−${props.file.removed}`}</span>
      </button>
      <Show when={open() && groups()}>
        {(g) => <DiffGroups groups={g()} sceneName={() => undefined} speakers={props.pane.src.speakers()} colors={props.pane.src.speakerColors()} empty={S.agents.noChanges} />}
      </Show>
    </div>
  );
}

/** 右ペインの「まとめて確認」パネル（完了サブタスクの統合変更セット、品質チェック結果、担当重複、マージ順序、個別確認と一括反映）。 */
export function PlanSummary(props: { pane: AgentsPane; thread: Thread; parent: AgentTaskView; act: TaskActs }) {
  const s = S.agents.plan.summary;
  const plan = () => props.parent.plan!;
  const kids = createMemo(() => planChildren(props.thread, props.parent));
  const views = createMemo(() => jobViews(props.parent, kids(), props.pane.src.scenes()));
  const counts = createMemo(() => planCounts(views()));
  const overlaps = createMemo(() => planOverlaps(plan().jobs));
  const merge = () => plan().merge;
  const first = () => views().find((v) => v.state === "ready");
  const finished = () => plan().phase === "done" && props.parent.status === "ready";
  const waiting = () => views().filter((v) => v.state === "running" || v.state === "approval" || v.state === "waiting").map((v) => v.index);
  const merged = () => (merge()?.merged ?? []).filter((i) => views()[i]?.state === "ready" || views()[i]?.state === "adopted");
  /** 最初の完了済みサブタスクを選択し、その変更内容をシナリオエディタのインライン差分で開く。 */
  const openFirst = () => {
    const child = first()?.child;
    if (!child) return;
    props.pane.selectCase(child.id);
    props.pane.showInline(child);
  };
  return (
      <div class="agents-plan-summary" data-phase={plan().phase}>
      <div class="agents-plan-summary-top">
        <span class="agents-note tn">{s.count(counts().ready)}</span>
      </div>
      <div class="agents-plan-summary-body">
        <div class="agents-merge-files">
          <Show when={props.parent.changes.length > 0} fallback={<p class="agents-note">{s.none}</p>}>
            <For each={props.parent.changes} keyed={(c) => c.path}>
              {(c) => <MergedFile pane={props.pane} parent={props.parent} file={c()} siblings={props.parent.changes.map((x) => x.path)} />}
            </For>
          </Show>
        </div>
        <PlanIssues parent={props.parent} />
        <Show when={props.parent.gate}>{(g) => <GateBadges gate={g()} open={(f, l) => props.pane.src.open(f, l)} />}</Show>
        <div class="agents-plan-rule" />
        <section class="agents-plan-sec">
          <b>{s.overlap}</b>
          <div class="agents-plan-secrow">
            <span class={["agents-pill", overlaps().length > 0 ? "err" : "ok"]} data-pill={overlaps().length > 0 ? "overlap" : "no-overlap"}>
              {overlaps().length > 0 ? s.hasOverlap : s.noOverlap}
            </span>
            <span class="agents-note">{overlaps().length > 0 ? S.agents.plan.overlapAlert(overlaps()[0]![0] + 1, overlaps()[0]![1] + 1) : s.separate(counts().total)}</span>
          </div>
        </section>
        <Show when={(merge()?.conflicts.length ?? 0) > 0}>
          <section class="agents-plan-sec" data-sec="conflicts">
            <b>{s.conflicts}</b>
            <For each={merge()!.conflicts}>{(c) => <span class="agents-note">{s.conflictNote(c.job + 1, c.path)}</span>}</For>
          </section>
        </Show>
        <Show when={(merge()?.outside.length ?? 0) > 0}>
          <section class="agents-plan-sec" data-sec="outside">
            <b>{s.outside}</b>
            <For each={merge()!.outside}>{(o) => <span class="agents-note">{s.outsideNote(o.job + 1, o.path, o.lines)}</span>}</For>
          </section>
        </Show>
        <section class="agents-plan-sec">
          <b>{s.order}</b>
          <Show when={merged().length > 0}>
            <div class="agents-plan-secrow">
              <span class="agents-plan-no">1</span>
              <span>{s.orderMerged(nos(merged()))}</span>
              <span class="spacer" />
              <span class="agents-note">{s.orderReady}</span>
            </div>
          </Show>
          <Show when={waiting().length > 0}>
            <div class="agents-plan-secrow">
              <span class="agents-plan-no">{merged().length > 0 ? 2 : 1}</span>
              <span class="agents-note">{nos(waiting())}</span>
              <span class="spacer" />
              <span class="agents-note">{s.orderWaiting}</span>
            </div>
          </Show>
        </section>
      </div>
      <footer class="agents-review-foot agents-plan-summary-foot">
        <button type="button" class={finished() ? "" : "primary"} data-act="plan-review" disabled={!first()} onClick={openFirst}>
          {first() ? s.review(first()!.index + 1) : s.reviewNone}
        </button>
        <button type="button" class={finished() ? "primary" : ""} data-act="plan-adopt" title={s.adoptAllTitle} disabled={!finished()} onClick={() => void props.act(props.parent, "adopt")}>
          {s.adoptAll}
        </button>
        {/* サブタスクが生成・更新したアセットも統合用の親作業コピーへ集約されるため、素材画面のレビュー導線から一括確認・反映できる */}
        <AssetsEntry pane={props.pane} task={props.parent} />
      </footer>
      </div>
  );
}
