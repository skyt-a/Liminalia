import { createSignal, For, Show, type Accessor } from "solid-js";
import { toCsv, type StatsRow, type VariantGroup, type VariantReplace } from "@liminalia/lang";
import type { TextReport } from "../../protocol.ts";
import { S } from "../strings.ts";
import { goalFromInput, playMinutes, READ_CHARS_PER_MINUTE, recentGains, type TextDaily } from "../model/text-progress.ts";

/*
 * StatsView コンポーネント（チェック画面の文字数統計・執筆進捗・表記ゆれ一覧）
 *   props:
 *     - report（Accessor<TextReport | null>）: GET /stats の集計レポート（未取得時は null）
 *     - error（Accessor<string | null>）: 取得失敗時のエラーメッセージ
 *     - progress（Accessor<TextProgressState | null>）: 目標文字数と日別文字数推移
 *     - hasProgress: 執筆進捗カードを表示するか（初期化後は不変）
 *     - goto(file, line) / save(name, text)（CSV エクスポート） / unify(fix, body)（全ファイル一括置換を起動）
 *     - ignore(group) / unignore(id, label)（表記ゆれグループの除外・解除） / saveGoal(goal)（目標文字数の保存、null で解除）
 *   内訳テーブルのタブ・ソート順、表記ゆれグループの展開状態、目標文字数の編集中フラグは内部で保持する。
 *   外枠の <div class="stats-block"> は呼び出し元（app/check.tsx の CheckScreen）が配置する。
 */

type Tab = "files" | "scenes" | "speakers";

/** 目標文字数（未設定時は null）と日別の文字数履歴。 */
export interface TextProgressState {
  goal: number | null;
  daily: TextDaily;
}

/** 総文字数を返す（セリフ＋地の文＋選択肢の合計。文字数カードのメイン数値と一致）。 */
export function totalChars(r: TextReport): number {
  const t = r.stats.total;
  return t.say.chars + t.prose.chars + t.choice.chars;
}

/** タブ別の内訳テーブル列キー一覧（name は項目名、それ以外は数値列）。 */
const COLUMNS: Record<Tab, readonly string[]> = {
  files: ["name", "say", "sayChars", "prose", "proseChars", "choice", "voiced"],
  scenes: ["name", "say", "sayChars", "prose", "proseChars", "choice", "voiced"],
  speakers: ["name", "say", "sayChars", "voiced"],
};

/** 内訳テーブルの 1 行データ（表示名、列ごとの数値、クリック時のジャンプ先）。 */
export interface StatsTableRow {
  name: string;
  values: Record<string, number>;
  go: { file: string; line: number } | null;
}

const rowValues = (x: StatsRow): Record<string, number> => ({ say: x.say.lines, sayChars: x.say.chars, prose: x.prose.lines, proseChars: x.prose.chars, choice: x.choice.lines, voiced: x.voiced });

