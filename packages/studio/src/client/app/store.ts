import { createEffect, createMemo, createSignal, untrack, type Accessor, type SourceAccessor } from "solid-js";
import type { CoverageProgress, CoverageResult, ProjectInfo, StoryMap, StudioFavorite, VariableInfo } from "../../protocol.ts";
import type { ExtraConfig } from "@liminalia/lang";
import type { Api } from "../api.ts";
import { listEndings, type EndingItem } from "../model/endings.ts";
import { rubyTerms, type RubyTerm } from "../model/ruby.ts";
import { createCheckSlices, type CheckSlices, type CheckStoreHost } from "./check-store.ts";
import { fileSlice, type FileSlice } from "./file-store.ts";
import { inspectorSlice, type InspectorSlice, type InspectorStoreHost } from "./inspector-store.ts";
import { reviewsSlice, type ReviewsSlice } from "./reviews-store.ts";
import { tocSlice, type TocSlice } from "./toc-store.ts";
import { overlaysSlice, type OverlaysHost, type OverlaysSlice } from "./overlays-store.ts";
import { cell } from "./cell.ts";
import { noticeSlice, type NoticeSlice } from "./notice-store.ts";
import { navSlice, type NavSlice } from "./nav-store.ts";
import { marksSlice, type MarksSlice } from "./marks-store.ts";
import { phoneStartupRead } from "./mobile-session.ts";
import { createShellState, type ShellState } from "./state.ts";
import { stageSlice, type StageSlice } from "./stage-store.ts";
import type { StageControls } from "../model/stage-controls.ts";
import type { PlayedView, StageBase } from "../model/played.ts";

/**
 * Studio 全体の単一状態ストア。機能領域ごとの slice に Signal または非同期 memo を保持する。
 * - サーバー取得データは createStore のプロキシで包まずプレーンな値のまま保持する（細かく編集するフォーム入力のみコンポーネントローカルで createStore を使用）。
 * - 非同期データは async memo で取得し、actions.ts の refresh で再取得する（古い応答の破棄は Solid が担う）。
 * - 状態更新は原則 dispatch 経由とし、slice の setter は usecase・境界ツール・テスト用 API からのみ呼ぶ。
 * - UI コンポーネントは JSX 内で memo を購読し、手続き型レイヤーは例外を投げない peek で現在値を参照する。
 */
export interface StudioStore extends CheckSlices {
  project: ProjectSlice;
  map: MapSlice;
  coverage: CoverageSlice;
  file: FileSlice;
  inspector: InspectorSlice;
  reviews: ReviewsSlice;
  toc: TocSlice;
  overlays: OverlaysSlice;
  preview: PreviewSlice;
  shell: ShellSlice;
  /** 編集画面のメインプレビュー状態（タイムライン画面用のプレビューは画面内で別途生成する）。 */
  stage: DeskStageSlice;
  /** 下部通知トーストと上段退避スタックの状態（app/notice-store.ts）。 */
  notice: NoticeSlice;
  /** 戻る・進むのナビゲーション履歴（app/nav-store.ts）。 */
  nav: NavSlice;
  /** ブックマークおよびブレークポイントの状態（app/marks-store.ts）。 */
  marks: MarksSlice;
}

/**
 * 編集画面用の拡張 StageSlice。再生制御設定（一時停止・ミュート・拡大・追従）の永続化オブジェクト controls と、
 * エディタカーソルとプレビューを連動させる制御状態を保持する（UI への更新通知には store.file.marksRev を使用）。
 */
export interface DeskStageSlice extends StageSlice {
  controls: StageControls;
  /**
   * プレイヤー進行への追従でカーソルを合わせた行と、その時点の実プレイ状態（プレビュー自体は該当行を表示済みのため再構築せず、
   * 状態パネル・到達ルート・演出フローの描画に使用する。別行への移動またはシナリオ編集時に解除）。
   */
  driven: { file: string; line: number; played: PlayedView | null } | null;
  /** 直近でプレビューに送信したページ（stage-show）の静的スイープ状態と到達ルート（実プレイ状態の合成ベースに使用）。 */
  base: StageBase | null;
  /** プレビューが現在ブレークポイント停止しているファイルと行番号（ガターの停止行ハイライト用）。 */
  stoppedAt: { file: string; line: number } | null;
}

/** 外枠シェルの状態 slice（app/state.ts。usecase と境界ツールが更新する）。 */
export interface ShellSlice {
  state: Accessor<ShellState>;
  /** シェル状態を更新する（どの項目も変化しなければ更新せず false を返す）。 */
  write(fn: (draft: ShellState) => void): boolean;
  /** 直近に書き込まれた最新の ShellState を同期取得する（描画反映前に読む手続き型コード用）。 */
  peek(): ShellState;
}

