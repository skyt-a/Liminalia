import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch, untrack, type Accessor } from "solid-js";
import { PLAYTEST_GOAL_STRATEGIES, PLAYTEST_GUIDE_MAX, PLAYTEST_KNOWLEDGE_MAX, PLAYTEST_MAX_RETRIES_LIMIT, PLAYTEST_MODES, PLAYTEST_PERSONA_TEXT, PLAYTEST_PERSONAS, type PlaytestGoalStrategy, type PlaytestMode, type PlaytestPage, type PlaytestPersonaKind, type PlaytestReaction, type PlaytestRun, type PlaytestRunView, type PlaytestStartBody, type PlaytestSummary } from "@liminalia/editor/playtest-types";
import { isThirdPartyHarness } from "@liminalia/editor/agent-types";
import type { AgentCatalogView } from "../protocol.ts";
import type { PlaytestStore } from "./agent-playtest-state.ts";
import { EvaluationSection, PlaytestChatPane } from "./agent-playtest-eval.tsx";
import { PlaytestPulseStrip } from "./agent-playtest-pulse.tsx";
import { PlaytestWatch, type PlaytestWatchSource } from "./agent-playtest-watch.tsx";
import { hue } from "./agents-shared.ts";
import { Toggle } from "./agent-settings-parts.tsx";
import { askConfirm } from "./confirm-dialog.tsx";
import { desktopApi } from "./app/desktop.ts";
import { openMenu } from "./menu.tsx";
import type { ProblemAskItem } from "./model/problem-ask.ts";
import { findingsOf, isFinding, listMetaOf, listTimeOf, playtestDot, reactionCounts, reactionPill, recordItems, reuseItems, reuseParts, routeNames, sceneRows, startName, type FindingView, type ReactionCount, type RecordItem } from "./model/playtest-view.ts";
import { PanelSplitter } from "./splitter.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * AI テストプレイ画面（チェック画面の 3 つ目のタブ、app/check.tsx からマウント）。
 * 左ペインに実行履歴一覧、中央ペインに新規テストプレイ設定フォームまたは実行詳細（ヘッダー、サマリー、プレイ順ログ）、右ペインに指摘一覧を配置する。
 * テストプレイ AI は読み取り専用でプロジェクトを直接編集せず、指摘カードの「AI で修正」「AI に相談」から該当箇所を対象にした AI 入力欄へ引き継ぐ。
 */

export interface PlaytestSource {
  store: PlaytestStore;
  /** 利用可能なエージェント一覧を取得する。 */
  agents(): Promise<AgentCatalogView>;
  notify(text: string): void;
  /** 指定した指摘項目をコンテキストに添えて AI 入力欄を開く（修正依頼または相談。送信はユーザーが行う）。 */
  ask(items: readonly ProblemAskItem[], kind: "task" | "consult"): void;
  /** シナリオの指定行をエディタで開く。detail が true の場合は右サイドパネルの詳細表示も開く（指摘箇所の反応マーカーを確認しやすくするため）。 */
  open(file: string, line: number, detail?: boolean): void;
  /** 現在のシナリオファイル一覧（表示順）と、各ファイル内のラベル一覧。 */
  files(): readonly string[];
  labels(file: string): readonly { name: string; line: number }[];
  /** 話者のテーマカラーを返す（未設定時は null）。 */
  speakerColor(name: string): string | null;
  /** シナリオエディタ上に反応マーカーを表示中のテストプレイ ID（非表示時は null）と、その切り替え。 */
  marks(): string | null;
  setMarks(id: string | null): void;
  /** 接続設定ダイアログのエージェント設定セクションを開く。 */
  openSettings(): void;
  /** プレイ状況のライブ／リプレイプレビュー用データソース（プレイ順タブ上部に表示。Web プレイヤーを開けない環境では省略）。 */
  watch?: PlaytestWatchSource;
  /** プロジェクト内の全エンディング一覧（ending 指定のある終了コマンドを含むシーン。id はストーリーマップのシーン ID）。取得不能な環境では省略。 */
  endings?(): Promise<readonly { id: string; label: string }[]>;
  priorKnowledge?: boolean;
}

const P = () => S.agents.playtest;

/** 履歴一覧の右端に表示する時刻文字列を整形する。 */
function listTime(at: string, now: number): string {
  const t = listTimeOf(Date.parse(at), now);
  return t.kind === "today" ? t.time : t.kind === "yesterday" ? P().yesterday : P().date(t.month, t.day);
}

/** 履歴一覧アイテムの 2 行目メタ情報を整形する。 */
function listMeta(run: PlaytestSummary): string {
  const m = listMetaOf(run);
  const t = P().listMeta;
  switch (m.kind) {
    case "running":
    case "paused":
      return t[m.kind](m.pages);
    case "done":
    case "bad":
    case "open":
      return t[m.kind](m.pages, m.findings);
    case "loopScene":
    case "limitScene":
      return t[m.kind](m.scene);
    default:
      return t[m.kind](m.pages);
  }
}

/** テストプレイ記録のタイトル（「はじめから」または開始ラベル名）を返す。 */
function runTitle(run: Pick<PlaytestRun, "start" | "entry">): string {
  const name = startName(run);
  if (name === null) return P().fromStart;
  return run.start.includes("#") ? `#${name}` : name;
}

/** ペルソナの短縮表示名を返す（プリセットは短縮ラベル、カスタム入力は入力テキスト）。 */
export function personaLabel(run: Pick<PlaytestRun, "persona" | "personaKind">): string {
  return run.personaKind === "custom" ? run.persona : (P().personaShort[run.personaKind] ?? run.persona);
}

/** 反応種別バッジのラベル文字列を返す（伏線予想の答え合わせは的中／外れ表記も含める）。 */
export function reactionLabel(kind: string, hit?: boolean): string {
  const label = P().reactions[kind] ?? kind;
  return kind === "guessed" && hit !== undefined ? P().hit(label, hit) : label;
}

/** 反応データを AI 入力欄へ渡すコンテキスト項目（ProblemAskItem）に変換する。右ペインの指摘一覧とエディタ上の反応マーカーで共用する。 */
export function playtestAskItem(view: PlaytestRunView, reaction: PlaytestReaction, line: number): ProblemAskItem {
  const page = view.pages[reaction.page - 1] ?? null;
  const who = page ? (page.name ?? page.speaker) : null;
  return {
    key: `playtest\u0001${reaction.id}`,
    look: "warning",
    kind: P().reactions[reaction.kind] ?? reaction.kind,
    file: reaction.file,
    line,
    message: P().askMessage(personaLabel(view), reaction.page, reaction.text),
    ...(page ? { quote: `${who ? `${who} ` : ""}${page.text.trimStart()}` } : {}),
  };
}

/** ジャンプ先の表示名を整形する（同一ファイル内なら `#ラベル` のみに省略）。 */
function targetLabel(to: string, file: string): string {
  const hash = to.indexOf("#");
  if (hash < 0) return to;
  return to.slice(0, hash) === file ? to.slice(hash) : to;
}

/** 既存のテストプレイ記録と同じ設定で再実行するためのリクエストボディを生成する（start 指定時は開始位置のみ差し替える）。 */
function retryBody(run: PlaytestRun | PlaytestSummary, start?: string): PlaytestStartBody {
  const from = start ?? (run.entry ? undefined : run.start);
  return {
    ...(from ? { start: from } : {}),
    persona: run.persona,
    personaKind: run.personaKind,
    agent: run.agent.options ? { id: run.agent.id, options: run.agent.options } : run.agent.id,
    ...(run.screen ? { screen: true } : {}),
    ...(run.screen && run.screenExclude?.length ? { screenExclude: [...run.screenExclude] } : {}),
    ...(run.guide ? { guide: run.guide } : {}),
    ...(run.goal ? { goal: run.goal } : {}),
    ...(run.mode ? { mode: run.mode } : {}),
    ...(run.goalStrategy ? { goalStrategy: run.goalStrategy } : {}),
    ...(run.maxRetries !== undefined ? { maxRetries: run.maxRetries } : {}),
    ...("priorKnowledge" in run && run.priorKnowledge ? { priorKnowledge: run.priorKnowledge } : {}),
  };
}

/**
 * AI テストプレイタブのルートコンポーネント。visible が true になったタイミングで履歴一覧とエージェント一覧を再取得する。
 */
