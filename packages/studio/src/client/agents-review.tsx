import { phoneScenarioPath } from "../phone-agents.ts";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import type { AgentTaskView } from "../protocol.ts";
import type { Api } from "./api.ts";
import type { TaskActs } from "./agents-actions.ts";
import { AssetsEntry } from "./agents-assets.tsx";
import { playDraft } from "./agents-play.tsx";
import { ACTIVE, type AgentsPane } from "./agents-shared.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { diffError, diffFailures, type DiffReport } from "./agents-diff-read.ts";
import { DiffGroups } from "./agents-diff.tsx";
import { diffHunks, type DiffHunk } from "./model/agent-diff.ts";
import { composerMode, interrupted, needsReview } from "./model/agent-threads.ts";
import { affectedScreens, changedSelectors } from "./model/screen-draft.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";
import { recordText } from "./record-text.ts";

/**
 * 会話タイムライン内の提案レビューカード本体。選択中の提案に対する品質チェック結果、変更ファイル一覧、
 * および反映・再チェック・テストプレイ・破棄などの操作ボタンを表示する。
 * シナリオ（`.lim`）の変更内容はエディタ上のインライン差分（agents-inline.tsx）で確認・部分反映でき、
 * エディタ上にインライン表示できない変更（新規追加・削除ファイルや非シナリオファイル）はカード内のファイル行をクリックして差分を展開表示する。
 */

/** 品質チェック結果の件数バッジ群（通過・エラー・警告・テスト・未到達行）。 */
export function GateBadges(props: { gate: NonNullable<AgentTaskView["gate"]>; open(file: string, line: number): void }) {
  const g = () => props.gate;
  return (
    <span class="agent-gate">
      <Show when={g().error}>{(e) => <span class="agents-pill err" title={recordText(e())}>{S.agents.gateFailed(recordText(e()).slice(0, 60))}</span>}</Show>
      <Show when={!g().error}>
        <span class={["agents-pill", g().ok ? "ok" : "warn"]}>
          <Show when={g().ok}>
            <Icon name="check" />
          </Show>
          {g().ok ? S.agents.gateOk : S.agents.gateNotOk}
        </span>
        <span class={["agents-pill", g().check.errors > 0 ? "err" : ""]}>{S.agents.gateErrors(g().check.errors)}</span>
        <span class={["agents-pill", g().check.warnings > 0 ? "warn" : ""]}>{S.agents.gateWarnings(g().check.warnings)}</span>
        <Show when={g().tests.files > 0}>
          <span class={["agents-pill", g().tests.failed > 0 ? "err" : "ok"]}>{S.agents.gateTests(g().tests.passed, g().tests.failed)}</span>
        </Show>
        <span class={["agents-pill", g().unreachable.some((u) => !u.maybe) ? "err" : g().unreachable.length > 0 ? "warn" : ""]} title={g().unreachable.map((u) => `${u.file}:${u.line}${u.maybe ? "?" : ""}`).join("\n")}>
          {S.agents.gateUnreachable(g().unreachable.length)}
        </span>
      </Show>
    </span>
  );
}

/**
 * 単一ファイルの差分表示コンポーネント（作業コピー作成時点と提案内容を比較。部分反映済みのファイルは直近の反映結果との残り差分を表示）。
 * サーバー側の 3-way マージと同じハンク分割順で並ぶため、`pick` 指定時はハンク単位での選択反映が可能。取得完了時にハンク一覧とタイムスタンプを `loaded` へ通知する。
 */
