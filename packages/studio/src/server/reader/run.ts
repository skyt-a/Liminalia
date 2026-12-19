import { providerStopReason, type ConsultSession } from "@liminalia/agents";
import type { PromptAttachment } from "@liminalia/editor/agent-types";
import { PLAYTEST_DEFAULT_MAX_RETRIES, PLAYTEST_MAX_RETRIES_LIMIT, type PlaytestGoalStrategy, type PlaytestMode } from "@liminalia/editor/playtest-types";
import { DEFAULT_AVOID_ENDINGS, endingMatches, endingRef, type StoryMap } from "@liminalia/lang";
import { Runtime, type RunResult, type RuntimeOptions, type SaveData, type StageState } from "@liminalia/runtime";
import { safeJson } from "../../model/lim-lines.ts";
import { stillOf } from "../../model/playtest-still.ts";
import { backGuide, type BackGuide } from "./back-guide.ts";
import { MemoBook, type ReadMemo, type ReadMemoEdit } from "./memo.ts";
export type { ReadMemo, ReadMemoEdit } from "./memo.ts";
import { buildAccumulatedHandoff } from "../playtest/notes.ts";
import { choosePrompt, chooseAgainPrompt, finalPrompt, formatPages, handoffPrompt, lookNote, MEMO_TOOLS_NOTE, parseChoice, parseFinal, parseSummary, parseTurn, readPrompt, rejoinPrompt, retryPrompt, summaryPrompt, type FinalAnswer, type Handoff, type Reaction } from "./prompt.ts";
import { ReaderHost, type HostMark, type ReadOption, type ReadPage } from "./reader-host.ts";
import { solveGoalRoute, type SolvedRoute } from "./route-solver.ts";

/**
 * AI テストプレイ 1 回分の実行エンジン。作品をヘッドレス実行し、一定文字数の区切りおよび選択肢ごとに AI 読者（読み取り専用の相談セッション）へ渡す。
 * AI 読者が選んだ選択肢に従って進行し、完走後に作品全体の総評を取得する（文字数上限はなく作品の終端まで読み通す）。
 * コンテキストが長くなったら AI 読者自身にここまでの要約と未解決予想を書かせ、新規セッションへ引き継いで継続する。
 * バッドエンド（回避対象エンディング）に到達した場合は選択肢時点のセーブデータをロードし、未試行の選択肢を選び直す。
 * 既存レコードからの再開時（`resume`）は、記録済みの選択列とやり直し履歴を AI 呼び出しなしで高速リプレイし、未応答ページの直後から再開する。
 * 停止条件は無限ループ検知（新規行なし・ページなしステップ超過・本文なし選択肢ループ）またはエラー発生時のみ。
 * 画面共有モード（`look`）有効時は、ステージ変化のあったページや選択肢直前のスクリーンショットを撮影してプロンプトに添付する。
 */

export interface ReadLimits {
  /** 1 区切りあたりにまとめて読ませる目標文字数。 */
  chunk: number;
  /** AI への 1 回の問い合わせあたりのタイムアウト（ミリ秒）。 */
  turn: number;
  /** 新規行を通過しないまま連続して許容する最大ページ数（超過時はループ停止）。 */
  idle: number;
  /** ページ表示なしで連続実行を許容する最大ステップ数（超過時はループ停止）。 */
  steps: number;
  /**
   * 1 回のテストプレイ全体で許容する最大ランタイムステップ数（`Runtime` の `maxSteps`、超過時はループ停止）。
   * 長編を完走できる十分な大きさを確保しつつ、ステップカウンタを通らない特殊なプラグイン画面ループ等でも有限回で停止させる。
   */
  maxSteps: number;
  /** 1 セッションあたりの累積送受信文字数の目安（これを超えたら次の区切りで新規セッションへ引き継ぐ）。 */
  talk: number;
  /** ストリーミング応答開始後に次のチャンクが届かなくなる無通信タイムアウト（ミリ秒、超過時は通信スタックとみなしてリトライ）。 */
  stall: number;
  /** ストリーミング中断やタイムアウト時にリトライする最大回数（超過時は失敗終了）。 */
  retries: number;
  /** リトライ前の基本待機時間（ミリ秒、試行回数に比例して線形バックオフ）。 */
  retryWait: number;
  /** 中断シグナル送信後にセッション終了応答を待つ猶予時間（ミリ秒、超過時はセッションを破棄して新規セッションに切り替える）。 */
  grace: number;
  /** 1 回のテストプレイ全体での AI 問い合わせ総数の上限（循環構造や巨大分岐での無制限リクエスト暴走を防止）。 */
  maxAsks: number;
  /** 連続する AI 問い合わせ間に挟むクールダウン待機時間（ミリ秒、0 なら待機なし）。 */
  turnGap: number;
}

export const READ_LIMITS: ReadLimits = { chunk: 3000, turn: 4 * 60_000, idle: 1000, steps: 1_000_000, maxSteps: 5_000_000, talk: 60_000, stall: 90_000, retries: 3, retryWait: 15_000, grace: 15_000, maxAsks: 400, turnGap: 0 };

/** 1 ターンに添付するスクリーンショットの最大枚数（選択肢直前の画面を含む）。 */
export const LOOK_PER_TURN = 3;
/** スクリーンショット 1 枚をセッション文字数予算（`ReadLimits.talk`）上で換算する文字数。 */
const LOOK_TALK = 1500;

/** セッション再接続時にプロンプトへ再掲する直近既読ページの最大文字数（それ以前は引き継ぎ要約に委ねる）。 */
const REJOIN_PAGES_MAX = 20_000;

/** セッション引き継ぎ記録 1 件。`after` は引き継ぎ時点の読了ページ数、`choices` は同時点の選択回数。 */
export type ReadHandoff = Handoff & { after: number; choices: number };

/** 選択肢プロンプトおよびセッション引き継ぎ冒頭に埋め込む読書メモの最大文字数（MCP ツール併用時は短めに抑える）。 */
const MEMO_CHOICE_CHARS = 2500;
const MEMO_HANDOFF_CHARS = 6000;
/** 同一箇所の選択肢に再到達した際に提示する過去選択履歴の最大件数。 */
const EARLIER_MAX = 6;

/** AI 読者との会話セッション型（読み取り専用相談セッション、`images` は画像添付対応可否）。 */
export type ReaderSession = Pick<ConsultSession, "ask" | "close" | "images" | "tools">;

/** 画面共有用の撮影インターフェース。`shoot` は本文復元済みのステージ状態を JPEG として撮影する（失敗時は例外）。 */
export interface ReadLook {
  shoot(stage: StageState): Promise<Uint8Array>;
}

/** 画面共有モードからテキストのみへフォールバックした理由（`shot`: 撮影失敗、`agent`: エージェント側が画像非対応）。 */
export type ReadScreenNote = "shot" | "agent";

/**
 * 区切り内のページ群からスクリーンショットを添付する代表ページを選出する。直前送信時（`last`）からステージが変化したページを対象とし、
 * `max` 枚を超える場合は先頭と末尾を含めて均等に間引く（ステージスナップショットがないページや `exclude` 対象ページは除外）。
 */