export function PlaytestPanel(props: { src: PlaytestSource; visible: Accessor<boolean> }) {
  const store = props.src.store;
  const [agents, setAgents] = createSignal<AgentCatalogView>([]);
  const [agentsLoaded, setAgentsLoaded] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => clearInterval(timer));

  const loadAgents = async () => {
    try {
      setAgents((await props.src.agents()).filter((a) => a.found && a.protocol !== "cli"));
    } catch {
      // エージェント一覧の取得に失敗した場合は選択肢を空にする（既存記録の閲覧は継続可能）
      setAgents([]);
    } finally {
      setAgentsLoaded(true);
    }
  };
  // タブが表示状態になった際に最新状態を再取得する（別ウィンドウで開始された実行や非表示中に完了した実行を反映）
  createEffect(
    () => props.visible(),
    (on) => {
      if (!on) return;
      setNow(Date.now());
      void store.load();
      void loadAgents();
    },
  );

  /** 現在表示対象の選択キー（"new" またはテストプレイ ID）。未選択時は履歴先頭、履歴が空なら "new" を返す。 */
  const current = createMemo<string>(() => {
    const sel = store.selected();
    const runs = store.runs();
    if (sel === "new") return "new";
    if (sel && runs.some((r) => r.id === sel)) return sel;
    return runs[0]?.id ?? "new";
  });
  const summary = createMemo<PlaytestSummary | null>(() => {
    const id = current();
    return id === "new" ? null : (store.runs().find((r) => r.id === id) ?? null);
  });
  // 選択中の記録の詳細データを読み込む（タブ表示時および記録切り替え時）
  createEffect(
    () => (props.visible() ? (summary()?.id ?? null) : null),
    (id) => {
      if (id) void store.read(id);
    },
  );
  // 新規実行フォームの初期エージェント選択（未設定なら直近の実行で使用したもの、なければ利用可能一覧の先頭）
  createEffect(
    () => [agents(), store.runs()] as const,
    ([list, runs]) => {
      if (list.length === 0) return;
      // draft の変更自体はリアクティブ追跡しない（ユーザーが手動変更した際に上書きし直さないため）
      const chosen = untrack(() => store.draft().agent);
      if (chosen && list.some((a) => a.id === chosen.id)) return;
      const last = runs.find((r) => list.some((a) => a.id === r.agent.id))?.agent;
      if (last) {
        store.setDraft({ agent: { id: last.id, ...(last.options ? { options: last.options } : {}) } });
        return;
      }
      const fallback = list.find((a) => !isThirdPartyHarness(a));
      if (fallback) store.setDraft({ agent: { id: fallback.id } });
    },
  );

  const mode = () => (summary() ? (summary()!.status === "running" || summary()!.status === "paused" ? "is-running" : "is-ended") : "");
  /** 指定設定で新規テストプレイを開始する（他ジョブ実行中の場合はビジー通知を出す）。 */
  const restart = async (body: PlaytestStartBody) => {
    const r = await store.start(body);
    if (!r.started && r.reason === "busy") props.src.notify(P().busy);
  };
  /** 中断されたテストプレイ記録を続きから再開する（他ジョブ実行中の場合はビジー通知を出す）。 */
  const resume = async (id: string) => {
    const r = await store.resume(id);
    if (!r.started && r.reason === "busy") props.src.notify(P().busy);
    return r;
  };

  let bodyEl!: HTMLDivElement;

  return (
    <div class={["pt-body", mode()]} ref={(el) => (bodyEl = el)}>
      <aside class="pt-list" aria-label={P().list}>
        <Show when={current() === "new"}>
          <button type="button" class="agents-item on" data-run="new" aria-current="true">
            <i class="agents-dot is-off" aria-hidden="true" />
            <span class="agents-item-title">{P().add}</span>
            <span class="agents-item-time" />
            <span class="agents-item-meta">{P().notRun}</span>
          </button>
        </Show>
        <For each={store.runs()} keyed={(r) => r.id}>
          {(r) => (
            <button type="button" class={["agents-item", { on: current() === r().id }]} data-run={r().id} aria-current={current() === r().id ? "true" : "false"} onClick={() => store.select(r().id)}>
              <i class={`agents-dot is-${playtestDot(r().status, r().ending)}`} aria-hidden="true" />
              <span class="agents-item-title">{runTitle(r())}</span>
              <span class="agents-item-time">{listTime(r().at, now())}</span>
              <span class="agents-item-meta">{listMeta(r())}</span>
            </button>
          )}
        </For>
      </aside>

      <main class="pt-mid" aria-label={summary() ? runTitle(summary()!) : P().add}>
        <Show when={summary()} fallback={<NewPlaytest src={props.src} agents={agents} agentsLoaded={agentsLoaded} />}>
          {(s) => <RunPane src={props.src} summary={s()} view={store.view(s().id)} visible={props.visible} restart={(body) => void restart(body)} resume={(id) => resume(id)} />}
        </Show>
      </main>

      <Show when={summary()}>
        {(s) => <FindingsPane src={props.src} summary={s()} view={store.view(s().id)} />}
      </Show>
      <PanelSplitter
        options={{
          side: "left",
          variable: () => "--pt-list",
          min: 180,
          max: (w) => Math.max(240, Math.floor(w * 0.4)),
          storageKey: (v) => `liminalia.studio.width.${v}`,
        }}
        host={() => bodyEl}
      />
      <Show when={summary()}>
        <PanelSplitter
          options={{
            side: "right",
            variable: () => "--pt-side",
            min: 280,
            max: (w) => Math.max(360, Math.floor(w * 0.55)),
            storageKey: (v) => `liminalia.studio.width.${v}`,
          }}
          host={() => bodyEl}
        />
      </Show>
    </div>
  );
}