function FileDiff(props: {
  api: Api;
  pane: AgentsPane;
  task: string;
  path: string;
  stamp: string;
  scenarioDir: string;
  open(file: string, line: number): void;
  pick?: { checked(id: number): boolean; toggle(id: number): void };
  loaded?(stamp: string, groups: readonly number[][]): void;
  report?: DiffReport;
}) {
  const [groups, setGroups] = createSignal<DiffHunk[] | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  let loading = 0;
  // 対象タスク・ファイルパス・更新タイムスタンプ（追加依頼・再チェック・部分反映後）が変化したら差分を再取得する
  createEffect(
    () => `${props.task}:${props.path}:${props.stamp}`,
    () => {
      const mine = ++loading;
      setGroups(null);
      setFailure(null);
      const { task, stamp, path } = untrack(() => ({ task: props.task, stamp: props.stamp, path: props.path }));
      untrack(
        () =>
          void props.api.agentDiff(props.task, props.path).then(
            (p) => {
              if (mine !== loading) return;
              const g = diffHunks(p.taken ?? p.base ?? "", p.theirs ?? "");
              setGroups(g);
              props.report?.(task, stamp, path, false);
              props.loaded?.(stamp, g.map((x) => x.ids ?? []));
            },
            (e: unknown) => {
              if (mine !== loading) return;
              setFailure(diffError(e));
              props.report?.(task, stamp, path, true);
            },
          ),
      );
    },
  );
  const scenarioFile = () => (props.path.startsWith(`${props.scenarioDir}/`) && props.path.endsWith(".lim") ? props.path.slice(props.scenarioDir.length + 1, -4) : null);
  /** 指定行番号が属するシーンのラベル名を返す（`.lim` シナリオファイルのみ）。 */
  const sceneName = (line: number) => {
    const f = scenarioFile();
    return f ? props.pane.src.scenes().find((s) => s.file === f && line >= s.from && line <= s.to)?.label : undefined;
  };
  return (
    <Show when={groups()} fallback={<p class="agents-note agents-side-note" role="status">{failure() ?? "…"}</p>}>
      {(g) => <DiffGroups groups={g()} sceneName={sceneName} speakers={props.pane.src.speakers()} colors={props.pane.src.speakerColors()} empty={S.agents.noChanges} {...(scenarioFile() ? { open: (line: number) => props.open(scenarioFile()!, line) } : {})} {...(props.pick ? { pick: props.pick } : {})} />}
    </Show>
  );
}

/** 自動反映の対象外とするプログラムコードファイル（`.ts`, `.tsx`, `.js` 等）かを判定する（コード変更はユーザーが確認のうえ作業コピーから手動で取り込む）。 */
const isCode = (path: string) => /\.(m?[jt]sx?|cjs)$/i.test(path);

