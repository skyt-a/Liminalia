import { createEffect, createMemo, createSignal, For, refresh, Show, type Accessor } from "solid-js";
import type { SearchOptions, SearchResult } from "../../protocol.ts";
import { replaceSpans, replacementText } from "../../search.ts";
import { middleTruncated } from "../dom.ts";
import { errorText } from "../errors.ts";
import { lineKey, replaceFiles, runReplace, selectedPlans, type ReplaceFile, type ReplaceHost, type ReplaceLine, type ReplaceOutcome } from "../model/replace-all.ts";
import { createPlainState } from "../ui/plain-state.ts";
import { S } from "../strings.ts";

/** プレビュー一覧に展開表示する一致行の上限（上限を超えた行も一括置換の対象になり、ファイル単位での除外も可能）。 */
const SHOW_LIMIT = 500;
/** 置換プレビューで一致箇所の前後に切り出して表示する文字数。 */
const BEFORE = 12;
const AFTER = 30;

export interface ReplaceActions extends ReplaceHost {
  /** プロジェクト全体の横断検索を実行する（開発サーバー上で検索し、編集中ファイルは未保存バッファを対象にする）。 */
  search(opts: SearchOptions): Promise<SearchResult>;
  open(file: string, line: number): void;
  /** 一括置換完了時の後処理（書き換えたファイル群の再読み込み）を行い、一括 Undo が可能であればその復元関数を返す。 */
  done(outcome: ReplaceOutcome): Promise<(() => Promise<boolean>) | null>;
  /** 一括置換が Undo された際の通知リスナーを登録する（トースト通知側の「元に戻す」操作とも連動）。 */
  onUndone?(listener: () => void): void;
}

/** 結果バナーに表示する実行結果および検索レスポンスの内部型。 */
/** 横断検索の成功結果またはエラーメッセージ。 */
type Found = { kind: "found"; result: SearchResult } | { kind: "failed"; error: string };

export type ReplaceReport = { kind: "done"; outcome: ReplaceOutcome; undo: (() => Promise<boolean>) | null } | { kind: "undone"; outcome: ReplaceOutcome };

/** 表示用の一括置換候補データ（検索結果から構築したファイル別リストと、プレビュー生成時点の置換文字列）。 */
export interface ReplaceResult {
  files: ReplaceFile[];
  replacement: string;
  regex: boolean;
}

/** 一括置換パネルの内部状態。 */
export interface ReplaceState {
  result: ReplaceResult;
  /** 一致件数が上限に達して検索結果が打ち切られたか。 */
  truncated: boolean;
  /** 検索エラーメッセージ（不正な正規表現など。正常時は null）。 */
  error: string | null;
  /** 検索条件変更後、最新の検索結果がまだ返却されていないか（確定するまで旧リストでの置換実行を無効化する）。 */
  pending: boolean;
  running: boolean;
  /** 置換対象から除外されたファイル集合と行キー（lineKey）集合。 */
  offFiles: ReadonlySet<string>;
  offLines: ReadonlySet<string>;
  report: ReplaceReport | null;
  /** 実行結果バナーを一時非表示にしているか（検索条件変更時に隠し、次回置換完了まで内容は保持する）。 */
  reportHidden: boolean;
}

/** 親のシーン一覧（検索バー）から一括置換パネルを制御するハンドル。 */
export interface ReplaceHandle {
  /** 検索を再実行する（検索条件が変わった場合は除外チェック状態と前回結果をリセットする）。 */
  search(opts: SearchOptions, replacement: string): Promise<void>;
  /** 検索条件が変更されたことを通知する（進行中の検索結果を無効化し、再検索が完了するまで置換ボタンを無効化する）。 */
  invalidate(): void;
  /** 置換後テキストのみを更新する（再検索は行わずプレビュー表示のみ更新する）。 */
  setReplacement(replacement: string): void;
}

/*
 * ReplacePanelView コンポーネント（全ファイル一括置換パネル: 外枠の div.replace-panel まで）
 *   props:
 *     - actions（ReplaceActions）: 横断検索、ファイルジャンプ、置換完了通知、Undo 連動コールバック
 *     - handle(h): 初期化時に公開する操作ハンドル（search / invalidate / setReplacement）
 *   検索は検索条件 Signal を購読する非同期 createMemo で実行し、古いリクエストの結果は Solid 側で破棄する（シーケンス番号不要）。
 *   再描画時も一覧のスクロール位置を保持・復元する。
 *   目次ペイン（panes/toc.tsx）の検索バー下部に配置され、一致行を置換後プレビュー付きで並べてファイル単位・行単位で除外できる。
 *   トースト通知が消えた後も確認できるよう、置換失敗ファイルや Undo ボタンをパネル内に残す。
 */

