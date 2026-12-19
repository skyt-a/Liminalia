import { createContext, createEffect, createMemo, createSignal, Errored, For, Loading, Show, useContext, type Accessor } from "solid-js";
import { AppContext } from "../app/context.ts";
import { createPlainState } from "../ui/plain-state.ts";
import type { JSX } from "@solidjs/web";
import { isSuggestion, type Diagnostic } from "@liminalia/lang";
import { CHECK_CATEGORIES, type CheckCategory, type CheckedDiagnostic, type CheckResult, type CoverageProgress, type CoverageResult } from "../../protocol.ts";
import { diagnosticText } from "../diagnostic-text.ts";
import { countedProblems, problemCounts, runtimeProblems } from "../model/problems.ts";
import type { LineFix, LineRemoval } from "../model/replace-all.ts";
import { fixLabel, suppressible } from "../editor/lint.tsx";
import { moreButton, openMenu } from "../menu.tsx";
import { projectFixOf, type ProjectFix } from "../fix-actions.ts";
import { clock } from "../dom.ts";
import { Icon } from "../ui/icon.tsx";
import { lazyRows } from "../ui/lazy-rows.ts";
import { S } from "../strings.ts";
import type { LazyList } from "../lazy-list.ts";
import { askConfirm } from "../confirm-dialog.tsx";
import type { MenuItem } from "../menu.tsx";
import type { OverflowDiagnostic } from "../model/overflow.ts";
import { isScenarioFile, problemFile, type ProblemAskItem } from "../model/problem-ask.ts";

/*
 * CheckView コンポーネント（チェック画面の本体 div.check-inner）
 *   props（CheckViewProps）:
 *     状態値（CheckValues、すべて Accessor）:
 *       - check / checking: 構文チェック結果と実行中フラグ
 *       - coverage / covering / progress / failure: 全ルートテスト結果、実行中フラグ、進捗、失敗メッセージ
 *       - testPlay: テストプレイ中に発生した実行時診断（フラグ付与はコンポーネント内で行う）
 *       - overflowFound / overflowRunning / overflowLanguages: テキストあふれ検出結果、実行進捗、対象言語一覧
 *       各 Accessor は呼び出さずにそのまま渡し、コンポーネント内の JSX / createMemo / createEffect 内で評価する。
 *     actions（CheckActions、不変の操作コールバック群）:
 *       - 再実行用: check() / coverage() / stopCoverage() / overflow()
 *       - 遷移用: goto / openCast / openEndings / openOverflow / openConfigDiagnostic
 *       - 修正・抑制用: removeLines / applyFixes / projectFix / ignoreLine / ignoreCode
 *       - fileHash(file): 実行後のファイル変更判定用 createMemo 内で呼ばれ、内部で Accessor を読めばリアクティブに追従する。
 *     ai（CheckAi | null）: AI 機能有効時に問題選択チェックボックス、一括操作バー、各行の「AI で修正」、未到達行や表記ゆれの「AI に相談」を表示する。
 *     variants: 表記ゆれのグループ数（未集計時は null）。
 *     extra: 追加チェック欄末尾に配置する要素群（重いアセット、TODO、パフォーマンス計測、ビジュアルリグレッション、文字数）。
 *     handle(h): 初期化時にスクロール位置復元用のハンドル（restoreScroll）を公開する。
 *   フィルタ状態（カテゴリ、種別、一括修正コード）と問題一覧のスクロール位置は内部で保持し、テストプレイ由来の問題が 0 件になったら該当フィルタを自動解除する。
 *   エンディング数は AppContext の map スライスから参照し、外枠の <div class="check-surface"> は呼び出し元（app/check.tsx の CheckScreen）が配置する。
 */

/** テキストあふれチェックの対象言語を保存する localStorage キー。 */
const OVERFLOW_SCOPE_KEY = "liminalia.studio.overflowLanguage";

/** 絞り込みカテゴリ。静的構文チェックの各カテゴリに加え、外部ウィンドウでのテストプレイ実行時エラー（testplay）を含む。 */
export type CheckFilter = CheckCategory | "testplay";
type ProblemKind = "error" | "warning" | "suggestion" | "info";
function problemKind(d: Diagnostic): ProblemKind {
  return d.severity === "error" ? "error" : isSuggestion(d) ? "suggestion" : d.severity === "warning" ? "warning" : "info";
}

/** テストプレイ中に発生した問題であることを示すマーカー付き診断型（diagRow で他の実行時診断と区別して表示する）。 */
export type TestPlayProblem = Diagnostic & { testPlay: true };

/** 選択中カテゴリの診断のみを抽出する（未選択時は全件返す）。 */
export function filterByCategory(list: readonly CheckedDiagnostic[], selected: ReadonlySet<CheckFilter>): CheckedDiagnostic[] {
  return selected.size === 0 ? [...list] : list.filter((d) => selected.has(d.category));
}

/** 行番号の配列を連続する行範囲のタプル配列にまとめる（例: [18, 19, 20, 23] → [[18, 20], [23, 23]]）。 */
export function lineRanges(lines: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const l of [...lines].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && l <= last[1] + 1) last[1] = Math.max(last[1], l);
    else out.push([l, l]);
  }
  return out;
}

/** 診断リストを error / warning / info 別の件数に集計する（カテゴリボタンで深刻度別に色分け表示し、info をエラー・警告数に混ぜないため）。 */
export function severityCounts(list: readonly Pick<Diagnostic, "severity">[]): { error: number; warning: number; info: number } {
  const out = { error: 0, warning: 0, info: 0 };
  for (const d of list) out[d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "info"]++;
  return out;
}

/** 深刻度別件数の内訳テキストを生成する（ツールチップおよびスクリーンリーダー読み上げ用）。 */
function countBreakdown(n: { error: number; warning: number; info: number }): string {
  const c = S.check;
  return [n.error > 0 ? c.errors(n.error) : "", n.warning > 0 ? c.warnings(n.warning) : "", n.info > 0 ? c.infos(n.info) : ""].filter(Boolean).join(S.listSep);
}

/** ISO 日時文字列から現在時刻との経過分数をフォーマットする。 */
function ago(iso: string): string {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  return S.check.ago(Math.max(0, minutes));
}