export function lookPages(pages: readonly ReadPage[], last: number | null, max = LOOK_PER_TURN, exclude?: (page: ReadPage) => boolean): ReadPage[] {
  const changed: ReadPage[] = [];
  let prev = last;
  for (const p of pages) {
    if (p.scene === undefined) continue;
    if (exclude?.(p)) continue;
    if (p.scene !== prev) changed.push(p);
    prev = p.scene;
  }
  if (changed.length <= max) return changed;
  if (max <= 1) return changed.slice(0, Math.max(0, max));
  return Array.from({ length: max }, (_, i) => changed[Math.round((i * (changed.length - 1)) / (max - 1))]!);
}

export interface ReadChoice {
  /** 選択肢出現の直前に読了していたページ番号（冒頭いきなり選択肢の場合は 0）。 */
  after: number;
  file: string;
  line: number;
  options: string[];
  picked: number;
  reason: string;
  /** AI の応答から有効な選択肢番号を読み取れず、選択可能な先頭項目へフォールバックしたことを示すフラグ。 */
  fallback?: boolean;
  /** 全選択肢が同一遷移先（`ファイル#ラベル`）へ進む冗長分岐であることを示す機械検出メモ（AI 読者の反応ではない）。 */
  same?: string;
  /** この選択肢で AI 読者に直前画面のスクリーンショットを添付したことを示すフラグ。 */
  seen?: true;
  /** 指定エンディング到達モードのルートソルバーにより自動選択された選択肢であることを示すフラグ。 */
  guided?: true;
}

export interface ReadTurn {
  /** このターンで送信した先頭・末尾ページ番号（ページ送信なしのターンの場合は `from > to`）。 */
  from: number;
  to: number;
  /** このターン時点の継続読書意欲（0〜4、パース不能時は null）。 */
  interest: number | null;
  /** AI の応答 JSON をパースできなかったターンであることを示すフラグ。 */
  unread?: boolean;
}

export type PlacedReaction = Reaction & { file: string; line: number };

/** 現在 AI 応答を待機中のターン情報（送信ページ群および選択肢位置）。 */
export interface ReadPending {
  pages: ReadPage[];
  choice: { file: string; line: number } | null;
  /** 最終総評を問い合わせ中であることを示すフラグ。 */
  final?: true;
  /** セッション引き継ぎ要約を生成中であることを示すフラグ。 */
  handoff?: true;
}

/** 実行中のリアルタイム進行スナップショット（ターン送信時・応答受信時に通知。呼び出し側は必要に応じてコピーして保持する）。 */
export interface ReadLive {
  pages: readonly ReadPage[];
  /** ステージスナップショット配列（`ReadPage.scene` で参照、追記専用で既存要素は不変）。 */
  scenes: readonly StageState[];
  reactions: readonly PlacedReaction[];
  choices: readonly ReadChoice[];
  turns: readonly ReadTurn[];
  handoffs: readonly ReadHandoff[];
  retries: readonly ReadRetry[];
  /** 現在の読書メモ一覧と、時系列のメモ編集イベントログ。 */
  memo: readonly ReadMemo[];
  memoLog: readonly ReadMemoEdit[];
  pending: ReadPending | null;
}

/** 明示的な終了コマンドで到達したエンディング情報（`bad` は回避・やり直し対象エンディングに該当したことを示す）。 */
export interface ReadEnding {
  kind: string;
  title?: string;
  bad?: true;
  /** 目標エンディング指定モードで目標以外のエンディングに到達したことを示すフラグ（`bad` も同時に立ち選択肢へ巻き戻る）。 */
  missed?: true;
}

/** バッドエンドからの巻き戻しリトライ記録 1 件。 */
export interface ReadRetry {
  /** バッドエンド到達時点で読了していたページ番号（タイムライン上でこのページの直後に表示）。 */
  after: number;
  /** バッドエンド到達時点までの選択回数（同一ページ後の選択肢との前後順序を保持）。 */
  choices: number;
  ending: ReadEnding;
  /** エンディングコマンドのシナリオ位置。 */
  at: { file: string; line: number } | null;
  /** 巻き戻った先の選択肢番号（`choices` 配列内の添字）。 */
  back: number;
}

export interface ReadThroughResult {
  /** 実行終了ステータス（`done`: 完走または自然停止、`loop`: 無限ループ停止、`cancelled`: 中断、`failed`: エラー）。 */
  status: "done" | "loop" | "cancelled" | "failed";
  /** ループ停止が発生したシナリオ位置。 */
  loop?: { file: string; line: number };
  error?: string;
  /** 1 回の問い合わせタイムアウト超過による失敗か（UI 側でタイムアウト専用メッセージを表示する用）。 */
  timeout?: true;
  pages: ReadPage[];
  scenes: StageState[];
  reactions: PlacedReaction[];
  choices: ReadChoice[];
  turns: ReadTurn[];
  handoffs: ReadHandoff[];
  retries: ReadRetry[];
  memo: ReadMemo[];
  memoLog: ReadMemoEdit[];
  /** 明示的な終了コマンドで終わった場合のエンディング情報（自然停止やループ停止時は null）。 */
  ending: ReadEnding | null;
  /** 保存履歴からの再開時に既存記録の末尾まで正常にリプレイ追いつきできたか（途中で乖離・失敗した場合は false）。 */
  caughtUp?: boolean;
  final: FinalAnswer | null;
  ms: number;
}

/**
 * 保存履歴からの再開用データ（応答確定済み時点までのページ・反応・選択肢・ターン・引き継ぎ・リトライ記録）。
 * エントリから選択・リトライ履歴どおりに高速リプレイし、記録末尾の次から AI 問い合わせを再開する（途中でページや選択肢が記録と乖離したら中断）。
 */
export interface ReadResume {
  pages: ReadPage[];
  /** 元レコードのステージスナップショット配列（`pages` の `scene` 番号に対応）。 */
  scenes: StageState[];
  reactions: PlacedReaction[];
  choices: ReadChoice[];
  turns: ReadTurn[];
  handoffs: ReadHandoff[];
  retries: ReadRetry[];
  /** 復元する読書メモと編集イベント履歴（旧形式のレコードでは省略）。 */
  memo?: ReadMemo[];
  memoLog?: ReadMemoEdit[];
  /** 元レコードが既に完走して総評まで取得済みだったか（リプレイで同じくそのまま終了した場合は追加の AI 問い合わせを行わない）。 */
  ended?: boolean;
}