/** 新規テストプレイ作成フォーム（開始シーン、プレイヤー像、エージェント選択、詳細オプション、開始ボタン）。ページ数上限なしで完走まで実行する。 */
function NewPlaytest(props: { src: PlaytestSource; agents: Accessor<AgentCatalogView>; agentsLoaded: Accessor<boolean> }) {
  const store = props.src.store;
  const d = () => store.draft();
  const [starting, setStarting] = createSignal(false);
  const desktop = desktopApi();
  const [importing, setImporting] = createSignal(false);
  const importReference = async (kind: "file" | "project") => {
    if (importing() || !desktop?.pickPlaytestKnowledge) return;
    setImporting(true);
    try {
      const text = await desktop.pickPlaytestKnowledge(kind);
      if (text === null) return;
      if (!text) { props.src.notify(P().prior.emptyImport); return; }
      const priorKnowledge = [d().priorKnowledge.trim(), text.trim()].filter(Boolean).join("\n\n");
      if (priorKnowledge.length > PLAYTEST_KNOWLEDGE_MAX) { props.src.notify(P().prior.tooLong); return; }
      store.setDraft({ priorKnowledge });
    } catch {
      props.src.notify(P().prior.emptyImport);
    } finally {
      setImporting(false);
    }
  };
  // エンディング定義が 1 つもないプロジェクトでは、バッドエンド自動判定による選択肢引き返しが機能しない旨を案内する
  const [noEndings, setNoEndings] = createSignal(false);
  // 目標エンディングとして選択可能なシーン一覧
  const [endings, setEndings] = createSignal<readonly { id: string; label: string }[]>([]);
  props.src.endings?.().then(
    (list) => {
      setNoEndings(list.length === 0);
      setEndings(list);
    },
    () => undefined,
  );
  /** プロジェクトの開始シーン（ファイル名とラベル名。entry にラベル指定がない場合はファイル先頭のラベル）。 */
  const entryScene = createMemo<{ file: string; name: string | null } | null>(() => {
    const e = store.entry();
    if (!e) return null;
    const hash = e.indexOf("#");
    const file = hash < 0 ? e : e.slice(0, hash);
    if (hash >= 0) return { file, name: e.slice(hash + 1) };
    const first = [...props.src.labels(file)].sort((a, b) => a.line - b.line)[0];
    return { file, name: first?.name ?? null };
  });
  /** 開始位置として選択可能なシーン一覧（entry と同一のシーンは除外し、別ファイルと同名のラベルにはファイル名を併記する）。 */
  const scenes = createMemo(() => {
    const all = props.src.files().flatMap((file) => {
      const labels = [...props.src.labels(file)].sort((a, b) => a.line - b.line);
      return labels.length > 0 ? labels.map((l) => ({ file, name: l.name })) : [{ file, name: "" }];
    });
    const count = new Map<string, number>();
    for (const s of all) count.set(s.name, (count.get(s.name) ?? 0) + 1);
    const e = entryScene();
    const entries = all
      .filter((s) => !(e && s.file === e.file && s.name === (e.name ?? "")))
      .map((s) => s.name ? { value: `${s.file}#${s.name}`, label: `${(count.get(s.name) ?? 0) > 1 ? s.file : ""}#${s.name}` } : { value: s.file, label: s.file });
    const selected = d().start;
    if (props.src.files().includes(selected) && !entries.some((item) => item.value === selected) && selected !== store.entry()) {
      entries.unshift({ value: selected, label: selected });
    }
    return entries;
  });
  const startAt = () => {
    const start = d().start;
    const entry = entryScene();
    const key = entry?.name ? `${entry.file}#${entry.name}` : entry?.file;
    return start === store.entry() || start === key ? "" : start;
  };
  const entryText = () => {
    const e = entryScene();
    return e ? P().entry(e.name ? `#${e.name}` : e.file) : P().fromStart;
  };
  const agentName = () => {
    const id = d().agent?.id;
    return props.agents().find((a) => a.id === id)?.name ?? id ?? "";
  };
  const setPersona = (text: string) => {
    const preset = PLAYTEST_PERSONAS.find((k) => PLAYTEST_PERSONA_TEXT[k] === text.trim());
    store.setDraft({ persona: text, personaKind: preset ?? "custom" });
  };
  const choosePreset = (kind: (typeof PLAYTEST_PERSONAS)[number]) => store.setDraft({ persona: PLAYTEST_PERSONA_TEXT[kind], personaKind: kind });
  const busy = () => store.running() !== null;
  const go = async () => {
    const x = d();
    if (!x.agent || starting()) return;
    setStarting(true);
    try {
      const persona = x.persona.trim();
      const kind: PlaytestPersonaKind = persona === "" ? "casual" : x.personaKind;
      const mode: PlaytestMode = x.mode === "goal" && endings().length > 0 ? "goal" : "blind";
      const goal = mode === "goal" ? x.goal || endings()[0]?.id || "" : "";
      const r = await store.start({
        ...(startAt() ? { start: startAt() } : {}),
        persona: persona || PLAYTEST_PERSONA_TEXT.casual, personaKind: kind,
        agent: x.agent.options ? { id: x.agent.id, options: x.agent.options } : x.agent.id,
        ...(x.screen ? { screen: true } : {}),
        ...(x.screen && x.screenExclude.length > 0 ? { screenExclude: x.screenExclude } : {}),
        ...(x.guide.trim() ? { guide: x.guide.trim() } : {}),
        mode,
        ...(mode === "goal" && goal ? { goal, goalStrategy: x.goalStrategy } : {}),
        ...(mode === "blind" ? { maxRetries: x.maxRetries } : {}),
        ...(props.src.priorKnowledge !== false && x.priorKnowledge.trim() ? { priorKnowledge: x.priorKnowledge.trim() } : {}),
        ...(props.src.priorKnowledge !== false && x.priorScene ? { priorScene: x.priorScene } : {}),
      });
      if (!r.started && r.reason === "busy") props.src.notify(P().busy);
    } finally {
      setStarting(false);
    }
  };
  return (
    <div class="pt-pg is-form">
      <h1 class="pt-title">{P().add}</h1>
      <section class="pt-fd">
        <b>{P().scene}</b>
        <span class="pt-sel" style={{ width: "280px" }}>
          <select class="pt-start" aria-label={P().scene} value={startAt()} onChange={(e) => store.setDraft({ start: e.currentTarget.value })}>
            <option value="" selected={startAt() === ""}>
              {entryText()}
            </option>
            <For each={scenes()} keyed={(s) => s.value}>
              {(s) => (
                <option value={s().value} selected={startAt() === s().value}>
                  {s().label}
                </option>
              )}
            </For>
          </select>
        </span>
        <Show when={noEndings()}>
          <span class="agents-chip wr pt-no-endings">{P().noEndings}</span>
        </Show>
      </section>
      <section class="pt-fd">
        <b>{P().persona}</b>
        <textarea class="pt-area pt-persona" aria-label={P().persona} rows={1} maxlength={1000} value={d().persona} onInput={(e) => setPersona(e.currentTarget.value)} />
        <div class="pt-row g6 wrap">
          <For each={[...PLAYTEST_PERSONAS]}>
            {(kind) => (
              <button type="button" class={["agents-chip sm", { on: d().personaKind === kind }]} data-persona={kind} aria-pressed={d().personaKind === kind ? "true" : "false"} onClick={() => choosePreset(kind)}>
                {P().presets[kind]}
              </button>
            )}
          </For>
        </div>
      </section>
      <section class="pt-fd">
        <b>{P().guide}</b>
        <textarea class="pt-area pt-guide" aria-label={P().guide} rows={2} maxlength={PLAYTEST_GUIDE_MAX} value={d().guide} onInput={(e) => store.setDraft({ guide: e.currentTarget.value })} />
      </section>
      <Show when={props.src.priorKnowledge !== false}>
      <details class="pt-card pt-memo-history" open={d().showPrior} onToggle={(e) => store.setDraft({ showPrior: e.currentTarget.open })}>
        <summary>{P().prior.title}</summary>
        <div class="pt-col pt-prior">
          <label class="pt-fld">
            <span>{P().prior.notes}</span>
            <textarea class="pt-area" rows={3} maxlength={PLAYTEST_KNOWLEDGE_MAX} value={d().priorKnowledge} onInput={(e) => store.setDraft({ priorKnowledge: e.currentTarget.value })} />
          </label>
          <label class="pt-fld">
            <span>{P().prior.scene}</span>
            <span class="pt-sel">
              <select value={d().priorScene} onChange={(e) => store.setDraft({ priorScene: e.currentTarget.value })}>
                <option value="" selected={d().priorScene === ""}>{P().prior.none}</option>
                <For each={props.src.files()}>
                  {(file) => (
                    <optgroup label={file}>
                      <option value={file} selected={d().priorScene === file}>{P().prior.wholeFile}</option>
                      <For each={props.src.labels(file)}>
                        {(label) => (
                          <option value={`${file}#${label.name}`} selected={d().priorScene === `${file}#${label.name}`}>#{label.name}</option>
                        )}
                      </For>
                    </optgroup>
                  )}
                </For>
              </select>
            </span>
          </label>
          <Show when={desktop?.pickPlaytestKnowledge}>
            <div class="pt-row g6 wrap">
              <button type="button" class="pt-btn sm" disabled={importing()} onClick={() => void importReference("file")}>{P().prior.file}</button>
              <button type="button" class="pt-btn sm" disabled={importing()} onClick={() => void importReference("project")}>{P().prior.project}</button>
            </div>
          </Show>
        </div>
      </details>
      </Show>
      <section class="pt-fd">
        <b>{P().mode}</b>
        <div class="pt-row g6 wrap">
          <For each={[...PLAYTEST_MODES]}>
            {(m) => (
              <button
                type="button"
                class={["agents-chip sm", { on: (d().mode === "goal" && endings().length > 0 ? "goal" : "blind") === m }]}
                disabled={m === "goal" && endings().length === 0}
                aria-pressed={(d().mode === "goal" && endings().length > 0 ? "goal" : "blind") === m ? "true" : "false"}
                onClick={() => store.setDraft({ mode: m, ...(m === "goal" && !d().goal && endings()[0] ? { goal: endings()[0]!.id } : {}) })}
              >
                {P().modes[m]}
              </button>
            )}
          </For>
        </div>
        <Show when={d().mode !== "goal" || endings().length === 0}>
          <label class="pt-row g6" style={{ "margin-top": "6px" }}>
            <span class="pt-lb">{P().maxRetries}</span>
            <input
              type="number"
              class="pt-area pt-retries"
              style={{ width: "72px", padding: "4px 8px", "min-height": "auto" }}
              min={0}
              max={PLAYTEST_MAX_RETRIES_LIMIT}
              step={1}
              value={d().maxRetries}
              onInput={(e) => {
                const n = Number.parseInt(e.currentTarget.value, 10);
                store.setDraft({ maxRetries: Number.isFinite(n) ? Math.max(0, Math.min(PLAYTEST_MAX_RETRIES_LIMIT, n)) : 0 });
              }}
            />
          </label>
        </Show>
        <Show when={d().mode === "goal" && endings().length > 0}>
          <div class="pt-col" style={{ gap: "8px", "margin-top": "8px" }}>
            <label class="pt-fld">
              <span class="pt-lb">{P().goal}</span>
              <span class="pt-sel" style={{ width: "280px" }}>
                <select class="pt-goal" aria-label={P().goal} value={d().goal || endings()[0]?.id || ""} onChange={(e) => store.setDraft({ goal: e.currentTarget.value })}>
                  <For each={endings()} keyed={(x) => x.id}>
                    {(x) => (
                      <option value={x().id} selected={(d().goal || endings()[0]?.id || "") === x().id}>
                        {x().label}
                      </option>
                    )}
                  </For>
                </select>
              </span>
            </label>
            <div class="pt-fld">
              <span class="pt-lb">{P().goalStrategy}</span>
              <div class="pt-row g6 wrap">
                <For each={[...PLAYTEST_GOAL_STRATEGIES]}>
                  {(st: PlaytestGoalStrategy) => (
                    <button
                      type="button"
                      class={["agents-chip sm", { on: d().goalStrategy === st }]}
                      aria-pressed={d().goalStrategy === st ? "true" : "false"}
                      onClick={() => store.setDraft({ goalStrategy: st })}
                    >
                      {P().goalStrategies[st]}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </div>
        </Show>
      </section>
      <section class="pt-fd">
        <div class="pt-row g12 top">
          <div class="pt-fld">
            <span class="pt-lb">{P().agent}</span>
            <span class="pt-row g6">
              <Show when={props.agents().length > 0} fallback={<Show when={props.agentsLoaded()}>{<span class="agents-chip wr">{P().noAgent}</span>}</Show>}>
                <button
                  type="button"
                  class="agents-chip agent pt-agent"
                  style={d().agent ? { "--agent-hue": String(hue(d().agent!.id)) } : undefined}
                  aria-label={P().agent}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const at = e.currentTarget.getBoundingClientRect();
                    openMenu(
                      Math.round(at.left),
                      Math.round(at.bottom + 4),
                      props.agents().map((a) => ({ label: a.name, current: a.id === d().agent?.id, run: () => store.setDraft({ agent: { id: a.id } }) })),
                    );
                  }}
                >
                  <Show when={d().agent}>
                    <i class="agents-dot" aria-hidden="true" />
                  </Show>
                  <span class="pt-chip-text">{d().agent ? agentName() : S.agents.routines.items.chooseAgent}</span>
                  <Icon name="chevron" />
                </button>
              </Show>
              <span class="agents-chip square sm">{P().readonly}</span>
            </span>
          </div>
          <div class="pt-fld">
            <span class="pt-lb">{P().screen}</span>
            <span class="pt-row pt-tg-row">
              <Toggle on={d().screen} label={P().screen} change={(on) => store.setDraft({ screen: on })} />
            </span>
          </div>
        </div>
        <Show when={d().screen}>
          <div class="pt-fld pt-screen-exclude">
            <span class="pt-lb">{P().screenExclude}</span>
            <span class="pt-sel" style={{ width: "280px" }}>
              <select
                class="pt-screen-exclude-select"
                aria-label={P().screenExclude}
                value=""
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  e.currentTarget.value = "";
                  if (!val || d().screenExclude.includes(val)) return;
                  store.setDraft({ screenExclude: [...d().screenExclude, val] });
                }}
              >
                <option value="">{P().screenExcludeAdd}</option>
                <For each={props.src.files()}>
                  {(file) => (
                    <optgroup label={file}>
                      <option value={file} disabled={d().screenExclude.includes(file)}>
                        {file} ({P().screenExcludeWholeFile})
                      </option>
                      <For each={props.src.labels(file)}>
                        {(label) => {
                          const target = `${file}#${label.name}`;
                          return (
                            <option value={target} disabled={d().screenExclude.includes(target)}>
                              #{label.name}
                            </option>
                          );
                        }}
                      </For>
                    </optgroup>
                  )}
                </For>
              </select>
            </span>
            <Show when={d().screenExclude.length > 0}>
              <div class="pt-row g6 wrap">
                <For each={d().screenExclude}>
                  {(target) => (
                    <span class="agents-chip sm pt-exclude-chip">
                      <span class="pt-chip-text" title={target}>{middleTruncated(target, d().screenExclude)}</span>
                      <button
                        type="button"
                        class="pt-exclude-remove"
                        aria-label={P().screenExcludeRemove(target)}
                        onClick={() => store.setDraft({ screenExclude: d().screenExclude.filter((x) => x !== target) })}
                      >
                        ×
                      </button>
                    </span>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </section>
      <div class="pt-row">
        <button type="button" class="primary pt-btn pt-go" disabled={!d().agent || props.agents().length === 0 || busy() || starting()} title={busy() ? P().busy : undefined} onClick={() => void go()}>
          <Icon name="play" />
          {P().go}
        </button>
      </div>
    </div>
  );
}