/** チェック画面の操作コールバック群（初期化後は不変で、イベントハンドラおよび行生成時に参照する）。 */
export interface CheckActions {
  check(): void;
  coverage(): void;
  /** 実行中の全ルートテストを中止する。 */
  stopCoverage(): void;
  /** メッセージウィンドウからテキストがあふれるページを検出する。 */
  overflow(): void;
  openOverflow(result: OverflowDiagnostic): void;
  /**
   * 指定ファイルの現在のコンテンツハッシュを返す（存在しない場合は undefined）。全ルートテスト実行後にシナリオが変更されたか判定する createMemo 内で呼ばれ、
   * 内部で構文チェック結果の Accessor を読むことでリアクティブに再評価される。
   */
  fileHash(file: string): string | undefined;
  goto(file: string, line: number): void;
  openCast(who: string, appearance?: string): void;
  openEndings(): void;
  removeLines(lines: LineRemoval[]): void;
  applyFixes(fixes: LineFix[]): void;
  openConfigDiagnostic?(diagnostic: Diagnostic): void;
  /** Studio 側で実行するプロジェクト修正アクション（キャラクター追加、シーン追加。../fix-actions.ts）。 */
  projectFix?(fix: ProjectFix, d: Diagnostic): void;
  /** 対象行の直前に `// lim-ignore <code>` を挿入し、その行での診断を抑制する。 */
  ignoreLine?(d: Diagnostic): void;
  /** 指定した診断コードをプロジェクト全体で無効化する（liminalia.json の check.severity に off を設定）。 */
  ignoreCode?(code: string): void;
}

/** チェック画面から AI パネルへ連携するインターフェース（AI 無効時は渡されず、AI 関連ボタンも一切表示しない）。 */
export interface CheckAi {
  /** 選択した問題群をコンテキストとして AI 入力欄へセットする（task は修正依頼、consult は相談。送信自体はユーザーが行う）。 */
  ask(items: readonly ProblemAskItem[], kind: "task" | "consult"): void;
  /** 先頭の未到達行範囲を対象として AI に相談する。 */
  askUnreached(first: { file: string; from: number; to: number }): void;
  /** 表記ゆれについて AI に相談する。 */
  askVariants(): void;
}

/** テキストあふれチェックの実行進捗（language は翻訳言語を検査中の場合にその言語コードが入る）。 */
export interface OverflowRunning {
  done: number;
  total: number;
  language?: string;
}

/**
 * チェック画面が購読するリアクティブ値群（app/check.tsx から store スライスの Accessor がそのまま渡される）。
 * コンポーネント本体のトップレベルや各行の DOM 生成関数内では呼ばず、JSX・createMemo・createEffect 内で評価する。
 */
export interface CheckValues {
  /** 構文チェック結果（未実行時は null）と実行中フラグ。 */
  check: Accessor<CheckResult | null>;
  checking: Accessor<boolean>;
  /** 全ルートテスト結果（未実行時は null）、実行中フラグ、進捗、および直近実行時の失敗メッセージ（無ければ null）。 */
  coverage: Accessor<CoverageResult | null>;
  covering: Accessor<boolean>;
  progress: Accessor<CoverageProgress | null>;
  failure: Accessor<string | null>;
  /** テストプレイ中に発生した実行時診断一覧（新規テストプレイ起動時にクリアされ、「テストプレイ」カテゴリに表示される）。 */
  testPlay: Accessor<readonly Diagnostic[]>;
  /** テキストあふれ検出結果（未実行時は null）と実行進捗。 */
  overflowFound: Accessor<readonly OverflowDiagnostic[] | null>;
  overflowRunning: Accessor<OverflowRunning | null>;
  /** プレイ可能な言語一覧（先頭が原文言語。翻訳言語が無い場合は言語セレクタを表示しない）。 */
  overflowLanguages: Accessor<readonly string[]>;
}

/** 親コンポーネントから呼び出す操作ハンドル（チェック画面を表示した直後に app.ts が restoreScroll を呼ぶ）。 */
export interface CheckViewHandle {
  /** 問題一覧のスクロール位置を復元する。非表示中は反映されないため、hidden 解除後に呼び出す。 */
  restoreScroll(): void;
}

export interface CheckViewProps extends CheckValues {
  actions: CheckActions;
  /** AI 連携インターフェース（AI 無効時は null。初期化後は不変）。 */
  ai: CheckAi | null;
  /** 表記ゆれのグループ数（未集計時は null。「プロジェクトの情報と追加チェック」セクションに表示）。 */
  variants: Accessor<number | null>;
  /** 問題一覧下部の追加チェック欄末尾に配置する要素群（重いアセット、TODO、パフォーマンス計測、ビジュアルリグレッション、文字数。初期化後は不変）。 */
  extra: JSX.Element;
  /** 初期化時に一度だけ操作ハンドルを親へ渡すコールバック。 */
  handle?(handle: CheckViewHandle): void;
}

/** テキストあふれ計測の対象言語を返す（"*" は全言語、それ以外は単一言語。翻訳言語が無い場合や保存済み言語が存在しない場合は "*" に戻す）。 */
export function overflowScopeOf(languages: readonly string[]): string {
  let v = "*";
  try {
    v = localStorage.getItem(OVERFLOW_SCOPE_KEY) ?? "*";
  } catch {
    // localStorage が利用できない環境では全言語を対象にする
  }
  return languages.length > 1 && languages.includes(v) ? v : "*";
}

function setOverflowScope(v: string): void {
  try {
    localStorage.setItem(OVERFLOW_SCOPE_KEY, v);
  } catch {
    // localStorage が利用できない環境では永続化をスキップする
  }
}

/** 問題一覧のフィルタ選択状態（カテゴリ、深刻度種別、一括修正対象の診断コード）。 */
interface Selection {
  /** 選択中のフィルタカテゴリ一覧（空配列なら全カテゴリ表示）。 */
  selected: CheckFilter[];
  selectedKinds: ProblemKind[];
  /** 一括修正バーから絞り込み選択された診断コード。 */
  selectedCode: string | null;
}

