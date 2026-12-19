import { createMemo, createSignal, For, Show } from "solid-js";
import type { ConsultInfo, ConsultSource } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import { AgentText, type CodeRenderer, type LineRefRenderer } from "./agent-text.tsx";
import { lastThoughtOf, ThoughtBox } from "./agents-thought.tsx";
import { ACTIVE, BLIND_HUE, clock, clockText, elapsed, hue, whoOf } from "./agents-shared.ts";
import { codeProposalRenderer, sameProposalTarget, type ApplyCodeFn } from "./code-proposal.tsx";
import { answerText, applyChoices, proposalRows, type ApplyHow, type ProposalTarget } from "./model/consult.ts";
import type { ReportProposalOption } from "./model/report-proposals.ts";
import { S } from "./strings.ts";
import { recordText } from "./record-text.ts";
import type { PartsShown } from "./agents-session.tsx";

/**
 * 相談モード（読み取り専用の AI 依頼: `docs/design/ai-mode.md` 第6章）の提案1件を表示するカードコンポーネント。
 * タイトル（アクション名）・校閲済みバッジ・適用先位置・時刻・回答テキスト・差分プレビュー行・操作ボタン（直後に追加・置換・別案生成・削除）を表示する。
 * 実行中は進行ステップとストリーミング応答断片を表示し、適用完了後は1行サマリー（適用位置・時刻・元に戻す）に折りたたむ。
 * 作業コピーや承認フローは持たず、提案生成時点の対象行が変更されていないか検証した上でシナリオへ直接適用する（変更履歴にも記録される）。
 */

export interface ConsultCardHost {
  /** 提案をシナリオへ適用する。成功時は `true` を返し（失敗理由は呼び出し側が通知）、適用済みマークも呼び出し側が記録へ保存する。 */
  apply(task: AgentTaskView, how: ApplyHow): Promise<boolean>;
  cancel(task: AgentTaskView): void;
  /** 同じプロンプト条件で別案を再生成する（クイック操作のみ対応）。 */
  retry(task: AgentTaskView): void;
  /** シナリオの指定ファイル・行をエディタで開く。 */
  open(file: string, line: number): void;
  /** 提案のインライン差分をエディタ上に表示した状態で指定行を開く（指摘行や差分行番号からのジャンプ用）。 */
  openAt(task: AgentTaskView, file: string, line: number): void;
  /** 現在開いているシナリオに対する置換提案のうち、未適用の残りチャンク情報を返す（チャンク単位の部分適用・スキップ後用。不明時は `null`）。 */
  partsShown?(task: AgentTaskView): PartsShown | null;
  /** 適用済みの提案をこの画面から Undo 可能か（現在のセッションで適用し、まだ巻き戻していない場合）。 */
  canUndo(task: AgentTaskView): boolean;
  undo(task: AgentTaskView): void;
  /** この相談レコードを履歴から削除する。 */
  remove(task: AgentTaskView): void;
  /** 提案差分をエディタ上にインライン表示中か（`agents-inline.tsx`）の判定とトグル切り替え（未オープンファイルでも切り替え時に対象ファイルを開く）。 */
  inlineShowing(task: AgentTaskView): boolean;
  toggleInline(task: AgentTaskView): void;
  /** テキスト回答から抽出した書き換え提案（単一コードブロックまたは複数案）を返す。該当なしの場合は `null`。 */
  reportProposals?(task: AgentTaskView): { target: ProposalTarget; options: ReportProposalOption[] } | null;
  reportPick?(id: string): number;
  pickReportOption?(task: AgentTaskView, index: number): void;
  /** 回答内のコードブロック提案を指定行範囲へ適用する関数。 */
  applyCode?: ApplyCodeFn;
  /** 現在エディタで選択中の行範囲（明示ターゲットがない提案の適用先として使用）。 */
  caret?(): ProposalTarget | null;
}

/** 実行中の最新ストリーミング応答テキスト断片を取得する。 */
function liveText(t: AgentTaskView): string {
  for (let i = t.events.length - 1; i >= 0; i--) {
    const e = t.events[i]!;
    if (e.type === "message" && e.text.trim()) return e.text.trim();
  }
  return "";
}