export interface ReadThroughRun {
  /** 新規 AI 読者セッションを開くファクトリ（初回および引き継ぎごとに呼ばれ、クローズはこの関数側が担う）。 */
  open(): Promise<ReaderSession>;
  loadSource(file: string): Promise<string>;
  loadData?(name: string): Promise<unknown>;
  /** プロジェクトのランタイム設定（`projectRuntimeOptions`）。 */
  runtime: RuntimeOptions;
  /** プレイ開始地点（`ファイル` または `ファイル#ラベル`、再開時のリプレイもここから開始する）。 */
  start: string;
  /** 再開実行時の既存履歴データ。 */
  resume?: ReadResume;
  /** 巻き戻してやり直す対象とするエンディング条件一覧（`@liminalia/lang` の `endingMatches` 形式、省略時は `DEFAULT_AVOID_ENDINGS`）。 */
  avoidEndings?: readonly string[];
  /** シナリオ分岐マップ（バッドエンド時にトラップ分岐元の選択肢を特定する `back-guide.ts` で使用、省略時は直近の選択肢へ戻る）。 */
  map?: StoryMap;
  /**
   * 目標エンディングシーン ID（StoryMap 上のノード ID）。それ以外の明示エンディングに到達した場合はバッドエンドと同様に選択肢へ戻ってやり直す。
   * StoryMap に存在しない ID は無視され、StoryMap 未指定時はファイル名で照合する。
   */
  goal?: string;
  /** テストプレイモード（`blind`: 初見プレイ、`goal`: 指定エンディング到達。省略時は `goal` 指定の有無で決定）。 */
  mode?: PlaytestMode;
  /** 指定エンディングモード時の選択戦略（`fixed`: 全分岐をソルバー解に固定、`hybrid`: 必須分岐のみ自動誘導し残りは AI 自由選択）。 */
  goalStrategy?: PlaytestGoalStrategy;
  /** 初見プレイモードにおけるバッドエンド巻き戻しの上限回数（0 でやり直しなし、省略時は `PLAYTEST_DEFAULT_MAX_RETRIES`）。 */
  maxRetries?: number;
  /** 全シナリオ本文マップ（静的 `@set` 依存解析およびヘッドレスルートソルバーで使用）。 */
  sources?: ReadonlyMap<string, string>;
  /** 読書メモ MCP（`memo-mcp.mjs`）と受け渡しする一時 JSON ファイルパス（ツール有効セッションで問い合わせ前後に読み書きする）。 */
  memoFile?: string;
  limits?: Partial<ReadLimits>;
  signal?: AbortSignal;
  /** ターン送信・応答受信ごとのリアルタイム進捗コールバック（再開時はリプレイ追いつき完了後から発火）。 */
  onLive?(live: ReadLive): void;
  /** 再開時のリプレイ追いつき完了コールバック（`ended: true` はリプレイのみで作品終端まで到達し追加質問がない場合）。 */
  onCaughtUp?(ended: boolean): void;
  /** 画面共有用の撮影ハンドラ（エージェントが画像非対応または撮影失敗時はテキストのみへ切り替え `onScreenNote` で通知する）。 */
  look?: ReadLook;
  /** スクリーンショット撮影・添付を除外するページか判定するフィルタ関数。 */
  screenExclude?: (page: ReadPage) => boolean;
  /** 一時停止中の場合に再開またはキャンセルされるまで待機するフック。 */
  waitIfPaused?: () => Promise<void>;
  onScreenNote?(note: ReadScreenNote): void;
}

class Cancelled extends Error {}
class Timeout extends Error {}
/** 再開リプレイ中にページや選択肢が記録と一致しなくなったことを表す内部例外。 */
class Diverged extends Error {}

/**
 * 選択肢通過時点の巻き戻し用チェックポイント。`choice` は `choices` 配列内の記録番号、`tried` は試行済み選択肢インデックス集合、
 * `same` は全選択肢が同一遷移先へ進む分岐（選び直しても結果が変わらないため巻き戻し対象外）。
 */
interface Mark {
  save: SaveData;
  host: HostMark;
  at: { file: string; line: number } | null;
  /** 選択肢出現直前に読了していたページ番号（冒頭選択肢なら 0、巻き戻し時の直前画面撮影に使用）。 */
  before: number;
  options: ReadOption[];
  choice: number;
  tried: Set<number>;
  same: boolean;
  /** チェックポイント作成時点のステップ通し番号（`back-guide.ts` 連携用）。 */
  step?: number;
}

/** JSON パース不能な応答がこの回数連続したらエージェント異常とみなして中断する上限。 */
const UNREADABLE_MAX = 3;

/** 認証切れ・利用枠上限・アカウント制限などの致命的プロバイダエラーを判定する（該当時はリトライせず即時停止）。 */
function accessError(detail: string): string | null {
  return providerStopReason(detail)?.message ?? null;
}

/** 単発問い合わせの結果型（`dead` は中断シグナル送信後もセッションが応答せずハングしたことを表す）。 */
type AskAttempt = { text: string; reason: "done" | "cancelled" | "failed" | "refused" | "limit" | "dead"; error?: string };

/** 指定ミリ秒待機する（AbortSignal 発火時は即座に解除）。 */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((done) => {
    if (signal?.aborted) return done();
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal?.addEventListener("abort", end);
  });
}

/** プロンプト末尾にスクリーンショット注記があれば連結する。 */
const withLook = (prompt: string, note: string): string => (note ? `${prompt}\n\n${note}` : prompt);

/** 引き継ぎ要約が空だった場合のフォールバック値（空でも新規セッションへの切り替え自体は続行する）。 */
const NO_HANDOFF: Handoff = { summary: "", feeling: "", guesses: [], best: null, worst: null };