/** プレビュー利用可能言語一覧（先頭は原文で、2 言語以上のときのみセレクタを表示）と現在選択中の言語（"" は原文）。 */
export interface PreviewSlice {
  languages: Accessor<readonly string[]>;
  value: Accessor<string>;
  /** 利用可能言語一覧と初期選択言語をセットする。 */
  set(languages: readonly string[], value: string): void;
  /** プレビュー表示言語を切り替える。 */
  choose(value: string): void;
}

/** StudioStore がアプリ層から受け取るホスト機能インターフェース（横断検索、インスペクタ構築、オーバーレイ同期描画）。 */
export type StudioStoreHost = CheckStoreHost & InspectorStoreHost & OverlaysHost;

/** プロジェクト基本情報（GET /project）の状態 slice。 */
export interface ProjectSlice {
  /** 非同期プロジェクト情報（再取得失敗時は前回値を維持し、初回取得失敗時のみ例外を投げる）。 */
  data: SourceAccessor<ProjectInfo>;
  /** 手続き型コード用の現在プロジェクト情報参照（未取得時は null。テストや dev ハーネスからの直接書き換えも許容するプレーンオブジェクト）。 */
  peek(): ProjectInfo | null;
  /**
   * UI コンポーネント用の確定済みプロジェクト情報（未取得時は null）。
   * 非同期 memo の data を直接読むと再取得中にカーソル連動など他のリアクティブ計算まで保留されるため、シーン一覧等は解決ごとに更新されるこちらを購読する。
   */
  info: Accessor<ProjectInfo | null>;
  /** フェッチを行わずにプロジェクト情報を直接更新する（サーバー API の応答に最新の ProjectInfo が同梱されている場合に使用）。 */
  set(project: ProjectInfo): void;
  /** 変数一覧（GET /variables。⌘K パレットおよび状態パネルのシステム変数表示で使用）。 */
  variables: VariablesSlice;
  /** liminalia.json の extra 情報（GET /extra。用語集のルビ読みとフローチャートのシーンタイトル）。 */
  extra: ExtraSlice;
  /** インポート管理下のプロジェクトでこのセッション中に編集ロックを解除したファイル集合（永続化せず、再起動で読み取り専用に戻る）。 */
  unlocked: Accessor<ReadonlySet<string>>;
  /** 指定ファイルのロックが解除されているか同期判定する（unlock 直後でも最新状態を返す）。 */
  isUnlocked(file: string): boolean;
  unlock(file: string): void;
  /** パーツ挿入パネルのお気に入り一覧（.liminalia/studio.json 由来）。 */
  favorites: Accessor<readonly StudioFavorite[]>;
  peekFavorites(): readonly StudioFavorite[];
  setFavorites(list: readonly StudioFavorite[]): void;
  /** 外部変更に伴うプロジェクト全体リロード（studio/reload）の実行中フラグ（実行中はメニューと ⌘K の「更新」を無効化）。 */
  reloading: Accessor<boolean>;
  peekReloading(): boolean;
  setReloading(on: boolean): void;
}

/**
 * 初回要求までフェッチを遅延するゲート付き非同期データ slice（再取得失敗時は前回値を維持し、初回失敗時は例外を投げず null）。
 * 内部で購読維持 effect を持つため、untrack 下での参照ごとに再フェッチが走ることはない。
 */
export interface AskedSlice<T> {
  data: SourceAccessor<T | null>;
  /** 手続き型コード用の現在値参照（未取得時は null）。 */
  peek(): T | null;
  /** 初回フェッチのゲートを開く（初回のみ true を返す。同一 tick での旧値解決を避けるため usecase 側は続けて reload で待機する）。 */
  start(): boolean;
}

export interface VariablesSlice extends AskedSlice<VariableInfo[]> {
  /** シナリオ内で参照・代入されているシステム変数名の集合を返す（内容が不変なら同一 Set インスタンスを再利用）。 */
  usedSystem(): ReadonlySet<string>;
  /**
   * UI コンポーネント用の確定済み usedSystem（再取得完了後に usecase が settle で反映する。
   * 状態パネルがカーソル移動のたびに非同期保留で止まらないよう非同期 memo を分離している）。
   */
  used: Accessor<ReadonlySet<string>>;
  settle(): void;
}

/** ストーリーマップ（GET /map。フローチャート、シーン一覧の冒頭本文、エンディング集計で使用）の状態 slice。 */
export interface MapSlice {
  /** ストーリーマップの非同期 memo（初回参照時にフェッチし、再取得失敗時は前回値を維持、初回失敗時のみ例外を投げる）。 */
  data: SourceAccessor<StoryMap>;
  /** エンディング一覧項目（ストーリーマップと全ルートテスト結果から算出される非同期派生データ）。 */
  endings: Accessor<EndingItem[]>;
  /** 手続き型コード用の現在マップ参照（未取得時は例外を投げず null）。 */
  peek(): StoryMap | null;
  /** UI コンポーネント用の確定済みストーリーマップ（map/load・map/reload が更新。シーン一覧の冒頭本文や物語順ソートで使用）。 */
  shown: Accessor<StoryMap | null>;
  show(map: StoryMap): void;
}

