import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor } from "solid-js";
import { ROUTINE_KINDS, ROUTINE_SCHEDULE_KINDS, type AiRoutine, type FindingKind, type RoutineFinding, type RoutineKind, type RoutineRun, type RoutineSchedule } from "@liminalia/editor/routine-types";
import { APPROVAL_OPTION_ID, type AgentOption } from "@liminalia/editor/agent-types";
import type { AgentCatalogView } from "../protocol.ts";
import { cleanTime, countFindings, nextRun, visibleFindings } from "../model/ai-routines.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import type { RoutineStore } from "./agent-routines-state.ts";
import { hue } from "./agents-shared.ts";
import { openMenu } from "./menu.tsx";
import type { ProblemAskItem } from "./model/problem-ask.ts";
import { findingTotal, lastRuns, quoteParts, routineDot, whenOf, type When } from "./model/routine-view.ts";
import { PanelSplitter } from "./splitter.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";

/**
 * AI 定期実行画面（docs/design/ai-mode.md 第 10 章 2、第 4.7 章）。チェック画面内の「定期実行」タブに配置する（app/check.tsx）。
 * 左ペインに定期実行スケジュール一覧、中央ペインに名前・有効スイッチ・即時実行・スケジュール条件・実行内容・通知・実行履歴、右ペインに実行結果（指摘一覧）を表示する。
 * スケジューラ自体は Studio 起動中のみ app/views-wiring.ts 側で動作し、この画面は設定編集と結果閲覧を担当する。
 * 定期実行の AI は読み取り専用で、指摘カードの「AI で修正」「AI に相談」から該当指摘を対象にした AI 入力欄へ引き継ぐ。
 */

export interface AgentRoutinesSource {
  store: RoutineStore;
  /** 利用可能なエージェント一覧を取得する（AI レビュー用のエージェント選択に使用）。 */
  agents(): Promise<AgentCatalogView>;
  /** 指定エージェントの選択可能なオプション一覧（モデルや思考の深さなど、取得失敗時は空配列）を返す。 */
  agentOptions(id: string): Promise<AgentOption[]>;
  notify(text: string): void;
  /** 指摘項目をコンテキストに添えて AI 入力欄を開く（修正依頼または相談。送信はユーザーが行う）。 */
  ask(items: readonly ProblemAskItem[], kind: "task" | "consult"): void;
  /** シナリオの指定行をエディタで開く。 */
  open(file: string, line?: number): void;
  /** 直近のシナリオ保存時刻（ミリ秒。「保存のあと」スケジュールの次回実行予定時刻の算出に使用）。 */
  saveAt(): number | null;
  /** 登録済みの話者名一覧（指摘箇所の引用テキストを話者名と台詞に分割するために使用）。 */
  speakers(): string[];
}

/** 親コンポーネントから呼び出す操作ハンドル（チェック画面ヘッダーの「定期実行を追加」ボタン用）。 */
export interface RoutinesHandle {
  add(): void;
}

const R = () => S.agents.routines;

/** 次回実行予定の日時表示文字列を整形する。 */
function whenText(w: When): string {
  const t = R().when;
  switch (w.kind) {
    case "today":
      return t.today(w.time);
    case "tomorrow":
      return t.tomorrow(w.time);
    case "weekday":
      return t.weekday(w.day, w.time);
    case "date":
      return t.date(w.month, w.day, w.time);
    case "yesterday":
      return R().history.when.yesterday(w.time);
  }
}

/** 実行履歴の日時表示文字列（今日・昨日・月日）を整形する。 */
function historyWhen(at: number, now: number): string {
  const w = whenOf(at, now);
  const t = R().history.when;
  if (w.kind === "today") return t.today(w.time);
  if (w.kind === "yesterday") return t.yesterday(w.time);
  const d = new Date(at);
  return t.date(d.getMonth() + 1, d.getDate(), w.time);
}

/** 次回実行予定の説明テキストを返す（「保存のあと」「起動時」で次回時刻が未確定の場合はトリガー条件名を返す）。 */
function nextText(routine: AiRoutine, next: number | null, now: number): string {
  const s = routine.schedule;
  if (next === null) return s.kind === "open" ? R().nextOnOpen : R().nextOnSave;
  return R().nextRun(whenText(whenOf(next, now)));
}

