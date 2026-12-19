import { createEffect, createMemo, createSignal, type Accessor, type SourceAccessor } from "solid-js";
import type { CheckResult, SearchOptions, SearchResult, TestPlayDiagnostic, TextReport } from "../../protocol.ts";
import type { Api } from "../api.ts";
import type { OverflowRunning } from "../panes/check.tsx";
import type { TextProgressState } from "../panes/stats.tsx";
import type { ProfileFiles, ProfileState } from "../panes/profile.tsx";
import type { RegressState } from "../panes/regress.tsx";
import type { OverflowDiagnostic } from "../model/overflow.ts";
import { heavyAssets } from "../model/assets.ts";
import { DEFAULT_TODO_WORDS, todoItems, todoSearch, withDirectionMemoWords, type TodoItem } from "../model/todos.ts";
import { errorText } from "../errors.ts";
import { askedSlice, type AskedSlice, type ProjectSlice } from "./store.ts";
import { cell } from "./cell.ts";

/**
 * チェック画面用の状態 slice 群（構文チェック、テキストあふれ、テストプレイ診断、文字数・表記ゆれ、TODO、パフォーマンス計測、ビジュアルリグレッション、大容量素材）。
 * 全ルートテストはマップ画面のエンディング表示でも参照するため store.coverage に配置する。
 * - 単発取得系（構文チェック・文字数・TODO・大容量素材）はゲート付き非同期 memo とし、初回要求までフェッチしない（再取得は actions.ts の usecase が refresh を呼ぶ）。
 * - 進捗ストリーム系（全ルートテスト・あふれ・パフォーマンス計測・リグレッション）は usecase が進捗と結果を Signal に書き込み、AbortController も usecase 側で管理する。
 * - いずれもプレーンな値で保持し、内容が同一の間は同じ配列参照を返して不要なリスト再構築を防ぐ。
 */

/**
 * 構文チェック（POST /check）の状態 slice。データ取得はゲート付き非同期 memo（data）で行い、UI は確定済み結果（result）を参照する。
 * UI に非同期 memo を直接読ませないのは、再取得中に同じ計算内で参照している他の進捗表示（全ルートテストの経過など）まで Solid の非同期保留で凍結されるのを防ぐため。
 */
export interface CheckSlice {
  /** フェッチ用非同期 memo（初期状態は未取得、失敗時は null。usecase が refresh で再取得し set で result に反映する）。 */
  data: SourceAccessor<CheckResult | null>;
  /** 初回フェッチを開始する（ゲートを開く。2 回目以降は何もしない）。 */
  start(): void;
  /** UI 表示用の確定済みチェック結果（未確定時は null）。 */
  result: Accessor<CheckResult | null>;
  /** 手続き型コード用の即時参照（set 直後でも最新値を返す）。 */
  peek(): CheckResult | null;
  /** チェック結果を格納する（再取得結果、またはファイル保存 API が返した全体チェック結果）。 */
  set(result: CheckResult): void;
  /** 再チェック実行中フラグ（実行中は各行の「修正」ボタンを無効化する）。 */
  running: Accessor<boolean>;
  setRunning(on: boolean): void;
}

/** テキストあふれ検査の結果（未実行時は null）、実行中の進捗、および検査対象言語。 */
export interface OverflowSlice {
  found: Accessor<readonly OverflowDiagnostic[] | null>;
  peek(): readonly OverflowDiagnostic[] | null;
  setFound(found: readonly OverflowDiagnostic[] | null): void;
  running: Accessor<OverflowRunning | null>;
  setRunning(running: OverflowRunning | null): void;
  languages: Accessor<readonly string[]>;
  setLanguages(languages: readonly string[]): void;
}

/** テストプレイ中に発生したランタイム診断リスト（現セッション分のみ保持し、新規テストプレイ開始時にクリアする）。 */
export interface TestPlaySlice {
  list: Accessor<readonly TestPlayDiagnostic[]>;
  peek(): readonly TestPlayDiagnostic[];
  /** 新規テストプレイセッションを開始し、前回の診断をクリアする（クリア対象があった場合 true）。 */
  begin(session: string): boolean;
  /** 受信した診断を追加する（別セッションなら既存分をクリアしてから追加し、重複は除外する。変化があれば true）。 */
  add(session: string, d: TestPlayDiagnostic): boolean;
  /** 診断リストを直接差し替える（開発・検証ハーネス用）。 */
  set(list: readonly TestPlayDiagnostic[]): void;
}

/** 文字数・表記ゆれ集計（GET /stats）の取得結果（失敗時は前回の集計値を残しエラー理由を添える）。 */
export interface StatsLoad {
  report: TextReport | null;
  error: string | null;
}

export interface StatsSlice extends AskedSlice<StatsLoad> {
  /** 再集計中フラグ（表示を半透明にする）。 */
  loading: Accessor<boolean>;
  setLoading(on: boolean): void;
  /** 文字数目標と日別執筆記録（Studio 用メタデータ。集計のたびに当日分を更新する）。 */
  progress: Accessor<TextProgressState | null>;
  setProgress(progress: TextProgressState): void;
}

/** TODO コメント検索結果（失敗時は前回の結果を残しエラー理由を添える）と検索対象キーワード。 */
export interface TodosLoad {
  items: TodoItem[] | null;
  error: string | null;
  words: readonly string[];
}