/** 全ルートテスト結果（.liminalia/coverage.json の保存値および実行結果）の状態 slice。 */
export interface CoverageSlice {
  result: Accessor<CoverageResult | null>;
  /** ファイルごとの未到達行セット（未実行時は null。フローチャートの未到達シーン半透明表示やエンディング到達判定に使用）。 */
  unreached: Accessor<ReadonlyMap<string, ReadonlySet<number>> | null>;
  /** 手続き型コード用のカバレッジ結果即時参照と更新メソッド。 */
  peek(): CoverageResult | null;
  set(result: CoverageResult | null): void;
  /** 全ルートテストの実行中フラグ、途中経過、および直近のエラー（usecase が AbortController とともに更新を管理）。 */
  running: Accessor<boolean>;
  progress: Accessor<CoverageProgress | null>;
  failure: Accessor<string | null>;
  setRun(run: { running?: boolean; progress?: CoverageProgress | null; failure?: string | null }): void;
}

export function createStudioStore(api: Api, host: StudioStoreHost, shell: Partial<ShellState>, stage: { playerUrl?: string | undefined; controls: StageControls }, phoneLan = false): StudioStore {
  const [state, write, peek] = createShellState(shell);
  const coverage = coverageSlice();
  const project = projectSlice(api, phoneLan ? () => write(s => { s.phase = "reconnecting"; }) : undefined);
  const file = fileSlice(api);
  const checks = createCheckSlices(api, project, host);
  const toc = tocSlice({ files: () => project.info()?.files ?? null, check: checks.check.result, file: file.name, diagnostics: file.diagnostics, search: (opts) => host.search(opts) });
  return { project, map: mapSlice(api, coverage), coverage, file, inspector: inspectorSlice(host), reviews: reviewsSlice(), toc, overlays: overlaysSlice(host), preview: previewSlice(), shell: { state, write, peek }, stage: { ...stageSlice(stage.playerUrl), controls: stage.controls, driven: null, base: null, stoppedAt: null }, notice: noticeSlice(), nav: navSlice(), marks: marksSlice(), ...checks };
}

function previewSlice(): PreviewSlice {
  const [languages, setLanguages] = cell<readonly string[]>([]);
  const [value, setValue] = cell("");
  return {
    languages,
    value,
    set: (l, v) => {
      setLanguages([...l]);
      setValue(v);
    },
    choose: setValue,
  };
}

function coverageSlice(): CoverageSlice {
  const [result, setResult] = createSignal<CoverageResult | null>(null, { ownedWrite: true });
  const [running, setRunning] = createSignal(false, { ownedWrite: true });
  const [progress, setProgress] = createSignal<CoverageProgress | null>(null, { ownedWrite: true });
  const [failure, setFailure] = createSignal<string | null>(null, { ownedWrite: true });
  let current: CoverageResult | null = null;
  const unreached = createMemo(() => {
    const r = result();
    return r && !r.outdated ? new Map(r.files.map((f) => [f.file, new Set(f.unreached)] as const)) : null;
  });
  return {
    result,
    unreached,
    peek: () => current,
    set: (r) => {
      current = r;
      setResult(r);
    },
    running,
    progress,
    failure,
    setRun: (run) => {
      if (run.running !== undefined) setRunning(run.running);
      if (run.progress !== undefined) setProgress(run.progress);
      if (run.failure !== undefined) setFailure(run.failure);
    },
  };
}

function projectSlice(api: Api, waiting?: () => void): ProjectSlice {
  // set で直接置換でき refresh で再フェッチできる非同期データ源（再取得失敗時は前回値を返す）
  const [data, setData] = createSignal<ProjectInfo>(async (prev?: ProjectInfo) => {
    try {
      return await (prev === undefined && waiting ? phoneStartupRead(() => api.project(), waiting) : api.project());
    } catch (e) {
      if (prev !== undefined) return prev;
      throw e;
    }
  });
  // 手続き型コード用の確定値キャッシュ（再取得中は前回値を保持）
  let current: ProjectInfo | null = null;
  const [info, setInfo] = cell<ProjectInfo | null>(null);
  const [unlocked, setUnlocked] = createSignal<ReadonlySet<string>>(new Set());
  const [favorites, setFavorites, peekFavorites] = cell<readonly StudioFavorite[]>([]);
  const [reloading, setReloading, peekReloading] = cell(false);
  let unlockedNow: ReadonlySet<string> = new Set();
  createEffect(() => data(), {
    effect: (p) => {
      current = p;
      setInfo(p);
    },
    // 初回ロード失敗時のエラー画面切り替えは呼び出し元（app/assemble.ts）でハンドリングする
    error: () => undefined,
  });
  return {
    // refresh で再取得可能な SourceAccessor 型として公開する
    data: data as SourceAccessor<ProjectInfo>,
    peek: () => current,
    info,
    set: (p) => {
      current = p;
      setData(() => p);
    },
    variables: variablesSlice(api),
    extra: extraSlice(api),
    unlocked,
    isUnlocked: (file) => unlockedNow.has(file),
    unlock: (file) => {
      unlockedNow = new Set([...unlockedNow, file]);
      setUnlocked(unlockedNow);
    },
    favorites,
    peekFavorites,
    setFavorites,
    reloading,
    peekReloading,
    setReloading,
  };
}