/** 子コンポーネントへ Context 経由で共有する依存オブジェクト（状態 Accessor、アクション、フィルタ操作）。 */
interface CheckDeps {
  v: CheckValues;
  actions: CheckActions;
  /** テストプレイ診断に testPlay フラグを付与した配列（元配列が更新されたときのみ再生成する）。 */
  testPlay: Accessor<readonly TestPlayProblem[]>;
  sel: Accessor<Selection>;
  /** 問題一覧下部に配置する追加チェック要素群（問題あり／問題なし両方のレイアウトで共通利用する）。 */
  extra: JSX.Element;
  /** フィルタ状態を更新し、問題一覧のスクロール位置を先頭（0）へリセットする。 */
  edit(fn: (s: Selection) => void): void;
  ai: CheckAi | null;
  variants: Accessor<number | null>;
}

const Deps = createContext<CheckDeps>();

/**
 * チェック画面の本体（div.check-inner）。外枠の div.check-surface（hidden による表示切り替え）は呼び出し元が管理する。
 * 状態は Accessor で受け取り、操作は actions 経由で通知する。フィルタ状態とスクロール位置は内部で保持する。
 */
export function CheckView(props: CheckViewProps) {
  const [sel, setSel] = createPlainState<Selection>({ selected: [], selectedKinds: [], selectedCode: null });
  /** 問題一覧のスクロール位置（フィルタ変更時は 0 にリセット）と遅延描画リストのインスタンス。 */
  let listTop = 0;
  let lazy: LazyList | null = null;
  let list: HTMLElement | null = null;
  const restoreScroll = () => {
    if (!list?.isConnected) return;
    lazy?.fill(listTop);
    list.scrollTop = listTop;
  };
  props.handle?.({ restoreScroll });
  // 元配列の参照が変わらない限り再生成しない（無関係な状態更新で問題一覧全体が再構築されるのを防ぐ）
  const rawTestPlay = createMemo(() => props.testPlay());
  const testPlay = createMemo(() => rawTestPlay().map((d) => ({ ...d, testPlay: true as const })));
  // テストプレイ診断が 0 件になったら「テストプレイ」カテゴリフィルタを自動解除する
  createEffect(
    () => testPlay().length === 0 && sel().selected.includes("testplay"),
    (drop) => {
      if (drop)
        setSel((s) => {
          s.selected = s.selected.filter((k) => k !== "testplay");
        });
    },
  );
  const deps: CheckDeps = {
    v: props,
    actions: props.actions,
    testPlay,
    sel,
    extra: props.extra,
    ai: props.ai,
    variants: props.variants,
    edit: (fn) => {
      listTop = 0;
      setSel(fn);
    },
  };
  // 構文チェック実行中は各行の「修正」ボタンを無効化する。数千行規模になるため行ごとの Signal 購読は避け、単一の effect で一括制御する
  // （行 DOM の初期生成時はこの変数の現在値を参照する）
  let checking = false;
  const checkingNow = () => checking;
  createEffect(
    () => props.checking(),
    (on) => {
      checking = on;
      list?.querySelectorAll<HTMLButtonElement>(".diag-fix").forEach((b) => (b.disabled = on));
    },
  );
  const c = S.check;
  const diagnostics = () => props.check()?.diagnostics ?? [];
  // 全ルートテストの実行時診断のうち、構文チェックが同一行に報告済みのものは重複計上しないよう除外する
  const found = () => [...(props.coverage()?.diagnostics ?? []), ...(props.overflowFound() ?? [])];
  const runtime = () => runtimeProblems(diagnostics(), found());
  const filtering = () => sel().selected.length > 0 || sel().selectedCode !== null || sel().selectedKinds.length > 0;
  const matchesKind = (d: Diagnostic) => sel().selectedKinds.length === 0 || sel().selectedKinds.includes(problemKind(d));
  const categoryDiagnostics = () => filterByCategory(diagnostics(), new Set(sel().selected));
  // 要素配列が同一なら参照を維持する（全ルートテストの進捗更新など無関係な変化でリスト全体を再構築しない）
  const shown = createMemo(() => {
    const s = sel();
    // テストプレイ診断は、カテゴリ未絞り込み時または「テストプレイ」カテゴリ選択時のみ含める
    const played = !s.selectedCode && (s.selected.length === 0 || s.selected.includes("testplay")) ? testPlay() : [];
    const byCode = s.selectedCode ? categoryDiagnostics().filter((d) => d.code === s.selectedCode) : categoryDiagnostics();
    return [...byCode, ...played, ...(s.selected.length === 0 && !s.selectedCode ? runtime() : [])].filter(matchesKind) as (Diagnostic | CheckedDiagnostic)[];
  }, { equals: sameItems });
  const allProblems = () => countedProblems({ check: diagnostics(), runtime: found(), testPlay: testPlay() });
  // 問題も未到達行も 0 件で全ルート完走済みの場合は、0 件の大きなサマリーカードを並べず簡潔な 1 行表示にまとめる
  const clear = () => {
    const unreached = (props.coverage()?.files ?? []).some((f) => f.unreached.length > 0);
    return props.check() !== null && !filtering() && shown().length === 0 && runtime().length === 0 && !unreached && props.coverage()?.route?.complete !== false;
  };
  const toggle = (category: CheckFilter) =>
    deps.edit((s) => {
      s.selectedCode = null;
      s.selected = s.selected.includes(category) ? s.selected.filter((k) => k !== category) : [...s.selected, category];
    });
  const toggleKind = (kind: ProblemKind) =>
    deps.edit((s) => {
      s.selectedKinds = s.selectedKinds.includes(kind) ? s.selectedKinds.filter((k) => k !== kind) : [...s.selectedKinds, kind];
    });
  // ---- AI 連携用の問題選択状態。数千行規模になるため行ごとの Signal 購読は避け、クリックされた行のチェック状態だけを直接更新する ----
  const [picked, setPicked] = createSignal<ReadonlyMap<string, ProblemAskItem>>(new Map());
  /** 行 DOM 生成時に参照する選択マップのスナップショット（非リアクティブ領域で行を生成するため Signal を購読させない）。 */
  let pickedKeys: ReadonlyMap<string, ProblemAskItem> = new Map();
  /** 選択済み問題のうち現在の表示リストに含まれている項目（再チェックで解消した問題やフィルタ外の項目は除外する）。 */
  const pickedNow = createMemo(() => {
    const all = picked();
    if (all.size === 0) return [];
    const keys = new Set(shown().map(rowKey));
    return [...all.values()].filter((p) => keys.has(p.key));
  });
  const pick: RowPick | null = props.ai
    ? {
        has: (key) => pickedKeys.has(key),
        set: (item, on) => {
          const next = new Map(pickedKeys);
          if (on) next.set(item.key, item);
          else next.delete(item.key);
          pickedKeys = next;
          setPicked(next);
        },
        ask: (items, kind) => props.ai?.ask(items, kind),
      }
    : null;
  const clearPicked = () => {
    pickedKeys = new Map();
    setPicked(pickedKeys);
    for (const row of list?.querySelectorAll<HTMLElement>(".check-row.on") ?? []) {
      row.classList.remove("on");
      const box = row.querySelector<HTMLElement>(".check-row-pick");
      box?.classList.remove("on");
      box?.setAttribute("aria-checked", "false");
    }
  };
  return (
    <Deps value={deps}>
      <div class="check-inner">
        <Show
          when={!clear()}
          fallback={
            <>
              <ClearLine />
              <MoreChecks />
            </>
          }
        >
          <div class="check-cards">
            <RunCard />
            <ProblemCard all={allProblems()} kinds={sel().selectedKinds} toggle={toggleKind} />
            <UnreachedCard coverage={props.coverage()} goto={(file, line) => props.actions.goto(file, line)} ai={props.ai} />
          </div>
          <section class="check-results">
            <header class="check-results-head">
              <h2 class="check-section-title">{c.resultsTitle}</h2>
              <span class="spacer" />
              <span class="check-filter-label">{c.filterCategory}</span>
              <div class="check-filters" role="group" aria-label={c.written}>
                <For each={CHECK_CATEGORIES}>
                  {(k) => {
                    const inCat = () => diagnostics().filter((d) => d.category === k);
                    return (
                      <FilterPill
                        name={c.categories[k] ?? k}
                        category={k}
                        on={sel().selected.includes(k)}
                        counts={severityCounts(inCat())}
                        count={props.check()?.counts[k] ?? inCat().length}
                        disabled={!props.check()}
                        toggle={() => toggle(k)}
                      />
                    );
                  }}
                </For>
                <Show when={testPlay().length > 0 || sel().selected.includes("testplay")}>
                  <FilterPill
                    name={c.categories.testplay ?? "testplay"}
                    category="testplay"
                    on={sel().selected.includes("testplay")}
                    counts={severityCounts(testPlay())}
                    count={testPlay().length}
                    disabled={false}
                    toggle={() => toggle("testplay")}
                  />
                </Show>
              </div>
            </header>
            <Show when={filtering() && props.check()}>
              <p class="check-filter">
                {c.filtered(
                  [...(sel().selectedCode ? [c.fixes[sel().selectedCode!]!(shown().length)] : sel().selected.map((k) => c.categories[k] ?? k)), ...sel().selectedKinds.map((k) => c.kindNames[k])].join(S.listSep),
                  shown().length,
                  diagnostics().length + testPlay().length + runtime().length,
                )}
                <button
                  type="button"
                  class="ghost"
                  onClick={() =>
                    deps.edit((s) => {
                      s.selected = [];
                      s.selectedKinds = [];
                      s.selectedCode = null;
                    })
                  }
                >
                  {c.filterClear}
                </button>
              </p>
            </Show>
            <FixRows list={categoryDiagnostics().filter(matchesKind)} />
            {/* 選択した問題の一括操作バー（AI 有効かつ 1 件以上選択中のみ表示） */}
            <Show when={props.ai && pickedNow().length > 0}>
              <div class="check-selbar" role="group" aria-label={c.selected(pickedNow().length)}>
                <b class="check-selbar-count">{c.selected(pickedNow().length)}</b>
                <button type="button" class="primary check-fix-picked" onClick={() => props.ai?.ask(pickedNow(), "task")}>
                  <Icon name="spark" />
                  {c.aiFix}
                </button>
                <span class="spacer" />
                <button type="button" class="ghost check-clear-picked" onClick={clearPicked}>
                  {c.clearSelection}
                </button>
              </div>
            </Show>
            <Show when={shown().length > 0} fallback={<p class="check-empty">{!props.check() ? c.never : filtering() ? c.noProblemsIn : c.noProblems}</p>}>
              {/* 問題一覧リスト。数千件になる場合があるため可視範囲に応じて遅延生成する（lazy-list.ts） */}
              <ul
                class="diag-list check-problems"
                onScroll={(e) => (listTop = e.currentTarget.scrollTop)}
                ref={[
                  (el: HTMLElement) => (list = el),
                  lazyRows(
                    shown,
                    (d) => diagRow(d, checkingNow, deps.actions, pick),
                    (l) => {
                      lazy = l;
                      if (l) restoreScroll();
                    },
                  ),
                ]}
              />
            </Show>
          </section>
          <MoreChecks />
        </Show>
        <FileCoverage />
      </div>
    </Deps>
  );
}