/** スケジュール一覧の右端に表示する次回時刻文字列を整形する。 */
function listTime(routine: AiRoutine, next: number | null, now: number): string {
  if (next === null) return "";
  if (routine.schedule.kind === "save") return R().listTime.after(Math.max(1, Math.ceil((next - now) / 60_000)));
  const w = whenOf(next, now);
  return w.kind === "today" ? w.time : w.kind === "tomorrow" ? R().listTime.weekday(new Date(next).getDay(), w.time) : w.kind === "weekday" ? R().listTime.weekday(w.day, w.time) : R().when.date(new Date(next).getMonth() + 1, new Date(next).getDate(), w.time);
}

/** スケジュール種別を切り替えた際の新しいスケジュールオブジェクトを生成する（時刻や曜日の設定は可能な限り引き継ぐ）。 */
function scheduleOf(kind: RoutineSchedule["kind"], before: RoutineSchedule): RoutineSchedule {
  const time = "time" in before ? before.time : "02:00";
  if (kind === "daily" || kind === "weekdays") return { kind, time };
  if (kind === "weekly") return { kind, day: before.kind === "weekly" ? before.day : 1, time };
  if (kind === "save") return { kind, minutes: before.kind === "save" ? before.minutes : 5 };
  return { kind: "open" };
}

/** 「保存のあと」トリガーで選択可能な待機分数一覧。 */
const SAVE_MINUTES = [1, 5, 10, 15, 30, 60] as const;

/** 指摘種別ごとのバッジスタイルクラス名。 */
const PILL: Record<FindingKind, string> = { error: "is-bad", warning: "is-warn", contradiction: "is-warn", variant: "is-ac", unreached: "" };

/** 実行されたチェック項目（ran）から対象となる指摘種別一覧を返す（件数バッジの表示対象決定用）。 */
function kindsCovered(ran: readonly RoutineKind[]): FindingKind[] {
  const out: FindingKind[] = [];
  if (ran.includes("check") || ran.includes("routeTest")) out.push("error", "warning");
  if (ran.includes("unreached")) out.push("unreached");
  if (ran.includes("aiReview")) out.push("contradiction", "variant");
  return out;
}

/** 定期実行の指摘データを AI 入力欄へ渡すコンテキスト項目（ProblemAskItem）に変換する。 */
function findingItem(f: RoutineFinding): ProblemAskItem {
  const text = [f.message || (f.kind === "unreached" ? R().finding.unreached : ""), f.detail ?? ""].filter(Boolean).join("\n");
  return {
    key: `routine\u0001${f.id}\u0001${f.line ?? 0}`,
    look: f.kind === "error" ? "error" : f.kind === "warning" || f.kind === "contradiction" ? "warning" : "info",
    kind: R().kinds[f.kind] ?? f.kind,
    file: f.file ?? "",
    line: f.line ?? 0,
    message: text,
    ...(f.quote ? { quote: f.quote } : {}),
  };
}

/**
 * 定期実行タブのルートコンポーネント。visible が true になったタイミングでスケジュール・実行履歴・エージェント一覧を再取得する。
 * handle コールバックが渡された場合は初期化時に外部操作用ハンドルを公開する。
 */