/** テストプレイ記録の中央ペイン（ヘッダー、ステータスカード、サマリー／プレイ順ログ／メモ／チャットの各タブ）。 */
function RunPane(props: { src: PlaytestSource; summary: PlaytestSummary; view: PlaytestRunView | null; visible: Accessor<boolean>; restart(body: PlaytestStartBody): void; resume(id: string): Promise<{ started: true; id: string } | { started: false; reason: "busy" | "failed"; error?: string }> }) {
  const store = props.src.store;
  const s = () => props.summary;
  const retry = async (start?: string) => {
    const run = s();
    if (!run.hasPriorKnowledge) return props.restart(retryBody(run, start));
    if (props.src.priorKnowledge === false) return props.src.notify(P().prior.desktopOnly);
    if (!store.view(run.id)) await store.read(run.id);
    const previous = store.view(run.id);
    if (!previous?.priorKnowledge) return props.src.notify(P().prior.unavailable);
    props.restart(retryBody(previous, start));
  };
  const running = () => s().status === "running";
  const paused = () => s().status === "paused";
  const active = () => running() || paused();
  /** 表示中のサブタブ（別の記録に切り替えた際、実行中ならプレイ順ログ、完了済みならサマリーに初期化する）。 */
  const [tab, setTab] = createSignal<"summary" | "order" | "memo" | "chat">("summary");
  /** 再開リクエスト処理中フラグと再開失敗時のエラーメッセージ（別の記録に切り替えたらクリアする）。 */
  const [resuming, setResuming] = createSignal(false);
  const [resumeError, setResumeError] = createSignal<string | null>(null);
  /** 「記録で表示」でジャンプ対象になっている反応 ID（仮想スクロール範囲外のチャンクも一時的にマウントしてスクロール可能にする）。 */
  const [focusId, setFocusId] = createSignal<string | null>(null);
  let focusClear: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(focusClear));
  /** サブタブを初期化済みの記録 ID（ポーリングで同一記録のデータが更新されてもユーザーの選択タブを維持する）。 */
  let tabOf: string | null = null;
  createEffect(
    () => s().id,
    (id) => {
      if (id === tabOf) return;
      tabOf = id;
      setResumeError(null);
      // active() はリアクティブ追跡しない（実行が完了に切り替わっても閲覧中のタブを勝手に切り替えない）
      setTab(untrack(() => active()) ? "order" : "summary");
    },
  );
  // エディタ上の反応マーカーから「記録で表示」が呼ばれた際、プレイ順タブに切り替えて該当反応へスクロールし一時ハイライトする
  createEffect(
    () => {
      const id = store.focus();
      const v = props.view;
      return id && v && v.id === s().id && v.reactions.some((r) => r.id === id) ? id : null;
    },
    (id) => {
      if (!id) return;
      setTab("order");
      store.setFocus(null);
      setFocusId(id);
      clearTimeout(focusClear);
      focusClear = setTimeout(() => setFocusId(null), 3000);
      // 右ペインの指摘一覧も該当カードへスクロールさせる（指摘種別以外の反応であれば右ペインは変化しない）
      store.setPick(id);
      let tries = 0;
      const reveal = () => {
        const el = document.querySelector<HTMLElement>(`.pt-rx[data-reaction="${CSS.escape(id)}"]`);
        if (!el) {
          if (++tries < 20) requestAnimationFrame(reveal);
          return;
        }
        el.scrollIntoView({ block: "center" });
        // 仮想スクロール領域外のチャンクは推定高で配置されているため、マウントによる実測高反映後に次フレームで位置を再調整する
        requestAnimationFrame(() => el.scrollIntoView({ block: "center" }));
        el.classList.add("is-focus");
        setTimeout(() => el.classList.remove("is-focus"), 2400);
      };
      requestAnimationFrame(reveal);
    },
  );
  const time = () => S.agents.routines.history.duration(s().ms);
  const remove = async () => {
    if (!(await askConfirm(P().removeConfirm, { ok: P().remove }))) return;
    if (props.src.marks() === s().id) props.src.setMarks(null);
    await store.remove(s().id);
  };
  const more = (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const at = e.currentTarget.getBoundingClientRect();
    const on = props.src.marks() === s().id;
    openMenu(Math.round(at.left), Math.round(at.bottom + 4), [
      // ヘッダーに「選択肢から再開」ボタンが表示されている場合は横幅を抑えるため「再実行」をメニュー内に移動する
      ...(s().status === "done" && s().resumeChoice ? [{ label: P().retry, run: () => void retry() }, null] : []),
      { label: P().showMarks, checked: on, run: () => props.src.setMarks(on ? null : s().id) },
      null,
      { label: P().remove, danger: true, run: () => void remove() },
    ]);
  };
  /**
   * 再開可能なページ番号（最後に AI 応答が完了した区切りの次ページ）。
   * シナリオ編集後も表示し、同じ選択経路で再開地点まで到達できれば続行、分岐が噛み合わなければサーバー側が不一致箇所を返して中断する。
   */
  const resumeFrom = () => s().resumeFrom ?? null;
  /** テストプレイを再開し、新規開始時と同様にプレイ順タブへ切り替える（失敗時はステータスカードにもエラー理由を残す）。 */
  const resume = async () => {
    if (resuming()) return;
    setResuming(true);
    setResumeError(null);
    try {
      const r = await props.resume(s().id);
      if (r.started) setTab("order");
      else if (r.reason === "failed" && r.error) setResumeError(r.error);
    } finally {
      setResuming(false);
    }
  };
  const nextName = () => {
    const next = s().upto?.next;
    if (!next) return null;
    const hash = next.indexOf("#");
    return hash < 0 ? next : next.slice(hash + 1);
  };
  return (
    <div class="pt-pg is-run">
      <div class="pt-row pt-head">
        <h1 class="pt-title">{runTitle(s())}</h1>
        <span class="agents-chip sm pt-persona-chip" title={s().persona}>
          <span class="pt-chip-text">{personaLabel(s())}</span>
        </span>
        <span class="agents-chip sm agent" style={{ "--agent-hue": String(hue(s().agent.id)) }}>
          <i class="agents-dot" aria-hidden="true" />
          <span class="pt-chip-text">{s().agent.name}</span>
        </span>
        {/* スクリーンショット送信を有効にして実行した記録のバッジ */}
        <Show when={s().screen}>
          <span class="agents-chip sm pt-screen-chip" title={s().screenExclude?.length ? `${P().screenExclude}: ${s().screenExclude!.join(", ")}` : undefined}>
            <Icon name="eye" />
            <span class="pt-chip-text">{s().screenExclude?.length ? `${P().screen} (${P().screenExcludeCount(s().screenExclude!.length)})` : P().screen}</span>
          </span>
        </Show>
        <span class="pt-sp" />
        {/* 実行ステータスと操作ボタン群（タイトルやバッジが横幅に収まらない場合はまとめて次行の右端へ折り返す） */}
        <span class="pt-row pt-head-end">
        <Switch>
          <Match when={running()}>
            <span class="pt-pill is-ac">{P().status.running}</span>
            <span class="pt-s pt-mut pt-tn">{P().meta(s().pages, time())}</span>
            <button type="button" class="pt-btn sm pt-pause" onClick={() => void store.pause(s().id)}>
              {P().pause}
            </button>
            <button type="button" class="pt-btn sm pt-cancel" onClick={() => void store.cancel(s().id)}>
              {P().cancel}
            </button>
          </Match>
          <Match when={paused()}>
            <span class="pt-pill is-warn">{P().status.paused}</span>
            <span class="pt-s pt-mut pt-tn">{P().meta(s().pages, time())}</span>
            <button type="button" class="primary pt-btn sm pt-unpause" onClick={() => void store.unpause(s().id)}>
              {P().unpause}
            </button>
            <button type="button" class="pt-btn sm pt-cancel" onClick={() => void store.cancel(s().id)}>
              {P().cancel}
            </button>
          </Match>
          <Match when={s().status === "done"}>
            {/* 選択肢の引き返しを尽くしてもバッドエンドで終了したケース、および終了コマンドを通らず末尾に到達したケースのバッジ表示 */}
            <Switch>
              <Match when={!s().ending}>
                <span class="pt-pill is-warn">{P().noEnding}</span>
              </Match>
              <Match when={s().ending?.bad}>
                <span class="pt-pill is-warn">{P().badEnd}</span>
              </Match>
              <Match when={true}>
                <span class="pt-pill is-ok">{P().status.done}</span>
              </Match>
            </Switch>
            <span class="pt-s pt-mut pt-tn">{P().meta(s().pages, time())}</span>
            {/* エンディング未到達で終了した記録（後からシナリオにエンディングを追加した場合、選択肢引き返しから再開できる） */}
            <Show
              when={s().resumeChoice}
              fallback={
                <button type="button" class="pt-btn sm pt-retry" onClick={() => void retry()}>
                  {P().retry}
                </button>
              }
            >
              <button type="button" class="pt-btn sm pt-resume" disabled={resuming()} onClick={() => void resume()}>
                {P().resumeChoice}
              </button>
            </Show>
            <button type="button" class="ghost icon-btn pt-more" title={P().more} aria-label={P().more} aria-haspopup="menu" onClick={more}>
              <Icon name="more" />
            </button>
          </Match>
          <Match when={true}>
            <button type="button" class="ghost icon-btn pt-more" title={P().more} aria-label={P().more} aria-haspopup="menu" onClick={more}>
              <Icon name="more" />
            </button>
          </Match>
        </Switch>
        </span>
      </div>

      {/* スクリーンショット送信で開始したものの途中からテキストのみにフォールバックした旨の案内バナー */}
      <Show when={s().screenNote}>
        {(note) => (
          <div class="pt-ban">
            <span class="pt-wrn">{P().screenNote[note()] ?? note()}</span>
          </div>
        )}
      </Show>

      {/* 異常終了・中断ステータスカード（ループ検出、エラー失敗、手動キャンセル、旧版の上限停止）。取得済みの反応ログはそのまま閲覧可能 */}
      <Switch>
        <Match when={s().status === "loop"}>
          <article class="pt-card pt-state" data-status="loop">
            <div class="pt-row">
              <span class="pt-pill is-warn">{P().status.loop}</span>
              <span class="pt-s pt-mut pt-tn">{P().reached(s().pages)}</span>
            </div>
            <span>{P().loopWhy}</span>
            <div class="pt-row g6">
              <Show when={s().loop}>
                {(at) => (
                  <button type="button" class="pt-btn sm pt-loop-at" onClick={() => props.src.open(at().file, at().line)}>
                    {P().openAt(at().file, at().line)}
                  </button>
                )}
              </Show>
              <button type="button" class="pt-btn sm pt-retry" onClick={() => void retry()}>
                {P().retry}
              </button>
            </div>
          </article>
        </Match>
        <Match when={s().status === "limit"}>
          <article class="pt-card pt-state" data-status="limit">
            <div class="pt-row">
              <span class="pt-pill is-warn">{P().status.limit}</span>
              <span class="pt-s pt-mut">{s().upto?.scene ? P().upto(s().upto!.scene!) : P().reached(s().pages)}</span>
            </div>
            <div class="pt-row g6">
              <Show when={resumeFrom()}>
                {(page) => (
                  <button type="button" class="primary pt-btn sm pt-resume" disabled={resuming()} onClick={() => void resume()}>
                    {P().resumeFrom(page())}
                  </button>
                )}
              </Show>
              <Show when={nextName()}>
                {(name) => (
                  <button type="button" class={["pt-btn sm pt-from", { primary: resumeFrom() === null }]} onClick={() => void retry(s().upto!.next!)}>
                    {P().startFrom(name())}
                  </button>
                )}
              </Show>
              <button type="button" class="pt-btn sm pt-retry" onClick={() => void retry()}>
                {P().retry}
              </button>
            </div>
          </article>
        </Match>
        <Match when={s().status === "failed"}>
          <article class="pt-card is-err pt-state" data-status="failed">
            <div class="pt-row">
              <span class="pt-pill is-err">{P().status.failed}</span>
              <span class="pt-s pt-mut pt-tn">{P().reached(s().pages)}</span>
            </div>
            <span>{s().timeout ? P().timeout(s().agent.name) : (s().error ?? "")}</span>
            <div class="pt-row g6">
              <Show when={resumeFrom()}>
                {(page) => (
                  <button type="button" class="primary pt-btn sm pt-resume" disabled={resuming()} onClick={() => void resume()}>
                    {P().resumeFrom(page())}
                  </button>
                )}
              </Show>
              <button type="button" class={["pt-btn sm pt-retry", { primary: resumeFrom() === null }]} onClick={() => void retry()}>
                {P().retry}
              </button>
              <button type="button" class="pt-btn sm pt-connection" onClick={() => props.src.openSettings()}>
                {P().checkConnection}
              </button>
            </div>
          </article>
        </Match>
        <Match when={s().status === "cancelled"}>
          <article class="pt-card pt-state" data-status="cancelled">
            <div class="pt-row">
              <span class="pt-pill">{P().status.cancelled}</span>
              <span class="pt-s pt-mut pt-tn">{P().reachedReactions(s().pages, props.view?.reactions.length ?? 0)}</span>
            </div>
            <div class="pt-row g6">
              <Show when={resumeFrom()}>
                {(page) => (
                  <button type="button" class="pt-btn sm pt-resume" disabled={resuming()} onClick={() => void resume()}>
                    {P().resumeFrom(page())}
                  </button>
                )}
              </Show>
              <button type="button" class="pt-btn sm pt-retry" onClick={() => void retry()}>
                {P().retry}
              </button>
            </div>
            <Show when={resumeError()}>{(err) => <span class="pt-s pt-wrn">{err()}</span>}</Show>
          </article>
        </Match>
      </Switch>
      <Show when={s().status !== "cancelled" && resumeError()}>
        <div class="pt-ban">
          <span class="pt-wrn">{resumeError()}</span>
        </div>
      </Show>

      {/* 記録作成後にシナリオファイルが編集された場合の警告バー */}
      <Show when={!active() && props.view?.changed}>
        <div class="pt-changed">
          <span class="pt-wrn">{P().changed}</span>
          <span class="pt-sp" />
          <button type="button" class="pt-btn sm pt-retry" onClick={() => void retry()}>
            {P().retry}
          </button>
        </div>
      </Show>

      {/* ライブ試写会 & 感情波形タイムライン */}
      <PlaytestPulseStrip summary={s()} view={props.view} ignored={store.ignored()} onJump={(id) => store.setFocus(id)} />

      <div class="pt-segd" role="group" aria-label={P().views.summary}>
        <button type="button" aria-pressed={tab() === "summary" ? "true" : "false"} data-tab="summary" onClick={() => setTab("summary")}>
          {P().views.summary}
        </button>
        <button type="button" aria-pressed={tab() === "order" ? "true" : "false"} data-tab="order" onClick={() => setTab("order")}>
          {P().views.order}
        </button>
        <button type="button" aria-pressed={tab() === "memo" ? "true" : "false"} data-tab="memo" onClick={() => setTab("memo")}>
          {P().views.memo}
        </button>
        <Show when={!active()}>
          <button type="button" aria-pressed={tab() === "chat" ? "true" : "false"} data-tab="chat" onClick={() => setTab("chat")}>
            {P().views.chat}
          </button>
        </Show>
      </div>

      <Show when={props.view}>
        {(v) => (
          <Switch>
            <Match when={tab() === "summary"}>
              <Summary src={props.src} view={v()} running={active()} />
            </Match>
            <Match when={tab() === "memo"}>
              <ReadingMemo view={v()} />
            </Match>
            <Match when={tab() === "chat" && !active()}>
              <PlaytestChatPane store={store} view={v()} running={active()} personaLabel={personaLabel(s())} />
            </Match>
            <Match when={true}>
              <Order src={props.src} view={v()} running={active()} visible={props.visible} focusId={focusId} />
            </Match>
          </Switch>
        )}
      </Show>
    </div>
  );
}