/**
 * カテゴリ絞り込み用のピル型トグルボタン。エラー（赤）、警告（黄）、情報（無色）のうち 1 件以上ある内訳のみを表示し（すべて 0 件なら 0）、クリックで絞り込む。
 * data-count 属性には該当カテゴリの合計件数を保持する。
 */
function FilterPill(props: { name: string; category: CheckFilter; on: boolean; counts: { error: number; warning: number; info: number }; count: number; disabled: boolean; toggle(): void }) {
  const c = S.check;
  const breakdown = () => countBreakdown(props.counts);
  return (
    <button
      type="button"
      class={["check-pill", { on: props.on }]}
      aria-pressed={props.on ? "true" : "false"}
      title={breakdown() ? `${breakdown()}${S.gap}${c.filterTitle}` : c.filterTitle}
      aria-label={breakdown() ? `${props.name} ${breakdown()}` : props.name}
      data-category={props.category}
      data-count={String(props.count)}
      disabled={props.disabled}
      onClick={() => props.toggle()}
    >
      {props.name}
      <CountSpans n={props.counts} />
    </button>
  );
}

/** カテゴリボタン内の件数バッジ群。エラー（赤）、警告（黄）、情報（無色）のうち 1 件以上あるものだけを表示する（全 0 件なら 0）。 */
function CountSpans(props: { n: { error: number; warning: number; info: number } }) {
  return (
    <Show when={props.n.error > 0 || props.n.warning > 0 || props.n.info > 0} fallback={<span class="check-count mono">0</span>}>
      <Show when={props.n.error > 0}>
        <span class="check-count mono is-error" data-severity="error">
          {String(props.n.error)}
        </span>
      </Show>
      <Show when={props.n.warning > 0}>
        <span class="check-count mono is-warning" data-severity="warning">
          {String(props.n.warning)}
        </span>
      </Show>
      <Show when={props.n.info > 0}>
        <span class="check-count mono" data-severity="info">
          {String(props.n.info)}
        </span>
      </Show>
    </Show>
  );
}

