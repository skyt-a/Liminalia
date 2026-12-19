import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { playOffered } from "@liminalia/editor/pick";
import type { AgentTaskView, PlayMessage } from "../protocol.ts";
import type { TaskActs } from "./agents-actions.ts";
import { DiffGroups } from "./agents-diff.tsx";
import { diffError } from "./agents-diff-read.ts";
import { playUrl } from "./agents-play.tsx";
import { nameOf, whoOf, type AgentsPane } from "./agents-shared.ts";
import { gameOrigin } from "./game-origin.ts";
import { diffHunks, type DiffHunk, type DiffRow } from "./model/agent-diff.ts";
import { needsReview } from "./model/agent-threads.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { recordText } from "./record-text.ts";

/**
 * 複数案の並列比較ビュー。通常の 3 ペイン表示を折りたたみ、現在のプロジェクトと変更を含む各提案を同一開始位置から並べてテストプレイ・差分比較する。
 * 上部に「差分」「並べてテストプレイ」のモード切り替えと匿名比較（マスク）状態、その下に開始位置選択と「一緒に進める」同期操作バーを置き、
 * 各列にゲーム画面プレビュー、チェック結果バッジ、差分リスト、「反映」「追加で依頼」ボタンを並べる。匿名比較中はエージェント名とテーマ色を伏せる。
 */

/** 案ごとに読み込んだ差分データ（現在のプロジェクト側の行配列と差分ハンク一覧）。 */
interface Loaded {
  error?: string;
  before: string[];
  groups: DiffHunk[];
}

/** 現在のプロジェクト列に一度に表示する最大行数（離れた変更箇所の間をすべて展開して長大になるのを防ぐ）。 */
const NOW_ROWS = 60;

/** 品質チェック結果のバッジ群（通過・警告・テスト・未到達行。0 件の項目は省略し、反映済み・破棄済みの案はその状態を表示）。 */
function Gate(props: { task: AgentTaskView }) {
  const t = () => props.task;
  const g = () => t().gate;
  return (
    <>
      <Show when={t().status === "adopted" || t().status === "discarded"}>
        <span class={["agents-pill", t().status === "adopted" ? "ok" : ""]}>{S.agents.status[t().status]}</span>
      </Show>
      <Show when={g()}>
        {(gate) => (
          <Show
            when={!gate().error}
            fallback={
              <span class="agents-pill err" title={recordText(gate().error ?? "")}>
                {S.agents.gateFailed(recordText(gate().error ?? "").slice(0, 40))}
              </span>
            }
          >
            <span class={["agents-pill", gate().ok ? "ok" : "warn"]}>{gate().ok ? S.agents.gateOk : S.agents.gateNotOk}</span>
            <Show when={gate().check.errors > 0}>
              <span class="agents-pill err">{S.agents.gateErrors(gate().check.errors)}</span>
            </Show>
            <Show when={gate().check.warnings > 0}>
              <span class="agents-pill warn">{S.agents.gateWarnings(gate().check.warnings)}</span>
            </Show>
            <Show when={gate().tests.files > 0}>
              <span class={["agents-pill", gate().tests.failed > 0 ? "err" : "ok"]}>{S.agents.gateTests(gate().tests.passed, gate().tests.failed)}</span>
            </Show>
            <Show when={gate().unreachable.length > 0}>
              <span class={["agents-pill", gate().unreachable.some((u) => !u.maybe) ? "err" : "warn"]}>{S.agents.gateUnreachable(gate().unreachable.length)}</span>
            </Show>
          </Show>
        )}
      </Show>
    </>
  );
}

/** 比較ビューの 1 列（ヘッダー、ゲーム画面 iframe、ステータスバッジ、差分、フッター操作）。url が null の場合（差分のみモード）は iframe を非表示にする。 */
function Column(props: { hue: number | null; title: string; url: string | null; head: JSX.Element; pills: JSX.Element; foot?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="agents-cmp-col" style={props.hue === null ? {} : { "--agent-hue": String(props.hue) }}>
      <div class="agents-cmp-head">{props.head}</div>
      <Show when={props.url}>{(url) => <iframe class="agents-cmp-stage" title={props.title} src={url()} allow="autoplay" />}</Show>
      <div class="agents-cmp-pills">{props.pills}</div>
      {props.children}
      <Show when={props.foot}>
        <div class="agents-cmp-foot">{props.foot}</div>
      </Show>
    </section>
  );
}