function ReadingMemo(props: { view: PlaytestRunView }) {
  const notes = () => props.view.memo ?? [];
  const edits = () => props.view.memoLog ?? [];
  return (
    <>
      <Show when={props.view.priorKnowledge}>
        {(knowledge) => (
          <details class="pt-card pt-memo-history">
            <summary>{P().prior.title}</summary>
            <p class="pt-ans pt-prior-text">{knowledge()}</p>
          </details>
        )}
      </Show>
      <Show when={notes().length > 0} fallback={<p class="pt-ans pt-mut">{P().memo.empty}</p>}>
        <ul class="pt-card pt-memo-list">
          <For each={notes()} keyed={(note) => note.id}>
            {(note) => (
              <li class="pt-col">
                <span class="pt-s pt-mut">#{note().id} {P().memo.page(note().page)}</span>
                <p class="pt-ans">{note().text}</p>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={edits().length > 0}>
        <details class="pt-card pt-memo-history">
          <summary>{P().memo.history}</summary>
          <ol class="pt-memo-list">
            <For each={edits()}>
              {(edit) => (
                <li class="pt-col">
                  <span class="pt-s pt-mut">{P().memo.action[edit.op]} #{edit.id} {P().memo.page(edit.page)}</span>
                  <Show when={edit.before}>{(before) => <del class="pt-ans pt-mut">{before()}</del>}</Show>
                  <Show when={edit.text}>{(after) => <p class="pt-ans">{after()}</p>}</Show>
                </li>
              )}
            </For>
          </ol>
        </details>
      </Show>
    </>
  );
}

/** サマリータブ（多観点シナリオ評価、読後感想、良かった点・気になった点、シーン別の反応集計）。 */
function Summary(props: { src: PlaytestSource; view: PlaytestRunView; running: boolean }) {
  const v = () => props.view;
  const rows = createMemo(() => sceneRows(v(), (file) => props.src.labels(file)));
  const fileSiblings = createMemo(() => rows().filter((r) => r.name === null).map((r) => r.file));
  const route = () => routeNames(v(), runTitle(v())).join(S.listSep);
  /** 感想内の参照箇所リンク（シナリオ編集で行番号が移動していれば追従後の行を開く）。 */
  const Place = (p: { file: string; line: number }) => (
    <button type="button" class="pt-link" onClick={() => props.src.open(p.file, p.line)}>
      {P().place(p.file, p.line)}
    </button>
  );
  return (
    <>
      <EvaluationSection store={props.src.store} view={v()} running={props.running} />
      <Show when={v().final}>
        {(f) => (
          <article class="pt-card pt-final">
            <b>{P().impression}</b>
            <p class="pt-ans">{f().overall}</p>
            <Show when={f().best || f().worst}>
              <div class="pt-kv">
                <Show when={f().best}>
                  {(b) => (
                    <>
                      <span class="pt-k">{P().best}</span>
                      <span>
                        {b().why}
                        {P().gap}
                        <Place file={b().file} line={v().finalMoved.best ?? b().line} />
                      </span>
                    </>
                  )}
                </Show>
                <Show when={f().worst}>
                  {(w) => (
                    <>
                      <span class="pt-k">{P().worst}</span>
                      <span>
                        {w().why}
                        {P().gap}
                        <Place file={w().file} line={v().finalMoved.worst ?? w().line} />
                      </span>
                    </>
                  )}
                </Show>
              </div>
            </Show>
          </article>
        )}
      </Show>
      <Show when={rows().length > 0}>
        <div class="pt-row pt-route-row">
          <b>{P().scenes}</b>
          <span class="pt-sp" />
          <span class="pt-s pt-mut pt-route">{P().route(route())}</span>
        </div>
        <div class="pt-tbl">
          <For each={rows()} keyed={(r) => r.key}>
            {(r) => (
              <div class={["pt-tr", { "is-unreached": !r().reached }]} data-scene={r().key}>
                <span class="pt-scene" title={r().name === null ? r().file : `#${r().name}`}>{r().name === null ? middleTruncated(r().file, fileSiblings()) : `#${r().name}`}</span>
                <Show
                  when={r().reached}
                  fallback={
                    <span>
                      <span class="pt-pill">{P().unreached}</span>
                    </span>
                  }
                >
                  <div class="pt-cell">
                    <Show when={r().counts.length > 0}>
                      <span class="pt-pills">
                        <For each={r().counts}>{(c) => <CountPill count={c} />}</For>
                      </span>
                    </Show>
                    <For each={r().picked}>
                      {(text) => (
                        <span class="pt-s">
                          <span class="pt-mut">{P().picked}</span>
                          {P().gap}
                          {text}
                        </span>
                      )}
                    </For>
                    <Show when={r().counts.length === 0 && r().picked.length === 0 ? r().pages : null}>{(pg) => <span class="pt-s pt-mut">{P().pages(pg().from, pg().to)}</span>}</Show>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

/** 反応種別ごとの件数バッジ（例: 「感動 2」「予想 2（外れ 2）」）。 */
function CountPill(props: { count: ReactionCount }) {
  const c = () => props.count;
  return <span class={["pt-pill", `is-${reactionPill(c().kind)}`]}>{c().kind === "guessed" ? P().guessedCount(c().n, c().miss) : P().count(P().reactions[c().kind] ?? c().kind, c().n)}</span>;
}

/** 話者名表示（キャラクターカラーのドットと表示名）。 */
function Who(props: { src: PlaytestSource; page: PlaytestPage }) {
  const name = () => props.page.name ?? props.page.speaker;
  const color = () => (props.page.speaker ? props.src.speakerColor(props.page.speaker) : null);
  return (
    <Show when={name()}>
      {(n) => (
        <span class="pt-who" style={color() ? { "--c": color()! } : undefined}>
          {n()}
        </span>
      )}
    </Show>
  );
}

/**
 * プレイ順タブ。上部にステージ再生プレビュー、下部に時系列のプレイログを表示する（プレビューは記録 ID ごとに再マウント）。
 * ステージ状態のスナップショットを持たない旧形式の完了済み記録では画面を再構築できないためプレビューを非表示にする。
 */
function Order(props: { src: PlaytestSource; view: PlaytestRunView; running: boolean; visible: Accessor<boolean>; focusId: Accessor<string | null> }) {
  const [rec, setRec] = createSignal<HTMLElement | null>(null);
  const [activePage, setActivePage] = createSignal(0);
  const watchable = createMemo(() => props.running || props.view.pages.some((p) => p.scene !== undefined));
  return (
    <>
      <Show when={props.src.watch && watchable() ? props.view.id : null} keyed>
        {(_id) => <PlaytestWatch src={props.src.watch!} view={props.view} running={props.running} visible={props.visible} rec={rec} onPage={setActivePage} />}
      </Show>
      <Record src={props.src} view={props.view} activePage={activePage} focusId={props.focusId} ref={setRec} />
    </>
  );
}

/** プレイ順ログを仮想スクロール用に分割する 1 チャンクあたりのアイテム数（画面外チャンクは DOM をアンマウントして高さのみ保持）。 */
const RECORD_PART = 50;
/** 未マウントチャンクの推定高さ（px）。CSS の contain-intrinsic-block-size と一致させる。 */
const PART_ESTIMATE = 1500;
/** ビューポート上下に先行マウントしておくオーバースキャン領域の高さ（px）。 */
const PART_OVERSCAN = 2000;
/** 仮想スクロールを有効にする最小チャンク数（これ以下＝400 行以下は全件常時マウント）。 */
const VIRTUAL_THRESHOLD = 8;

/**
 * プレイ順の時系列ログ（シーン見出し、ページ本文、反応、選択肢、AI 応答待ちインジケータ）。ポーリング更新時も既存行の DOM を再生成しない。
 * ページ本文は先頭の全角字下げ空白を除去して表示する（1 行表示のログや引用では字下げが先頭位置のずれに見えるため）。
 * 数万ページ規模の記録でも軽量に動作するよう RECORD_PART 件ずつのチャンクに分割し、画面外チャンクは実測高のプレースホルダに置き換える。
 */
function Record(props: { src: PlaytestSource; view: PlaytestRunView; activePage: Accessor<number>; focusId: Accessor<string | null>; ref?: (el: HTMLElement) => void }) {
  // ポーリング再取得時に内容が変わっていないアイテムは前回のオブジェクト参照を再利用し、全行の再レンダリングを防ぐ
  const items = createMemo<RecordItem[]>((prev) => reuseItems(prev ?? [], recordItems(props.view)));
  /** チャンク単位のアイテム配列。内容が変化していない過去チャンクは前回の配列参照を維持する。 */
  const parts = createMemo<RecordItem[][]>((prev) => reuseParts(prev ?? [], items(), RECORD_PART));
  /** チャンクインデックス配列（0, 1, 2…）。チャンク総数が変化したときのみ更新する。 */
  const indices = createMemo<number[]>((prev) => {
    const n = parts().length;
    if (prev && prev.length === n) return prev;
    return Array.from({ length: n }, (_, i) => i);
  });
  /** 最終ページ番号の桁数（ページ番号列の幅計算用。長編では 5 桁以上になる場合がある）。 */
  const digits = createMemo(() => String(props.view.pages.at(-1)?.n ?? 0).length);

  /** チャンクごとの実測高さキャッシュ（px）。画面外へ出た際にこの高さを維持してスクロール位置のジャンプを防ぐ。 */
  const heights = new Map<number, number>();
  const [range, setRange] = createSignal<{ from: number; to: number }>({ from: 0, to: VIRTUAL_THRESHOLD });
  const [recEl, setRecEl] = createSignal<HTMLElement | null>(null);

  const updateWindow = () => {
    const el = untrack(recEl);
    const total = untrack(parts).length;
    if (!el || total <= VIRTUAL_THRESHOLD) {
      const prev = untrack(range);
      if (prev.from !== 0 || prev.to !== total) setRange({ from: 0, to: total });
      return;
    }
    const scroller = el.closest<HTMLElement>(".pt-mid");
    if (!scroller || scroller.clientHeight === 0) {
      const prev = untrack(range);
      if (prev.from !== 0 || prev.to !== total) setRange({ from: 0, to: total });
      return;
    }
    const top = Math.max(0, scroller.scrollTop - el.offsetTop - PART_OVERSCAN);
    const bottom = Math.max(0, scroller.scrollTop - el.offsetTop + scroller.clientHeight + PART_OVERSCAN);
    let y = 0;
    let from = 0;
    let to = total - 1;
    let foundFrom = false;
    for (let i = 0; i < total; i++) {
      const h = heights.get(i) ?? PART_ESTIMATE;
      if (!foundFrom && y + h >= top) {
        from = i;
        foundFrom = true;
      }
      y += h;
      if (y >= bottom) {
        to = i;
        break;
      }
    }
    const prev = untrack(range);
    if (prev.from !== from || prev.to !== to) setRange({ from, to });
  };

  let raf = 0;
  const scheduleWindow = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      updateWindow();
    });
  };
  onCleanup(() => {
    if (raf) cancelAnimationFrame(raf);
  });

  // チャンク総数が変化したらマウント対象範囲を再計算する
  createEffect(
    () => parts().length,
    () => scheduleWindow(),
  );

  /** プレビューで現在再生中のページを含むチャンク番号（画面外でも強制マウントしてハイライトと自動スクロールを機能させる）。 */
  const pinnedPart = createMemo(() => {
    const n = props.activePage();
    if (n <= 0) return -1;
    const list = items();
    for (let i = 0; i < list.length; i++) {
      const it = list[i]!;
      if (it.kind === "page" && it.page.n === n) return Math.floor(i / RECORD_PART);
    }
    return -1;
  });

  /** 「記録で表示」のジャンプ先反応を含むチャンク番号（画面外でも強制マウントしてスクロール到達可能にする）。 */
  const focusPart = createMemo(() => {
    const id = props.focusId();
    if (!id) return -1;
    const list = items();
    for (let i = 0; i < list.length; i++) {
      const it = list[i]!;
      if (it.kind === "reaction" && it.reaction.id === id) return Math.floor(i / RECORD_PART);
    }
    return -1;
  });

  createEffect(
    () => recEl(),
    (el) => {
      if (!el) return;
      const scroller = el.closest<HTMLElement>(".pt-mid");
      if (!scroller) return;
      scroller.addEventListener("scroll", scheduleWindow, { passive: true });
      const ro = new ResizeObserver(scheduleWindow);
      ro.observe(scroller);
      scheduleWindow();
      return () => {
        scroller.removeEventListener("scroll", scheduleWindow);
        ro.disconnect();
      };
    },
  );

  return (
    <div
      class={["pt-rec", { "is-screen": !!props.view.screen }]}
      style={{ "--pt-digits": String(digits()) }}
      ref={(el) => {
        setRecEl(el);
        props.ref?.(el);
      }}
    >
      <For each={indices()}>
        {(idx) => {
          const part = createMemo(() => parts()[idx] ?? []);
          const visible = createMemo(() => {
            const total = parts().length;
            if (total <= VIRTUAL_THRESHOLD) return true;
            const r = range();
            return (idx >= r.from && idx <= r.to) || idx === pinnedPart() || idx === focusPart();
          });
          return (
            <Show
              when={visible()}
              fallback={<div class="pt-rec-part is-off" style={{ height: `${heights.get(idx) ?? PART_ESTIMATE}px` }} />}
            >
              <RecordPart src={props.src} items={part} onHeight={(h) => void heights.set(idx, h)} />
            </Show>
          );
        }}
      </For>
    </div>
  );
}

/** 1 チャンク分のログ描画コンポーネント（マウント時に実測高を記録して親へ通知する）。 */
function RecordPart(props: { src: PlaytestSource; items: Accessor<RecordItem[]>; onHeight(h: number): void }) {
  const [el, setEl] = createSignal<HTMLDivElement | null>(null);
  createEffect(
    () => el(),
    (node) => {
      if (!node) return;
      const measure = () => {
        const h = node.offsetHeight;
        if (h > 0) props.onHeight(h);
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(node);
      return () => ro.disconnect();
    },
  );
  return (
    <div class="pt-rec-part" ref={setEl}>
      <For each={props.items()} keyed={(i) => i.key}>
        {(item) => <RecordRow src={props.src} item={item()} />}
      </For>
    </div>
  );
}

function RecordRow(props: { src: PlaytestSource; item: RecordItem }) {
  return (
    <Switch>
      <Match when={props.item.kind === "turn" ? props.item : null}>{(t) => <div class="pt-turn">{P().pages(t().from, t().to)}</div>}</Match>
      <Match when={props.item.kind === "page" ? props.item : null}>
        {(p) => (
          <div class={["pt-pgl", { "is-quiet": p().quiet }]} data-page={p().page.n}>
            <span class="pt-no">{p().page.n}</span>
            <span class="pt-at" title={`${p().page.file} ${p().page.line}`}>{middleTruncated(`${p().page.file} ${p().page.line}`)}</span>
            <span class="pt-tx">
              <Who src={props.src} page={p().page} />
              {p().page.text.trimStart()}
            </span>
            <Show when={p().page.seen}>
              <span class="pt-sn" role="img" aria-label={P().watch.seen} title={P().watch.seen}>
                <Icon name="eye" />
              </span>
            </Show>
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "reaction" ? props.item : null}>
        {(r) => (
          <Show
            when={isFinding(r().reaction.kind)}
            fallback={
              <div class="pt-rx" data-kind={r().reaction.kind} data-reaction={r().reaction.id}>
                <span class={["pt-pill", `is-${reactionPill(r().reaction.kind)}`]}>{reactionLabel(r().reaction.kind, r().reaction.hit)}</span>
                <span>{r().reaction.text}</span>
              </div>
            }
          >
            {/* 指摘種別（違和感・分かりにくい等）の反応はクリックで右ペインの該当指摘カードへフォーカス移動する */}
            <button type="button" class="pt-rx is-finding" data-kind={r().reaction.kind} data-reaction={r().reaction.id} onClick={() => props.src.store.setPick(r().reaction.id)}>
              <span class={["pt-pill", `is-${reactionPill(r().reaction.kind)}`]}>{reactionLabel(r().reaction.kind, r().reaction.hit)}</span>
              <span>{r().reaction.text}</span>
            </button>
          </Show>
        )}
      </Match>
      <Match when={props.item.kind === "choice" ? props.item : null}>
        {(c) => (
          <div class="pt-chs">
            <div class="pt-row g6">
              <span class="pt-s pt-mut">
                {P().choice}
                {P().gap}
                <span class="pt-mono">{P().place(c().choice.file, c().choice.line)}</span>
              </span>
              <Show when={c().choice.seen}>
                <span class="pt-sp" />
                <span class="pt-sn" role="img" aria-label={P().watch.seen} title={P().watch.seen}>
                  <Icon name="eye" />
                </span>
              </Show>
            </div>
            <For each={c().choice.options}>
              {(o, i) => (
                <div class="pt-row">
                  <span class={["pt-rd", { on: i() === c().choice.picked }]} aria-hidden="true" />
                  <Show when={i() === c().choice.picked} fallback={<span class="pt-mut">{o}</span>}>
                    <b>{o}</b>
                  </Show>
                </div>
              )}
            </For>
            <Show when={c().choice.reason}>
              <span class="pt-s pt-mut">{P().reason(c().choice.reason)}</span>
            </Show>
            <Show when={c().choice.same}>
              {(to) => (
                <div class="pt-row g6">
                  <span class="pt-s pt-wrn">{P().same}</span>
                  <span class="pt-mono pt-s pt-mut">{targetLabel(to(), c().choice.file)}</span>
                </div>
              )}
            </Show>
            <Show when={c().choice.guided}>
              <div class="pt-row g6">
                <span class="pt-pill">{P().guided}</span>
              </div>
            </Show>
            <Show when={c().choice.fallback}>
              <div class="pt-row g6">
                <span class="pt-pill">{P().fallback}</span>
                <span class="pt-s pt-mut">{P().fallbackWhy}</span>
              </div>
            </Show>
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "handoff" ? props.item : null}>
        {(h) => (
          <div class="pt-hof" data-after={h().handoff.after}>
            <div class="pt-row">
              <span class="pt-pill">{P().handoff}</span>
              <span class="pt-s pt-mut">{P().handoffUpto(h().handoff.after)}</span>
            </div>
            <Show when={h().handoff.summary}>
              <span class="pt-hof-tx">{h().handoff.summary}</span>
            </Show>
            <Show when={h().handoff.guesses.length > 0}>
              <div class="pt-row top">
                <span class="pt-s pt-mut pt-hof-lb">{P().handoffGuess}</span>
                <div class="pt-hof-guesses">
                  <For each={h().handoff.guesses}>{(g) => <span class="pt-s">{g}</span>}</For>
                </div>
              </div>
            </Show>
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "retry" ? props.item : null}>
        {(b) => (
          <div class="pt-back" data-after={b().retry.after}>
            <div class="pt-row g6">
              <span class="pt-pill is-warn">{P().badEnd}</span>
              <Show when={b().retry.ending.title}>{(title) => <span class="pt-s">{title()}</span>}</Show>
              <Show when={b().retry.at}>
                {(at) => (
                  <button type="button" class="pt-link pt-s pt-mono" onClick={() => props.src.open(at().file, at().line)}>
                    {P().place(at().file, at().line)}
                  </button>
                )}
              </Show>
            </div>
            <Show when={b().choice}>{(c) => <span class="pt-s pt-mut">{P().backTo(P().place(c().file, c().line))}</span>}</Show>
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "pending" ? props.item : null}>
        {(w) => {
          const p = () => w().pending;
          const head = () => (p().final ? P().finalTurn : p().handoff ? P().handoff : p().from <= p().to ? P().pages(p().from, p().to) : P().choice);
          const places = () => [...p().places.map((x) => P().places(x.file, x.from, x.to)), ...(p().choice ? [P().choiceAt(P().place(p().choice!.file, p().choice!.line))] : [])].join(S.listSep);
          return (
            <>
              <div class="pt-turn pt-pending">
                {head()}
                <span class="pt-pill is-ac">{P().thinking}</span>
              </div>
              <Show when={places()}>
                <div class="pt-pgl is-quiet">
                  <span class="pt-no" />
                  <span class="pt-at" />
                  <span class="pt-tx pt-s">{places()}</span>
                </div>
              </Show>
            </>
          );
        }}
      </Match>
    </Switch>
  );
}

/** 右ペインの指摘一覧（実行中は進行状況と反応件数、完了後は「N 件を AI で修正」ボタンと指摘カード一覧を表示）。 */
function FindingsPane(props: { src: PlaytestSource; summary: PlaytestSummary; view: PlaytestRunView | null }) {
  const store = props.src.store;
  const [showIgnored, setShowIgnored] = createSignal(false);
  const running = () => props.summary.status === "running" || props.summary.status === "paused";
  const found = createMemo(() => (props.view ? findingsOf(props.view, store.ignored()) : { shown: [], hidden: [] }));
  /** 修正依頼の対象にできる有効な指摘一覧（記録後に該当行のテキストが変更された stale な指摘は除外）。 */
  const fixable = () => found().shown.filter((f) => !f.stale);
  const counts = createMemo(() => reactionCounts(props.view?.reactions ?? []));
  const pageOf = (n: number): PlaytestPage | null => props.view?.pages[n - 1] ?? null;
  const ask = (list: readonly FindingView[], kind: "task" | "consult") => {
    const view = props.view;
    if (view && list.length > 0) props.src.ask(list.map((f) => playtestAskItem(view, f.reaction, f.line)), kind);
  };
  // プレイ順ログの指摘クリック時（またはエディタマーカーの「記録で表示」時）に該当カードを中央へスクロールして一時ハイライトする（無視済みなら折りたたみを開く）
  let list!: HTMLDivElement;
  createEffect(
    () => store.pick(),
    (id) => {
      if (!id) return;
      store.setPick(null);
      const f = untrack(found);
      if (f.hidden.some((x) => x.reaction.id === id)) setShowIgnored(true);
      else if (!f.shown.some((x) => x.reaction.id === id)) return;
      let tries = 0;
      const reveal = () => {
        const el = list.querySelector<HTMLElement>(`.pt-finding[data-reaction="${CSS.escape(id)}"]`);
        if (!el) {
          if (++tries < 20) requestAnimationFrame(reveal);
          return;
        }
        // 右ペインのリストコンテナ内のみをスクロールさせる（中央ペインのスクロール位置に影響させない）
        const box = list.getBoundingClientRect();
        const at = el.getBoundingClientRect();
        list.scrollTop += at.top - box.top - Math.max(0, (box.height - at.height) / 2);
        el.classList.remove("is-focus");
        void el.offsetWidth;
        el.classList.add("is-focus");
        setTimeout(() => el.classList.remove("is-focus"), 2400);
      };
      requestAnimationFrame(reveal);
    },
  );
  return (
    <aside class="pt-side" aria-label={P().findings(found().shown.length)}>
      <div class="pt-side-head">
        <span class="pt-t">{P().findings(found().shown.length)}</span>
        <span class="pt-sp" />
        <Show
          when={running()}
          fallback={
            <Show when={fixable().length > 0}>
              <button type="button" class="pt-btn sm soft pt-fix-all" onClick={() => ask(fixable(), "task")}>
                <Icon name="spark" />
                {P().fixAll(fixable().length)}
              </button>
            </Show>
          }
        >
          <span class="pt-s pt-mut">{P().status.running}</span>
        </Show>
      </div>
      <div class="pt-findings" ref={list}>
        <For each={found().shown} keyed={(f) => f.reaction.id}>
          {(f) => (
            <FindingCard
              src={props.src}
              finding={f()}
              page={pageOf(f().reaction.page)}
              ask={(kind) => ask([f()], kind)}
              open={() => {
                props.src.setMarks(props.summary.id);
                props.src.open(f().reaction.file, f().line, true);
              }}
              ignore={() => void store.ignore(f().reaction.id, true)}
            />
          )}
        </For>
        <Show when={found().hidden.length > 0}>
          <button type="button" class="ghost pt-btn sm pt-show-ignored" onClick={() => setShowIgnored(!showIgnored())}>
            {showIgnored() ? P().hideIgnored : P().ignored(found().hidden.length)}
          </button>
          <Show when={showIgnored()}>
            <For each={found().hidden} keyed={(f) => f.reaction.id}>
              {(f) => <FindingCard src={props.src} finding={f()} page={pageOf(f().reaction.page)} ignored ask={() => undefined} open={() => undefined} ignore={() => void store.ignore(f().reaction.id, false)} />}
            </For>
          </Show>
        </Show>
        <Show when={running()}>
          <Show when={found().shown.length > 0}>
            <div class="pt-hr" />
          </Show>
          <div class="pt-col pt-counts">
            <b>{P().reactionsTitle}</b>
            <div class="pt-pills">
              <For each={counts()}>{(c) => <CountPill count={c} />}</For>
            </div>
          </div>
        </Show>
      </div>
    </aside>
  );
}

/** 単一の指摘カード（種別バッジ、ファイル・行、ページ番号、該当本文、AI 読者のコメント、アクションボタン）。編集済み行は相談・無視のみ、無視済みは復元のみ表示する。 */
function FindingCard(props: { src: PlaytestSource; finding: FindingView; page: PlaytestPage | null; ignored?: boolean; ask(kind: "task" | "consult"): void; open(): void; ignore(): void }) {
  const f = () => props.finding;
  const r = () => f().reaction;
  return (
    <article class={["pt-card is-flat pt-finding", { "is-ignored": !!props.ignored, "is-stale": f().stale }]} data-reaction={r().id}>
      <div class="pt-row">
        <span class={["pt-pill", `is-${reactionPill(r().kind)}`]}>{reactionLabel(r().kind, r().hit)}</span>
        <span class="pt-mono pt-s pt-place" title={P().place(r().file, f().line)}>{middleTruncated(P().place(r().file, f().line))}</span>
        <span class="pt-sp" />
        <Show when={f().stale} fallback={<span class="pt-s pt-mut pt-tn">{P().page(r().page)}</span>}>
          <span class="pt-pill">{P().stale}</span>
        </Show>
      </div>
      <div class={["pt-inset", { "pt-mut": f().stale }]}>
        <Show when={props.page} fallback={r().source.trimStart()}>
          {(p) => (
            <>
              <Who src={props.src} page={p()} />
              {p().text.trimStart()}
            </>
          )}
        </Show>
      </div>
      <span>{r().text}</span>
      <div class="pt-row pt-acts">
        <Switch>
          <Match when={props.ignored}>
            <button type="button" class="ghost pt-btn sm pt-restore" onClick={() => props.ignore()}>
              {P().restore}
            </button>
          </Match>
          <Match when={f().stale}>
            <span class="pt-sp" />
            <button type="button" class="ghost pt-btn sm pt-ignore" onClick={() => props.ignore()}>
              {P().ignore}
            </button>
          </Match>
          <Match when={true}>
            <button type="button" class="primary pt-btn sm pt-fix" onClick={() => props.ask("task")}>
              {P().fix}
            </button>
            <span class="pt-acts-end">
              <button type="button" class="ghost pt-btn sm pt-open" onClick={() => props.open()}>
                {P().open(f().line)}
              </button>
              <button type="button" class="ghost pt-btn sm pt-ignore" onClick={() => props.ignore()}>
                {P().ignore}
              </button>
            </span>
          </Match>
        </Switch>
      </div>
    </article>
  );
}