/** 初回要求までフェッチしないゲート付き非同期 slice を生成する（例外時は前回値へフォールバック）。 */
export function askedSlice<T>(fetch: (prev: T | null) => Promise<T>): AskedSlice<T> {
  // usecase のどこからでも開けるよう ownedWrite 付きでゲート Signal を作成する
  const [wanted, setWanted] = createSignal(false, { ownedWrite: true });
  let started = false;
  // ゲートが開くまでは同期的に前回値（初期値 null）を返し、購読側コンポーネントを保留させない
  const data = createMemo((prev?: T | null): T | null | Promise<T | null> => {
    if (!wanted()) return prev ?? null;
    // フェッチ失敗時は前回値（初回なら null）を維持する
    return fetch(prev ?? null).catch(() => prev ?? null);
  });
  let current: T | null = null;
  createEffect(() => data(), {
    effect: (v) => {
      current = v;
    },
    error: () => undefined,
  });
  return {
    data,
    peek: () => current,
    start: () => {
      if (started) return false;
      started = true;
      setWanted(true);
      return true;
    },
  };
}

export interface ExtraSlice extends AskedSlice<ExtraConfig> {
  /** ルビ読みが定義されている用語集エントリ一覧を返す（ルビ付与機能用。未取得時は空配列）。 */
  rubyTerms(): RubyTerm[];
  /** シーン ID からフローチャート表示タイトルへのマップを返す（⌘K シーン検索でも使用）。 */
  flowTitles(): Record<string, string>;
}

function extraSlice(api: Api): ExtraSlice {
  const slice = askedSlice(async () => (await api.extra()).extra);
  /** 直近の extra オブジェクトから変換したキャッシュ（extra の参照が変わるまで再利用する）。 */
  let of: ExtraConfig | null | undefined;
  let made: { terms: RubyTerm[]; titles: Record<string, string> } = { terms: [], titles: {} };
  const derived = () => {
    const extra = slice.peek();
    if (extra !== of) {
      of = extra;
      const flowchart = extra?.flowchart;
      made = { terms: rubyTerms(extra?.glossary ?? []), titles: flowchart && typeof flowchart === "object" ? { ...flowchart.titles } : {} };
    }
    return made;
  };
  return { ...slice, rubyTerms: () => derived().terms, flowTitles: () => derived().titles };
}

function variablesSlice(api: Api): VariablesSlice {
  const slice = askedSlice(() => api.variables());
  let of: VariableInfo[] | null = null;
  let used: ReadonlySet<string> = new Set();
  const usedSystem = () => {
    const list = slice.peek();
    if (list === of) return used;
    of = list;
    const next = new Set((list ?? []).filter((v) => v.scope === "system" && v.writes.length + v.reads.length > 0).map((v) => v.path));
    if (next.size !== used.size || [...next].some((p) => !used.has(p))) used = next;
    return used;
  };
  const [shown, setShown, peekShown] = cell<ReadonlySet<string>>(used);
  return {
    ...slice,
    usedSystem,
    used: shown,
    settle: () => {
      const now = usedSystem();
      if (now !== peekShown()) setShown(now);
    },
  };
}

function mapSlice(api: Api, coverage: CoverageSlice): MapSlice {
  // プロジェクト情報より先にフェッチしないよう初回購読まで遅延する
  const data = createMemo(
    async (prev?: StoryMap) => {
      try {
        return await api.map();
      } catch (e) {
        if (prev !== undefined) return prev;
        throw e;
      }
    },
    { lazy: true },
  );
  const endings = createMemo(() => listEndings(data(), coverage.unreached()));
  const [shown, show] = cell<StoryMap | null>(null);
  return {
    data,
    endings,
    shown,
    show,
    peek: () => {
      try {
        return untrack(data);
      } catch {
        // 未取得（フェッチ中または初回取得失敗）の場合は null を返す
        return null;
      }
    },
  };
}