export function ReviewSection(props: {
  pane: AgentsPane;
  task: AgentTaskView;
  act: TaskActs;
  /** 同じ依頼内容を同一エージェント・最新プロジェクト状態で最初から再実行するコールバック。 */
  retry(task: AgentTaskView): void;
  /** 別のエージェントに提案差分とチェック結果を渡して読み取り専用でセカンドオピニオン監査を実行するコールバック（利用不可時は undefined）。 */
  audit?: (() => void) | undefined;
}) {
  const t = () => props.task;
  const scenario = () => props.pane.state()?.scenario ?? "scenario";
  /** カード内でアコーディオン展開中の変更ファイルパス（インライン表示対象外のファイル用）。 */
  const [opened, setOpened] = createSignal<string | null>(null);
  const reading = diffFailures(t);
  const [playing, setPlaying] = createSignal(false);
  const [auditing, setAuditing] = createSignal(false);
  const active = () => ACTIVE.has(t().status);
  /** ファイルパスがシナリオファイルであれば拡張子を除いたシナリオ名を返し、それ以外は null を返す。 */
  const scenarioOf = (path: string) => (path.startsWith(`${scenario()}/`) && path.endsWith(".lim") ? path.slice(scenario().length + 1, -4) : null);
  /** シナリオエディタ上でインライン差分表示が可能な変更ファイルか（変更種別が `modified` の `.lim` ファイル）。 */
  const inline = (c: { path: string; kind: string }) => (c.kind === "modified" && needsReview(t()) ? scenarioOf(c.path) : null);
  const canShow = () => needsReview(t()) && t().changes.some((c) => inline(c) !== null);
  const showing = () => props.pane.inlineShowing(t());
  /** 品質チェック結果のうち error 重要度の診断一覧（行番号付き）。 */
  const errors = () => (t().gate?.check.items ?? []).filter((i) => i.severity === "error");
  /** プロジェクト側の編集と競合して自動反映されなかったファイル一覧（コードファイルは別枠で案内するため除外）。 */
  const clashed = () => (t().adopted?.conflicts ?? []).filter((p) => !isCode(p));
  const written = () => t().adopted?.written ?? [];
  const canFollow = () => composerMode(t()).kind === "follow-up";
  const playable = () => !!t().workcopy && t().changes.some((c) => c.path.endsWith(".lim") && c.kind !== "deleted");
  const remote = props.pane.src.api.phoneLan;
  const canAdopt = (c: AgentTaskView["changes"][number]) => remote ? c.kind !== "deleted" && phoneScenarioPath(c.path, scenario()) : !isCode(c.path);
  const adoptable = () => t().changes.filter(canAdopt).length;
  const askFix = () => {
    const lines = errors().slice(0, 10).map((i) => `- ${i.file}.lim:${i.line} ${i.message}`);
    void props.act(t(), "follow-up", { text: [S.agents.pane.fixErrorsText(errors().length), ...lines].join("\n") });
  };
  /** 提案の変更をプロジェクトへ反映する（サーバー側はディスク上のファイルと照合するため、未保存のエディタ編集を先に保存する）。 */
  const adopt = async (paths?: string[]) => {
    const task = t();
    const stamp = task.updated;
    await props.pane.src.flush();
    await props.act(task, "adopt", { ...(paths ? { paths } : {}), stamp });
  };
  const open = (file: string, line?: number) => props.pane.src.open(file, line);
  /** 中止またはエラー終了したものの途中までのファイル変更が作業コピーに残っている状態か（確認して反映・破棄・再実行を選択可能）。 */
  const stopped = () => interrupted(t());
  const failed = () => stopped() && !t().stopped;
  /** 自動反映対象外のコードファイル変更が含まれているか。 */
  const hasCode = () => t().changes.some((c) => isCode(c.path));
  /** 提案内で追加・変更された CSS ファイルのパス一覧（削除されたファイルは除外）。 */
  const cssPaths = () => t().changes.filter((c) => c.kind !== "deleted" && c.path.endsWith(".css")).map((c) => c.path);
  /** 提案の CSS 変更が影響するシステム画面数（変更されたセレクタに一致するパーツを持つ画面数。未取得または CSS 変更なしの場合は 0）。 */
  const [affected, setAffected] = createSignal(0);
  let affectedAsked = 0;
  createEffect(
    () => (cssPaths().length > 0 ? `${t().id}\u0001${t().updated}\u0001${cssPaths().join("\u0001")}` : ""),
    (key) => {
      const mine = ++affectedAsked;
      if (key === "") return void setAffected(0);
      const [id, , ...paths] = key.split("\u0001");
      const api = untrack(() => props.pane.src.api);
      void Promise.all([api.screens(), ...paths.map((p) => api.agentDiff(id!, p))]).then(
        ([screens, ...pairs]) => {
          if (mine !== affectedAsked) return;
          const hit = new Set(pairs.flatMap((p) => affectedScreens(changedSelectors(p.base ?? "", p.theirs ?? ""), screens)));
          setAffected(hit.size);
        },
        // 影響画面数の算出に失敗した場合はバッジを表示しない
        () => mine === affectedAsked && setAffected(0),
      );
    },
  );
  const reveal = () => void props.pane.src.api.revealAgentWorkcopy(t().id).catch((e: unknown) => props.pane.src.notify(S.agents.failed(errorText(e))));
  const playThis = async () => {
    if (playing()) return;
    setPlaying(true);
    try {
      await playDraft(props.pane.src, t());
    } finally {
      setPlaying(false);
    }
  };
  return (
    <div class="agent-review">
      <div class="agent-gate-row">
        <Show when={t().gate}>{(g) => <GateBadges gate={g()} open={open} />}</Show>
        {/* CSS 変更を含む提案: 変更セレクタが影響するシステム画面数のバッジを表示 */}
        <Show when={affected() > 0}>
          <span class="agents-pill agent-affects">{S.agents.pane.affectsScreens(affected())}</span>
        </Show>
      </div>
      {/* 品質チェックでエラーが検出された場合: エラー行の一覧と修正依頼ボタンを表示 */}
      <Show when={errors().length > 0}>
        <div class="agents-errors">
          <For each={errors().slice(0, 8)}>
            {(i) => (
              <button type="button" class="agents-frow" onClick={() => open(i.file, i.line)}>
                <span class="agents-pill err">{S.agents.consulting.severity.error}</span>
                <span class="agents-frow-text">{i.message}</span>
                <span class="spacer" />
                <span class="agent-file-delta mono">{S.agents.pane.rangeLines(i.line, i.line)}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      {/* プロジェクト側の変更と競合した場合: 未反映ファイル一覧と解消アクションを表示 */}
      <Show when={clashed().length > 0 && t().status !== "adopted"}>
        <div class="agents-appr agents-clash" role="alert">
          <div class="agents-appr-head">
            <Icon name="warning" />
            <b>{S.agents.pane.clashTitle}</b>
          </div>
          <p class="agents-note">{S.agents.pane.clashNote}</p>
          <For each={clashed()}>
            {(p) => (
              <div class="agents-clash-row">
                <span class="mono" title={p}>{middleTruncated(p, clashed())}</span>
                <span class="agents-pill err">{S.agents.pane.clashed}</span>
              </div>
            )}
          </For>
          <Show when={written().length > 0}>
            <span class="agents-chip ok square">{S.agents.pane.writtenFiles(written().length)}</span>
          </Show>
          <div class="agent-approval-actions">
            <button type="button" class="primary" onClick={() => props.retry(t())}>
              {S.agents.inline.rerun}
            </button>
          </div>
        </div>
      </Show>
      <div class="agent-files agents-files">
        <For each={t().changes} keyed={(c) => c.path}>
          {(c) => {
            const file = () => inline(c());
            const on = () => (file() !== null ? showing() && props.pane.openFile() === file() : opened() === c().path);
            return (
              <div class={["agent-file", { on: on(), "is-code": isCode(c().path) }]}>
                <div class="agent-file-head">
                <button
                  type="button"
                  class={["agents-frow agent-file-name", { on: on() }]}
                  title={file() !== null ? S.agents.inline.show : undefined}
                  aria-expanded={file() !== null ? undefined : on() ? "true" : "false"}
                  onClick={() => (file() !== null ? props.pane.showInline(t(), file()!) : setOpened(on() ? null : c().path))}
                >
                  <span class={`agents-fk is-${c().kind}`}>{S.agents.pane.kindMark[c().kind]}</span>
                  <span class="mono agents-frow-text" title={c().path}>{middleTruncated(c().path, t().changes.map((x) => x.path))}</span>
                  <Show when={isCode(c().path)}>
                    <span class="agents-pill">{S.agents.pane.notAdopted}</span>
                  </Show>
                  <Show when={t().status !== "adopted" && t().adopted?.partial?.includes(c().path)}>
                    <span class="agents-pill ok">{S.agents.pane.partlyAdopted}</span>
                  </Show>
                  <span class="spacer" />
                  <span class="agent-file-delta">{`+${c().added} −${c().removed}`}</span>
                </button>
                {/* cast.json（キャラクター定義）を変更した提案: キャラクター画面で確認する導線ボタンを表示 */}
                <Show when={c().path === "cast.json" && c().kind !== "deleted" && props.pane.src.openCast}>
                  <button type="button" class="ghost agent-file-open" onClick={() => props.pane.src.openCast?.()}>
                    {S.agents.pane.showInCast}
                  </button>
                </Show>
                </div>
                <Show when={file() === null && opened() === c().path}>
                  <FileDiff api={props.pane.src.api} pane={props.pane} task={t().id} path={c().path} stamp={t().updated} scenarioDir={scenario()} open={open} report={reading.report} />
                  <Show when={t().status === "ready" && t().changes.length > 1 && canAdopt(c())}>
                    <button type="button" class="ghost agent-adopt-one" disabled={reading.failed()} onClick={() => void adopt([c().path])}>
                      {S.agents.adoptFile}
                    </button>
                  </Show>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <div class="agent-review-acts">
        <Show when={needsReview(t())}>
          <Show
            when={errors().length > 0}
            fallback={
              <button type="button" class="primary agent-adopt" disabled={reading.failed() || (remote && !adoptable())} onClick={() => void adopt()}>
                {adoptable() < t().changes.length && adoptable() > 0 ? S.agents.pane.adoptFiles(adoptable()) : S.agents.pane.adoptAll}
              </button>
            }
          >
            <Show when={canFollow()}>
              <button type="button" class="primary agents-fix" onClick={() => askFix()}>
                {S.agents.pane.fixShort}
              </button>
            </Show>
          </Show>
        </Show>
        <Show when={canShow()}>
          <button type="button" class={["agent-inline-show", { on: showing() }]} aria-pressed={showing() ? "true" : "false"} onClick={() => (showing() ? props.pane.closeInline(t().id) : props.pane.showInline(t()))}>
            {showing() ? (props.pane.wide() ? S.agents.inline.showingRight : S.agents.inline.showing) : S.agents.inline.show}
          </button>
        </Show>
        {/* CSS を変更した提案: 画面パーツ・CSS プレビューにこの案の CSS を仮適用して確認するボタンを表示 */}
        <Show when={needsReview(t()) && cssPaths().length > 0 && props.pane.current()?.id === t().id && props.pane.src.showCss}>
          <button type="button" class="agent-css-show" title={S.agents.pane.showCssTitle} onClick={() => props.pane.src.showCss?.()}>
            {S.agents.pane.showCss}
          </button>
        </Show>
        <AssetsEntry pane={props.pane} task={t()} />
        <Show when={needsReview(t())}>
          <Show when={!remote && playable() && errors().length === 0}>
            <button type="button" class="agent-play" disabled={playing()} onClick={() => void playThis()}>
              <Icon name="play" />
              {S.agents.playThis}
            </button>
          </Show>
          <Show when={!remote}>
            <button type="button" title={S.agents.recheck} onClick={() => void props.act(t(), "recheck")}>
              {S.agents.recheck}
            </button>
          </Show>
          <Show when={props.audit}>
            <button
              type="button"
              class="agent-audit"
              data-act="audit-other"
              disabled={auditing()}
              title={S.agents.askAbout.auditTitle}
              onClick={() => {
                if (auditing() || !props.audit) return;
                setAuditing(true);
                try {
                  props.audit();
                } finally {
                  setTimeout(() => setAuditing(false), 800);
                }
              }}
            >
              {S.agents.askAbout.audit}
            </button>
          </Show>
        </Show>
        {/* 中止または失敗した提案: 途中変更を保持したまま同一スレッドの新規タスクとして再実行するボタン */}
        <Show when={stopped()}>
          <button type="button" class="agent-retry" onClick={() => props.retry(t())}>
            {S.agents.retryTask}
          </button>
        </Show>
        {/* 失敗時: エージェントのインストール状態やログイン状態を設定画面の「エージェント」セクションで確認するボタン */}
        <Show when={failed()}>
          <button type="button" class="agent-check" onClick={() => props.pane.src.openSettings("agents")}>
            {S.agents.set.agentsPage.check}
          </button>
        </Show>
        <span class="spacer" />
        <Show when={needsReview(t()) && errors().length > 0}>
          <button type="button" class="ghost agent-adopt" disabled={reading.failed() || (remote && !adoptable())} onClick={() => void adopt()}>
            {S.agents.pane.adoptAnyway}
          </button>
        </Show>
        {/* 自動反映対象外のコードファイルを含む場合: 作業コピーのディレクトリを OS のファイラで開くボタン */}
        <Show when={hasCode() && t().workcopy && !active()}>
          <button type="button" class="ghost agent-reveal desktop-only" title={S.agents.pane.revealWorkcopyTitle} onClick={() => reveal()}>
            {S.agents.pane.revealWorkcopy}
          </button>
        </Show>
        <Show when={!active() && t().status !== "adopted" && t().status !== "discarded" && t().workcopy}>
          <button type="button" class="ghost danger" onClick={() => void askConfirm(S.agents.discardConfirm, { ok: S.agents.discard }).then((ok) => (ok ? props.act(t(), "discard") : undefined))}>
            {S.agents.discard}
          </button>
        </Show>
      </div>
    </div>
  );
}