export function CompareView(props: {
  pane: AgentsPane;
  /** 依頼スレッドのタイトル。 */
  title: string;
  /** 比較対象のタスク一覧（作業コピーが存在しファイル変更を持つ案）。 */
  tasks: AgentTaskView[];
  hidden: boolean;
  /** 「はじめから」に対応するプロジェクトの開始位置（対象スコープ未指定時のデフォルト開始位置）。 */
  entry?: string;
  /** シナリオディレクトリのプロジェクト相対パス。 */
  scenario: string;
  act: TaskActs;
  open(file: string, line?: number): void;
  /** 指定した案に対して追加指示を入力する（通常のスレッド表示に戻って該当案を選択し、入力欄にフォーカスする）。 */
  next(task: AgentTaskView): void;
  back(): void;
}) {
  let rootEl: HTMLElement | undefined;
  const [mode, setMode] = createSignal<"play" | "diff">("play");
  const target = () => props.tasks[0]?.target;
  /** デフォルトのテストプレイ開始位置（対象シーンの先頭、対象未指定なら entry）。 */
  const defaultStart = () => {
    const t = target();
    return t ? (t.label ? `${t.file}#${t.label}` : t.file) : (props.entry ?? "");
  };
  const [startPick, setStartPick] = createSignal<string | null>(null);
  const start = () => startPick() ?? defaultStart();
  /** テストプレイ開始位置の選択肢リスト（対象シーン先頭、「はじめから」、各シーン先頭）。 */
  const starts = createMemo(() => {
    const out: { value: string; text: string }[] = [];
    const add = (value: string, text: string) => out.some((o) => o.value === value) || out.push({ value, text });
    const t = target();
    if (t) add(defaultStart(), t.label ? S.agents.pane.headOf(`#${t.label}`) : S.agents.pane.headOf(`${t.file}.lim`));
    add(props.entry ?? "", S.agents.pane.fromStart);
    for (const s of props.pane.src.scenes()) add(`${s.file}#${s.label}`, S.agents.pane.headOf(`#${s.label}（${s.file}.lim）`));
    return out;
  });
  const startText = () => starts().find((o) => o.value === start())?.text ?? S.agents.pane.fromStart;

  // 全プレビュー列を同一操作で同期進行させる。選択肢表示中はドロップダウンで指定したテキストの選択肢を一括選択する（未指定なら手動選択）。
  // 選択肢候補はプレイヤー iframe からの play-offered メッセージで収集する（任意スクリプトからも送信されうるため、送信元 iframe とオリジンを検証し件数・文字数を制限して扱う）
  const [choose, setChoose] = createSignal("");
  /** 各プレビュー列で現在表示されている選択肢テキスト配列（列インデックス → 選択肢文字列配列）。 */
  const [offered, setOffered] = createSignal<Record<number, string[]>>({});
  const frames = () => [...(rootEl?.querySelectorAll<HTMLIFrameElement>("iframe.agents-cmp-stage") ?? [])];
  /** 同期選択ドロップダウンの候補一覧（全列の現在表示中の選択肢を重複排除し、選択中の値は非表示になっても維持する）。 */
  const choices = createMemo(() => {
    const now = [...new Set(Object.values(offered()).flat())];
    const picked = choose();
    return picked && !now.includes(picked) ? [...now, picked] : now;
  });
  onSettled(() => {
    const received = (e: MessageEvent) => {
      if (e.origin !== gameOrigin()) return;
      const i = frames().findIndex((f) => f.contentWindow === e.source);
      const options = i >= 0 ? playOffered(e.data) : null;
      if (options) setOffered((now) => ({ ...now, [i]: options }));
    };
    window.addEventListener("message", received);
    return () => window.removeEventListener("message", received);
  });
  const step = () => {
    const text = choose().trim();
    const msg: PlayMessage = { type: "liminalia:play-step", ...(text ? { choose: text } : {}) };
    for (const f of frames()) f.contentWindow?.postMessage(msg, gameOrigin());
  };

  // 比較対象の代表ファイルを決定して差分を取得する（対象スコープのファイル、なければ変更に含まれる最初の .lim シナリオファイル）
  const primary = createMemo(() => {
    const paths = props.tasks.flatMap((t) => t.changes.map((c) => c.path));
    const t = target();
    const want = t ? `${props.scenario}/${t.file}.lim` : null;
    if (want && paths.includes(want)) return want;
    return paths.find((p) => p.startsWith(`${props.scenario}/`) && p.endsWith(".lim")) ?? paths[0] ?? null;
  });
  const scenarioFile = () => {
    const p = primary();
    return p && p.startsWith(`${props.scenario}/`) && p.endsWith(".lim") ? p.slice(props.scenario.length + 1, -4) : null;
  };
  const [diffs, setDiffs] = createSignal<Record<string, Loaded>>({});
  let loading = 0;
  createEffect(
    () => `${primary()}|${props.tasks.map((t) => `${t.id}:${t.updated}`).join(",")}`,
    () => {
      const path = untrack(primary);
      const mine = ++loading;
      setDiffs({});
      if (!path) return;
      const { tasks, api } = untrack(() => ({ tasks: props.tasks, api: props.pane.src.api }));
      void Promise.all(
        tasks.map((t) =>
          api.agentDiff(t.id, path).then(
            (p): [string, Loaded] => [t.id, { before: (p.mine ?? "").split("\n"), groups: diffHunks(p.mine ?? "", p.theirs ?? "") }],
            (error: unknown): [string, Loaded] => [t.id, { before: [], groups: [], error: diffError(error) }],
          ),
        ),
      ).then((entries) => {
        if (mine === loading) setDiffs(Object.fromEntries(entries));
      });
    },
  );
  const sceneName = (line: number) => {
    const f = scenarioFile();
    return f ? props.pane.src.scenes().find((s) => s.file === f && line >= s.from && line <= s.to)?.label : undefined;
  };
  /** 現在のプロジェクト列に表示するコード抜粋ハンク群（各案の変更が及ぶ行範囲を統合し、離れた範囲は別ハンクに分ける）。 */
  const nowGroups = createMemo((): DiffHunk[] => {
    const all = Object.values(diffs());
    const before = all.find((d) => d.before.length > 1)?.before ?? [];
    const spans = all
      .flatMap((d) => d.groups.map((g) => ({ from: Math.min(...g.rows.map((r) => r.old ?? Infinity)), to: Math.max(...g.rows.map((r) => r.old ?? 0)) })))
      .filter((s) => Number.isFinite(s.from) && s.to > 0)
      .sort((a, b) => a.from - b.from);
    const merged: { from: number; to: number }[] = [];
    for (const s of spans) {
      const last = merged.at(-1);
      if (last && s.from <= last.to + 1) last.to = Math.max(last.to, s.to);
      else merged.push({ ...s });
    }
    let budget = NOW_ROWS;
    const out: DiffHunk[] = [];
    for (const m of merged) {
      if (budget <= 0) break;
      const to = Math.min(m.to, before.length, m.from + budget - 1);
      const rows: DiffRow[] = [];
      for (let i = m.from; i <= to; i++) rows.push({ kind: "same", text: before[i - 1] ?? "", old: i, neu: null });
      budget -= rows.length;
      if (rows.length > 0) out.push({ from: m.from, to, added: 0, removed: 0, rows });
    }
    return out;
  });
  const nowLines = () => Object.values(diffs()).find((d) => d.before.length > 1)?.before.length ?? 0;
  const loaded = () => Object.keys(diffs()).length > 0;

  const added = (t: AgentTaskView) => t.changes.reduce((n, c) => n + c.added, 0);
  const removed = (t: AgentTaskView) => t.changes.reduce((n, c) => n + c.removed, 0);
  /** チェック結果に含まれる最初の警告項目（行番号付き）。 */
  const warning = (t: AgentTaskView) => (t.gate?.check.items ?? []).find((i) => i.severity === "warning");
  const url = (draft: string | null) => (mode() === "play" ? playUrl(draft, undefined, true, undefined, start()) : null);

  return (
    <section class="agents-compare-view" aria-label={S.agents.pane.compareTitle} ref={(el) => (rootEl = el)}>
      <div class="agents-phd">
        <button type="button" class="ghost agents-compare-back" onClick={() => props.back()}>
          <Icon name="back" />
          {S.agents.pane.backToRequest}
        </button>
        <span class="agents-phd-title agents-cmp-title">{S.agents.pane.compareTitle}</span>
        <Show when={target()}>{(t) => <span class="agents-chip on">{t().label ? `${t().file}.lim #${t().label}` : `${t().file}.lim`}</span>}</Show>
        <span class="agents-note agents-compare-sub">{props.title}</span>
        <span class="spacer" />
        <div class="agents-segd" role="group" aria-label={S.agents.pane.compareTitle}>
          <button type="button" class={["agents-seg", { on: mode() === "diff" }]} aria-pressed={mode() === "diff" ? "true" : "false"} onClick={() => setMode("diff")}>
            {S.agents.diff}
          </button>
          <button type="button" class={["agents-seg", { on: mode() === "play" }]} aria-pressed={mode() === "play" ? "true" : "false"} onClick={() => setMode("play")}>
            {S.agents.pane.comparePlay}
          </button>
        </div>
        <span class="agents-chip square">{props.hidden ? S.agents.pane.blindOn : S.agents.pane.blindOff}</span>
        <Show when={props.hidden}>
          <button type="button" class="agents-reveal" title={S.agents.revealTitle} onClick={() => props.pane.reveal(props.tasks[0]!.group)}>
            {S.agents.reveal}
          </button>
        </Show>
      </div>

      <Show when={mode() === "play"}>
        <div class="agents-cmp-bar">
          <button type="button" class="primary agents-cmp-step" onClick={() => step()}>
            <Icon name="play" />
            {S.agents.pane.advanceAll(props.tasks.length + 1)}
          </button>
          <label class="agents-cmp-start">
            <span>{S.agents.pane.startAt(startText())}</span>
            <Icon name="chevron" />
            <select aria-label={S.agents.pane.startLabel} onChange={(e) => setStartPick(e.currentTarget.value)}>
              <For each={starts()}>{(o) => <option value={o.value} selected={o.value === start()}>{o.text}</option>}</For>
            </select>
          </label>
          <label class="agents-chip dash agents-cmp-choose" title={S.agents.pane.choiceTitle}>
            {S.agents.pane.choiceLead}
            <select aria-label={S.agents.pane.choiceLead} value={choose()} onChange={(e) => setChoose(e.currentTarget.value)}>
              <option value="" selected={choose() === ""}>
                {S.agents.pane.choiceManual}
              </option>
              <For each={choices()}>
                {(text) => (
                  <option value={text} selected={choose() === text}>
                    {S.agents.pane.choiceAll(text)}
                  </option>
                )}
              </For>
            </select>
          </label>
          <span class="spacer" />
          <span class="agents-note">{S.agents.pane.clickToAdvance}</span>
        </div>
      </Show>

      <div class="agents-cmp-cols" style={{ "--lane": String(props.tasks.length + 1) }}>
        <Column
          hue={null}
          title={S.agents.before}
          url={url(null)}
          head={
            <>
              <b>{S.agents.before}</b>
              <Show when={nowLines() > 0}>
                <span class="agents-note">{S.agents.pane.lineCount(nowLines())}</span>
              </Show>
            </>
          }
          pills={<span class="agents-pill">{S.agents.noChanges}</span>}
        >
          <Show when={loaded()} fallback={<p class="agents-note agents-side-note">…</p>}>
            <DiffGroups groups={nowGroups()} merged counts={false} sceneName={sceneName} speakers={props.pane.src.speakers()} colors={props.pane.src.speakerColors()} />
          </Show>
        </Column>
        <For each={props.tasks} keyed={(t) => t.id}>
          {(t, n) => {
            const who = () => whoOf(t(), props.hidden, n());
            return (
              <Column
                hue={who().hue}
                title={who().title}
                url={url(t().id)}
                head={
                  <>
                    <i class="agents-dot lg" aria-hidden="true" />
                    <b>{who().letter}</b>
                    <Show when={!props.hidden}>
                      <span class="agents-note agents-cmp-agent">{nameOf(t())}</span>
                    </Show>
                    <span class="spacer" />
                    <span class="agents-pill ok">{`+${added(t())}`}</span>
                    <span class="agents-pill err">{`−${removed(t())}`}</span>
                  </>
                }
                pills={<Gate task={t()} />}
                foot={
                  <>
                    <Show when={needsReview(t())}>
                      <button type="button" class="primary" disabled={!!primary() && (!loaded() || !!diffs()[t().id]?.error)} onClick={() => void props.act(t(), "adopt")}>
                        {S.agents.pane.adoptCase(who().letter)}
                      </button>
                    </Show>
                    <button type="button" onClick={() => props.next(t())}>
                      {S.agents.followUp}
                    </button>
                    <span class="spacer" />
                    <Show when={warning(t())}>
                      {(w) => (
                        <span class="agents-cmp-warn" title={w().message}>
                          {S.agents.pane.warnLine(w().line, w().message)}
                        </span>
                      )}
                    </Show>
                  </>
                }
              >
                <Show when={loaded() && !diffs()[t().id]?.error} fallback={<p class="agents-note agents-side-note" role="status">{diffs()[t().id]?.error ?? "…"}</p>}>
                  <DiffGroups
                    groups={diffs()[t().id]?.groups ?? []}
                    merged
                    counts={false}
                    sceneName={sceneName}
                    speakers={props.pane.src.speakers()}
                    colors={props.pane.src.speakerColors()}
                    empty={S.agents.noChanges}
                    {...(scenarioFile() ? { open: (line: number) => props.open(scenarioFile()!, line) } : {})}
                  />
                </Show>
              </Column>
            );
          }}
        </For>
      </div>
    </section>
  );
}