/** 指定タブの内訳テーブル行配列を生成する（ソート前。ファイルとシーンは定義順、話者は集計順）。 */
export function statsRows(r: TextReport, tab: Tab, top: string): StatsTableRow[] {
  // パック内のシナリオ（packs/<folder>/scenario/<file>）は Studio で直接開けないためジャンプ先を null にする
  const go = (file: string, line: number) => (r.packFiles?.includes(file) ? null : { file, line });
  if (tab === "speakers") return r.stats.speakers.map((s) => ({ name: s.speaker, values: { say: s.say.lines, sayChars: s.say.chars, voiced: s.voiced }, go: null }));
  if (tab === "files") return r.stats.files.map((f) => ({ name: `${f.file}.lim`, values: rowValues(f), go: go(f.file, 1) }));
  return r.stats.scenes.map((s) => ({ name: `${s.file}.lim ${s.label === null ? top : `#${s.label}`}`, values: rowValues(s), go: go(s.file, s.line) }));
}

/** 内訳テーブル行を指定列でソートする（desc が true なら降順、名前列は辞書順、同値なら元の順序を維持）。 */
export function sortStatsRows(rows: readonly StatsTableRow[], sort: { key: string; desc: boolean } | null): StatsTableRow[] {
  if (!sort) return [...rows];
  const sign = sort.desc ? -1 : 1;
  const value = (r: StatsTableRow) => (sort.key === "name" ? r.name : (r.values[sort.key] ?? 0));
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const x = value(a.r);
      const y = value(b.r);
      const c = typeof x === "string" ? x.localeCompare(String(y), "ja", { numeric: true }) : x - (y as number);
      return c * sign || a.i - b.i;
    })
    .map((x) => x.r);
}

/** 内訳テーブルを CSV 文字列へ変換する（Excel で文字化けしないよう UTF-8 BOM を付与し、ヘッダーには画面の列名を使用）。 */
export function statsCsv(rows: readonly StatsTableRow[], tab: Tab, names: Record<string, string>): string {
  const cols = COLUMNS[tab];
  return `\uFEFF${toCsv([cols.map((k) => names[k] ?? k), ...rows.map((r) => cols.map((k) => (k === "name" ? r.name : (r.values[k] ?? 0))))])}`;
}

/** 表記ゆれの少数派表記について初期表示する出現箇所の上限件数（「すべて表示」で残りを展開）。 */
const OCCURRENCES = 8;

/**
 * 表記ゆれグループ内の少数派表記を最頻表記へ統一する一括置換条件を生成する。
 * 少数派表記が複数ある場合は、置換後文字列が同一のものを 1 つの正規表現パターンにまとめる。自動統一できない場合は null を返す。
 */
export function unifyReplace(g: VariantGroup): VariantReplace | null {
  const fixes = g.forms.slice(1).flatMap((f) => (f.replace ? [f.replace] : []));
  if (fixes.length === 0) return null;
  const same = fixes.filter((f) => f.text === fixes[0]!.text);
  if (same.length === 1) return same[0]!;
  const escape = (q: string) => q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { query: same.map((f) => (f.regex ? `(?:${f.query})` : escape(f.query))).join("|"), regex: true, text: same[0]!.text };
}

export interface StatsViewProps {
  /** GET /stats の集計レポート（未取得時は null）。 */
  report: Accessor<TextReport | null>;
  /** 集計失敗時のエラーメッセージ（正常時は null）。 */
  error: Accessor<string | null>;
  /** 目標文字数と日別の文字数履歴（未読み込み時は null）。 */
  progress: Accessor<TextProgressState | null>;
  /** 執筆進捗カードを表示するか（初期化後は不変）。 */
  hasProgress: boolean;
  goto(file: string, line: number): void;
  /** テキストファイルをダウンロード保存させるコールバック（CSV エクスポート用）。 */
  save(name: string, text: string): void;
  /** 検索語と置換語をセットした状態で全ファイル一括置換パネルを開く。 */
  unify(fix: VariantReplace, body: boolean): void;
  /** 目標文字数を保存する（null で目標設定を解除）。 */
  saveGoal(goal: number | null): void;
  /** 表記ゆれグループを除外リストに追加または除外解除する（再集計は呼び出し元が実行）。 */
  ignore(g: VariantGroup): void;
  unignore(id: string, label: string): void;
}

export function StatsView(props: StatsViewProps) {
  const [tab, setTab] = createSignal<Tab>("files");
  /** 内訳テーブルのソート状態（null なら元の並び順）。 */
  const [sort, setSort] = createSignal<{ key: string; desc: boolean } | null>(null);
  /** 出現箇所を全件展開表示している表記ゆれグループ ID のマップ（id → true）。 */
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  /** 目標文字数の入力欄を編集中か。 */
  const [editingGoal, setEditingGoal] = createSignal(false);
  const saveGoal = (goal: number | null) => {
    setEditingGoal(false);
    props.saveGoal(goal);
  };
  return (
    <Show when={props.report()} fallback={<p class="check-empty">{props.error() ? S.stats.failed(props.error()!) : S.stats.loading}</p>}>
      {(report) => (
        <>
          <div class="check-cards">
            <CharsCard report={report()} />
            <Show when={props.hasProgress}>
              <ProgressCard report={report()} progress={props.progress()} editing={editingGoal()} edit={() => setEditingGoal(true)} cancel={() => setEditingGoal(false)} save={saveGoal} />
            </Show>
            <VoiceCard report={report()} />
            <VariantsCard report={report()} />
          </div>
          <StatsTable
            report={report()}
            tab={tab()}
            sort={sort()}
            setTab={(t) => {
              setTab(t);
              setSort(null);
            }}
            setSort={setSort}
            goto={props.goto}
            save={props.save}
          />
          <Show when={report().variants.length > 0}>
            <VariantList report={report()} expanded={expanded()} setExpanded={(id, open) => setExpanded((e) => ({ ...e, [id]: open }))} unify={props.unify} goto={props.goto} ignore={props.ignore} />
          </Show>
          <Show when={(report().ignored ?? []).length > 0}>
            <IgnoredList ids={report().ignored ?? []} unignore={props.unignore} />
          </Show>
        </>
      )}
    </Show>
  );
}

/** 執筆進捗カード（当日の増分、目標達成率と目標編集トリガー、直近 14 日間の推移グラフ、想定プレイ時間）。 */
function ProgressCard(props: { report: TextReport; progress: TextProgressState | null; editing: boolean; edit(): void; cancel(): void; save(goal: number | null): void }) {
  const T = S.textProgress;
  const total = () => totalChars(props.report);
  const gains = () => (props.progress ? recentGains(props.progress.daily, new Date()) : []);
  const gain = () => gains().at(-1)?.gain ?? 0;
  const max = () => Math.max(1, ...gains().map((g) => Math.abs(g.gain)));
  return (
    <section class="check-card progress-card">
      <header>
        <h3>{T.title}</h3>
      </header>
      <p class="check-big">
        <b class="mono">{`${gain() >= 0 ? "+" : ""}${gain().toLocaleString()}`}</b>
        <span>{T.today}</span>
      </p>
      <Show
        when={!props.editing}
        fallback={<GoalInput goal={props.progress?.goal ?? null} save={props.save} cancel={props.cancel} />}
      >
        <Show when={props.progress?.goal} fallback={<button type="button" class="ghost progress-goal is-empty" onClick={() => props.edit()}>{`＋ ${T.setGoal}`}</button>}>
          {(goal) => {
            const percent = () => Math.min(100, Math.floor((total() / goal()) * 100));
            return (
              <button type="button" class="ghost progress-goal" title={T.goalTitle} onClick={() => props.edit()}>
                <span class="check-bar">
                  <span style={`width: ${percent()}%;`} />
                </span>
                <span>{T.ofGoal(goal(), percent())}</span>
              </button>
            );
          }}
        </Show>
      </Show>
      <Show when={gains().length > 0}>
        <div class="progress-days" role="img" aria-label={T.days}>
          <For each={gains()}>
            {(g) => (
              <span class="progress-day-slot">
                <span class={["progress-day", { "is-minus": g.gain < 0 }]} title={T.day(g.date, g.gain)} style={`height: ${Math.max(g.gain === 0 ? 0 : 2, Math.round((Math.abs(g.gain) / max()) * 100))}%;`} />
              </span>
            )}
          </For>
        </div>
      </Show>
      <p class="check-note" title={T.playTimeTitle(READ_CHARS_PER_MINUTE)}>
        {T.playTime(playMinutes(total()))}
      </p>
    </section>
  );
}

/** 目標文字数のインライン入力欄（Enter またはフォーカス離脱で保存、Escape でキャンセル）。 */
function GoalInput(props: { goal: number | null; save(goal: number | null): void; cancel(): void }) {
  const T = S.textProgress;
  let done = false;
  const finish = (input: HTMLInputElement, save: boolean) => {
    if (done) return;
    done = true;
    if (save) props.save(goalFromInput(input.value));
    else props.cancel();
  };
  return (
    <input
      type="number"
      min={1}
      step={1000}
      class="progress-goal-input mono"
      value={props.goal ? String(props.goal) : ""}
      placeholder={T.goalLabel}
      aria-label={T.goalLabel}
      ref={(el) => setTimeout(() => el.focus(), 0)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.isComposing) finish(e.currentTarget, true);
        else if (e.key === "Escape") finish(e.currentTarget, false);
      }}
      onBlur={(e) => finish(e.currentTarget, true)}
    />
  );
}