/**
 * エンディング数を表示する行（クリックでフローチャートのエンディング一覧を開く）。AppContext の map スライスを参照する。
 * 初回取得前および初回取得失敗時は非表示とし、再取得中や再取得失敗時は直前のマップの件数を維持する。
 */
function CheckEndings(props: { open(): void }) {
  const app = useContext(AppContext);
  return (
    <Errored fallback={null}>
      <Loading fallback={null}>
        <div class="check-trow check-endings">
          <span>{S.check.endings(app.store.map.endings().length)}</span>
          <button type="button" class="ghost" onClick={() => props.open()}>
            {S.check.endingsOpen}
          </button>
        </div>
      </Loading>
    </Errored>
  );
}

/** 「プロジェクトの情報と追加チェック」セクション。エンディング数、テキストあふれ、表記ゆれを行単位で並べ、その下に追加チェックカード群を配置する。 */
function MoreChecks() {
  const deps = useContext(Deps);
  return (
    <section class="check-more">
      <h2 class="check-section-title">{S.check.moreTitle}</h2>
      <div class="check-table">
        <CheckEndings open={() => deps.actions.openEndings()} />
        <OverflowLine />
        <Loading fallback={null}>
          <Show when={(deps.variants() ?? 0) > 0}>
            <div class="check-trow check-variants">
              <span>{S.check.variants(deps.variants() ?? 0)}</span>
              <Show when={deps.ai}>
                <button type="button" class="ghost check-ai check-variants-ai" onClick={() => deps.ai?.askVariants()}>
                  <Icon name="spark" />
                  {S.check.aiConsult}
                </button>
              </Show>
            </div>
          </Show>
        </Loading>
      </div>
      {deps.extra}
    </section>
  );
}