/** 失敗理由の表示文字列を返す（既知のエラー種別は現在の表示言語に翻訳し、それ以外は記録されたメッセージをそのまま返す）。 */
function failureText(t: AgentTaskView, info: ConsultInfo): string {
  const f = info.failure;
  const say = f ? S.agents.consulting.failure[f.code] : undefined;
  return say ? say(f?.detail ?? "") : recordText(t.error ?? "");
}

/** 提案の適用位置ラベルを整形する（挿入は「59 行の後ろ」、置換は「58〜59 行」など）。 */
function placeText(source: ConsultSource, how: ApplyHow): string {
  return how === "insert" ? S.agents.consulting.after(source.to) : S.agents.pane.rangeLines(source.from, source.to);
}

export function ConsultCard(props: { task: AgentTaskView; hidden: boolean; index: number; host: ConsultCardHost; code: CodeRenderer }) {
  const t = () => props.task;
  const info = () => t().consult!;
  const result = () => info().result;
  /** 相談作成時の選択行情報。行範囲を持たない相談（素材・画面パーツ対象など）では `null` となり、回答テキストのみを表示する。 */
  const source = () => info().source ?? null;
  /** 適用済みステータス情報（履歴データに永続化されるため、リロード後や別ウィンドウでも維持される）。 */
  const applied = () => info().applied ?? null;
  const [applying, setApplying] = createSignal(false);
  const active = () => ACTIVE.has(t().status);
  const who = () => whoOf(t(), props.hidden, props.index);
  const title = () => (info().mode === "action" && info().action ? S.agents.consulting.actions[info().action!]! : S.agents.pane.answerOf(who().name));
  const took = () => (active() ? clock() : Date.parse(t().updated)) - Date.parse(t().created);
  const live = createMemo(() => liveText(t()));
  const lastThought = createMemo(() => lastThoughtOf(t()));
  const reportOpts = createMemo(() => props.host.reportProposals?.(t()) ?? null);
  /** 推奨される既定の適用方法（位置ラベル表示および差分プレビューの基準に使用）。 */
  const first = () => applyChoices(info())[0]!;
  const proposalTarget = createMemo(
    () => {
      const s = source();
      return s && result()?.kind !== "lim" ? { file: s.file, from: s.from, to: s.to } : null;
    },
    { equals: sameProposalTarget },
  );
  const codeBlock = props.host.applyCode
    ? codeProposalRenderer(
        proposalTarget,
        async (target, code, how, undone) => {
          const done = await props.host.applyCode!(target, code, how, undone);
          if (done && props.host.inlineShowing(t())) props.host.toggleInline(t());
          return done;
        },
        (file, line) => props.host.open(file, line),
        props.host.caret,
      )
    : undefined;

  /** 未処理の残り差分チャンク情報（部分適用・スキップ後の状態。`null` の場合は全チャンクを表示）。 */
  const parts = () => props.host.partsShown?.(t()) ?? null;
  /** 一部の差分チャンクがすでに適用またはスキップ済みか（`true` の場合、一括置換ボタンのラベルが「残りを反映」に変わる）。 */
  const partial = () => {
    const p = parts();
    return !!p && p.open.length < p.total;
  };
  /** 表示する差分行リスト（置換時は変更チャンク単位で構築し、部分適用後は未処理チャンクのみに絞る）。 */
  const rows = createMemo(() => {
    const r = result();
    const s = source();
    const p = parts();
    const open = p ? new Set(p.open) : null;
    return r?.kind === "lim" && r.lim && s ? proposalRows(s, r.lim, first(), open ? (i) => open.has(i) : undefined) : [];
  });
  /** 相談対象ファイルの指定行を開き、インライン差分を表示する。 */
  const openAt = (line: number) => {
    const s = source();
    if (s) props.host.openAt(t(), s.file, line);
  };
  /** 回答文中の行番号参照（相談対象の行範囲内のもの）を、該当行の差分へジャンプするボタンとして描画する。 */
  const lineRef: LineRefRenderer = (from, _to, text) => {
    const s = source();
    if (!s || from < s.from || from > s.to) return null;
    return (
      <button type="button" class="agent-line-ref" title={S.agents.consulting.goLine(from)} onClick={() => openAt(from)}>
        {text}
      </button>
    );
  };

  const apply = async (how: ApplyHow) => {
    if (applying() || applied()) return;
    setApplying(true);
    try {
      await props.host.apply(t(), how);
    } finally {
      setApplying(false);
    }
  };

  return (
    <Show
      when={!(applied() && !active())}
      fallback={
        <div class="agents-applied consult-card is-ready is-applied" data-id={t().id}>
          <span class="agents-chip on">{title()}</span>
          <span class="agent-card-meta">{source() ? S.agents.consulting.appliedRow(applied()!, source()!.from, source()!.to) : ""}</span>
          <span class="spacer" />
          <time class="agents-time">{clockText(t().updated)}</time>
          <Show when={props.host.canUndo(t())}>
            <button type="button" class="ghost" onClick={() => props.host.undo(t())}>
              {S.assets.undo}
            </button>
          </Show>
        </div>
      }
    >
      <article class={["agent-card", "consult-card", `is-${t().status}`, { live: active() }]} style={{ "--agent-hue": String(props.hidden ? BLIND_HUE : hue(t().agent.id)) }} data-id={t().id}>
        <header class="agent-card-head">
          <span class={["agent-orb", `is-${t().status}`, { live: active() }]} aria-hidden="true" />
          <b class="agent-card-name">{title()}</b>
          <Show when={result()?.review?.automatic}>
            <span class="agents-pill ok">{S.agents.consulting.reviewed}</span>
          </Show>
          <Show when={result()?.kind === "lim" && source()}>
            <span class="agent-card-meta">{placeText(source()!, first())}</span>
          </Show>
          <Show when={result()?.kind === "issues" && source()}>
            <span class="agent-card-meta">{S.agents.consulting.lines(source()!.from, source()!.to)}</span>
          </Show>
          <span class="spacer" />
          <Show when={t().status === "failed" || t().status === "cancelled"}>
            <span class="agent-status">{S.agents.status[t().status]}</span>
          </Show>
          <Show when={!active()}>
            <time class="agents-time">{clockText(t().updated)}</time>
          </Show>
        </header>

        <Show when={active()}>
          <div class="agent-progress" role="status">
            <div class="agent-progress-bar" aria-hidden="true" />
            <div class="agent-progress-row">
              <span class="agent-phase">{S.agents.consulting.phase[info().phase ?? "connecting"]}</span>
              <span class="spacer" />
              <span class="agent-progress-meta agent-elapsed">{elapsed(took())}</span>
            </div>
          </div>
          <Show when={!props.hidden && lastThought().length > 0}>
            <ThoughtBox text={lastThought()} live={true} />
          </Show>
          <Show when={live()}>
            <AgentText class="agent-live" text={live().slice(-600)} />
          </Show>
          <div class="agent-card-foot">
            <Show when={t().capabilities?.cancel}>
              <button type="button" class="ghost" onClick={() => props.host.cancel(t())}>
                {S.agents.cancel}
              </button>
            </Show>
          </div>
        </Show>

        <Show when={t().status === "failed"}>
          <p class="agent-error">{failureText(t(), info())}</p>
        </Show>
        <Show when={t().status === "failed" || t().status === "cancelled"}>
          <div class="agent-card-foot">
            <Show when={info().mode === "action"}>
              <button type="button" class="ghost" title={S.agents.consulting.retryTitle} onClick={() => props.host.retry(t())}>
                {S.agents.consulting.retry}
              </button>
            </Show>
            <span class="spacer" />
            <button type="button" class="ghost" onClick={() => props.host.remove(t())}>
              {S.agents.pane.delete}
            </button>
          </div>
        </Show>

        <Show when={!active() && result()}>
          {(r) => (
            <div class="consult-result">
              <Show when={answerText(r()).trim()}>
                <AgentText class="agent-answer" text={recordText(answerText(r()))} code={props.code} codeBlock={codeBlock} lineRef={lineRef} />
              </Show>
              <Show when={r().review?.changed}>
                <p class="agents-note">{S.agents.consulting.reviewChanged}</p>
              </Show>
              <Show when={r().kind === "issues"}>
                <Show when={r().issues.length > 0} fallback={<p class="agents-note">{S.agents.consulting.noIssues}</p>}>
                  <ul class="consult-issues">
                    <For each={r().issues}>
                      {(i) => (
                        <li class={`is-${i.severity}`}>
                          <span class={["agents-pill", i.severity === "error" ? "err" : i.severity === "warning" ? "warn" : ""]}>{S.agents.consulting.severity[i.severity]}</span>
                          <div class="consult-issue-text">
                            <strong>{i.title}</strong>
                            <p>{i.detail}</p>
                          </div>
                          <Show when={i.line && source()}>
                            <button type="button" class="ghost consult-line" onClick={() => props.host.open(source()!.file, i.line!)}>
                              {S.agents.consulting.goLine(i.line!)}
                            </button>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </Show>
              <Show when={r().kind === "lim" && r().lim && source()}>
                <Show when={(parts()?.done ?? 0) > 0}>
                  <p class="agents-note">{S.agents.inline.adoptedCount(parts()!.done)}</p>
                </Show>
                <Show when={rows().length > 0} fallback={<p class="agents-note">{partial() ? S.agents.consulting.noRest : S.agents.consulting.noChange}</p>}>
                  <div class="agents-diff" role="group" aria-label={S.agents.pane.proposalLabel}>
                    <For each={rows()}>
                      {(row) =>
                        row.kind === "gap" ? (
                          <div class="agents-dgap">{S.agents.pane.omitted(row.skipped)}</div>
                        ) : (
                          <div class={`agents-dl ${row.kind}`}>
                            {row.kind === "del" ? (
                              <button type="button" class="n agents-dl-open" title={S.agents.consulting.goLine(row.line)} onClick={() => openAt(row.line)}>
                                {row.line}
                              </button>
                            ) : (
                              <span class="n" />
                            )}
                            <span class="n">{row.kind === "add" ? row.line : ""}</span>
                            <span class="mk">{row.kind === "add" ? "+" : "−"}</span>
                            <span class="tx">{row.text || " "}</span>
                          </div>
                        )
                      }
                    </For>
                  </div>
                </Show>
              </Show>
              <Show when={r().warnings.length > 0}>
                <ul class="consult-warnings">
                  <For each={r().warnings}>
                    {(w) => (
                      <li>
                        {w.line ? `${S.agents.consulting.lines(w.line, w.line)}: ` : ""}
                        {recordText(w.message)}
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <div class="agent-card-foot consult-actions">
                <Show when={r().kind === "lim" && r().lim && source()}>
                  <button type="button" class={["agent-inline-show", { on: props.host.inlineShowing(t()) }]} aria-pressed={props.host.inlineShowing(t()) ? "true" : "false"} onClick={() => props.host.toggleInline(t())}>
                    {props.host.inlineShowing(t()) ? S.agents.inline.showing : S.agents.inline.show}
                  </button>
                  <For each={applyChoices(info())}>
                    {(how, n) => (
                      <button type="button" class={n() === 0 ? "primary" : ""} disabled={applying() || (how === "replace" && partial() && parts()!.open.length === 0)} onClick={() => void apply(how)}>
                        {how === "insert" ? S.agents.consulting.insert : partial() ? S.agents.inline.adoptRest : S.agents.consulting.replace}
                      </button>
                    )}
                  </For>
                </Show>
                <Show when={reportOpts()}>
                  {(rp) => (
                    <>
                      <Show when={rp().options.length > 1}>
                        <div class="agents-segd" role="group" aria-label={S.agents.inline.show}>
                          <For each={rp().options}>
                            {(opt) => {
                              const on = () => props.host.inlineShowing(t()) && (props.host.reportPick?.(t().id) ?? 0) === opt.index;
                              return (
                                <button type="button" class={["agents-seg", { on: on() }]} aria-pressed={on() ? "true" : "false"} title={opt.title || undefined} onClick={() => props.host.pickReportOption?.(t(), opt.index)}>
                                  {S.agents.inline.option(opt.index + 1)}
                                </button>
                              );
                            }}
                          </For>
                        </div>
                      </Show>
                      <button type="button" class={["agent-inline-show", { on: props.host.inlineShowing(t()) }]} aria-pressed={props.host.inlineShowing(t()) ? "true" : "false"} onClick={() => props.host.toggleInline(t())}>
                        {props.host.inlineShowing(t()) ? S.agents.inline.showing : S.agents.inline.show}
                      </button>
                    </>
                  )}
                </Show>
                <Show when={info().mode === "action"}>
                  <button type="button" title={S.agents.consulting.retryTitle} onClick={() => props.host.retry(t())}>
                    {S.agents.consulting.retry}
                  </button>
                </Show>
                <span class="spacer" />
                <button type="button" class="ghost" onClick={() => props.host.remove(t())}>
                  {S.agents.pane.delete}
                </button>
              </div>
            </div>
          )}
        </Show>
      </article>
    </Show>
  );
}