export function RoutinesPanel(props: { src: AgentRoutinesSource; visible: Accessor<boolean>; handle?(h: RoutinesHandle): void }) {
  const store = props.src.store;
  const [sel, setSel] = createSignal<string | null>(null);
  /** 実行履歴リストで選択中の実行 ID（未選択時は現在選択中のスケジュールの最新実行を表示）。 */
  const [pickRun, setPickRun] = createSignal<string | null>(null);
  const [agents, setAgents] = createSignal<AgentCatalogView>([]);
  const [options, setOptions] = createSignal<Record<string, AgentOption[]>>({});
  const [now, setNow] = createSignal(Date.now());
  const [showIgnored, setShowIgnored] = createSignal(false);
  const timer = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => clearInterval(timer));

  const loadAgents = async () => {
    try {
      setAgents((await props.src.agents()).filter((a) => a.found && a.protocol !== "cli"));
    } catch {
      // エージェント一覧の取得に失敗した場合は選択肢を空にする（スケジュール編集や結果閲覧は継続可能）
      setAgents([]);
    }
  };
  const loadOptions = async (id: string) => {
    if (options()[id]) return;
    try {
      const list = (await props.src.agentOptions(id)).filter((o) => o.id !== APPROVAL_OPTION_ID);
      setOptions({ ...options(), [id]: list });
    } catch {
      // オプション取得に失敗した場合はエージェントのデフォルト設定のまま扱えるよう空配列を記録する
      setOptions({ ...options(), [id]: [] });
    }
  };
  // タブ表示時に最新データを再取得する（別ウィンドウでのスケジュール変更や非表示中に完了した実行結果を反映）
  createEffect(
    () => props.visible(),
    (on) => {
      if (!on) return;
      setNow(Date.now());
      void store.load();
      void loadAgents();
    },
  );

  const routine = createMemo<AiRoutine | null>(() => store.routines().find((r) => r.id === sel()) ?? store.routines()[0] ?? null);
  /** 各定期実行スケジュールごとの最新実行結果マップ。 */
  const last = createMemo(() => lastRuns(store.runs()));
  const history = createMemo(() => store.runs().filter((r) => r.routine === routine()?.id));
  const shown = createMemo<RoutineRun | null>(() => history().find((r) => r.id === pickRun()) ?? history()[0] ?? null);
  /** 現在選択中のスケジュールが実行中かどうか（スケジュール未登録かつ実行なしの場合に undefined 同士で一致しないよう明示判定する）。 */
  const running = createMemo(() => {
    const r = routine();
    return r !== null && store.running()?.routine === r.id;
  });

  // 選択中のスケジュールに設定されているエージェントのオプション一覧を遅延取得する
  const chosen = createMemo(() => routine()?.agent?.id ?? "");
  const wantOptions = createMemo(() => {
    const id = chosen();
    if (id) void loadOptions(id);
    return id;
  });

  const add = () => {
    const made = store.add(`r${Date.now().toString(36)}`);
    setSel(made.id);
    setPickRun(null);
  };
  props.handle?.({ add });
  const choose = (id: string) => {
    setSel(id);
    setPickRun(null);
  };
  const changeApproval = async (r: AiRoutine) => {
    const allow = !store.approved(r.id);
    const shownInstructions = store.instructions();
    if (allow && !await askConfirm(R().automaticConfirm(r.name, agents().find((a) => a.id === r.agent?.id)?.name ?? r.agent?.id ?? "", shownInstructions), { ok: R().allow })) return;
    await store.setApproval(r, allow, shownInstructions);
  };
  const runNow = async (r: AiRoutine) => {
    const out = await store.run(r.id, "manual");
    if (out === "busy" || out === "recent" || out === "disabled") props.src.notify(R().refused[out]);
  };
  const remove = async (r: AiRoutine) => {
    if (!(await askConfirm(R().deleteConfirm(r.name), { ok: R().delete }))) return;
    const rest = store.routines().filter((x) => x.id !== r.id);
    await store.remove(r.id);
    setSel(rest[0]?.id ?? null);
  };
  const toggleKind = (r: AiRoutine, kind: RoutineKind, on: boolean) =>
    store.edit(r.id, (x) => {
      const next = ROUTINE_KINDS.filter((k) => (k === kind ? on : x.run.includes(k)));
      // 実行項目は最低 1 つ以上残す
      if (next.length > 0) x.run = next;
    });
  const setAgent = (r: AiRoutine, id: string) =>
    store.edit(r.id, (x) => {
      if (id) x.agent = { id };
      else delete x.agent;
    });
  const setOption = (r: AiRoutine, key: string, value: string) =>
    store.edit(r.id, (x) => {
      if (!x.agent) return;
      x.agent = { ...x.agent, options: { ...(x.agent.options ?? {}), [key]: value } };
    });

  /** 指摘リストを AI 入力欄へ引き継ぐ（task は編集依頼、consult は読み取り専用の相談。ファイル位置を持たない指摘は除外）。 */
  const ask = (list: readonly RoutineFinding[], kind: "task" | "consult") => {
    const items = list.filter((f) => f.file).map(findingItem);
    if (items.length > 0) props.src.ask(items, kind);
  };
  /** 現在表示中の実行結果のうち、無視されていない有効な指摘一覧。 */
  const visible = createMemo(() => (shown() ? visibleFindings(shown()!, store.ignored()) : []));
  const askable = createMemo(() => visible().filter((f) => f.file));

  let bodyEl!: HTMLDivElement;

  return (
    <div class="routines-body" ref={(el) => (bodyEl = el)}>
      <aside class="routines-list" aria-label={R().list}>
        <Show when={store.routines().length > 0} fallback={<p class="agents-note agents-list-note">{R().empty}</p>}>
          <For each={store.routines()} keyed={(r) => r.id}>
            {(r) => {
              const lastRun = () => last().get(r().id);
              const next = () => nextRun(r(), now(), { saveAt: props.src.saveAt() });
              return (
                <button type="button" class={["agents-item routines-item", { on: routine()?.id === r().id }]} data-routine={r().id} aria-current={routine()?.id === r().id ? "true" : "false"} onClick={() => choose(r().id)}>
                  <i class={`agents-dot is-${routineDot(r(), lastRun(), store.ignored())}`} aria-hidden="true" />
                  <span class="agents-item-title">{r().name}</span>
                  <span class="agents-item-time">{listTime(r(), next(), now())}</span>
                  <span class="agents-item-meta">
                    {R().schedule.kinds[r().schedule.kind]}
                    {S.listSep}
                    {lastRun() ? (findingTotal(lastRun()!, store.ignored()) > 0 ? R().history.lastFound(findingTotal(lastRun()!, store.ignored())) : R().history.lastClean) : R().history.lastNone}
                  </span>
                </button>
              );
            }}
          </For>
        </Show>
      </aside>

      <main class="routines-mid" aria-label={routine()?.name ?? R().list}>
        <Show when={routine()} fallback={<p class="agents-empty">{R().empty}</p>}>
          {(r) => {
            const next = () => nextRun(r(), now(), { saveAt: props.src.saveAt() });
            const kinds = () => r().run;
            return (
              <div class="routines-edit">
                <div class="routines-head">
                  <input
                    type="text"
                    class="routines-title"
                    aria-label={R().name}
                    value={r().name}
                    maxlength={60}
                    onChange={(e) => {
                      const name = e.currentTarget.value.trim();
                      // 空文字の名前は許可せず元の名前に戻す
                      if (name === "") e.currentTarget.value = r().name;
                      else store.edit(r().id, (x) => void (x.name = name));
                    }}
                  />
                  <label class="routines-switch">
                    <input type="checkbox" role="switch" checked={r().enabled} onChange={(e) => store.edit(r().id, (x) => void (x.enabled = e.currentTarget.checked))} />
                    <span class="routines-track" aria-hidden="true" />
                    {R().enabled}
                  </label>
                  <button type="button" class="primary routines-run-now" disabled={running()} onClick={() => void runNow(r())}>
                    <Icon name="play" />
                    {running() ? R().running : R().runNow}
                  </button>
                  {/* スケジュール削除はタイトル行のその他メニュー内に配置する */}
                  <button
                    type="button"
                    class="ghost icon-btn routines-more"
                    title={R().more}
                    aria-label={R().more}
                    aria-haspopup="menu"
                    onClick={(e) => {
                      const at = e.currentTarget.getBoundingClientRect();
                      openMenu(Math.round(at.left), Math.round(at.bottom + 4), [{ label: R().delete, danger: true, run: () => void remove(r()) }]);
                    }}
                  >
                    <Icon name="more" />
                  </button>
                </div>

                <section class="routines-card" aria-label={R().schedule.title}>
                  <h3>{R().schedule.title}</h3>
                  <div class="routines-fields">
                    <label class="routines-field">
                      <span class="agents-lbl">{R().schedule.repeat}</span>
                      <select class="routines-repeat" value={r().schedule.kind} onChange={(e) => store.edit(r().id, (x) => void (x.schedule = scheduleOf(e.currentTarget.value as RoutineSchedule["kind"], x.schedule)))}>
                        <For each={[...ROUTINE_SCHEDULE_KINDS]}>{(k) => <option value={k} selected={r().schedule.kind === k}>{R().schedule.kinds[k]}</option>}</For>
                      </select>
                    </label>
                    <Show when={r().schedule.kind === "weekly" ? (r().schedule as Extract<RoutineSchedule, { kind: "weekly" }>) : null}>
                      {(w) => (
                        <label class="routines-field">
                          <span class="agents-lbl">{R().schedule.day}</span>
                          <select class="routines-day" value={String(w().day)} onChange={(e) => store.edit(r().id, (x) => void (x.schedule.kind === "weekly" && (x.schedule.day = Number(e.currentTarget.value))))}>
                            <For each={R().schedule.days}>{(name, i) => <option value={String(i())} selected={w().day === i()}>{name}</option>}</For>
                          </select>
                        </label>
                      )}
                    </Show>
                    <Show when={"time" in r().schedule ? (r().schedule as { time: string }) : null}>
                      {(t) => (
                        <label class="routines-field">
                          <span class="agents-lbl">{R().schedule.time}</span>
                          <input
                            type="time"
                            class="routines-time"
                            value={t().time}
                            onChange={(e) => {
                              const time = cleanTime(e.currentTarget.value);
                              if (time) store.edit(r().id, (x) => void ("time" in x.schedule && (x.schedule.time = time)));
                              else e.currentTarget.value = t().time;
                            }}
                          />
                        </label>
                      )}
                    </Show>
                    <Show when={r().schedule.kind === "save" ? (r().schedule as Extract<RoutineSchedule, { kind: "save" }>) : null}>
                      {(s) => (
                        <label class="routines-field">
                          <span class="agents-lbl">{R().schedule.saveAfter}</span>
                          <select class="routines-minutes" value={String(s().minutes)} onChange={(e) => store.edit(r().id, (x) => void (x.schedule.kind === "save" && (x.schedule.minutes = Number(e.currentTarget.value))))}>
                            <For each={[...SAVE_MINUTES]}>{(n) => <option value={String(n)} selected={s().minutes === n}>{R().schedule.minutes(n)}</option>}</For>
                          </select>
                        </label>
                      )}
                    </Show>
                    <span class="spacer" />
                    <span class="agents-chip routines-next">{nextText(r(), next(), now())}</span>
                  </div>
                </section>

                <section class="routines-card" aria-label={R().items.title}>
                  <h3>{R().items.title}</h3>
                  <For each={[...ROUTINE_KINDS]}>
                    {(kind) => (
                      <div class="routines-row">
                        <label class="routines-check">
                          <input type="checkbox" data-kind={kind} checked={kinds().includes(kind)} disabled={kinds().includes(kind) && kinds().length === 1} onChange={(e) => toggleKind(r(), kind, e.currentTarget.checked)} />
                          {R().items[kind]}
                        </label>
                        <Show when={kind === "aiReview"}>
                          <span class="agents-note">{R().items.aiNote}</span>
                          <span class="spacer" />
                          <Show when={kinds().includes("aiReview")}>
                            <Show when={agents().length > 0} fallback={<span class="agents-chip wr">{R().items.noAgent}</span>}>
                              <span class="routines-agent-pick" style={r().agent ? { "--agent-hue": String(hue(r().agent!.id)) } : undefined}>
                                <Show when={r().agent}>
                                  <i class="agents-dot" aria-hidden="true" />
                                </Show>
                                <select class="routines-agent" aria-label={R().items.agent} value={r().agent?.id ?? ""} onChange={(e) => setAgent(r(), e.currentTarget.value)}>
                                  <option value="" selected={!r().agent}>{R().items.chooseAgent}</option>
                                  <For each={agents()}>{(a) => <option value={a.id} selected={r().agent?.id === a.id}>{a.name}</option>}</For>
                                </select>
                              </span>
                            </Show>
                            <span class="agents-chip square sm routines-readonly">{R().items.readonly}</span>
                          </Show>
                        </Show>
                      </div>
                    )}
                  </For>
                  <Show when={wantOptions() !== "" && kinds().includes("aiReview") && (options()[chosen()] ?? []).length > 0}>
                    <div class="routines-options" role="group" aria-label={R().items.options}>
                      <For each={options()[chosen()] ?? []}>
                        {(o) => (
                          <label class="routines-field">
                            <span class="agents-lbl">{o.name}</span>
                            <select class="routines-option" data-option={o.id} value={r().agent?.options?.[o.id] ?? o.current} onChange={(e) => setOption(r(), o.id, e.currentTarget.value)}>
                              <For each={o.choices}>{(c) => <option value={c.value} selected={(r().agent?.options?.[o.id] ?? o.current) === c.value}>{c.name}</option>}</For>
                            </select>
                          </label>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={kinds().includes("aiReview") && r().agent && r().enabled}>
                    <div class="routines-options">
                      <span>{store.approved(r().id) ? R().automatic : R().manualOnly}</span>
                      <button type="button" class="ghost routines-approval" onClick={() => void changeApproval(r())}>
                        {store.approved(r().id) ? R().revoke : R().allow}
                      </button>
                    </div>
                  </Show>
                </section>

                <section class="routines-card" aria-label={R().notify.title}>
                  <h3>{R().notify.title}</h3>
                  <label class="routines-switch">
                    <input type="checkbox" role="switch" data-notify="found" checked={r().notify.found} onChange={(e) => store.edit(r().id, (x) => void (x.notify.found = e.currentTarget.checked))} />
                    <span class="routines-track" aria-hidden="true" />
                    {R().notify.found}
                  </label>
                  <label class="routines-switch">
                    <input type="checkbox" role="switch" data-notify="clean" checked={r().notify.clean} onChange={(e) => store.edit(r().id, (x) => void (x.notify.clean = e.currentTarget.checked))} />
                    <span class="routines-track" aria-hidden="true" />
                    {R().notify.clean}
                  </label>
                </section>

                <section class="routines-card routines-history" aria-label={R().history.title}>
                  <h3>{R().history.title}</h3>
                  <Show when={history().length > 0} fallback={<p class="agents-note">{R().history.none}</p>}>
                    <For each={history().slice(0, 12)} keyed={(h) => h.id}>
                      {(h) => (
                        <button type="button" class={["routines-run", { on: shown()?.id === h().id }]} data-run={h().id} onClick={() => setPickRun(h().id)}>
                          <span class="agents-time routines-run-at">{historyWhen(Date.parse(h().at), now())}</span>
                          <span class={["routines-pill", h().status === "failed" ? "is-bad" : h().status === "partial" ? "is-warn" : findingTotal(h(), store.ignored()) > 0 ? "is-warn" : "is-ok"]}>
                            {h().status === "failed" ? R().history.failed : h().status === "partial" && findingTotal(h(), store.ignored()) === 0 ? R().history.partial : findingTotal(h(), store.ignored()) > 0 ? R().history.found(findingTotal(h(), store.ignored())) : R().history.clean}
                          </span>
                          <span class="spacer" />
                          <span class="agents-time">{R().history.duration(h().ms)}</span>
                        </button>
                      )}
                    </For>
                  </Show>
                </section>
              </div>
            );
          }}
        </Show>
      </main>

      <aside class="routines-result" aria-label={R().result.title("")}>
        <div class="routines-result-head">
          <span class="routines-result-title">{shown() ? R().result.title(historyWhen(Date.parse(shown()!.at), now())) : S.agents.routinesTitle}</span>
          <span class="spacer" />
          <Show when={askable().length > 0}>
            <button type="button" class="routines-fix-all" onClick={() => ask(askable(), "task")}>
              <Icon name="spark" />
              {R().result.fixAll(askable().length)}
            </button>
          </Show>
        </div>
        <div class="routines-findings">
          <Show when={running()}>
            <p class="agents-note routines-running">{R().result.running}</p>
          </Show>
          <Show when={shown()} fallback={<p class="agents-note routines-none">{R().result.none}</p>}>
            {(run) => {
              const ignored = () => store.ignored();
              const counts = () => countFindings(run(), ignored());
              const hidden = () => run().findings.filter((f) => ignored().has(f.id));
              return (
                <>
                  <Show when={run().status === "failed"}>
                    <p class="agents-note is-error routines-error">{R().result.error(run().error ?? "")}</p>
                  </Show>
                  <div class="agents-chips routines-counts">
                    <For each={kindsCovered(run().ran)}>
                      {(k) => (
                        <span class={["routines-pill", counts()[k] > 0 ? PILL[k] : ""]} data-kind={k}>
                          {R().kinds[k]} {counts()[k]}
                        </span>
                      )}
                    </For>
                  </div>
                  <Show when={run().omitted?.length}>
                    <details class="agents-note routines-skipped">
                      <summary>{R().result.omitted(run().omitted!.length)}</summary>
                      <For each={run().omitted}>{(range) => <div>{range}</div>}</For>
                    </details>
                  </Show>
                  <For each={run().skipped}>{(s) => <p class="agents-note routines-skipped">{R().result.skipped[s.reason]}</p>}</For>
                  <Show when={visible().length === 0 && run().status === "ok"}>
                    <p class="agents-note routines-clean">{R().result.clean}</p>
                  </Show>
                  <For each={visible()} keyed={(f) => `${f.id}:${f.line}`}>
                    {(f) => <FindingCard finding={f()} src={props.src} ask={(x, kind) => ask([x], kind)} onIgnore={() => void store.ignore(f().id, true)} />}
                  </For>
                  <Show when={hidden().length > 0}>
                    <button type="button" class="ghost routines-show-ignored" onClick={() => setShowIgnored(!showIgnored())}>
                      {showIgnored() ? R().result.hideIgnored : R().result.ignored(hidden().length)}
                    </button>
                    <Show when={showIgnored()}>
                      <For each={hidden()} keyed={(f) => `${f.id}:${f.line}`}>
                        {(f) => <FindingCard finding={f()} src={props.src} ask={(x, kind) => ask([x], kind)} ignored onIgnore={() => void store.ignore(f().id, false)} />}
                      </For>
                    </Show>
                  </Show>
                </>
              );
            }}
          </Show>
        </div>
      </aside>
      <PanelSplitter
        options={{
          side: "left",
          variable: () => "--routines-list",
          min: 180,
          max: (w) => Math.max(240, Math.floor(w * 0.4)),
          storageKey: (v) => `liminalia.studio.width.${v}`,
        }}
        host={() => bodyEl}
      />
      <PanelSplitter
        options={{
          side: "right",
          variable: () => "--routines-result",
          min: 280,
          max: (w) => Math.max(360, Math.floor(w * 0.55)),
          storageKey: (v) => `liminalia.studio.width.${v}`,
        }}
        host={() => bodyEl}
      />
    </div>
  );
}

/** 単一の指摘カード（種別バッジ、ファイル・行、引用行、メッセージ、AI で修正／相談、エディタで開く、無視）。無視済み項目は復元操作のみ表示する。 */
function FindingCard(props: { finding: RoutineFinding; src: AgentRoutinesSource; ask(f: RoutineFinding, kind: "task" | "consult"): void; onIgnore(): void; ignored?: boolean }) {
  const f = () => props.finding;
  const quote = () => (f().quote && f().kind !== "error" && f().kind !== "warning" ? quoteParts(f().quote!, props.src.speakers()) : null);
  const text = () => f().message || (f().kind === "unreached" ? R().finding.unreached : "");
  return (
    <article class={["routines-finding", `is-${f().kind}`, { "is-ignored": !!props.ignored }]} data-kind={f().kind}>
      <div class="routines-finding-head">
        <span class={["routines-pill", PILL[f().kind]]}>{R().kinds[f().kind]}</span>
        <Show when={f().file}>
          <span class="mono routines-place" title={R().finding.place(f().file!, f().line, f().more)}>{middleTruncated(R().finding.place(f().file!, f().line, f().more))}</span>
        </Show>
      </div>
      <Show when={quote()}>
        {(q) => (
          <div class="routines-quote">
            <Show when={q().speaker}>
              <b class="routines-speaker">{q().speaker}</b>
            </Show>
            {q().text}
          </div>
        )}
      </Show>
      <Show when={text()}>
        <span class="routines-text">{text()}</span>
      </Show>
      <Show when={f().detail}>
        <span class="agents-note routines-detail">{f().detail}</span>
      </Show>
      <div class="routines-actions">
        <Show
          when={!props.ignored}
          fallback={
            <button type="button" class="ghost routines-restore" onClick={() => props.onIgnore()}>
              {R().result.restore}
            </button>
          }
        >
          <Show when={f().file}>
            <button type="button" class="primary routines-fix" onClick={() => props.ask(f(), "task")}>
              {R().finding.fix}
            </button>
          </Show>
          <span class="spacer" />
          <Show when={f().file && f().line}>
            <button type="button" class="ghost routines-open" onClick={() => props.src.open(f().file!, f().line!)}>
              {R().finding.open(f().line!)}
            </button>
          </Show>
          <button type="button" class="ghost routines-ignore" onClick={() => props.onIgnore()}>
            {R().finding.ignore}
          </button>
        </Show>
      </div>
    </article>
  );
}