/** テキストあふれチェック行（集計結果と実行ボタンを表示し、検出されたページ一覧を行の下に展開する）。 */
function OverflowLine() {
  const deps = useContext(Deps);
  const o = S.overflow;
  const found = () => deps.v.overflowFound();
  const running = () => deps.v.overflowRunning();
  const status = () => {
    const r = running();
    const f = found();
    return r ? (r.language ? o.runningIn(r.language, r.done, r.total) : o.running(r.done, r.total)) : f === null ? "" : f.length > 0 ? o.found(f.length) : o.none;
  };
  return (
    <div class="check-trow check-overflow">
      <span class="check-overflow-head">
        <span>{o.title}</span>
        <span class={["check-overflow-status", { "is-stale": (found()?.length ?? 0) > 0 }]}>{status()}</span>
      </span>
      <span class="check-trow-acts">
        <Show when={deps.v.overflowLanguages().length > 1}>
          <OverflowScope languages={deps.v.overflowLanguages()} disabled={running() !== null} />
        </Show>
        <button type="button" class="ghost check-overflow-run" title={o.description} disabled={running() !== null} onClick={() => deps.actions.overflow()}>
          {found() === null ? o.run : o.again}
        </button>
      </span>
      <Show when={(found()?.length ?? 0) > 0}>
        <ul class="check-overflow-results">
          <For each={found() ?? []}>
            {(d) => (
              <li>
                <button type="button" class="check-overflow-result" onClick={() => deps.actions.openOverflow(d)}>
                  <span class="check-overflow-where">
                    {`${d.file}.lim:${d.line}`}
                    <span>{d.message}</span>
                  </span>
                  <span class="check-overflow-excerpt">{d.excerpt}</span>
                  <span class="check-overflow-open">{o.openPreview}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/** テキストあふれチェックの対象言語セレクタ（全言語 / 原文言語 / 各翻訳言語）。 */
function OverflowScope(props: { languages: readonly string[]; disabled: boolean }) {
  const original = () => props.languages[0]!;
  const scope = () => overflowScopeOf(props.languages);
  return (
    <select class="check-overflow-lang" disabled={props.disabled} aria-label={S.overflow.languages} onChange={(e) => setOverflowScope(e.currentTarget.value)}>
      <option value="*" selected={scope() === "*"}>
        {S.overflow.allLanguages}
      </option>
      <option value={original()} selected={scope() === original()}>
        {S.previewOriginal(original())}
      </option>
      <For each={props.languages.slice(1)}>
        {(l) => (
          <option value={l} selected={scope() === l}>
            {l}
          </option>
        )}
      </For>
    </select>
  );
}

/** 自動修正可能な診断（不要な @cg-unlock や約物ルールなど）をコード別に集計し、「まとめて削除」「まとめて修正」ボタンを表示する。 */
function FixRows(props: { list: readonly Diagnostic[] }) {
  const deps = useContext(Deps);
  const groups = () => {
    const out = new Map<string, LineFix[]>();
    for (const d of props.list) {
      if (!d.fix || !S.check.fixes[d.code]) continue;
      (out.get(d.code) ?? out.set(d.code, []).get(d.code)!).push({ file: d.file, line: d.line, ...(d.column !== undefined ? { column: d.column } : {}), fix: d.fix });
    }
    return [...out];
  };
  return (
    <For each={groups()}>
      {([code, fixes]) => {
        const removes = fixes.every((f) => f.fix.kind === "delete-line");
        const run = async () => {
          if (!(await askConfirm(removes ? S.check.fixConfirm(fixes.length) : S.check.fixAllConfirm(fixes.length)))) return;
          if (removes) deps.actions.removeLines(fixes.map((f) => ({ file: f.file, line: f.line, text: (f.fix as { text: string }).text })));
          else deps.actions.applyFixes(fixes);
        };
        return (
          <p class="check-filter check-fix">
            <button
              type="button"
              class="check-fix-filter"
              aria-pressed={deps.sel().selectedCode === code ? "true" : "false"}
              onClick={() =>
                deps.edit((s) => {
                  s.selectedCode = s.selectedCode === code ? null : code;
                  s.selected = [];
                })
              }
            >
              {S.check.fixes[code]!(fixes.length)}
            </button>
            <button type="button" class="ghost check-fix-run" disabled={deps.v.checking()} onClick={() => void run()}>
              {removes ? S.check.fixRun : S.check.fixRunAll}
            </button>
          </p>
        );
      }}
    </For>
  );
}

/** 2 つの配列が同じ要素を同じ順序で保持しているか浅く比較する。 */
function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** 全ルートテスト実行後に内容が変更・追加・削除されたシナリオファイル一覧を返す。 */
function staleFiles(coverage: CoverageResult | null, fileHash: (file: string) => string | undefined): string[] {
  const hashes = coverage?.hashes;
  if (!hashes) return [];
  return Object.entries(hashes)
    .filter(([file, hash]) => fileHash(file) !== hash)
    .map(([file]) => file);
}

/** 全ルートテストの実行ステータス表示（実行中の進捗と中止ボタン、失敗理由、旧エンジン／旧設定による結果の警告、実行後のファイル変更通知）。 */
function RunState() {
  const deps = useContext(Deps);
  const v = deps.v;
  const c = S.check;
  const percent = () => {
    const p = v.progress();
    return p && p.total > 0 ? Math.floor((p.done / p.total) * 100) : 0;
  };
  const progressText = () => {
    const p = v.progress();
    return p ? c.coverageProgress(p) : c.coverageStarting;
  };
  // fileHash 内で構文チェック結果の Accessor を読むため、ファイル更新時にリアクティブに再評価される
  const stale = () => staleFiles(v.coverage(), deps.actions.fileHash);
  return (
    <Show
      when={!v.covering()}
      fallback={
        <div class="check-run-state">
          <div class="check-progress" role="status">
            <span class="check-progress-text">{progressText()}</span>
            <span class="check-bar">
              <span style={`width: ${percent()}%`} />
            </span>
          </div>
          <button type="button" class="ghost" onClick={() => deps.actions.stopCoverage()}>
            {c.coverageStop}
          </button>
        </div>
      }
    >
      <Show
        when={!v.failure()}
        fallback={
          <p class="check-note is-bad" role="alert">
            {c.coverageFailed(v.failure() ?? "")}
          </p>
        }
      >
        {/* 旧バージョンのエンジンまたは旧設定で実行された古い結果の場合は警告のみを表示する */}
        <Show
          when={!v.coverage()?.outdated}
          fallback={<p class="check-note is-stale">{c.coverageOutdated[v.coverage()!.outdated!] ?? v.coverage()!.outdated}</p>}
        >
          <Show when={stale().length > 0}>
            <p class="check-note is-stale" title={stale().map((f) => `${f}.lim`).join("\n")}>
              {c.coverageStale(stale().length)}
            </p>
          </Show>
          <Show when={v.coverage()?.route}>
            {(route) => (
              <p class={["check-note", { "is-stale": !route().complete }]}>
                {route().complete ? c.coverageRouteDone(route().entry, route().runs) : c.coverageRouteLimited(route().entry, route().runs)}
              </p>
            )}
          </Show>
        </Show>
      </Show>
    </Show>
  );
}

/** 単一ファイル指定で実行したルートテスト結果は、プロジェクト全体の到達率や問題一覧と混ぜずに別枠で表示する。 */
function FileCoverage() {
  const deps = useContext(Deps);
  const c = S.check;
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={deps.v.coverage()?.fileCheck}>
      {(check) => (
        <details class="check-files" onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>{c.coverageFilesSummary(check().diagnostics.length)}</summary>
          <Show when={open()}>
            <div class="check-file-coverage">
              <p class="check-note">{c.coverageFilesNote}</p>
              <Show when={check().incompleteFiles > 0}>
                <p class="check-note is-stale">{c.coverageFilesLimited(check().incompleteFiles)}</p>
              </Show>
              <ul>
                <For each={check().files}>
                  {(file) => (
                    <li>
                      <span>{`${file.file}.lim (${c.coverageLine(file.reached, file.lines)})`}</span>{" "}
                      <Show when={file.unreached[0]}>
                        {(line) => (
                          <button type="button" class="chip-link" onClick={() => deps.actions.goto(file.file, line())}>
                            {c.coverageFirstUnreached(line())}
                          </button>
                        )}
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={check().diagnostics.length > 0}>
                <ul class="diag-list">
                  <For each={check().diagnostics}>{(d) => diagRow(d, deps.v.checking, deps.actions, null)}</For>
                </ul>
              </Show>
            </div>
          </Show>
        </details>
      )}
    </Show>
  );
}

/** 問題が 0 件のときの簡潔なステータス行（「問題なし」表示と、構文チェック再実行・全ルートテスト実行ボタン）。 */
function ClearLine() {
  const deps = useContext(Deps);
  const v = deps.v;
  const c = S.check;
  const cov = () => v.coverage();
  return (
    <section class="check-clear" role="status">
      <Icon name="check" />
      <div class="check-clear-text">
        <h2>{c.allClear}</h2>
        <p>{cov() && !cov()!.outdated ? c.clearReached(ago(cov()!.at)) : c.clearRunNote}</p>
        <RunState />
      </div>
      <div class="check-clear-actions">
        <button type="button" disabled={v.covering()} onClick={() => deps.actions.coverage()}>
          {v.covering() ? c.running : cov() ? c.runAgain : c.runButton}
        </button>
      </div>
    </section>
  );
}

/** 全ルートテストのサマリーカード（到達行数とプログレスバー、最終実行時刻、再実行ボタン、実行中進捗・失敗・変更警告）。 */
function RunCard() {
  const deps = useContext(Deps);
  const v = deps.v;
  const c = S.check;
  const cov = () => v.coverage();
  const total = () => cov()?.files.reduce((a, f) => a + f.lines, 0) ?? 0;
  const reached = () => cov()?.files.reduce((a, f) => a + f.reached, 0) ?? 0;
  const percent = () => (total() === 0 ? 100 : Math.floor((reached() / total()) * 100));
  return (
    <section class="check-card check-run-card">
      <h3 class="check-card-label">{c.run}</h3>
      <Show when={cov()} fallback={<p class="check-note">{c.runNote}</p>}>
        {(cv) => (
          <>
            <b class={["check-card-value", { "is-outdated": !!cv().outdated }]} title={`${percent()}%`}>
              {c.coverageLine(reached(), total())}
            </b>
            <span class="check-bar">
              <span style={`width: ${percent()}%;`} />
            </span>
          </>
        )}
      </Show>
      <RunState />
      <div class="check-card-foot">
        <Show when={cov()}>
          {(cv) => (
            <span class="check-when" title={c.at(clock(cv().at))}>
              {ago(cv().at)}
            </span>
          )}
        </Show>
        <span class="spacer" />
        <button type="button" class="ghost check-coverage-run" disabled={v.covering()} onClick={() => deps.actions.coverage()}>
          {v.covering() ? c.running : cov() ? c.again : c.runButton}
        </button>
      </div>
    </section>
  );
}

/**
 * 問題件数のサマリーカード（エラー＋警告の合計数と、エラー / 警告 / 提案 / 情報の内訳チップ）。重複除外ルールはタブバッジ（model/problems.ts）と共通。
 * 記述改善の提案（画面のちらつきや音声停止漏れなど）は合計数には含めず内訳チップに分離し、チップ押下でその種別のみに絞り込む。
 */
function ProblemCard(props: { all: readonly Diagnostic[]; kinds: readonly ProblemKind[]; toggle(kind: ProblemKind): void }) {
  const c = S.check;
  const n = () => problemCounts(props.all);
  const label = (kind: ProblemKind) => ({ error: c.errors(n().errors), warning: c.warnings(n().warnings), suggestion: c.suggestions(n().suggestions), info: c.infos(n().infos) })[kind];
  const count = (kind: ProblemKind) => ({ error: n().errors, warning: n().warnings, suggestion: n().suggestions, info: n().infos })[kind];
  return (
    <section class="check-card">
      <h3 class="check-card-label">{c.problems}</h3>
      <b class={["check-card-value", { "is-bad": n().errors > 0, "is-warn": n().errors === 0 && n().warnings > 0 }]}>{String(n().errors + n().warnings)}</b>
      {/* 0 件の内訳チップはグレー表示（赤・黄の強調は 1 件以上のみ）。提案と情報は 1 件以上ある場合のみ表示する */}
      <div class="check-chips" role="group" aria-label={c.filterKind}>
        <For each={["error", "warning", "suggestion", "info"] as const}>
          {(kind) => (
            <Show when={kind === "error" || kind === "warning" || count(kind) > 0 || props.kinds.includes(kind)}>
              <button type="button" class={["check-kind", count(kind) > 0 ? `is-${kind}` : "is-zero", { on: props.kinds.includes(kind) }]} aria-pressed={props.kinds.includes(kind) ? "true" : "false"} data-kind={kind} title={c.filterTitle} onClick={() => props.toggle(kind)}>
                {label(kind)}
              </button>
            </Show>
          )}
        </For>
      </div>
    </section>
  );
}

/** 未到達行のサマリーカード（先頭の未到達箇所へのジャンプと他範囲のチップ一覧を表示し、AI 有効時は「AI に相談」を添える）。 */
function UnreachedCard(props: { coverage: CoverageResult | null; goto(file: string, line: number): void; ai: CheckAi | null }) {
  const c = S.check;
  const ranges = () => (props.coverage?.files ?? []).flatMap((f) => lineRanges(f.unreached).map(([from, to]) => ({ file: f.file, from, to })));
  const label = (r: { file: string; from: number; to: number }) => (r.from === r.to ? `${r.file} ${r.from}` : `${r.file} ${r.from}–${r.to}`);
  /** 未到達行が複数ファイルにまたがる場合は、先頭表示にもファイル名を併記する。 */
  const many = () => new Set(ranges().map((r) => r.file)).size > 1;
  return (
    <section class="check-card">
      <h3 class="check-card-label">{c.unreached}</h3>
      <Show when={props.coverage} fallback={<p class="check-note">{c.unreachedBefore}</p>}>
        <Show when={ranges()[0]} fallback={<p class="check-note is-ok">{c.allReached}</p>}>
          {(first) => (
            <button type="button" class="check-range" title={label(first())} onClick={() => props.goto(first().file, first().from)}>
              {many() ? c.firstUnreachedIn(`${first().file}.lim`, first().from) : c.coverageFirstUnreached(first().from)}
            </button>
          )}
        </Show>
      </Show>
      <Show when={ranges().length > 0}>
        <p class="check-note">{ranges().length > 1 ? c.unreachedMore(ranges().length - 1) : c.unreachedNote}</p>
      </Show>
      <Show when={ranges().length > 1}>
        <div class="check-chips">
          <For each={ranges().slice(1)}>
            {(r) => (
              <button type="button" class="chip-link mono" onClick={() => props.goto(r.file, r.from)}>
                {label(r)}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.ai && ranges()[0]}>
        {(first) => (
          <div class="check-card-foot">
            <span class="spacer" />
            <button type="button" class="ghost check-ai check-unreached-ai" onClick={() => props.ai?.askUnreached(first())}>
              <Icon name="spark" />
              {c.aiConsult}
            </button>
          </div>
        )}
      </Show>
    </section>
  );
}

/** 診断項目を一意に識別するキーを生成する（再チェック後も同一の問題であれば選択状態を維持できるよう位置・コード・メッセージを連結する）。 */
function rowKey(d: Diagnostic): string {
  return `${d.file}\u0001${d.line}\u0001${d.column ?? ""}\u0001${d.code}\u0001${d.message}`;
}

/** 問題行と親の選択状態・AI アクションをつなぐインターフェース（AI 無効時やファイル単独チェック一覧では null）。 */
interface RowPick {
  has(key: string): boolean;
  set(item: ProblemAskItem, on: boolean): void;
  ask(items: readonly ProblemAskItem[], kind: "task" | "consult"): void;
}

/**
 * 問題一覧の 1 行を生成する。左から選択チェックボックス（AI 有効時）、種別バッジ、メッセージ・ヒント・ファイル位置、修正アクションおよび「…」メニューを並べる。
 * 行の内容は生成後に変化しないため、コンポーネント化せず値から直接 DOM を構築する（後から変化する修正ボタンの disabled と選択状態は行ごとの Signal 購読を使わず更新する）。
 */
function diagRow(d: Diagnostic | CheckedDiagnostic | TestPlayProblem, checking: () => boolean, actions: CheckActions, pick: RowPick | null) {
  const c = S.check;
  const category = "category" in d ? d.category : "testPlay" in d ? "testplay" : null;
  // キャスト定義に関する診断はキャラクター画面で修正するため、ヒント文も Studio 用の案内文に差し替える
  const cast = d.cast;
  const text = diagnosticText(d);
  const hint = cast?.kind ? c.castHint[cast.kind](cast.who, cast.appearance ?? "") : text.hint;
  // 行置換系の自動修正（複数行まとめ置換を含む）は各行の「修正」ボタンで適用する（行削除系は上部の「まとめて削除」から適用）
  const fix = d.fix?.kind === "replace" || d.fix?.kind === "replace-lines" ? d.fix : null;
  // キャラクター追加・シーン追加などのプロジェクト修正は操作内容をそのままボタンラベルにする
  const project = actions.projectFix ? projectFixOf(d) : null;
  // 警告と情報はコンテキストメニュー（右クリックおよび「…」）から抑制可能にする。行単位の抑制はシナリオファイル（拡張子なし）のみ対象
  const scenario = isScenarioFile(d.file);
  const applyLine = (f: NonNullable<typeof fix>) => actions.applyFixes([{ file: d.file, line: d.line, ...(d.column !== undefined ? { column: d.column } : {}), fix: f }]);
  const kind = problemKind(d);
  const kindName = kind === "suggestion" ? c.kindNames.suggestion : (S.severity[d.severity] ?? d.severity);
  const key = rowKey(d);
  /** AI パネルへ渡す問題情報オブジェクト（種別、ファイル位置、メッセージ、修正ヒント）。 */
  const item: ProblemAskItem = { key, look: kind === "error" ? "error" : kind === "warning" ? "warning" : "info", kind: kindName, file: d.file, line: d.line, message: text.message, ...(hint ? { hint } : {}) };
  const menu: MenuItem[] = [
    // プロジェクト修正と行置換の両方が存在する場合は、主ボタンにしなかった行置換もメニューから選択できるようにする
    ...(fix && project ? [{ label: fixLabel(fix), run: () => applyLine(fix) }] : []),
    // 自動修正がある行でもメニューから AI 修正を依頼できるようにする。AI への相談はシナリオ行のみ対象
    ...(pick && (fix || project) ? [{ label: c.aiFix, run: () => pick.ask([item], "task") }] : []),
    ...(suppressible(d)
      ? [
          ...(scenario && actions.ignoreLine ? [{ label: c.ignoreLine, run: () => actions.ignoreLine?.(d) }] : []),
          ...(actions.ignoreCode ? [{ label: c.ignoreCode, run: () => actions.ignoreCode?.(d.code) }] : []),
        ]
      : []),
  ];
  const open = () => (cast ? actions.openCast(cast.who, cast.appearance) : d.file === "liminalia.json" && actions.openConfigDiagnostic ? actions.openConfigDiagnostic(d) : actions.goto(d.file, d.line));
  const where = d.code === "plugin-replaces-command" || d.code === "plugin-function-clash" ? c.pluginDefinition : c.ask.where(problemFile(d.file), d.line);
  const on = pick?.has(key) === true;
  return (
    <li
      class={["check-row", { "has-fix": !!(fix || project), "has-menu": menu.length > 0, "has-pick": !!pick, on }]}
      onContextMenu={(e) => {
        if (menu.length === 0) return;
        e.preventDefault();
        openMenu(e.clientX, e.clientY, menu);
      }}
    >
      {pick ? (
        <button
          type="button"
          role="checkbox"
          class={["agents-cb check-row-pick", { on }]}
          aria-checked={on ? "true" : "false"}
          aria-label={c.select}
          title={c.select}
          onClick={(e) => {
            const box = e.currentTarget;
            const next = box.getAttribute("aria-checked") !== "true";
            box.setAttribute("aria-checked", next ? "true" : "false");
            box.classList.toggle("on", next);
            box.closest(".check-row")?.classList.toggle("on", next);
            pick.set(item, next);
          }}
        >
          <Icon name="check" />
        </button>
      ) : null}
      <button type="button" class={["diag", `diag-${d.severity}`]} title={category ? (c.categories[category] ?? category) : c.runtime} onClick={open}>
        <span class={["sev-chip", `is-${kind}`]}>{kindName}</span>
        <span class="diag-text">
          <span class="msg">{text.message}</span>
          <span class="diag-sub">
            {hint ? <span class="hint">{`${S.hintLabel}: ${hint}`}</span> : !category ? <span class="hint">{c.runtime}</span> : category === "testplay" ? <span class="hint">{c.categories.testplay}</span> : null}
            <span class="where mono">{where}</span>
          </span>
        </span>
      </button>
      {/* プロジェクト修正（シーン作成・話者追加）を優先表示し（@liminalia/lang の fixes 推奨順と同じ）、自動修正が無ければ「AI で修正」を表示する */}
      {project ? (
        <button type="button" class="diag-fix" title={fixLabel(project)} disabled={checking() || undefined} onClick={() => actions.projectFix?.(project, d)}>
          {fixLabel(project)}
        </button>
      ) : fix ? (
        <button type="button" class="diag-fix" title={fixLabel(fix)} disabled={checking() || undefined} onClick={() => applyLine(fix)}>
          {c.fix}
        </button>
      ) : pick ? (
        <button type="button" class="check-row-ai" onClick={() => pick.ask([item], "task")}>
          {c.aiFix}
        </button>
      ) : null}
      {menu.length > 0 ? moreButton(c.rowMenu, "diag-more") : null}
    </li>
  );
}
