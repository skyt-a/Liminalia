import type { SaveData, StageState, Value } from "@liminalia/runtime";

// ---- GET /sweep?file=…[&from=N][&to=M]（各行の実行状態スナップショット） ----
// from / to（行番号、両端を含む）を指定すると lines と after をその範囲のみに絞り込む（大規模ファイルでは全体が数 MB になるため）。
// 範囲指定時の stages は範囲内の after から参照される要素のみに絞り、インデックスを振り直す。
// リクエストが Accept-Encoding: gzip を含む場合は gzip 圧縮して返す。

/**
 * シナリオファイルの各行における実際のゲーム進行状態のスナップショット。
 * サーバー側でエントリポイントから対象ファイルへ到達するルート（選択履歴）を探索し、
 * 到達時点の状態から選択肢の選び方を変えて複数回実行しながら通過した各行の状態を記録する。
 * 本文・選択肢の行はそのページから再開可能なセーブデータ（lines）、コマンド行はその行を実行した直後の状態（after）を保持する。
 * クライアントはカーソル行（またはそれ以前で最も近い記録行）を参照してプレビューと状態インスペクタを更新する（持続演出トラックは GET /sweep/stage でファイル全体を取得）。
 */
export interface Sweep {
  file: string;
  /** スナップショット生成時点の対象ファイルのコンテンツハッシュ（変更検知用）。 */
  hash: string;
  /** 対象ファイルに到達する（最初のコマンドを実行する）までの選択ルート。entry ファイル自身の場合は空配列。 */
  route: RouteStep[];
  /**
   * 到達ルートの決定方法。
   * - "entry": エントリポイントから対象ファイルへ到達できた
   * - "file-start": 到達ルートが見つからなかったため、ファイル先頭から初期状態で実行した
   */
  how: "entry" | "file-start";
  /**
   * 通常のルート（エントリポイントから最初にこのファイルへ入るルート）では未到達となる行を対象に、
   * その行を通過するルートを再探索して生成した場合の対象行番号（route にはその到達ルートが入る）。
   */
  target?: number;
  /**
   * 全行の基準となる初期状態（ファイル進入時点＝最初のコマンド実行直前の変数と最終代入箇所）。
   * 変数が数百個ある大規模プロジェクトでは毎行に全変数を持たせると数十 MB に肥大化するため、
   * 各行はここからの差分のみを保持し、lineSave / lineAssigned で完全な状態に復元する。
   */
  base: {
    game: Record<string, Value>;
    temp?: Record<string, Value>;
    system?: Record<string, Value>;
    assigned: Record<string, Origin>;
    /** ファイル進入時点のステージ状態（「ここからテストプレイ」でファイル先頭から開始する際に使用。初期状態から単独実行した場合は未定義）。 */
    stage?: StageState;
  };
  /**
   * 各試行（run）においてファイル内で選択した選択肢の履歴。各行の状態は「どの試行の先頭何件分か」を参照する
   * （選択肢が多いファイルで毎行に全履歴を複製するのを避けるため。lineChoices で復元する）。
   */
  runs: RouteStep[][];
  /** 行番号 → その行の表示直前の状態（本文行・選択肢行のみ。未通過の行は含まれない）。 */
  lines: Record<number, LineState>;
  /**
   * 行番号 → コマンド行を実行した直後の状態。本文・選択肢以外の通過行（演出コマンド、@set、@if、ラベルなど）が対象
   * （@call や @define マクロ呼び出し行は呼び出し先から戻った時点、複数回通過した行は初回通過時点を記録）。
   * ステージ状態は重複排除して stages 配列のインデックスで参照する。
   */
  after: Record<number, AfterState>;
  /** after からインデックス参照される重複排除済みのステージ状態リスト。 */
  stages: StageState[];
}

/** GET /sweep/reach のレスポンス。sweep が null の場合、対象行への到達ルートが存在しない（"unreachable"）、時間切れ（"timeout"）、または中断（"cancelled"）を表す。 */
// "cancelled" は探索中に別の行の探索が始まった、ファイルが更新された、またはリクエストが切断されたため中断したことを表す。
export type SweepReach = { sweep: Sweep } | { sweep: null; reason: "unreachable" | "timeout" | "cancelled" };

export interface RouteStep {
  file: string;
  line: number;
  /** 選択した選択肢のインデックス（0 始まり）と表示テキスト。 */
  option: number;
  text: string;
}

/** 変数に値を代入したシナリオ位置。 */
export interface Origin {
  file: string;
  line: number;
}