/** 全ファイル一括置換パネル（外枠の div.replace-panel まで）。検索結果プレビュー、部分除外、一括置換実行、Undo を管理する。 */
export function ReplacePanelView(props: { actions: ReplaceActions; handle(h: ReplaceHandle): void }) {
  /** 直近の検索条件をシリアライズしたキー（条件変更時に除外状態と前回結果をリセットするために比較する）。 */
  let key = "";
  let regex = false;
  let replacement = "";
  const [state, setState] = createPlainState<ReplaceState>({
    result: { files: [], replacement: "", regex: false },
    truncated: false,
    error: null,
    pending: false,
    running: false,
    offFiles: new Set(),
    offLines: new Set(),
    report: null,
    reportHidden: true,
  });
  /** 結果リスト要素と更新直前のスクロール位置（行リスト再構築後にスクロール位置を復元して先頭へ戻らないようにする）。 */
  let list: HTMLElement | null = null;
  let top: number | null = null;
  const update = (fn: (s: ReplaceState) => void) => {
    top ??= list?.scrollTop ?? 0;
    setState(fn);
  };
  createEffect(
    () => state(),
    () => {
      if (list && top !== null) list.scrollTop = top;
      top = null;
    },
  );
  // 検索条件 Signal（null は未検索または条件変更後の待機中）と非同期検索 memo。古い条件の結果は Solid が自動破棄する
  const [ask, setAsk] = createSignal<SearchOptions | null>(null, { ownedWrite: true });
  const found = createMemo((): Found | null | Promise<Found> => {
    const opts = ask();
    if (!opts) return null;
    return props.actions.search(opts).then(
      (result): Found => ({ kind: "found", result }),
      (e: unknown): Found => ({ kind: "failed", error: errorText(e) }),
    );
  });
  // 検索結果が確定したら現在の置換文字列でプレビューモデルを構築して状態に反映する
  createEffect(() => found(), {
    effect: (f) => {
      if (!f) return;
      if (f.kind === "failed") {
        update((s) => {
          s.pending = false;
          s.result = { files: [], replacement, regex };
          s.truncated = false;
          s.error = f.error;
        });
        return;
      }
      update((s) => {
        s.pending = false;
        s.error = null;
        s.truncated = f.result.truncated;
        s.result = { files: replaceFiles(f.result.files, replacement, regex, (file) => props.actions.readOnly(file)), replacement, regex };
      });
    },
    error: () => undefined,
  });
  const invalidate = () => {
    setAsk(null);
    update((s) => {
      s.pending = true;
    });
  };
  const search = async (opts: SearchOptions, next: string): Promise<void> => {
    const k = JSON.stringify(opts);
    if (k !== key) {
      update((s) => {
        s.offFiles = new Set();
        s.offLines = new Set();
        s.reportHidden = true;
      });
    }
    key = k;
    regex = opts.regex === true;
    replacement = next;
    update((s) => {
      s.pending = true;
    });
    setAsk(() => opts);
    // 同一 tick で解決すると更新前の値を参照するため refresh で待機する（Signal 設定直後の refresh でもリクエストは 1 回のみ実行される）
    try {
      await refresh(found);
    } catch {
      // エラー内容を含む検索結果の反映は createEffect 側で行う
    }
  };
  const setReplacement = (next: string) => {
    replacement = next;
    const r = regex;
    update((s) => {
      s.result = { files: s.result.files.map((f) => ({ ...f, lines: f.lines.map((l) => ({ ...l, after: replaceSpans(l.before, l.spans, next, r) })) })), replacement: next, regex: r };
    });
  };
  const run = async (): Promise<void> => {
    const s = state();
    const plans = selectedPlans(s.result.files, s.offFiles, s.offLines);
    if (s.running || s.pending || plans.length === 0) return;
    update((s) => {
      s.running = true;
    });
    let outcome: ReplaceOutcome;
    let undo: (() => Promise<boolean>) | null;
    try {
      outcome = await runReplace(props.actions, plans);
      undo = await props.actions.done(outcome);
    } finally {
      update((s) => {
        s.running = false;
      });
    }
    update((s) => {
      s.report = { kind: "done", outcome, undo };
      s.reportHidden = false;
    });
    await search(JSON.parse(key) as SearchOptions, replacement);
  };
  /** 直前の一括置換が Undo された際に結果バナーを更新して再検索する。 */
  const undone = async (): Promise<void> => {
    const report = state().report;
    if (report) {
      update((s) => {
        s.report = { kind: "undone", outcome: report.outcome };
        s.reportHidden = false;
      });
    }
    if (key) await search(JSON.parse(key) as SearchOptions, replacement);
  };
  // トースト通知など外部から一括置換が Undo された場合も結果バナーを更新して再検索する
  props.actions.onUndone?.(() => void undone());
  props.handle({ search, invalidate, setReplacement });
  return (
    <div class="replace-panel">
      <ReplaceView
        state={state()}
        listRef={(el) => (list = el)}
        run={() => void run()}
        open={(file, line) => props.actions.open(file, line)}
        toggleFile={(file) =>
          update((s) => {
            s.offFiles = toggled(s.offFiles, file);
          })
        }
        toggleLine={(k) =>
          update((s) => {
            s.offLines = toggled(s.offLines, k);
          })
        }
      />
    </div>
  );
}