/** 計測・バッチ実行系の状態ラッパー（usecase が更新する）。 */
export interface RunSlice<T> {
  state: Accessor<T>;
  peek(): T;
  set(state: T): void;
}

export interface ProfileSlice extends RunSlice<ProfileState> {
  /** パフォーマンス計測の対象位置候補（エントリ位置とシナリオファイル一覧。プロジェクト情報から生成）。 */
  files: Accessor<ProfileFiles>;
}

export interface CheckSlices {
  check: CheckSlice;
  overflow: OverflowSlice;
  testPlay: TestPlaySlice;
  stats: StatsSlice;
  todos: AskedSlice<TodosLoad>;
  profile: ProfileSlice;
  regress: RunSlice<RegressState>;
  /** 大容量素材の件数（未集計時は null、取得失敗時は 0）。 */
  heavyAssets: AskedSlice<number>;
}

/** チェック用 store がアプリ本体から受け取る外部機能インターフェース。 */
export interface CheckStoreHost {
  /** プロジェクト横断検索を実行する（開いているファイルは未保存の最新内容を検索。editor-actions.ts）。 */
  search(opts: SearchOptions): Promise<SearchResult>;
}

export function createCheckSlices(api: Api, project: ProjectSlice, host: CheckStoreHost): CheckSlices {
  return {
    check: checkSlice(api),
    overflow: overflowSlice(),
    testPlay: testPlaySlice(),
    stats: statsSlice(api),
    todos: askedSlice<TodosLoad>(async (prev) => {
      let words = prev?.words ?? DEFAULT_TODO_WORDS;
      try {
        words = (await api.studioState()).todoWords ?? [...DEFAULT_TODO_WORDS];
        return { items: todoItems(await host.search(todoSearch(withDirectionMemoWords(words)))), error: null, words };
      } catch (e) {
        return { items: prev?.items ?? null, error: errorText(e), words };
      }
    }),
    profile: profileSlice(project),
    regress: runSlice<RegressState>({ kind: "idle" }),
    heavyAssets: askedSlice(async () => {
      const screen = project.peek()?.screen ?? { width: 0, height: 0 };
      try {
        return heavyAssets(await api.assetList(), screen).length;
      } catch {
        // 補足情報のため取得失敗時は通知を出さず 0 件として扱う
        return 0;
      }
    }),
  };
}

function checkSlice(api: Api): CheckSlice {
  const [wanted, setWanted] = createSignal(false, { ownedWrite: true });
  // ゲートが開くまでは同期的に null を返し、取得失敗時も例外を投げず null とする（usecase 側で直前の結果を維持）
  const data = createMemo((): CheckResult | null | Promise<CheckResult | null> => (wanted() ? api.check().catch(() => null) : null));
  // 非購読の memo が参照のたびに再評価されるのを防ぐための購読維持用 effect
  createEffect(() => data(), { effect: () => undefined, error: () => undefined });
  const [result, set, peek] = cell<CheckResult | null>(null);
  const [running, setRunning] = cell(false);
  return {
    data: data as SourceAccessor<CheckResult | null>,
    start: () => setWanted(true),
    result,
    peek,
    set,
    running,
    setRunning,
  };
}

function overflowSlice(): OverflowSlice {
  const [found, setFound, peek] = cell<readonly OverflowDiagnostic[] | null>(null);
  const [running, setRunning] = cell<OverflowRunning | null>(null);
  const [languages, setLanguages] = cell<readonly string[]>([]);
  return { found, peek, setFound, running, setRunning, languages, setLanguages };
}

function testPlaySlice(): TestPlaySlice {
  const [list, set, peek] = cell<readonly TestPlayDiagnostic[]>([]);
  let session: string | null = null;
  return {
    list,
    peek,
    set,
    begin: (s) => {
      session = s;
      if (peek().length === 0) return false;
      set([]);
      return true;
    },
    add: (s, d) => {
      const fresh = session !== s;
      session = s;
      const now = fresh ? [] : peek();
      if (now.some((x) => x.file === d.file && x.line === d.line && x.code === d.code && x.message === d.message)) return false;
      set([...now, d].slice(-200));
      return true;
    },
  };
}

function statsSlice(api: Api): StatsSlice {
  const slice = askedSlice<StatsLoad>(async (prev) => {
    try {
      return { report: await api.stats(), error: null };
    } catch (e) {
      return { report: prev?.report ?? null, error: errorText(e) };
    }
  });
  const [loading, setLoading] = cell(false);
  const [progress, setProgress] = cell<TextProgressState | null>(null);
  return { ...slice, loading, setLoading, progress, setProgress };
}

function runSlice<T>(initial: T): RunSlice<T> {
  const [state, set, peek] = cell<T>(initial);
  return { state, peek, set };
}

function profileSlice(project: ProjectSlice): ProfileSlice {
  const run = runSlice<ProfileState>({ kind: "idle" });
  // プロジェクト再読み込み時に候補リストを再計算する（内容が同じなら同一参照を返し、選択中ファイルが消えた場合はエントリへ戻す）
  const files = createMemo(
    () => {
      const p = project.data();
      return { entry: p.entry, files: p.files.map((f) => f.file) };
    },
    { equals: (a, b) => a.entry === b.entry && a.files.length === b.files.length && a.files.every((f, i) => f === b.files[i]) },
  );
  return { ...run, files };
}