export interface LineState {
  /**
   * その行の表示直前から再開するためのセーブデータ（プレイヤーに渡すと該当ページがゲーム本編と同じ状態で表示される）。
   * ただし save.game には Sweep.base.game から変化した変数のみが入っているため、プレイヤーに渡す際は lineSave で全変数を復元すること。
   * ステージ状態は save.stage、ゲーム変数は lineSave(sweep, state).game から参照する。
   */
  save: SaveData;
  /** Sweep.base.game に存在していたがこの行までに削除された変数名一覧（@clear-vars など）。 */
  unset?: string[];
  temp: Record<string, Value>;
  /** 変数パス（例: "game.trust"）→ 最終代入箇所のマップ。Sweep.base.assigned からの変更分のみ保持する（lineAssigned で全体を復元）。 */
  assigned: Record<string, Origin>;
  /** この行に到達するまでにファイル内で選択した選択肢の位置（Sweep.runs[run] の先頭 count 件）。 */
  choices: { run: number; count: number };
}

/**
 * コマンド行を実行した直後の状態。変数・代入元・選択履歴は LineState と同様に Sweep.base / Sweep.runs からの差分で保持する
 * （afterGame / lineAssigned / lineChoices で全体を復元）。テキスト表示ページではないためプレビュー描画には stage-still を使用する。
 */
export interface AfterState {
  /** Sweep.stages 配列内のインデックス。 */
  stage: number;
  /** コマンド実行前後のランタイム位置情報（ステージ状態とゲーム変数は既存のテーブルから復元する）。 */
  before?: { save: Omit<SaveData, "stage">; stage: number; unset?: string[] };
  next?: Omit<SaveData, "stage" | "game">;
  /** Sweep.base.game から変化したゲーム変数の差分。 */
  game: Record<string, Value>;
  unset?: string[];
  temp: Record<string, Value>;
  assigned: Record<string, Origin>;
  choices: { run: number; count: number };
}

/** コマンド行実行直後の全ゲーム変数を復元して返す。 */
export function afterGame(sweep: Pick<Sweep, "base">, state: AfterState): Record<string, Value> {
  const game: Record<string, Value> = { ...sweep.base.game, ...state.game };
  for (const name of state.unset ?? []) delete game[name];
  return game;
}

/** コマンド行実行直後の状態から再開するための SaveData を構築する。 */
export function afterSave(sweep: Pick<Sweep, "base" | "stages">, state: AfterState): SaveData | undefined {
  const stage = sweep.stages[state.stage];
  return stage && state.next ? { ...state.next, stage, game: afterGame(sweep, state) } : undefined;
}

/** 差分形式の LineState からプレイヤーに渡せる完全な SaveData を復元する。 */
export function lineSave(sweep: Pick<Sweep, "base">, state: LineState): SaveData {
  const game: Record<string, Value> = { ...sweep.base.game, ...state.save.game };
  for (const name of state.unset ?? []) delete game[name];
  return { ...state.save, game };
}

/** この行に到達するまでにファイル内で選択した選択肢の履歴を復元する。 */
export function lineChoices(sweep: Pick<Sweep, "runs">, state: Pick<LineState, "choices">): RouteStep[] {
  return (sweep.runs[state.choices.run] ?? []).slice(0, state.choices.count);
}

/** 差分形式の変数代入元マップを完全なマップに復元する。 */
export function lineAssigned(sweep: Pick<Sweep, "base">, state: Pick<LineState, "assigned">): Record<string, Origin> {
  return { ...sweep.base.assigned, ...state.assigned };
}

// ---- GET /sweep/stage?file=（持続演出トラック） ----
// Sweep と同じ実行経路で、ファイル全体の各行における持続演出状態（背景、BGM、ループ SE、立ち絵）のみを返す。
// 同一の状態は states 配列に重複排除して格納する。Accept-Encoding: gzip 対応時は gzip 圧縮して返す。

export interface StageTrack {
  file: string;
  /** 生成時点の対象ファイルのコンテンツハッシュ。 */
  hash: string;
  how: Sweep["how"];
  /** ファイル内で出現する重複排除済みの持続演出状態リスト。 */
  states: StageMarks[];
  /** 行番号 → states 配列のインデックス（Sweep.lines と同じ行のみ記録）。 */
  lines: Record<number, number>;
}

/** 1 行時点でのステージ上の持続演出状態。 */
export interface StageMarks {
  /** 背景画像のパス（backgrounds からの相対パス）。 */
  background: string | null;
  bgm: { file: string; volume: number; loop: boolean } | null;
  /** チャンネル名 → ループ再生中の効果音情報。 */
  loopingSe: Record<string, { file: string; volume: number }>;
  /** キャスト ID → 表示中の立ち絵情報（登場順）。 */
  sprites: Record<string, { variant: string; appearance: string; at: string; flip: boolean }>;
}