function toggled(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** 置換候補リストの 1 行（ファイル見出し行または一致行）。 */
type ReplaceRow = { kind: "file"; f: ReplaceFile } | { kind: "line"; f: ReplaceFile; l: ReplaceLine; replacement: string; regex: boolean };

interface ReplaceViewProps {
  state: ReplaceState;
  listRef(el: HTMLElement): void;
  run(): void;
  open(file: string, line: number): void;
  toggleFile(file: string): void;
  toggleLine(key: string): void;
}

export function ReplaceView(props: ReplaceViewProps) {
  // ファイル見出しと表示上限までの一致行リスト（上限超過分は件数のみ集計）
  // 検索・置換プレビュー結果が変化したときのみ行配列を再構築する（除外チェックの切り替えだけでは再構築しない）
  const result = createMemo(() => props.state.result);
  const rows = createMemo(() => {
    const { files, replacement, regex } = result();
    const out: ReplaceRow[] = [];
    let hidden = 0;
    let shown = 0;
    for (const f of files) {
      out.push({ kind: "file", f });
      for (const l of f.lines) {
        if (shown >= SHOW_LIMIT) {
          hidden++;
          continue;
        }
        shown++;
        out.push({ kind: "line", f, l, replacement, regex });
      }
    }
    return { rows: out, hidden };
  });
  // 各行が参照する除外状態と実行中フラグを個別の createMemo に分離する（検索入力中の他状態更新で行が再評価されないようにする）
  const marks: RowMarks = {
    offFiles: createMemo(() => props.state.offFiles),
    offLines: createMemo(() => props.state.offLines),
    running: createMemo(() => props.state.running),
  };
  const plans = createMemo(() => selectedPlans(result().files, marks.offFiles(), marks.offLines()));
  const count = () => plans().reduce((n, p) => n + p.lines.reduce((m, l) => m + l.count, 0), 0);
  const summary = () => props.state.error ?? (result().files.length === 0 ? S.projectSearchNone : S.replaceAll.summary(count(), plans().length));
  const fileOff = (f: ReplaceFile) => marks.offFiles().has(f.file);
  const fileSiblings = createMemo(() => rows().rows.flatMap((r) => (r.kind === "file" ? [`${r.f.file}.lim`] : [])));
  return (
    <>
      <div class="replace-head">
        <p class="muted replace-summary">{summary()}</p>
        <button type="button" class="primary replace-run" disabled={props.state.running || props.state.pending || count() === 0} onClick={() => props.run()}>
          {S.replaceAll.run}
        </button>
      </div>
      <div class="replace-report" hidden={props.state.reportHidden}>
        <Show when={props.state.report} keyed>
          {(r) => <ReportBody report={r} />}
        </Show>
      </div>
      <div class="replace-list" ref={(el) => props.listRef(el)}>
        <For each={rows().rows}>
          {(row) =>
            row.kind === "file" ? (
              <label class={["toc-file", "static", "replace-file", { "is-off": fileOff(row.f) || row.f.readOnly }]} data-file={row.f.file}>
                <input
                  type="checkbox"
                  checked={!row.f.readOnly && !fileOff(row.f)}
                  disabled={row.f.readOnly || marks.running()}
                  aria-label={S.replaceAll.fileToggle(row.f.file)}
                  onChange={() => props.toggleFile(row.f.file)}
                />
                <span class="toc-file-name mono" title={`${row.f.file}.lim`}>
                  {middleTruncated(`${row.f.file}.lim`, fileSiblings())}
                </span>
                {row.f.readOnly ? <span class="replace-tag">{S.replaceAll.readOnly}</span> : null}
                <span class="toc-file-count mono">{String(row.f.lines.reduce((n, l) => n + l.count, 0))}</span>
              </label>
            ) : (
              lineRow(row, marks, props)
            )
          }
        </For>
        <Show when={rows().hidden > 0}>
          <p class="muted">{S.replaceAll.more(rows().hidden)}</p>
        </Show>
        <Show when={props.state.truncated}>
          <p class="muted">{S.search.truncated}</p>
        </Show>
      </div>
    </>
  );
}

/** 各行が購読するリアクティブ状態（除外ファイル、除外行、置換実行中フラグ）。 */
/** ReplaceView 内でメモ化された行単位の参照状態。 */
interface RowMarks {
  offFiles: Accessor<ReadonlySet<string>>;
  offLines: Accessor<ReadonlySet<string>>;
  running: Accessor<boolean>;
}

function lineRow(row: Extract<ReplaceRow, { kind: "line" }>, marks: RowMarks, props: ReplaceViewProps) {
  const { f, l } = row;
  const key = lineKey(f.file, l.line);
  const fileOff = () => marks.offFiles().has(f.file);
  const off = () => fileOff() || f.readOnly || marks.offLines().has(key);
  return (
    <div class={["replace-line", { "is-off": off() }]} data-file={f.file} data-line={l.line}>
      <input type="checkbox" checked={!off()} disabled={f.readOnly || fileOff() || marks.running()} aria-label={S.replaceAll.lineToggle(l.line)} onChange={() => props.toggleLine(key)} />
      <button type="button" class="toc-hit replace-hit" title={l.before} disabled={f.pack !== undefined} onClick={() => f.pack === undefined && props.open(f.file, l.line)}>
        <em>{String(l.line)}</em>
        <span>{preview(l, row.replacement, row.regex)}</span>
      </button>
    </div>
  );
}

/** 一致箇所の前後テキストを切り出した削除・挿入差分プレビューを生成する。 */
function preview(l: ReplaceLine, replacement: string, regex: boolean) {
  const first = l.spans[0]!;
  const last = l.spans.at(-1)!;
  const end = last.at + last.length;
  const out: (string | Node)[] = [];
  if (first.at > BEFORE) out.push("…");
  let from = Math.max(0, first.at - BEFORE);
  for (const s of l.spans) {
    const matched = l.before.slice(s.at, s.at + s.length);
    const insert = replacementText(replacement, matched, s, regex);
    out.push(l.before.slice(from, s.at), (<del>{matched}</del>) as Node);
    if (insert !== "") out.push((<ins>{insert}</ins>) as Node);
    from = s.at + s.length;
  }
  out.push(l.before.slice(from, end + AFTER));
  return out;
}

/** 置換結果バナーの本体。undo 関数がある場合は全置換ファイルを一括復元する「元に戻す」ボタンを添える。 */
function ReportBody(props: { report: ReplaceReport }) {
  const R = S.replaceAll;
  const problem = (text: string, files: string[]) =>
    files.length > 0 ? (
      <p class="replace-problem">
        {text}
        {" "}
        <span class="mono">{files.map((f) => `${f}.lim`).join(S.listSep)}</span>
      </p>
    ) : null;
  return (
    <Show when={props.report.kind === "done" ? props.report : null} fallback={<p>{R.undone(props.report.outcome.replaced, props.report.outcome.files.length)}</p>}>
      {(r) => (
        <>
          <p>
            {R.done(r().outcome.replaced, r().outcome.files.length)}
            <Show when={r().undo}>
              {(undo) => (
                <>
                  {" "}
                  <UndoButton undo={undo()} />
                </>
              )}
            </Show>
          </p>
          {problem(R.conflicted, r().outcome.conflicted)}
          {problem(R.failed, r().outcome.failed)}
          {problem(R.stale, r().outcome.stale)}
          {problem(R.skippedReadOnly, r().outcome.readOnly)}
        </>
      )}
    </Show>
  );
}

function UndoButton(props: { undo: () => Promise<boolean> }) {
  const [busy, setBusy] = createSignal(false);
  return (
    <button
      type="button"
      class="ghost replace-undo"
      disabled={busy()}
      onClick={async () => {
        setBusy(true);
        // Undo 成功時は onUndone リスナー経由でパネル状態が更新され再検索される
        if (!(await props.undo())) setBusy(false);
      }}
    >
      {S.assets.undo}
    </button>
  );
}
