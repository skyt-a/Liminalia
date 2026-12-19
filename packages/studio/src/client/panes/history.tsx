import { createEffect, createSignal, For, onSettled, Show, type Accessor } from "solid-js";
import type { FileText, HistoryEntry } from "../../protocol.ts";
import { middleTruncated } from "../dom.ts";
import { historyDiff, type DiffRow } from "../model/history.ts";
import { S } from "../strings.ts";

/** 一度に描画する差分行数の上限（大規模変更でも描画負荷を抑えるため）。 */
const MAX_ROWS = 1500;

export interface HistorySource {
  file: string;
  /** ダイアログ見出しに表示するファイル名（省略時は `${file}.lim`）。 */
  title?: string;
  list(): Promise<HistoryEntry[]>;
  item(id: string): Promise<FileText>;
  /** 現在のエディタ内容（未保存の編集を含む）を返す。 */
  current(): string;
  /** 復元不可である場合の理由テキストを返す（復元可能なら null）。 */
  locked(): string | null;
  /** 現在の内容をこの履歴スナップショットの内容で置き換えて保存する。 */
  restore(text: string): Promise<void>;
}

/** ISO 日時を「今日 15:04:05」や「10月21日 9:30:12」の形式にフォーマットする。 */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${d.getHours()}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const sameDay = (x: Date) => x.getFullYear() === d.getFullYear() && x.getMonth() === d.getMonth() && x.getDate() === d.getDate();
  if (sameDay(now)) return `${S.history.today} ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(yesterday)) return `${S.history.yesterday} ${time}`;
  return `${S.history.date(d.getFullYear() === now.getFullYear() ? null : d.getFullYear(), d.getMonth() + 1, d.getDate())} ${time}`;
}

/** バイト数を「12.3 KB」などの人間が読みやすいサイズ表記にフォーマットする。 */
export function size(bytes: number): string {
  if (bytes < 1024) return S.history.bytes(bytes);
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

/** 履歴一覧の読み込み状態（未表示 / 読み込み中 / 失敗 / 履歴なし / 取得済みエントリ一覧）。 */
export type HistoryListState = { kind: "none" | "loading" | "failed" | "empty" } | { kind: "entries"; entries: HistoryEntry[] };

/** 選択した履歴エントリの詳細表示状態（未選択 / 読み込み中 / 失敗 / 選択時点の現在内容との行差分）。 */
export type HistoryDetailState =
  | { kind: "none" | "loading" | "failed" }
  | { kind: "diff"; entry: HistoryEntry; diff: ReturnType<typeof historyDiff>; locked: string | null };

/*
 * HistoryOverlay コンポーネント（保存履歴ダイアログ: 外枠の div.overlay まで）
 *   props:
 *     - source（Accessor<HistorySource | null>）: 表示対象の履歴データソース（null の間は非表示）
 *     - close(): 閉じるボタン、Escape キー、または背景クリック時のコールバック
 *     - loaded（任意）: 一覧と先頭スナップショットを読み込み、先頭項目へフォーカスした直後に呼ばれるコールバック
 *   保存のたびに記録されるスナップショット（GET /history）を新しい順に並べ、選択した版と現在の内容の行差分を表示する。
 *   「この内容に戻す」で選択した版の内容を上書き保存する（復元前の内容も履歴に残るため取り消し可能）。
 *   Studio では app/shell.tsx が配置し、store.overlays.history から source を渡す。
 */

/** 保存履歴オーバーレイ（外枠の div.overlay まで）。履歴の取得、選択、差分表示、復元を管理する。 */
export function HistoryOverlay(props: { source: Accessor<HistorySource | null>; close(): void; loaded?(): void }) {
  const [notice, setNotice] = createSignal<{ text: string; bad: boolean } | null>(null);
  const [list, setList] = createSignal<HistoryListState>({ kind: "none" });
  /** 一覧で現在選択されている履歴エントリ ID（本文の読み込み完了後に更新し、読み込み中は直前の選択を維持する）。 */
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<HistoryDetailState>({ kind: "none" });
  /** 初回読み込み完了カウンタ（インクリメント時に先頭エントリへフォーカスして loaded を通知する）。 */
  const [ready, setReady] = createSignal(0);
  /** 履歴一覧コンテナ要素（上下キー移動時に対象ボタンへフォーカスを当てるために保持）。 */
  let listEl: HTMLElement | null = null;
  let current: HistorySource | null = null;
  let entries: HistoryEntry[] = [];
  let selected: { entry: HistoryEntry; text: string } | null = null;
  let seq = 0;
  const title = () => {
    const s = props.source();
    return s ? (s.title ?? `${s.file}.lim`) : "";
  };

  const select = async (entry: HistoryEntry): Promise<void> => {
    const source = current;
    if (!source) return;
    const at = ++seq;
    setDetail({ kind: "loading" });
    let text: string;
    try {
      text = (await source.item(entry.id)).text;
    } catch {
      // 取得失敗時は詳細ペインに失敗状態のみを表示する（詳細ログは開発サーバー側に出力される）
      if (at === seq) setDetail({ kind: "failed" });
      return;
    }
    if (at !== seq || current !== source) return;
    selected = { entry, text };
    setSelectedId(entry.id);
    setDetail({ kind: "diff", entry, diff: historyDiff(text, source.current()), locked: source.locked() });
  };

  const reload = async (pick?: string): Promise<void> => {
    const source = current;
    if (!source) return;
    setList({ kind: "loading" });
    setDetail({ kind: "none" });
    try {
      entries = await source.list();
    } catch {
      // 取得失敗時は一覧ペインに失敗状態のみを表示する（詳細ログは開発サーバー側に出力される）
      if (current === source) setList({ kind: "failed" });
      return;
    }
    if (current !== source) return;
    if (entries.length === 0) {
      setList({ kind: "empty" });
      setDetail({ kind: "none" });
      return;
    }
    setList({ kind: "entries", entries });
    await select(entries.find((e) => e.id === pick) ?? entries[0]!);
  };

  /** 上下矢印キーで前後の履歴エントリへ移動し、該当ボタンにフォーカスを移す。 */
  const move = (entry: HistoryEntry, step: number) => {
    const next = entries[entries.indexOf(entry) + step];
    if (next) void select(next).then(() => (listEl?.querySelector(`[data-id="${next.id}"]`) as HTMLButtonElement | null)?.focus());
  };

  const restore = async (): Promise<void> => {
    const source = current;
    const sel = selected;
    if (!source || !sel) return;
    try {
      await source.restore(sel.text);
    } catch (e) {
      setNotice({ text: typeof e === "string" ? e : S.history.restoreFailed, bad: true });
      return;
    }
    setNotice({ text: S.history.restored(when(sel.entry.time)), bad: false });
    await reload(sel.entry.id);
  };

  // データソースが切り替わったら状態を初期化して再取得し、閉じた場合は進行中のリクエスト結果を破棄する
  createEffect(
    () => props.source(),
    (source) => {
      current = source;
      seq++;
      if (!source) return;
      entries = [];
      selected = null;
      setSelectedId(null);
      setNotice(null);
      void reload().then(() => current === source && setReady((n) => n + 1));
    },
  );
  // 初回データの描画完了後に先頭の履歴項目へフォーカスを当てる
  createEffect(
    () => ready(),
    (n) => {
      if (n === 0 || !current) return;
      (listEl?.querySelector("button") as HTMLButtonElement | null)?.focus();
      props.loaded?.();
    },
  );
  // 復元直後などダイアログ外にフォーカスが外れていても Escape キーで閉じられるよう window で購読する
  onSettled(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && current) {
        e.preventDefault();
        props.close();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <div class="overlay" hidden={!props.source()} onMouseDown={(e) => e.target === e.currentTarget && props.close()}>
      <HistoryView
        title={title()}
        notice={notice()}
        list={list()}
        selectedId={selectedId()}
        detail={detail()}
        listRef={(el) => (listEl = el)}
        close={() => props.close()}
        select={(entry) => void select(entry)}
        move={move}
        restore={() => void restore()}
      />
    </div>
  );
}

interface HistoryViewProps {
  title: string;
  notice: { text: string; bad: boolean } | null;
  list: HistoryListState;
  selectedId: string | null;
  detail: HistoryDetailState;
  listRef(el: HTMLElement): void;
  close(): void;
  select(entry: HistoryEntry): void;
  /** 上下矢印キーで 1 つ前（-1）または次（1）の履歴エントリへ移動する。 */
  move(entry: HistoryEntry, step: number): void;
  restore(): void;
}

export function HistoryView(props: HistoryViewProps) {
  const entries = () => (props.list.kind === "entries" ? props.list.entries : null);
  const message = () => ({ none: null, loading: S.history.loading, failed: S.history.loadFailed, empty: S.history.empty, entries: null })[props.list.kind];
  return (
    <div class="dialog history" role="dialog" aria-modal="true" aria-label={S.history.title}>
      <header class="history-head">
        <h3>{S.history.title}</h3>
        <span class="history-title mono muted" title={props.title}>
          {middleTruncated(props.title)}
        </span>
        <span class="spacer" />
        <button type="button" class="ghost" onClick={() => props.close()}>
          {S.history.close}
        </button>
      </header>
      <p class={["history-notice", { bad: props.notice?.bad === true }]} hidden={props.notice === null}>
        {props.notice?.text}
      </p>
      <div class="history-body">
        <ul class="history-list" role="listbox" aria-label={S.history.listLabel} ref={(el) => props.listRef(el)}>
          <Show
            when={entries()}
            fallback={
              <Show when={message()}>
                <li class="muted">{message()}</li>
              </Show>
            }
          >
            {(list) => (
              <For each={list()}>
                {(e) => (
                  <li>
                    <button
                      type="button"
                      class={["history-item", { on: props.selectedId === e.id }]}
                      role="option"
                      aria-selected={props.selectedId === e.id ? "true" : "false"}
                      data-id={e.id}
                      onClick={() => props.select(e)}
                      onKeyDown={(ev) => {
                        if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
                        ev.preventDefault();
                        props.move(e, ev.key === "ArrowDown" ? 1 : -1);
                      }}
                    >
                      <span class="history-when">{when(e.time)}</span>
                      <small>{size(e.bytes)}</small>
                    </button>
                  </li>
                )}
              </For>
            )}
          </Show>
        </ul>
        <div class="history-detail">
          <Show when={props.detail.kind === "loading" || props.detail.kind === "failed"}>
            <p class="muted">{props.detail.kind === "failed" ? S.history.loadFailed : S.history.loading}</p>
          </Show>
          <Show when={props.detail.kind === "diff" ? props.detail : null} keyed>
            {(d) => historyDetail(d, () => props.restore())}
          </Show>
        </div>
      </div>
    </div>
  );
}

/** 選択した履歴スナップショットと現在の内容の差分ビューを構築する（生成後は不変のため値から一度だけ構築する）。 */
function historyDetail(d: Extract<HistoryDetailState, { kind: "diff" }>, restore: () => void) {
  const same = d.diff.rows.length === 0;
  const shown = d.diff.rows.slice(0, MAX_ROWS);
  return (
    <>
      <div class="history-summary">
        <b>{when(d.entry.time)}</b>
        {" "}
        {same ? S.history.same : S.history.changes(d.diff.removed, d.diff.added)}
      </div>
      {same ? null : (
        <div class="history-legend muted">
          <span class="removed">{S.history.legendRemoved}</span>
          <span class="added">{S.history.legendAdded}</span>
        </div>
      )}
      {same ? null : (
        <div class="history-diff" role="table">
          {shown.map((r) => diffRow(r))}
        </div>
      )}
      {d.diff.rows.length > shown.length ? <p class="muted">{S.history.tooMany(d.diff.rows.length - shown.length)}</p> : null}
      <footer class="history-foot">
        {d.locked ? <p class="muted">{d.locked}</p> : null}
        <button type="button" class="primary" disabled={same || d.locked !== null} onClick={() => restore()}>
          {S.history.restore}
        </button>
      </footer>
    </>
  );
}

function diffRow(r: DiffRow) {
  if (r.kind === "skip")
    return (
      <div class="diff-row skip">
        <span class="diff-text">{S.history.skipped(r.count)}</span>
      </div>
    );
  const num = (n: number | undefined) => <span class="diff-num">{n === undefined ? "" : String(n)}</span>;
  const mark = r.kind === "removed" ? "−" : r.kind === "added" ? "+" : "";
  return (
    <div class={["diff-row", r.kind]}>
      {num(r.kind === "added" ? undefined : r.before)}
      {num(r.kind === "removed" ? undefined : r.after)}
      <span class="diff-mark">{mark}</span>
      <span class="diff-text">{r.text === "" ? " " : r.text}</span>
    </div>
  );
}