function CharsCard(props: { report: TextReport }) {
  const c = S.stats;
  const t = () => props.report.stats.total;
  return (
    <section class="check-card">
      <header>
        <h3>{c.chars}</h3>
      </header>
      <p class="check-big">
        <b class="mono">{(t().say.chars + t().prose.chars + t().choice.chars).toLocaleString()}</b>
      </p>
      <ul class="stats-lines">
        <li>{c.say(t().say.lines, t().say.chars)}</li>
        <li>{c.prose(t().prose.lines, t().prose.chars)}</li>
        <li>{c.choice(t().choice.lines, t().choice.chars)}</li>
      </ul>
    </section>
  );
}

function VoiceCard(props: { report: TextReport }) {
  const c = S.stats;
  const t = () => props.report.stats.total;
  const percent = () => (t().say.lines === 0 ? 0 : Math.round((t().voiced / t().say.lines) * 100));
  return (
    <section class="check-card">
      <header>
        <h3>{c.voice}</h3>
      </header>
      <p class="check-big">
        <b class="mono">{t().voiced.toLocaleString()}</b>
        <span>{c.voiced(t().voiced, t().say.lines)}</span>
      </p>
      <span class="check-bar">
        <span style={`width: ${percent()}%;`} />
      </span>
    </section>
  );
}