export async function readThrough(o: ReadThroughRun): Promise<ReadThroughResult> {
  const limits = { ...READ_LIMITS, ...o.limits };
  const began = Date.now();
  const from = o.resume;
  const seen = new Set<number>((from?.pages ?? []).map((p) => p.n));
  const reactions: PlacedReaction[] = [...(from?.reactions ?? [])];
  const choices: ReadChoice[] = [...(from?.choices ?? [])];
  const turns: ReadTurn[] = [...(from?.turns ?? [])];
  const handoffs: ReadHandoff[] = [...(from?.handoffs ?? [])];
  const book = new MemoBook(from?.memo ?? [], from?.memoLog ?? []);
  /** 読書メモ MCP ツールの案内文を既に送信済みのセッション集合。 */
  const noted = new WeakSet<ReaderSession>();
  let pending: ReadPending | null = null;
  let session: ReaderSession | null = null;
  /** 現セッションでの累積送受信文字数と問い合わせ回数。 */
  let talked = 0;
  let asked = 0;
  const retries: ReadRetry[] = [...(from?.retries ?? [])];
  const avoid = o.avoidEndings ?? DEFAULT_AVOID_ENDINGS;
  /** 次回の問い合わせプロンプト冒頭に付与する引き継ぎプレフィックス（再開時はリプレイ追いつき完了時点で構築）。 */
  let prefix: string | null = null;
  /** 現セッションが前セッションからの引き継ぎで開始されたか（次回の要約時に引き継ぎ分も統合させる用）。 */
  let carried = false;
  /** 区切り開始時に新規セッションへの引き継ぎを予約した時点の送信済みページ数。 */
  let turnover: { pages: number } | null = null;
  /** 再開リプレイ中フラグと、リプレイ消化済みの選択回数・リトライ回数。 */
  let replaying = from !== undefined;
  let replayed = 0;
  let replayedRetries = 0;
  /** 通過した選択肢チェックポイントのスタック（巻き戻し時は戻り先より後ろのエントリを破棄）。 */
  const marks: Mark[] = [];
  /** 直近のバッドエンドから巻き戻った対象のチェックポイントと結末情報（直後の再選択プロンプト生成用）。 */
  let again: { mark: Mark; ending: ReadEnding } | null = null;
  /** 現在スクリーンショット添付が有効か（非対応・撮影失敗で false へ降格）と、現セッションで最後に送信したステージ番号。 */
  let looking = o.look !== undefined;
  let lastLook: number | null = null;

  /** バッドエンド時の戻り先推定ガイド（StoryMap がある場合のみ初回エンディング判定時に遅延構築）。 */
  let guide: BackGuide | null = null;
  /** 指定エンディングモードで事前計算したヘッドレス到達ルートと現在の参照カーソル位置。 */
  let solvedRoute: SolvedRoute | null = null;
  let solvedCursor = 0;
  /** 同一箇所（`file:line`＋選択肢文言）の誤答ループで既に試したインデックス記録（連続巻き戻し時に同じ誤答を除外する用）。 */
  let repeatSpot: { key: string; tried: Set<number> } | null = null;
  const reader: ReaderHost = new ReaderHost(
    { loadSource: o.loadSource, ...(o.loadData ? { loadData: o.loadData } : {}) },
    {
      begin: () => begin(),
      read: (pages) => read(pages),
      choose: (pages, options, at, same) => choose(pages, options, at, same),
    },
    { chunk: limits.chunk, idle: limits.idle, steps: limits.steps },
  );
  const runtime = new Runtime(reader, {
    ...o.runtime,
    onError: "continue",
    maxSteps: limits.maxSteps,
    onStep: (at) => {
      o.runtime.onStep?.(at);
      reader.step(at);
      guide?.step(at);
    },
  });
  reader.onLimit = () => runtime.stop();
  reader.where = () => runtime.at;
  // 高速リプレイ中はステージスナップショットを重複記録せず、追いつき完了後から記録を有効化する
  if (!replaying) reader.stageNow = () => runtime.state.stage;
  reader.endingOf = (name, args) => (runtime.registry.get(name)?.ends === true ? endingRef(args.ending, args.title, runtime.endingKinds) : null);
  if (from) {
    const target = from.pages.at(-1) ?? null;
    const afterLastChoice = from.choices.length > 0 ? from.pages.length - from.choices.at(-1)!.after : from.pages.length;
    const samePage = (a: ReadPage, b: ReadPage): boolean => {
      if (a.file !== b.file) return false;
      if (a.line === b.line) return true;
      const at = a.text.trim();
      const bt = b.text.trim();
      return at !== "" && at === bt;
    };
    reader.replayDone = (lastPage, count) => {
      if (replayed < from.choices.length || replayedRetries < from.retries.length) return false;
      if (!target) return count >= from.pages.length;
      if (!lastPage) return false;
      // 前章の編集でページ数が前後している場合でも、最終ページのファイル・行番号または本文が一致すれば追いつき候補とする
      if (samePage(lastPage, target)) {
        const sinceChoice = from.choices.length > 0 ? count - replayedChoicePages : count;
        if (Math.abs(sinceChoice - afterLastChoice) <= Math.max(20, Math.ceil(afterLastChoice * 0.25))) return true;
      }
      // 通しページ数とファイル名が一致していれば軽微な台詞修正があっても追いついたとみなす
      if (count === from.pages.length && lastPage.file === target.file) return true;
      return false;
    };
    reader.onCaughtUp = () => catchUp();
  }

  const live = () => {
    if (!replaying) o.onLive?.({ pages: reader.readPages, scenes: reader.scenes, reactions, choices, turns, handoffs, retries, memo: book.items, memoLog: book.log, pending });
  };
  /** 一時停止中であれば解除またはキャンセルまで待機する。 */
  const checkPause = async (): Promise<void> => {
    if (o.signal?.aborted) throw new Cancelled();
    if (o.waitIfPaused) await o.waitIfPaused();
    if (o.signal?.aborted) throw new Cancelled();
  };
  /** 画面共有モードを無効化してテキストのみへ切り替え、初回のみ理由を通知する。 */
  const stopLooking = (note: ReadScreenNote) => {
    if (!looking) return;
    looking = false;
    o.onScreenNote?.(note);
  };
  /** 新しい AI 読者セッションを開き、エージェントが画像非対応であればテキストのみへフォールバックする。 */
  const openSession = async (): Promise<ReaderSession> => {
    const s = await o.open();
    if (looking && s.images !== true) stopLooking("agent");
    return s;
  };
  /**
   * 今回の区切りに添付するスクリーンショット群を撮影する（画面共有モード時のみ）。`choice` は選択肢直前の画面に使うページ。
   * 撮影できたページには `seen` を立て、途中で撮影失敗した場合はテキストのみへ降格して撮影済み分のみ添付する。
   */
  const shots = async (pages: readonly ReadPage[], choice: ReadPage | null): Promise<{ files: PromptAttachment[]; note: string; choice: boolean }> => {
    const look = o.look;
    if (!looking || !look) return { files: [], note: "", choice: false };
    const exclude = o.screenExclude;
    const choicePage = choice && !exclude?.(choice) ? choice : null;
    // セッションが未起動なら先に開いて画像対応可否を確認し、非対応なら撮影自体をスキップする
    session ??= await openSession();
    if (!looking) return { files: [], note: "", choice: false };
    const want: { page: ReadPage; asPage: boolean; asChoice: boolean }[] = lookPages(pages, lastLook, choicePage?.scene !== undefined ? LOOK_PER_TURN - 1 : LOOK_PER_TURN, exclude).map((page) => ({ page, asPage: true, asChoice: false }));
    if (choicePage?.scene !== undefined) {
      const tail = want.at(-1);
      if (tail?.page === choicePage) tail.asChoice = true;
      else want.push({ page: choicePage, asPage: pages.at(-1) === choicePage, asChoice: true });
    }
    const taken: typeof want = [];
    const files: PromptAttachment[] = [];
    for (const x of want) {
      const scene = reader.scenes[x.page.scene!];
      if (!scene) continue;
      let jpeg: Uint8Array;
      try {
        jpeg = await look.shoot(stillOf(scene, x.page));
      } catch (e) {
        console.warn(`スクリーンショットを撮れないので、文だけで続けます: ${e instanceof Error ? e.message : String(e)}`);
        stopLooking("shot");
        break;
      }
      if (o.signal?.aborted) throw new Cancelled();
      taken.push(x);
      files.push({ name: `page-${x.page.n}.jpg`, kind: "image", mimeType: "image/jpeg", bytes: jpeg.byteLength, data: Buffer.from(jpeg).toString("base64") });
      lastLook = x.page.scene!;
    }
    if (taken.length === 0) return { files: [], note: "", choice: false };
    for (const x of taken) if (x.asPage) x.page.seen = true;
    live();
    return { files, note: lookNote(taken.map((x) => ({ page: x.page.n, ...(x.asChoice ? { choice: true } : {}) }))), choice: taken.some((x) => x.asChoice) };
  };
  /** AI 問い合わせ開始時に応答待ち状態（UI 上の「思考中」表示）を更新・通知する。 */
  const sending = (pages: readonly ReadPage[], choice: { file: string; line: number } | null, final = false) => {
    pending = { pages: [...pages], choice, ...(final ? { final: true as const } : {}) };
    live();
  };
  /**
   * セッションへ 1 回プロンプトを送信する。全体タイムアウトまたはストリーミング途中の無通信スタック発生時は中断して `cancelled` を返し、
   * 中断後も猶予時間内に応答が返らなければ `dead`（ハング）として切り離す。
   */
  const askOnce = (current: ReaderSession, text: string, files: readonly PromptAttachment[]): Promise<AskAttempt> =>
    new Promise<AskAttempt>((resolve) => {
      const ac = new AbortController();
      let settled = false;
      let stall: ReturnType<typeof setTimeout> | undefined;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const finish = (r: AskAttempt) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(stall);
        clearTimeout(grace);
        o.signal?.removeEventListener("abort", stop);
        resolve(r);
      };
      const stop = () => {
        if (ac.signal.aborted) return;
        ac.abort();
        grace = setTimeout(() => finish({ text: "", reason: "dead" }), limits.grace);
      };
      // ストリーミングチャンクが届くたびに無通信スタック検知タイマーをリセットする
      const moved = () => {
        clearTimeout(stall);
        stall = setTimeout(stop, limits.stall);
      };
      o.signal?.addEventListener("abort", stop);
      const timer = setTimeout(stop, limits.turn);
      current.ask(text, { expectJson: true, signal: ac.signal, onProgress: moved, ...(files.length > 0 ? { attachments: files } : {}) }).then(finish, (e: unknown) => finish({ text: "", reason: "failed", error: e instanceof Error ? e.message : String(e) }));
    });
  /**
   * セッション再接続や履歴再開（`resumed`）時に新セッション冒頭へ渡す文脈復元プロンプトを構築する（直近引き継ぎ要約＋それ以降の応答済みページ）。
   */
  const recall = (before: number, resumed: boolean): string => {
    const h = handoffs.at(-1);
    const read = reader.readPages.filter((p) => p.n > (h?.after ?? 0) && p.n < before && seen.has(p.n));
    // `before` より前の既読ページを直近側から文字数上限まで遡って収集する
    let size = 0;
    let first = read.length;
    while (first > 0 && size + formatPages([read[first - 1]!]).length <= REJOIN_PAGES_MAX) size += formatPages([read[--first]!]).length;
    const handoffText = handoffs.length > 1 && h ? buildAccumulatedHandoff(handoffs, h.after) : undefined;
    const notes = book.text(MEMO_HANDOFF_CHARS);
    const text = [rejoinPrompt(h ?? null, read.slice(first), first > 0, resumed, handoffText), ...(notes ? [notes] : [])].join("\n\n");
    carried = h !== undefined || read.length > 0;
    talked = text.length;
    asked = 0;
    return text;
  };
  /** 無応答になった旧セッションを破棄して新セッションを開き、文脈復元テキストを返す。 */
  const rejoin = async (): Promise<string> => {
    const old = session;
    session = null;
    // ハングした旧セッションのクローズ完了は待たずに切り離す
    void old?.close().catch(() => undefined);
    session = await openSession();
    return recall(pending?.pages[0]?.n ?? Number.POSITIVE_INFINITY, false);
  };
  /**
   * 応答が有効な JSON として解釈できたかカウントする。非 JSON 応答（プロバイダエラー文言など）が連続した場合は早期停止させ、
   * 先頭選択肢の自動フォールバックだけで無意味に最後まで完走してしまうのを防ぐ（認証エラー文言は即座に停止）。
   */
  let garbled = 0;
  const heard = (text: string): boolean => {
    const v = safeJson(text);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      garbled = 0;
      return true;
    }
    const head = text.replace(/\s+/g, " ").trim().slice(0, 160);
    const blocked = accessError(head);
    if (blocked) throw new Error(blocked);
    if (++garbled >= UNREADABLE_MAX) throw new Error(`読者の答えが ${garbled} 回続けて読めませんでした（${head || "空の答え"}）`);
    return false;
  };
  /**
   * リトライとセッション再接続を伴って AI 読者へ問い合わせ、応答テキストを返す。
   * 初回失敗は同一セッションで再要求し、連続失敗やハング時は新規セッションへ切り替えて再送する（添付スクリーンショットも再送）。
   */
  let totalAsks = 0;
  const checkAskBudget = () => {
    if (totalAsks >= limits.maxAsks) {
      throw new Error(`読者への問い合わせ回数が上限（${limits.maxAsks} 回）を超えたため停止しました`);
    }
  };
  const ask = async (prompt: string, files: readonly PromptAttachment[] = []): Promise<string> => {
    checkAskBudget();
    if (totalAsks > 0 && limits.turnGap > 0) {
      const jitter = Math.floor(Math.random() * (Math.ceil(limits.turnGap * 0.5) + 1));
      await pause(limits.turnGap + jitter, o.signal);
      await checkPause();
    }
    let text = prefix ? `${prefix}\n\n${prompt}` : prompt;
    prefix = null;
    // 再開実行ではリプレイ追いつきが完了するまでエージェントセッションを起動しない
    session ??= await openSession();
    // 画像非対応セッションには画像添付を渡さない
    let attach = session.images === true ? files : [];
    for (let attempt = 0; ; attempt++) {
      if (o.signal?.aborted) throw new Cancelled();
      const current = session;
      if (!current) throw new Error("読者の会話が開いていません");
      // 読書メモ MCP が有効なセッションでは送信前にメモ状態をファイルへ書き出し、そのセッションの初回送信時にツール案内を添える
      const tools = current.tools === true && o.memoFile !== undefined;
      if (tools) book.writeFile(o.memoFile!, reader.readPages.length);
      const first = tools && !noted.has(current);
      if (first) noted.add(current);
      totalAsks++;
      const r = await askOnce(current, first ? `${MEMO_TOOLS_NOTE}\n\n${text}` : text, attach);
      if (first && r.reason !== "done") noted.delete(current);
      if (o.signal?.aborted) throw new Cancelled();
      if (r.reason === "done") {
        talked += text.length + r.text.length + LOOK_TALK * attach.length;
        asked++;
        // JSON として解釈可能な正常応答が返ったターンのみ MCP 側のファイル変更を読み戻す
        if (heard(r.text) && tools) book.readBack(o.memoFile!);
        return r.text;
      }
      // 認証切れやレート制限などの致命的エラーはリトライしても回復しないため即座に例外を投げる
      const blocked = r.reason === "failed" && r.error ? accessError(r.error) : null;
      if (blocked) throw new Error(blocked);
      const stuck = r.reason === "cancelled" || r.reason === "dead";
      if (!(stuck || r.reason === "failed") || attempt >= limits.retries) {
        if (stuck) throw new Timeout(attempt > 0 ? `読者の答えが届きませんでした（${attempt + 1} 回頼み、どれも途中で止まりました）` : `読者の答えが ${Math.round(limits.turn / 60_000)} 分のうちに届きませんでした`);
        throw new Error(r.error ?? `読者の答えが届きませんでした（${r.reason}）`);
      }
      checkAskBudget();
      console.warn(`読者の答えが届かないので頼み直します（${attempt + 1} 回目、${r.reason}${r.error ? `: ${r.error}` : ""}）`);
      await pause(limits.retryWait * (attempt + 1), o.signal);
      await checkPause();
      if (r.reason === "dead" || attempt > 0) {
        text = `${await rejoin()}\n\n${prompt}`;
        // 再作成した新セッションでも画像対応であれば同じスクリーンショットを再添付する
        attach = session?.images === true ? files : [];
      } else {
        // 同一セッションでの初回リトライでは、直前の質問と添付画像が会話履歴に残っているため短い再出力指示のみを送る
        talked += text.length + LOOK_TALK * attach.length;
        text = retryPrompt();
        attach = [];
      }
    }
  };
  const place = (r: Reaction): PlacedReaction | null => {
    const p = reader.readPages[r.page - 1];
    return p ? { ...r, file: p.file, line: p.line } : null;
  };
  /** 区切りの応答結果（反応リスト・読書意欲・読書メモ更新・ターン見出し）を記録へ反映する。 */
  const keep = (pages: readonly ReadPage[], answer: { reactions: Reaction[]; interest: number | null; memo?: Record<string, unknown> } | null) => {
    for (const r of answer?.reactions ?? []) {
      const placed = place(r);
      if (placed) reactions.push(placed);
    }
    // JSON 応答による読書メモ更新を区切り末尾のページ番号で適用する
    const at = pages.at(-1)?.n ?? reader.readPages.length;
    if (answer?.memo) book.applyAnswer(at, answer.memo);
    const before = turns.at(-1)?.to ?? 0;
    turns.push({ from: pages[0]?.n ?? before + 1, to: pages.at(-1)?.n ?? before, interest: answer?.interest ?? null, ...(answer ? {} : { unread: true }) });
  };

  // AI 側のエラーやキャンセルはランタイム内では捕捉して記録し、ランタイムがコマンドエラー扱いして先へ進まないようにする
  let failure: unknown = null;
  const guard = async <T>(fallback: T, work: () => Promise<T>): Promise<T> => {
    if (failure !== null) return fallback;
    try {
      return await work();
    } catch (e) {
      failure = e;
      runtime.stop();
      return fallback;
    }
  };

  /** 区切り開始フック: 現セッションの累積文字数が目安を超えていればこの区切りでのセッション引き継ぎを予約する。 */
  function begin(): boolean {
    if (failure !== null || replaying || asked === 0 || talked < limits.talk) return false;
    turnover = { pages: seen.size };
    return true;
  }

  /** セッション引き継ぎを実行する: 旧セッションに要約を書かせてクローズし、新セッションを開いて蓄積型引き継ぎテキストをセットする。 */
  async function handOver(t: { pages: number }): Promise<void> {
    pending = { pages: [], choice: null, handoff: true };
    live();
    const h = parseSummary(await ask(summaryPrompt(carried)), seen) ?? NO_HANDOFF;
    handoffs.push({ ...h, after: t.pages, choices: choices.length });
    const notes = book.text(MEMO_HANDOFF_CHARS);
    prefix = [handoffs.length > 1 ? buildAccumulatedHandoff(handoffs, t.pages) : handoffPrompt(h, t.pages), ...(notes ? [notes] : [])].join("\n\n");
    const old = session;
    session = null;
    // 旧セッションのクローズ失敗は無視する
    await old?.close().catch(() => undefined);
    session = await openSession();
    carried = true;
    talked = 0;
    asked = 0;
    // 新セッションの最初のターンでは現在の画面スクリーンショットが送られるよう `lastLook` をリセットする
    lastLook = null;
  }

  /** 直近のリプレイ選択肢を通過した時点のページ番号（前章編集でページ数が増減した場合の追いつき判定に使用）。 */
  let replayedChoicePages = 0;

  /**
   * 再開リプレイの追いつき完了処理（記録末尾の次ページ到達・記録より先の選択肢到達・作品終了時）。未消化の選択肢やリトライが残っていれば乖離エラーとする。
   * リプレイ通過ページを元レコードの保存値に差し替え、新セッション初回用の文脈復元プレフィックスをセットする。
   */
  function catchUp(ended = false): void {
    if (!replaying || !from || failure !== null) return;
    try {
      if (replayed < from.choices.length) throw new Diverged(`${from.choices[replayed]!.file}.lim ${from.choices[replayed]!.line} 行の選択肢まで進めません`);
      if (replayedRetries < from.retries.length) throw new Diverged("記録で選択肢に戻った所まで進めません");
      const last = from.pages.at(-1);
      const cur = reader.readPages.at(-1);
      if (last && (!cur || cur.file !== last.file)) throw new Diverged(`記録の ${from.pages.length} ページまで進めません`);
    } catch (e) {
      failure = e;
      runtime.stop();
      return;
    }
    replaying = false;
    reader.replayDone = null;
    reader.rebase(from.pages, from.scenes);
    reader.stageNow = () => runtime.state.stage;
    prefix = recall(Number.POSITIVE_INFINITY, true);
    o.onCaughtUp?.(ended);
    live();
  }

  /** 選択肢直前のセーブスナップショットを取得してチェックポイントを作成する（セーブ不能な場合は巻き戻し対象外として null）。 */
  function markAt(at: { file: string; line: number } | null, options: ReadOption[], same: string | null, before: number): Omit<Mark, "choice" | "tried"> | null {
    try {
      return { save: runtime.save(), host: reader.mark(), at, before, options, same: same !== null, ...(guide ? { step: guide.stamp() } : {}) };
    } catch (e) {
      // プラグイン固有状態等でセーブ取得に失敗してもプレイ自体は続行する（その選択肢へは巻き戻せないだけ）
      console.warn(e);
      return null;
    }
  }

  /** 選択確定後にチェックポイントを記録・更新する（巻き戻し後の再選択なら既試行セットに追加）。`choice` は `choices` 配列内の記録番号。 */
  function settle(mark: Omit<Mark, "choice" | "tried"> | null, back: Mark | null, picked: number, choice: number): void {
    if (back) {
      back.tried.add(picked);
      back.choice = choice;
    } else if (mark) marks.push({ ...mark, choice, tried: new Set([picked]) });
  }

  function read(pages: ReadPage[]): Promise<void> {
    return guard(undefined, async () => {
      // 高速リプレイ中は記録済みの応答があるため AI への問い合わせをスキップする
      if (replaying) return;
      await checkPause();
      const t = turnover;
      turnover = null;
      if (t) await handOver(t);
      await checkPause();
      for (const p of pages) seen.add(p.n);
      const sent = new Set(pages.map((p) => p.n));
      sending(pages, null);
      const look = await shots(pages, null);
      keep(pages, parseTurn(await ask(withLook(readPrompt(pages), look.note), look.files), sent, seen));
      pending = null;
      live();
    });
  }

  function choose(pages: ReadPage[], options: ReadOption[], at: { file: string; line: number } | null, same: string | null): Promise<number | null> {
    return guard<number | null>(null, async () => {
      const back = again;
      again = null;
      // 同一箇所の誤答ループ検出（goal モードで同一 `file:line`・同一選択肢に連続で戻された場合、直前に試した不正解を自動除外する）
      const spotKey = at ? `${at.file}:${at.line}\0${options.map((x) => x.text).join("\0")}` : null;
      const loopedTried = !back && mode === "goal" && spotKey !== null && repeatSpot?.key === spotKey ? repeatSpot.tried : null;
      // 巻き戻し後の再選択では既試行の枝（および誤答ループで試行済みの枝）を `tried` として選択不可にする
      const shown = options.map((x, i) => (back?.mark.tried.has(i) || loopedTried?.has(i) ? { ...x, tried: true as const } : x));
      // 全選択肢が `tried` で埋まってしまった場合は誤答ループ側の除外のみを解除して詰まりを防ぐ
      const hasOpen = shown.some((x) => !x.locked && !x.tried);
      const effectiveShown = hasOpen ? shown : back ? options.map((x, i) => (back.mark.tried.has(i) ? { ...x, tried: true as const } : x)) : options;
      const mark = back ? null : markAt(at, options, same, pages.at(-1)?.n ?? reader.readPages.length);
      if (replaying && from) {
        const c = from.choices[replayed];
        if (c) {
          // リプレイ中: 同一ファイル・同一選択肢数であり記録された選択枝が選択可能であることを検証してそのまま進める（行番号や前章ページ数のずれは許容）
          if (c.file !== (at?.file ?? "") || c.options.length !== effectiveShown.length || effectiveShown[c.picked]?.locked || effectiveShown[c.picked]?.tried) {
            throw new Diverged(`${c.file}.lim ${c.line} 行の選択肢から、記録と合いません`);
          }
          settle(mark, back?.mark ?? null, c.picked, replayed);
          replayed++;
          if (replayed === from.choices.length) replayedChoicePages = reader.readPages.length;
          return c.picked;
        }
        // 記録済みの選択回数を超える新しい選択肢に到達したため、ここで追いつき完了として AI 問い合わせへ切り替える
        catchUp();
        if (failure !== null) return null;
        pages = pages.filter((p) => p.n > from.pages.length);
      }
      await checkPause();
      // 指定エンディングモード: 事前解決ルート上の該当選択肢であればソルバーの解に従って誘導する
      if (!back && solvedRoute && at) {
        let matchIdx = -1;
        const cur = solvedRoute.steps[solvedCursor];
        if (cur && cur.file === at.file && cur.line === at.line && cur.options.length === options.length) {
          matchIdx = solvedCursor;
        } else {
          // `hybrid` モードで途中の任意分岐を AI が自由選択した後でも、合流先の選択肢でソルバールートに再同期させる
          for (let i = solvedCursor; i < solvedRoute.steps.length; i++) {
            const s = solvedRoute.steps[i]!;
            if (s.file === at.file && s.line === at.line && s.options.length === options.length) {
              matchIdx = i;
              break;
            }
          }
        }
        if (matchIdx >= 0) {
          const step = solvedRoute.steps[matchIdx]!;
          const shouldGuide = goalStrategy === "fixed" || step.essential;
          if (shouldGuide && !effectiveShown[step.picked]?.locked && !effectiveShown[step.picked]?.tried) {
            // 選択肢直前までの未送信ページがあれば先に AI 読者へ読ませて反応を取得しておく
            if (pages.length > 0) await read(pages);
            if (failure !== null) return null;
            solvedCursor = matchIdx + 1;
            repeatSpot = null;
            settle(mark, null, step.picked, choices.length);
            choices.push({
              after: pages.at(-1)?.n ?? reader.readPages.length,
              file: at.file,
              line: at.line,
              options: options.map((x) => x.text),
              picked: step.picked,
              reason: "",
              guided: true,
              ...(same ? { same } : {}),
            });
            live();
            return step.picked;
          }
          // `hybrid` モードで非必須分岐を AI の自由選択に委ねる場合もソルバーのカーソル位置は進めておく
          solvedCursor = matchIdx + 1;
        }
      }
      const t = turnover;
      turnover = null;
      if (t) await handOver(t);
      await checkPause();
      for (const p of pages) seen.add(p.n);
      const sent = new Set(pages.map((p) => p.n));
      sending(pages, at);
      // 選択肢直前の画面として撮影する対象ページ（巻き戻し後の再選択では初回出現時の直前ページを参照）
      const before = back ? reader.readPages[back.mark.before - 1] : (pages.at(-1) ?? reader.readPages.at(-1));
      const look = await shots(pages, before ?? null);
      // 巻き戻しではなく再出現した同一箇所・同一内容の選択肢であれば過去の選択履歴を抽出する
      // （同じ行で対象キャラを変えながら繰り返す選択肢を誤認しないよう、選択肢テキスト配列が完全一致する履歴のみを新しい順に抽出）
      const alike = (c: ReadChoice) => at !== null && c.file === at.file && c.line === at.line && c.options.length === options.length && c.options.every((t, i) => t === options[i]!.text);
      const earlier = [...new Set(choices.filter(alike).map((c) => c.options[c.picked] ?? ""))].filter((t) => t !== "").slice(-EARLIER_MAX);
      const extra = { memo: book.text(MEMO_CHOICE_CHARS, session?.tools === true), before: earlier };
      let answer = parseChoice(await ask(withLook(choosePrompt(pages, effectiveShown, back ? { ...(back.ending.title ? { title: back.ending.title } : {}), ...(back.ending.missed ? { missed: true } : {}) } : undefined, extra), look.note), look.files), sent, seen, effectiveShown);
      keep(pages, answer);
      if (!answer || answer.pick === null) answer = parseChoice(await ask(chooseAgainPrompt(effectiveShown)), new Set(), seen, effectiveShown);
      const allowed = effectiveShown.findIndex((x) => !x.locked && !x.tried);
      const picked = answer?.pick ?? (allowed >= 0 ? allowed : null);
      pending = null;
      if (picked === null) {
        live();
        return null;
      }
      if (spotKey !== null) {
        if (repeatSpot?.key === spotKey) repeatSpot.tried.add(picked);
        else repeatSpot = { key: spotKey, tried: new Set([picked]) };
      } else {
        repeatSpot = null;
      }
      settle(mark, back?.mark ?? null, picked, choices.length);
      choices.push({ after: pages.at(-1)?.n ?? reader.readPages.length, file: at?.file ?? "", line: at?.line ?? 0, options: options.map((x) => x.text), picked, reason: answer?.pick == null ? "" : answer.reason, ...(answer?.pick == null ? { fallback: true } : {}), ...(same ? { same } : {}), ...(look.choice ? { seen: true as const } : {}) });
      live();
      return picked;
    });
  }

  /** 到達したエンディングが回避・やり直し対象（`avoidEndings`）に一致するか判定する。 */
  const isBad = (ref: { kind: string; title?: string; legacy?: string }) => avoid.some((q) => endingMatches(ref, q, runtime.endingKinds));
  // 目標エンディングの StoryMap ノードを解決する（マップ上に存在しない指定は無視）
  const goalNode = o.goal && o.map ? (o.map.nodes.find((n) => n.id === o.goal) ?? null) : null;
  if (o.goal && o.map && !goalNode) console.warn(`目指すエンディングの場面 ${o.goal} が地図に無いので、使いません`);
  const goal = o.goal && (goalNode || !o.map) ? o.goal : null;
  const mode: PlaytestMode = o.mode ?? (goal ? "goal" : "blind");
  const goalStrategy: PlaytestGoalStrategy = o.goalStrategy ?? "fixed";
  const maxRetries = o.maxRetries !== undefined ? Math.max(0, Math.min(PLAYTEST_MAX_RETRIES_LIMIT, Math.floor(o.maxRetries))) : PLAYTEST_DEFAULT_MAX_RETRIES;
  /** エンディング到達位置が目標エンディングシーン内に該当するか判定する。 */
  const atGoal = (at: { file: string; line: number } | null): boolean => {
    if (!goal) return true;
    if (!at) return false;
    if (!goalNode) return at.file === goal.split("#")[0];
    return at.file === goalNode.file && at.line >= goalNode.line && at.line <= goalNode.end;
  };
  guide = o.map ? backGuide(o.map, (ending, scene) => (goal ? scene !== goal : ending !== undefined && isBad(ending)), o.sources) : null;

  /**
   * バッドエンド到達時に巻き戻す選択肢チェックポイントを決定する（未試行かつ選択可能な枝が残っている候補から選出、全枝同一遷移の選択肢は除外）。
   * 戻れる選択肢が 1 つも残っていなければ null を返し、そのバッドエンドでテストプレイを終了する。
   */
  function backTo(): Mark | null {
    const open = marks.filter((m) => !m.same && m.options.some((x, j) => !x.locked && !m.tried.has(j)));
    // 再開リプレイ中は当時のリトライ記録と同じ選択肢へ正確に戻る（バックトラック推定ロジック変更後も旧履歴を再現できるようにするため）
    const recorded = replaying && from ? from.retries[replayedRetries] : undefined;
    if (recorded) {
      const same = open.find((m) => m.choice === recorded.back);
      if (same) return same;
    }
    // StoryMap ベースのバックトラックガイドがあればトラップ分岐元の選択肢を優先し、なければ直近の未試行選択肢へ戻る
    if (!guide) return open.at(-1) ?? null;
    let now: SaveData | null = null;
    try {
      now = runtime.save();
    } catch {
      // 終了時点のセーブデータ取得に失敗した場合は最終区間の変数差分比較を省略して推定する
    }
    return guide.pick(open, marks, now) ?? open.at(-1) ?? null;
  }

  /** 直近の終了イベントが明示的な終了コマンドだった場合、そのエンディング情報を構築して返す。 */
  const endingNow = (): ReadEnding | null => {
    const e = reader.ending;
    if (!e) return null;
    // 目標エンディング指定時は目標シーンでの終了のみを成功とし、それ以外の明示エンディングは `avoidEndings` 設定に関わらずやり直し対象（`missed`）とする
    const missed = goal !== null && !atGoal(e.at);
    const bad = goal !== null ? missed : isBad(e.ref);
    return { kind: e.ref.kind, ...(e.ref.title ? { title: e.ref.title } : {}), ...(bad ? { bad: true as const } : {}), ...(missed ? { missed: true as const } : {}) };
  };

  const result = (status: ReadThroughResult["status"], final: FinalAnswer | null, error?: unknown, ending: ReadEnding | null = null): ReadThroughResult => ({
    status,
    ...(status === "loop" && reader.loopAt ? { loop: { ...reader.loopAt } } : {}),
    ...(error !== undefined ? { error: error instanceof Error ? error.message : String(error) } : {}),
    ...(error instanceof Timeout ? { timeout: true as const } : {}),
    pages: reader.readPages,
    scenes: reader.scenes,
    reactions,
    choices,
    turns,
    handoffs,
    retries,
    memo: book.items,
    memoLog: book.log,
    ending,
    ...(from ? { caughtUp: !replaying } : {}),
    final,
    ms: Date.now() - began,
  });

  const abort = () => runtime.stop();
  o.signal?.addEventListener("abort", abort);
  try {
    // 新規実行時は開始時点でセッションを開いてエージェントの起動可否を確認する（再開時はリプレイ追いつき後に遅延オープン）
    if (!from) {
      try {
        session = await openSession();
      } catch (e) {
        // エージェント未検出・CLI 専用プロトコル・起動エラー時は即座に failed を返す
        return result("failed", null, e);
      }
    }
    // 指定エンディングモード（`mode === "goal"`）の新規実行では、開始前にヘッドレスソルバーで到達ルートを事前探索する
    if (o.mode === "goal" && goal !== null && !from) {
      solvedRoute = await solveGoalRoute({
        loadSource: o.loadSource,
        ...(o.loadData ? { loadData: o.loadData } : {}),
        runtime: o.runtime,
        start: o.start,
        goal,
        ...(o.map ? { map: o.map } : {}),
        ...(o.sources ? { sources: o.sources } : {}),
        ...(o.signal ? { signal: o.signal } : {}),
      });
      solvedCursor = 0;
    }
    if (o.signal?.aborted) return result("cancelled", null);
    let run: RunResult | null = null;
    try {
      run = await runtime.start(o.start);
      // バッドエンド到達時は選択肢のセーブデータをロードして未試行の選択肢からやり直す（戻り先が尽きるかリトライ上限に達するまで反復）
      for (;;) {
        if (failure !== null || o.signal?.aborted || run.reason !== "stopped" || reader.stoppedBy) break;
        const ending = endingNow();
        if (!ending?.bad) break;
        // 通常実行の初見モードでリトライ回数が上限に達した場合はそこで打ち切る
        if (!replaying && mode === "blind" && retries.length >= maxRetries) break;
        // セーブをロードして巻き戻ったにもかかわらず同じ選択肢に再到達しないまま再びバッドエンドに入った場合は、その選択肢の全枝を試行済みにして再選択を防ぐ
        if (again) {
          for (let j = 0; j < again.mark.options.length; j++) again.mark.tried.add(j);
          again = null;
        }
        const back = backTo();
        if (!back) break;
        repeatSpot = null;
        const entry: ReadRetry = { after: reader.readPages.length, choices: replaying ? replayed : choices.length, ending, at: reader.ending?.at ? { ...reader.ending.at } : null, back: back.choice };
        if (replaying && from) {
          const recorded = from.retries[replayedRetries];
          if (recorded) {
            // リプレイ中: 記録されたリトライと同じ選択肢へ巻き戻ったことを検証する
            if (recorded.back !== back.choice) throw new Diverged("記録で選択肢に戻った所から、記録と合いません");
            replayedRetries++;
          } else {
            // 記録されたリトライ履歴をすべて消化した後のバッドエンドであれば、ここで追いつき完了として以降の再選択を AI に委ねる
            catchUp();
            if (failure !== null) break;
            retries.push(entry);
          }
        } else retries.push(entry);
        marks.length = marks.indexOf(back) + 1;
        guide?.back(back);
        reader.rewind(back.host);
        again = { mark: back, ending };
        live();
        run = await runtime.load(back.save, { system: runtime.system });
      }
    } catch (e) {
      failure ??= e;
    }
    pending = null;
    if (failure instanceof Cancelled || o.signal?.aborted) return result("cancelled", null);
    if (failure !== null) return result("failed", null, failure);
    if (run?.reason === "error") return result("failed", null, new Error(run.message));
    // ランタイムの最大ステップ数上限（`max-steps`）に到達した場合も無限ループ停止として記録する
    if (run?.reason === "max-steps" && !reader.stoppedBy) {
      reader.stoppedBy = "loop";
      reader.loopAt = runtime.at;
    }
    // リプレイのまま作品終端まで到達した場合（元レコードが既に総評取得済みなら `settled: true` で追加質問を省略）
    const settled = replaying && from?.ended === true;
    catchUp(settled);
    if (failure !== null) return result("failed", null, failure);
    // 選択肢ゼロや全選択肢ロックによる自然停止も読了終了として扱う
    const looped = reader.stoppedBy === "loop";
    const ending = looped ? null : endingNow();
    if (settled) return result(looped ? "loop" : "done", null, undefined, ending);
    try {
      await checkPause();
      // 最終総評はここまでを読んできた現セッションのまま問い合わせる（直前で引き継ぎ予約が入っていてもキャンセルする）
      turnover = null;
      const rest = reader.take();
      for (const p of rest) seen.add(p.n);
      const sent = new Set(rest.map((p) => p.n));
      sending(rest, null, true);
      const look = await shots(rest, null);
      const final = parseFinal(await ask(withLook(finalPrompt(rest, looped ? "stop" : ending?.bad ? "bad" : "end", ending?.title, ending?.missed), look.note), look.files), sent, seen);
      // 最終総評に付随する最終区切りの反応があれば記録へ反映する
      if (rest.length > 0 || (final?.reactions.length ?? 0) > 0) keep(rest, final);
      pending = null;
      live();
      return result(looped ? "loop" : "done", final, undefined, ending);
    } catch (e) {
      pending = null;
      if (e instanceof Cancelled || o.signal?.aborted) return result("cancelled", null);
      return result("failed", null, e);
    }
  } finally {
    o.signal?.removeEventListener("abort", abort);
    const last = session as ReaderSession | null;
    session = null;
    // セッションクローズ時のエラーは無視する
    await last?.close().catch(() => undefined);
  }
}