function VariantsCard(props: { report: TextReport }) {
  const c = S.stats;
  const kinds = () => {
    const byKind = new Map<string, number>();
    for (const g of props.report.variants) byKind.set(g.kind, (byKind.get(g.kind) ?? 0) + 1);
    return [...byKind];
  };
  return (
    <section class="check-card">
      <header>
        <h3>{c.variants}</h3>
      </header>
      <p class="check-big">
        <b class={["mono", { "is-warn": props.report.variants.length > 0 }]}>{String(props.report.variants.length)}</b>
      </p>
      <Show when={props.report.variants.length > 0} fallback={<p class="check-note is-ok">{c.noVariants}</p>}>
        <div class="check-chips">
          <For each={kinds()}>{([k, n]) => <span class="sev-chip is-warning">{`${c.kinds[k] ?? k} ${n}`}</span>}</For>
        </div>
      </Show>
    </section>
  );
}

/** ファイル別・シーン別・話者別の文字数内訳テーブル。列見出しクリックでソートし、再クリックで昇順／降順を反転する。 */
function StatsTable(props: {
  report: TextReport;
  tab: Tab;
  sort: { key: string; desc: boolean } | null;
  setTab(tab: Tab): void;
  setSort(sort: { key: string; desc: boolean } | null): void;
  goto(file: string, line: number): void;
  save(name: string, text: string): void;
}) {
  const c = S.stats;
  const cols = c.columns;
  const rows = () => sortStatsRows(statsRows(props.report, props.tab, c.top), props.sort);
  return (
    <section class="stats-section">
      <div class="check-filters">
        <div class="check-filters" role="tablist" aria-label={c.head}>
          <For each={["files", "scenes", "speakers"] as const}>
            {(t) => (
              <button type="button" role="tab" class={["check-pill", { on: props.tab === t }]} aria-selected={props.tab === t ? "true" : "false"} onClick={() => props.setTab(t)}>
                {c.tabs[t] ?? t}
              </button>
            )}
          </For>
        </div>
        <span class="spacer" />
        <button type="button" class="ghost stats-csv" title={c.csvTitle} onClick={() => props.save(`${c.tabs[props.tab] ?? props.tab}.csv`, statsCsv(rows(), props.tab, cols))}>
          {c.csv}
        </button>
      </div>
      <div class="stats-table-wrap">
        <table class="stats-table">
          <thead>
            <tr>
              <For each={COLUMNS[props.tab]}>
                {(k) => {
                  const on = () => props.sort?.key === k;
                  // 数値列は降順から、名前列は昇順から開始する
                  const next = () => props.setSort(on() ? { key: k, desc: !props.sort!.desc } : { key: k, desc: k !== "name" });
                  return (
                    <th aria-sort={on() ? (props.sort!.desc ? "descending" : "ascending") : "none"}>
                      <button type="button" class={["stats-sort", { on: on() }]} title={c.sortTitle(cols[k] ?? k)} onClick={next}>
                        {cols[k] ?? k}
                        <Show when={on()}>
                          <span class="stats-sort-mark" aria-hidden="true">
                            {props.sort!.desc ? "↓" : "↑"}
                          </span>
                        </Show>
                      </button>
                    </th>
                  );
                }}
              </For>
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(x) => {
                const go = () => x.go && props.goto(x.go.file, x.go.line);
                return (
                  <tr class={x.go ? "is-link" : undefined} tabindex={x.go ? "0" : undefined} onClick={() => go()} onKeyDown={(e) => e.key === "Enter" && go()}>
                    <th scope="row">{x.name}</th>
                    <For each={COLUMNS[props.tab].slice(1)}>{(k) => <td class="mono">{(x.values[k] ?? 0).toLocaleString()}</td>}</For>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 表記ゆれグループ一覧。最頻表記を先頭に示し、少数派表記の出現箇所をクリックでジャンプできるよう並べる。 */
function VariantList(props: {
  report: TextReport;
  expanded: Record<string, boolean>;
  setExpanded(id: string, open: boolean): void;
  unify(fix: VariantReplace, body: boolean): void;
  goto(file: string, line: number): void;
  ignore(g: VariantGroup): void;
}) {
  const c = S.stats;
  return (
    <ul class="diag-list variant-list">
      <For each={props.report.variants}>
        {(g) => {
          const minority = () => g.forms.slice(1).flatMap((f) => f.occurrences.map((o) => ({ ...o, form: f.label })));
          const total = () => g.forms.slice(1).reduce((n, f) => n + f.count, 0);
          const open = () => props.expanded[g.id] === true;
          const shown = () => (open() ? minority() : minority().slice(0, OCCURRENCES));
          const fix = () => unifyReplace(g);
          return (
            <li class="variant">
              <div class="variant-head">
                <span class="sev-chip is-warning">{c.kinds[g.kind] ?? g.kind}</span>
                <span class="variant-forms">
                  <For each={g.forms}>
                    {(f, i) => (
                      <>
                        <Show when={i() > 0}>
                          <span class="variant-sep">／</span>
                        </Show>
                        <b>{f.label}</b>
                        <span class="check-count mono">{String(f.count)}</span>
                      </>
                    )}
                  </For>
                </span>
                <Show when={fix()}>
                  {(f) => (
                    <button type="button" class="ghost variant-unify" title={c.unifyTitle(g.forms[0]!.label)} onClick={() => props.unify(f(), g.kind !== "name")}>
                      {c.unify}
                    </button>
                  )}
                </Show>
                <button type="button" class="ghost variant-ignore" title={c.ignoreTitle} onClick={() => props.ignore(g)}>
                  {c.ignore}
                </button>
              </div>
              <div class="variant-where">
                <For each={shown()}>
                  {(o) => (
                    // パック内のシナリオファイルはエディタで開けないため位置表示のみとしボタンを無効化する
                    <button type="button" class="variant-occ" disabled={props.report.packFiles?.includes(o.file) || undefined} onClick={() => !props.report.packFiles?.includes(o.file) && props.goto(o.file, o.line)}>
                      <span class="where mono">{`${o.file}.lim ${o.line}`}</span>
                      <span class="variant-excerpt">{o.excerpt}</span>
                    </button>
                  )}
                </For>
                <Show when={minority().length > OCCURRENCES}>
                  <button type="button" class="ghost variant-more" aria-expanded={open() ? "true" : "false"} onClick={() => props.setExpanded(g.id, !open())}>
                    {open() ? c.less : c.showAll(minority().length)}
                  </button>
                </Show>
                <Show when={total() > minority().length && (open() || minority().length <= OCCURRENCES)}>
                  <span class="check-note">{c.more(total() - minority().length)}</span>
                </Show>
              </div>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

/** 除外済みの表記ゆれグループ一覧（クリックで除外を解除する）。 */
function IgnoredList(props: { ids: readonly string[]; unignore(id: string, label: string): void }) {
  const c = S.stats;
  return (
    <section class="stats-section stats-ignored">
      <h3>{c.ignoredHead(props.ids.length)}</h3>
      <div class="check-chips">
        <For each={props.ids}>
          {(id) => {
            const colon = id.indexOf(":");
            const kind = colon > 0 ? c.kinds[id.slice(0, colon)] : undefined;
            const label = kind ? `${kind} ${id.slice(colon + 1)}` : id;
            return (
              <span class="stats-ignored-item">
                <span>{label}</span>
                <button type="button" class="ghost" title={c.unignoreTitle(label)} onClick={() => props.unignore(id, label)}>
                  {c.unignore}
                </button>
              </span>
            );
          }}
        </For>
      </div>
    </section>
  );
}
