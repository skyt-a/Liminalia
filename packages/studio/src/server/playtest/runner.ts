import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConsultSession } from "@liminalia/agents";
import { DEFAULT_AVOID_ENDINGS, type StoryMap } from "@liminalia/lang";
import type { RuntimeOptions, StageState } from "@liminalia/runtime";
import {
  PLAYTEST_DEFAULT_MAX_RETRIES,
  PLAYTEST_EVAL_AXES,
  PLAYTEST_FINDING_KINDS,
  PLAYTEST_GRADES,
  PLAYTEST_IGNORED_MAX,
  PLAYTEST_PERSONAS,
  PLAYTEST_REACTIONS,
  PLAYTEST_RUNS_KEEP,
  scoreToGrade,
  type PlaytestChatMessage,
  type PlaytestChoice,
  type PlaytestEnding,
  type PlaytestEvalAxis,
  type PlaytestEvaluation,
  type PlaytestFinal,
  type PlaytestGoalStrategy,
  type PlaytestGrade,
  type PlaytestHandoff,
  type PlaytestMode,
  type PlaytestPage,
  type PlaytestPending,
  type PlaytestPersonaKind,
  type PlaytestReaction,
  type PlaytestMemoEdit,
  type PlaytestRetry,
  type PlaytestRun,
  type PlaytestRunDelta,
  type PlaytestRunView,
  type PlaytestScreenNote,
  type PlaytestsState,
  type PlaytestStatus,
  type PlaytestSummary,
  type PlaytestTurn,
  PLAYTEST_GOAL_STRATEGIES,
  PLAYTEST_GUIDE_MAX,
  PLAYTEST_KNOWLEDGE_MAX,
  PLAYTEST_MAX_RETRIES_LIMIT,
  PLAYTEST_MODES,
  PLAYTEST_SCREEN_EXCLUDE_MAX,
} from "@liminalia/editor/playtest-types";
import { chatInstructions, evaluationInstructions, evaluationPrompt, parseEvaluation, readerInstructions } from "../reader/prompt.ts";
import type { ConsultOpen } from "../agents.ts";
import { MEMO_MCP, MEMO_TOOLS, memoUpto } from "../reader/memo.ts";
import { READ_LIMITS, readThrough, type ReadLimits, type ReadLive, type ReadLook, type ReadResume, type ReadThroughResult } from "../reader/run.ts";
import type { StillCamera } from "../shot.ts";
import { StudioError } from "../workspace.ts";
import { replaceFile } from "../versions.ts";
import { readOrBuildPlaytestNotes, removePlaytestNotes, writePlaytestNotes } from "./notes.ts";

/**
 * AI テストプレイ（チェック画面の第 3 タブ）の実行管理と履歴永続化。AI 読者は読み取り専用の相談セッション上で作品をプレイ順に読み進め、
 * 自律的に選択肢を選びながらページごとの反応と読後感想を記録する（`../reader/run.ts`）。同時実行は 1 件のみ。
 * 履歴は `.liminalia/playtests.json`（ローカル専用、UI 設定の `studio.json` とは分離）に完了時点で保存する。
 * 失敗・中断後は記録された選択列とリトライ履歴を高速リプレイし、AI 応答済みページの直後から再開できる（シナリオ編集後でも同一地点へ到達できれば再開可能）。
 * エンディング種別を記録していなかった旧バージョンの完走レコードも、現行シナリオでバッドエンド扱いになれば直前の選択肢から継続できる。
 */

export const PLAYTESTS_FILE = join(".liminalia", "playtests.json");

/** テストプレイ実行に必要なプロジェクト資源・セッションを提供するホストインターフェース（テスト時はモックを注入）。 */
export interface PlaytestHost {
  /** 全シナリオのファイル名・保存済み本文・ハッシュおよびラベル一覧（出現順）を返す。 */
  scripts(): Promise<{ file: string; text: string; hash: string; labels: { name: string; line: number }[] }[]>;
  /** プロジェクトのランタイム実行設定（`projectRuntimeOptions`）を返す。 */
  runtime(): Promise<RuntimeOptions>;
  /** 「はじめから」のエントリポイント（`ファイル` または `ファイル#ラベル`）を返す。 */
  entry(): Promise<string>;
  /** 選択肢へ戻ってやり直す対象として作品側で追加指定されたエンディング一覧（`liminalia.json` の `playtest.avoidEndings`、`DEFAULT_AVOID_ENDINGS` に加算）。 */
  avoidEndings?(): Promise<readonly string[]>;
  /** デフォルトでスクリーンショット添付を除外する箇所一覧（`liminalia.json` の `playtest.screenExclude`、`ファイル`・`ファイル#ラベル`・`#ラベル`）。 */
  screenExclude?(): Promise<readonly string[]>;
  /** シナリオ分岐マップを取得する（バッドエンド時に分岐元の選択肢を特定するために使用、失敗時は直近の選択肢へフォールバック）。 */
  storyMap?(): Promise<StoryMap>;
  /** 読み取り専用の相談セッションを開始する（エージェント定義と選択オプションの検証を含む）。 */
  openConsult(agent: string, o: ConsultOpen): Promise<ConsultSession>;
  now?(): number;
}

/** AI に画面を見せるモードでステージ静止画を撮影するカメラのファクトリ関数（初回撮影時に起動し、テストプレイ終了時にクローズする）。 */
export type PlaytestCamera = () => Promise<StillCamera>;

/** テストプレイ開始パラメータ（エージェント指定はサーバー側で検証・名前解決済み）。 */
export interface PlaytestStart {
  start?: string;
  persona: string;
  personaKind: PlaytestPersonaKind;
  agent: PlaytestRun["agent"];
  /** 画面共有モードを有効にするか（各区切りや選択肢のスクリーンショットを AI に添付する）。 */
  screen?: boolean;
  /** 画面共有モード時にスクリーンショットを添付しない除外箇所（`ファイル`・`ファイル#ラベル`・`#ラベル`）。 */
  screenExclude?: string[];
  /** 画面共有用の静止画カメラ（未指定時は撮影不能なためテキストのみへフォールバックする）。 */
  camera?: PlaytestCamera;
  /** 攻略メモと目標エンディングシーン ID（`PlaytestRun` の `guide` と `goal`）。 */
  guide?: string;
  goal?: string;
  mode?: PlaytestMode;
  goalStrategy?: PlaytestGoalStrategy;
  maxRetries?: number;
  priorKnowledge?: string;
}

/**
 * ディスク保存用のテストプレイ実行レコード（ステージスナップショット配列 `scenes` を含む）。
 * 一覧・詳細取得ではペイロード肥大化を防ぐため `scenes` を除いて返し、`scene(id, index)` で個別取得する（旧形式レコードには未存在）。
 */
type StoredRun = PlaytestRun & { scenes?: StageState[] };

/** 再開実行中の元レコードとリプレイ追いつき状態（追いつき完了で `ready`、不整合で `refuse` を呼んで再開 API リクエストに応答する）。 */
interface Resuming {
  base: StoredRun;
  caught: boolean;
  /** 記録のリプレイ完了通知。`ended: true` は選択肢へ戻らずそのまま完走したことを表す。 */
  ready(ended: boolean): void;
  refuse(e: Error): void;
}

interface Stored {
  runs: StoredRun[];
  ignored: string[];
}

const STATUSES: readonly PlaytestStatus[] = ["done", "loop", "limit", "cancelled", "failed"];
const SCREEN_NOTES: readonly PlaytestScreenNote[] = ["shot", "agent"];
/** 1 実行レコードあたり読み込むステージスナップショット数の上限（保存ファイルは非信頼データとして扱う）。 */
const SCENES_KEEP = 50_000;
const KINDS: readonly PlaytestPersonaKind[] = [...PLAYTEST_PERSONAS, "custom"];
/** シナリオ編集後に元の行テキストが移動した先を探索する前後の最大行数。 */
const MOVE_REACH = 400;
/** 旧版の読み込み上限は維持する。新規保存は JSON の区切りや改行も含め、必ず読み直せる大きさに制限する。 */
const STORE_READ_MAX = 32 * 1024 * 1024;
const STORE_WRITE_MAX = 24 * 1024 * 1024;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.slice(0, max) : null);
const int = (v: unknown, min = 0): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min ? v : null);
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/** 反応の一意識別ハッシュ（実行 ID・ページ番号・種別・本文から決定的に算出）。 */
export function reactionId(run: string, page: number, kind: string, body: string): string {
  return createHash("sha256").update(`${run}\0${page}\0${kind}\0${body}`).digest("hex").slice(0, 16);
}

/** シナリオ上の位置（ファイル名と行番号）を検証・正規化する。 */
function cleanPlace(raw: unknown): { file: string; line: number } | null {
  const v = raw as { file?: unknown; line?: unknown } | null;
  const file = str(v?.file, 200);
  const line = int(v?.line, 1);
  return file && line !== null ? { file, line } : null;
}

/** 引き継ぎデータ内のベスト・ワースト箇所（ページ番号と理由）を検証・正規化する。 */
function cleanHandoffSpot(raw: unknown): PlaytestHandoff["best"] {
  const v = raw as Record<string, unknown> | null;
  const page = int(v?.page, 1);
  return v && typeof v === "object" && page !== null ? { page, why: text(v.why, 400) } : null;
}

/** エンディング情報（種別・タイトル・やり直し対象フラグ）を検証・正規化する。 */
function cleanEnding(raw: unknown): PlaytestEnding | null {
  const v = raw as Record<string, unknown> | null;
  const kind = str(v?.kind, 64);
  if (!v || typeof v !== "object" || !kind) return null;
  const title = str(v.title, 200);
  return { kind, ...(title ? { title } : {}), ...(v.bad === true ? { bad: true as const } : {}) };
}

/** ステージスナップショット 1 件の最低限のオブジェクト形式を検証する（未知のプロパティはプレイヤー描画側で無視される）。 */
function cleanScene(raw: unknown): StageState | null {
  const v = raw as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  if (!v.sprites || typeof v.sprites !== "object" || Array.isArray(v.sprites)) return null;
  if (v.background !== null && typeof v.background !== "string") return null;
  return v as unknown as StageState;
}

/** 多観点シナリオ評価データ（S+〜D ランクと 6 軸スコア）を検証・正規化する（不正なら null）。 */
function cleanEvaluation(raw: unknown): PlaytestEvaluation | null {
  const v = raw as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const at = typeof v.at === "string" && !Number.isNaN(Date.parse(v.at)) ? v.at : null;
  const score = int(v.score, 0);
  if (!at || score === null || score > 100 || !Array.isArray(v.axes)) return null;
  const axes: PlaytestEvalAxis[] = [];
  for (const key of PLAYTEST_EVAL_AXES) {
    const found = (v.axes as unknown[]).find((a) => a && typeof a === "object" && (a as Record<string, unknown>).key === key) as Record<string, unknown> | undefined;
    const s = int(found?.score, 0);
    if (!found || s === null || s > 100) return null;
    const g = PLAYTEST_GRADES.find((x) => x === found.grade) ?? scoreToGrade(s);
    axes.push({ key, score: s, grade: g, comment: text(found.comment, 200) });
  }
  const grade: PlaytestGrade = PLAYTEST_GRADES.find((x) => x === v.grade) ?? scoreToGrade(score);
  const toList = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).flatMap((s) => (typeof s === "string" && s.trim() ? [s.slice(0, 200)] : [])).slice(0, 5) : []);
  return { at, score, grade, summary: text(v.summary, 1000), axes, strengths: toList(v.strengths), improvements: toList(v.improvements) };
}

/** テストプレイ後の AI 読者チャット履歴配列を検証・正規化する。 */
function cleanChat(raw: unknown): PlaytestChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: PlaytestChatMessage[] = [];
  for (const item of raw) {
    const v = item as Record<string, unknown> | null;
    if (!v || typeof v !== "object") continue;
    const role = v.role === "user" || v.role === "assistant" ? v.role : null;
    const body = str(v.text, 8000);
    const at = typeof v.at === "string" && !Number.isNaN(Date.parse(v.at)) ? v.at : null;
    if (role && body && at) out.push({ role, text: body, at });
  }
  return out.slice(-100);
}

/** 保存ファイルから読み込んだ実行レコードをスキーマ検証・サニタイズする（不正なら null）。 */
function cleanRun(raw: unknown): StoredRun | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id, 64);
  const at = typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? r.at : null;
  const start = str(r.start, 300);
  const status = STATUSES.find((s) => s === r.status);
  const agentRaw = r.agent as Record<string, unknown> | null;
  const agentId = str(agentRaw?.id, 200);
  if (!id || !/^[\w-]+$/.test(id) || !at || !start || !status || !agentId) return null;
  const options = agentRaw?.options && typeof agentRaw.options === "object" && !Array.isArray(agentRaw.options) ? Object.fromEntries(Object.entries(agentRaw.options as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : null;
  const label = str(agentRaw?.label, 200);
  const agent: PlaytestRun["agent"] = { id: agentId, name: str(agentRaw?.name, 200) ?? agentId, ...(options && Object.keys(options).length > 0 ? { options } : {}), ...(label ? { label } : {}) };
  // ステージスナップショット配列に 1 件でも不正要素があればインデックスずれを防ぐため配列全体を破棄する
  const rawScenes = Array.isArray(r.scenes) ? (r.scenes as unknown[]).slice(0, SCENES_KEEP).map(cleanScene) : [];
  const scenes = rawScenes.every((x): x is StageState => x !== null) ? rawScenes : [];
  const pages: PlaytestPage[] = (Array.isArray(r.pages) ? r.pages : []).flatMap((x: unknown) => {
    const p = x as Record<string, unknown> | null;
    const place = cleanPlace(p);
    const n = int(p?.n, 1);
    if (!place || n === null) return [];
    const name = str(p?.name, 200);
    const scene = int(p?.scene);
    return [{ n, ...place, speaker: str(p?.speaker, 200), ...(name ? { name } : {}), text: text(p?.text, 4000), ...(scene !== null && scene < scenes.length ? { scene } : {}), ...(p?.seen === true ? { seen: true as const } : {}) }];
  });
  const reactions: PlaytestReaction[] = (Array.isArray(r.reactions) ? r.reactions : []).flatMap((x: unknown) => {
    const v = x as Record<string, unknown> | null;
    const place = cleanPlace(v);
    const rid = str(v?.id, 64);
    const page = int(v?.page, 1);
    const kind = PLAYTEST_REACTIONS.find((k) => k === v?.kind);
    const body = str(v?.text, 400);
    if (!place || !rid || page === null || !kind || !body) return [];
    return [{ id: rid, page, kind, text: body, ...(typeof v?.hit === "boolean" ? { hit: v.hit } : {}), ...place, source: text(v?.source, 1000) }];
  });
  const choices: PlaytestChoice[] = (Array.isArray(r.choices) ? r.choices : []).flatMap((x: unknown) => {
    const v = x as Record<string, unknown> | null;
    const place = cleanPlace(v);
    const after = int(v?.after);
    const opts = Array.isArray(v?.options) ? (v.options as unknown[]).map((o) => text(o, 400)) : null;
    const picked = int(v?.picked);
    if (!place || after === null || !opts || opts.length === 0 || picked === null || picked >= opts.length) return [];
    const same = str(v?.same, 300);
    return [{ after, ...place, options: opts, picked, reason: text(v?.reason, 400), ...(v?.fallback === true ? { fallback: true as const } : {}), ...(same ? { same } : {}), ...(v?.seen === true ? { seen: true as const } : {}), ...(v?.guided === true ? { guided: true as const } : {}) }];
  });
  const turns: PlaytestTurn[] = (Array.isArray(r.turns) ? r.turns : []).flatMap((x: unknown) => {
    const v = x as Record<string, unknown> | null;
    const from = int(v?.from);
    const to = int(v?.to);
    const interest = v?.interest === null ? null : int(v?.interest);
    return from !== null && to !== null ? [{ from, to, interest: interest !== null && interest <= 4 ? interest : null }] : [];
  });
  const spot = (x: unknown): PlaytestFinal["best"] => {
    const v = x as Record<string, unknown> | null;
    const place = cleanPlace(v);
    const page = int(v?.page, 1);
    const source = typeof v?.source === "string" ? v.source.slice(0, 1000) : null;
    return place && page !== null ? { page, why: text(v?.why, 400), ...place, ...(source !== null ? { source } : {}) } : null;
  };
  const f = r.final as Record<string, unknown> | null;
  const final: PlaytestFinal | null = f && typeof f === "object" && typeof f.overall === "string" ? { overall: f.overall.slice(0, 2000), best: spot(f.best), worst: spot(f.worst), recommend: int(f.recommend) } : null;
  const hashes = r.hashes && typeof r.hashes === "object" && !Array.isArray(r.hashes) ? Object.fromEntries(Object.entries(r.hashes as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  const uptoRaw = r.upto as { scene?: unknown; next?: unknown } | null;
  const upto = uptoRaw && typeof uptoRaw === "object" ? { scene: str(uptoRaw.scene, 200), next: str(uptoRaw.next, 300) } : null;
  const loop = cleanPlace(r.loop);
  const error = str(r.error, 400);
  const handoffs: PlaytestHandoff[] = (Array.isArray(r.handoffs) ? r.handoffs : []).flatMap((x: unknown) => {
    const v = x as Record<string, unknown> | null;
    const after = int(v?.after);
    const at = int(v?.choices);
    if (after === null || at === null) return [];
    const guesses = (Array.isArray(v?.guesses) ? (v.guesses as unknown[]) : []).flatMap((g) => (typeof g === "string" && g.trim() !== "" ? [g.slice(0, 400)] : [])).slice(0, 20);
    return [{ after, choices: at, summary: text(v?.summary, 4000), feeling: text(v?.feeling, 1000), guesses, best: cleanHandoffSpot(v?.best), worst: cleanHandoffSpot(v?.worst) }];
  });
  const memo = (Array.isArray(r.memo) ? r.memo : []).flatMap((x: unknown, index: number) => {
    const v = x as Record<string, unknown> | null;
    const id = int(v?.id) ?? index + 1;
    const page = int(v?.page);
    const t = text(v?.text, 400);
    return page !== null && t ? [{ id, page, text: t }] : [];
  });
  const memoLog: PlaytestMemoEdit[] = (Array.isArray(r.memoLog) ? r.memoLog : []).flatMap((x: unknown) => {
    const v = x as Record<string, unknown> | null;
    const id = int(v?.id);
    const page = int(v?.page);
    const op = v?.op === "add" || v?.op === "edit" || v?.op === "remove" ? v.op : null;
    if (id === null || page === null || !op) return [];
    return [{ op, id, page, ...(typeof v?.text === "string" ? { text: v.text.slice(0, 400) } : {}), ...(typeof v?.before === "string" ? { before: v.before.slice(0, 400) } : {}) }];
  });
  const retries: PlaytestRetry[] = (Array.isArray(r.retries) ? r.retries : []).flatMap((x: unknown) => {
    const v = x as Record<string, unknown> | null;
    const after = int(v?.after);
    const count = int(v?.choices);
    const back = int(v?.back);
    const ending = cleanEnding(v?.ending);
    if (after === null || count === null || back === null || !ending || back >= choices.length) return [];
    return [{ after, choices: count, ending, at: cleanPlace(v?.at), back }];
  });
  const ending = r.ending === null ? null : cleanEnding(r.ending);
  const screenExclude = cleanScreenExclude(r.screenExclude);
  const screenNote = SCREEN_NOTES.find((x) => x === r.screenNote);
  const evaluation = cleanEvaluation(r.evaluation);
  const chat = cleanChat(r.chat);
  return {
    id,
    at,
    start,
    entry: r.entry === true,
    persona: text(r.persona, 1000),
    personaKind: KINDS.find((k) => k === r.personaKind) ?? "custom",
    agent,
    status,
    ...(error ? { error } : {}),
    ...(r.timeout === true ? { timeout: true as const } : {}),
    ms: int(r.ms) ?? 0,
    ...(r.screen === true ? { screen: true as const } : {}),
    ...(r.screen === true && screenExclude.length > 0 ? { screenExclude } : {}),
    ...(r.screen === true && screenNote ? { screenNote } : {}),
    ...(text(r.guide, PLAYTEST_GUIDE_MAX) ? { guide: text(r.guide, PLAYTEST_GUIDE_MAX) } : {}),
    ...(text(r.goal, 400) ? { goal: text(r.goal, 400) } : {}),
    ...(PLAYTEST_MODES.find((m) => m === r.mode) ? { mode: PLAYTEST_MODES.find((m) => m === r.mode)! } : {}),
    ...(PLAYTEST_GOAL_STRATEGIES.find((s) => s === r.goalStrategy) ? { goalStrategy: PLAYTEST_GOAL_STRATEGIES.find((s) => s === r.goalStrategy)! } : {}),
    ...(int(r.maxRetries, 0) !== null ? { maxRetries: Math.min(PLAYTEST_MAX_RETRIES_LIMIT, int(r.maxRetries, 0)!) } : {}),
    ...(text(r.priorKnowledge, PLAYTEST_KNOWLEDGE_MAX) ? { priorKnowledge: text(r.priorKnowledge, PLAYTEST_KNOWLEDGE_MAX) } : {}),
    ...(upto ? { upto } : {}),
    ...(loop ? { loop } : {}),
    pages,
    reactions,
    choices,
    turns,
    ...(handoffs.length > 0 ? { handoffs } : {}),
    ...(memo.length > 0 ? { memo } : {}),
    ...(memoLog.length > 0 ? { memoLog } : {}),
    ...(retries.length > 0 ? { retries } : {}),
    // エンディング情報は完走（done）レコードのみ保持する（null は明示エンディングコマンド以外の自然終了、旧レコードでは undefined）
    ...(status === "done" && (r.ending === null || ending) ? { ending } : {}),
    final,
    ...(evaluation ? { evaluation } : {}),
    ...(chat.length > 0 ? { chat } : {}),
    hashes,
    ...(scenes.length > 0 ? { scenes } : {}),
  };
}

/** 既存記録を読めなかった場合は閲覧できる分だけ返し、未作成（null）と区別して上書きを防ぐ。 */
function readStored(path: string): { stored: Stored; expected?: string | null } {
  const empty: Stored = { runs: [], ignored: [] };
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) return { stored: empty, expected: null };
    if (stat.size > STORE_READ_MAX) return { stored: empty };
    const source = readFileSync(path, "utf8");
    const raw = JSON.parse(source) as { runs?: unknown; ignored?: unknown } | null;
    if (!raw || !Array.isArray(raw.runs)) return { stored: empty };
    const runs = raw.runs.map(cleanRun).filter((r): r is StoredRun => r !== null).slice(0, PLAYTEST_RUNS_KEEP);
    const ignored = (Array.isArray(raw.ignored) ? raw.ignored : []).filter((x): x is string => typeof x === "string" && /^[\w-]{1,64}$/.test(x)).slice(-PLAYTEST_IGNORED_MAX);
    const stored = { runs, ignored };
    if (runs.length !== raw.runs.length || (raw.ignored !== undefined && (!Array.isArray(raw.ignored) || ignored.length !== raw.ignored.length))) return { stored };
    return { stored, expected: source };
  } catch {
    // 壊れたファイルを消さず、Studio 本体の起動は妨げない
    return { stored: empty };
  }
}

/** 現在 AI 応答待ちの区切り情報をクライアント表示用の形式（ページ番号範囲とファイル別行範囲）に変換する。 */
function pendingOf(p: NonNullable<ReadLive["pending"]>, next: number): PlaytestPending {
  const places: PlaytestPending["places"] = [];
  for (const page of p.pages) {
    const last = places.at(-1);
    if (last && last.file === page.file) {
      last.from = Math.min(last.from, page.line);
      last.to = Math.max(last.to, page.line);
    } else places.push({ file: page.file, from: page.line, to: page.line });
  }
  return { from: p.pages[0]?.n ?? next, to: p.pages.at(-1)?.n ?? next - 1, places, ...(p.choice ? { choice: { ...p.choice } } : {}), ...(p.final ? { final: true as const } : {}), ...(p.handoff ? { handoff: true as const } : {}) };
}

/** クライアント返却用に `scenes` を除外した `PlaytestRun` コピーを作る（配列は浅いコピーとし要素ごとの `structuredClone` を省く）。 */
function publicRun(run: StoredRun): PlaytestRun {
  const { scenes: _scenes, ...rest } = run;
  return {
    ...rest,
    pages: [...rest.pages],
    reactions: [...rest.reactions],
    choices: [...rest.choices],
    turns: [...rest.turns],
    ...(rest.handoffs ? { handoffs: [...rest.handoffs] } : {}),
    ...(rest.retries ? { retries: [...rest.retries] } : {}),
    ...(rest.memo ? { memo: [...rest.memo] } : {}),
    ...(rest.memoLog ? { memoLog: [...rest.memoLog] } : {}),
    ...(rest.chat ? { chat: [...rest.chat] } : {}),
    ...(rest.pending ? { pending: { ...rest.pending, places: [...rest.pending.places] } } : {}),
  };
}

/** AI の応答が確定している最終ページ番号（完了ターンの `to` の最大値、応答待ちの未完了ターンは含まない）を返す。 */
export function answeredUpto(run: Pick<PlaytestRun, "turns">): number {
  let max = 0;
  for (const t of run.turns) if (t.from <= t.to && t.to > max) max = t.to;
  return max;
}

/**
 * 再開可能地点を判定する。失敗・キャンセル・旧上限停止のレコードは応答確定済みページの次から再開可能（1 ターンも完了していなければ新規実行と同じため不可）。
 * 完走レコードのうち明示エンディングコマンドを通らず終了したもの（旧形式レコードを含む）は、現行シナリオでバッドエンド扱いになる場合の選択肢やり直し再開を許可する。
 */
function resumable(run: StoredRun): { page: number } | { choice: true } | null {
  if (run.status === "failed" || run.status === "cancelled" || run.status === "limit") {
    const upto = answeredUpto(run);
    return upto > 0 || run.choices.length > 0 ? { page: upto + 1 } : null;
  }
  if (run.status === "done" && !run.ending && run.choices.length > 0) return { choice: true };
  return null;
}

/** 再開実行のために既存レコードからランタイムリプレイ用の `ReadResume` データを構築する（`ended` は完走・総評取得済みレコードか）。 */
function replayOf(run: StoredRun, ended: boolean): ReadResume {
  return {
    pages: run.pages.map((p) => ({ n: p.n, file: p.file, line: p.line, speaker: p.speaker, ...(p.name ? { name: p.name } : {}), text: p.text, ...(p.scene !== undefined ? { scene: p.scene } : {}), ...(p.seen ? { seen: true as const } : {}) })),
    scenes: structuredClone(run.scenes ?? []),
    reactions: run.reactions.map((r) => ({ page: r.page, kind: r.kind, text: r.text, ...(r.hit === undefined ? {} : { hit: r.hit }), file: r.file, line: r.line })),
    choices: run.choices.map((x) => ({ after: x.after, file: x.file, line: x.line, options: [...x.options], picked: x.picked, reason: x.reason, ...(x.fallback ? { fallback: true } : {}), ...(x.same ? { same: x.same } : {}), ...(x.seen ? { seen: true as const } : {}) })),
    turns: run.turns.map((t) => ({ from: t.from, to: t.to, interest: t.interest })),
    handoffs: (run.handoffs ?? []).map((h) => structuredClone(h)),
    retries: (run.retries ?? []).map((x) => structuredClone(x)),
    memo: (run.memo ?? []).map((m) => ({ ...m })),
    memoLog: (run.memoLog ?? []).map((e) => ({ ...e })),
    ...(ended ? { ended: true } : {}),
  };
}

/**
 * 読書メモ用 MCP スクリプト（`../reader/memo-mcp.mjs`）と一時データファイルを準備する。
 * Node 以外の環境（ブラウザ版など）やスクリプト未検出・一時ディレクトリ作成失敗時は null を返す（JSON 応答ベースのメモ更新へフォールバック）。
 */
function memoToolFor(id: string): { script: string; dir: string; file: string } | null {
  if (typeof process === "undefined" || !process.versions?.node) return null;
  try {
    const script = fileURLToPath(new URL("../reader/memo-mcp.mjs", import.meta.url));
    if (!existsSync(script)) return null;
    const dir = join(tmpdir(), `liminalia-memo-${id.replace(/[^\w-]/g, "_")}-${randomUUID().slice(0, 8)}`);
    mkdirSync(dir, { recursive: true });
    return { script, dir, file: join(dir, "memo.json") };
  } catch {
    // MCP スクリプトを利用できない環境では JSON 応答フィールドのみで読書メモを管理する
    return null;
  }
}

/** スクリーンショット除外指定の配列を正規化する（空白除去・重複排除・件数上限適用）。 */
export function cleanScreenExclude(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 200);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= PLAYTEST_SCREEN_EXCLUDE_MAX) break;
  }
  return out;
}

/** 指定ページが `screenExclude`（`ファイル`・`ファイル#ラベル`・`#ラベル`）のいずれかに該当するか判定する。 */
export function matchesScreenExclude(
  page: { file: string; line: number },
  excludes: readonly string[],
  labels: ReadonlyMap<string, readonly { name: string; line: number }[]>,
): boolean {
  if (excludes.length === 0) return false;
  let cachedScene: string | null | undefined;
  const currentScene = (): string | null => {
    if (cachedScene === undefined) cachedScene = sceneOf(labels.get(page.file) ?? [], page.line)?.name ?? null;
    return cachedScene;
  };
  for (const raw of excludes) {
    const entry = raw.trim();
    if (!entry) continue;
    if (entry.startsWith("#")) {
      const label = entry.slice(1).trim();
      if (label && currentScene() === label) return true;
      continue;
    }
    const hash = entry.indexOf("#");
    if (hash >= 0) {
      const file = entry.slice(0, hash).trim().replace(/\.lim$/i, "");
      const label = entry.slice(hash + 1).trim();
      if (file === page.file && label && currentScene() === label) return true;
      continue;
    }
    const file = entry.replace(/\.lim$/i, "");
    if (file === page.file) return true;
  }
  return false;
}

/** 指定行が属するシーンラベル（その行以前で最も近いラベル）を返す。 */
function sceneOf(labels: readonly { name: string; line: number }[], line: number): { name: string; line: number } | null {
  let found: { name: string; line: number } | null = null;
  for (const l of labels) if (l.line <= line && (!found || l.line >= found.line)) found = l;
  return found;
}

/** 再開した実行が元の記録より先へ進行したか（完了ターン数または選択回数が増加したか）を判定する。 */
function progressed(run: Pick<PlaytestRun, "turns" | "choices">, base: Pick<PlaytestRun, "turns" | "choices">): boolean {
  return run.turns.length > base.turns.length || run.choices.length > base.choices.length;
}

/** 保存サイズ上限 `max` 内に収まるよう保持する最新レコード件数を算出する（最新 1 件は必ず残す）。 */
export function runsWithin(sizes: readonly number[], extra: number, max: number): number {
  let total = sizes.reduce((a, b) => a + b, extra);
  let keep = sizes.length;
  while (keep > 1 && total > max) total -= sizes[--keep]!;
  return keep;
}

/** 記録時点の行テキスト（`source`）が現在のファイル内のどの行にあるか探索する（同位置 → 前後近傍の順、見つからなければ null）。 */
export function locateLine(lines: readonly string[], line: number, source: string): number | null {
  if (lines[line - 1] === source) return line;
  if (source.trim() === "") return null;
  for (let d = 1; d <= MOVE_REACH; d++) {
    if (lines[line - 1 - d] === source) return line - d;
    if (lines[line - 1 + d] === source) return line + d;
  }
  return null;
}

export class PlaytestRunner {
  private stored: Stored;
  private expected: string | null | undefined;
  private storageWarning: PlaytestsState["storageWarning"];
  /** 現在実行中のテストプレイレコード（再開時は元レコードと同じ ID で動作し、クライアントは履歴と同じ形式で参照する）。 */
  private live: StoredRun | null = null;
  /** 実行中レコードの更新リビジョン番号（変化がないポーリング時の再構築と全量送信を省く）。 */
  private liveRev = 0;
  /** 実行中に後から `seen`（スクリーンショット送信済みフラグ）が付与されたページ番号集合（増分配信用）。 */
  private liveSeen = new Set<number>();
  /** 実行時間の計測開始時刻と累積経過ミリ秒（再開時は元レコードの経過時間から加算し、一時停止中は `began` が null）。 */
  private clock: { began: number | null; base: number } | null = null;
  /** 一時停止中フラグと、再開またはキャンセルを待機している Promise リゾルバ配列。 */
  private paused = false;
  private pauseWaiters: (() => void)[] = [];
  private stop: AbortController | null = null;
  private job: Promise<void> = Promise.resolve();
  private readonly closing = new AbortController();
  private readonly root: string;
  private readonly path: string;
  /** テストプレイ完了後の AI 読者チャットセッションキャッシュ（記録 ID ごとに再利用）。 */
  private readonly chatSessions = new Map<string, ConsultSession | null>();
  /** 評価とチャットの双方で、接続待ちから保存完了まで記録を占有する。 */
  private readonly consulting = new Set<string>();

  constructor(
    root: string,
    private readonly host: PlaytestHost,
    private readonly limits: Partial<ReadLimits> = {},
  ) {
    this.root = root;
    this.path = join(root, PLAYTESTS_FILE);
    const initial = readStored(this.path);
    this.stored = initial.stored;
    this.expected = initial.expected;
    if (this.expected === undefined) this.storageWarning = "unreadable";
  }

  /** クライアント表示用のテストプレイ一覧状態を返す（新しい順、実行中があれば先頭）。 */
  state(): PlaytestsState {
    const ignored = new Set(this.stored.ignored);
    const live = this.live;
    // 再開実行中は元レコードと同一 ID が重複表示されないよう実行中レコードで置き換える
    const runs = [...(live ? [live] : []), ...this.stored.runs.filter((r) => r.id !== live?.id)].map((r) => this.summary(r, ignored));
    return { runs, ignored: [...this.stored.ignored], running: live?.id ?? null, ...(this.storageWarning ? { storageWarning: this.storageWarning } : {}) };
  }

  /** 指定 ID のテストプレイ詳細と現在のシナリオからの変更有無・移動行マップを返す（未存在なら 404）。 */
  async view(id: string): Promise<PlaytestRunView> {
    if (this.live?.id === id) return { ...publicRun(this.live), changed: false, stale: [], moved: {}, finalMoved: {}, rev: this.liveRev };
    const run = this.stored.runs.find((r) => r.id === id);
    if (!run) throw new StudioError(404, "そのテストプレイの記録はありません");
    const scripts = await this.host.scripts();
    const now = new Map(scripts.map((s) => [s.file, s] as const));
    const changedFiles = new Set(Object.entries(run.hashes).flatMap(([file, hash]) => (now.get(file)?.hash === hash ? [] : [file])));
    const stale: string[] = [];
    const moved: Record<string, number> = {};
    const lines = new Map<string, string[]>();
    /** 指定シナリオの現在の行配列を取得する（ファイルが削除されていれば null）。 */
    const linesOf = (file: string): string[] | null => {
      const current = now.get(file);
      if (!current) return null;
      let split = lines.get(file);
      if (!split) lines.set(file, (split = current.text.split(/\r?\n/)));
      return split;
    };
    for (const r of run.reactions) {
      if (!changedFiles.has(r.file)) continue;
      const split = linesOf(r.file);
      const at = split ? locateLine(split, r.line, r.source) : null;
      if (at === null) stale.push(r.id);
      else if (at !== r.line) moved[r.id] = at;
    }
    // 総評のベスト・ワースト行もシナリオ編集で行移動していれば現在の行番号へ追従させる
    const finalMoved: PlaytestRunView["finalMoved"] = {};
    for (const key of ["best", "worst"] as const) {
      const spot = run.final?.[key];
      if (!spot || spot.source === undefined || !changedFiles.has(spot.file)) continue;
      const split = linesOf(spot.file);
      const at = split ? locateLine(split, spot.line, spot.source) : null;
      if (at !== null && at !== spot.line) finalMoved[key] = at;
    }
    return { ...publicRun(run), changed: changedFiles.size > 0, stale, moved, finalMoved };
  }

  /**
   * 実行中テストプレイの増分データを返す（`since` 以降に追加された要素のみ。実行完了済みまたはロールバックで配列が縮んだ場合は全量 `PlaytestRunView` を返す）。
   */
  async viewDelta(
    id: string,
    since: { pages: number; reactions: number; choices: number; turns: number; handoffs: number; retries: number; memoEdits?: number; rev?: number },
  ): Promise<PlaytestRunView | PlaytestRunDelta> {
    const live = this.live;
    const handoffs = live?.handoffs ?? [];
    const retries = live?.retries ?? [];
    const memoLog = live?.memoLog ?? [];
    const memoEdits = since.memoEdits ?? memoLog.length;
    if (
      !live ||
      live.id !== id ||
      since.pages > live.pages.length ||
      since.reactions > live.reactions.length ||
      since.choices > live.choices.length ||
      since.turns > live.turns.length ||
      since.handoffs > handoffs.length ||
      since.retries > retries.length ||
      memoEdits > memoLog.length
    ) {
      return this.view(id);
    }
    const ms = this.elapsedMs(live.ms);
    const liveStatus: "running" | "paused" = live.status === "paused" ? "paused" : "running";
    if (since.rev !== undefined && since.rev === this.liveRev && memoEdits === memoLog.length) {
      return {
        delta: true,
        id: live.id,
        rev: this.liveRev,
        ms,
        status: liveStatus,
        ...(live.screenNote ? { screenNote: live.screenNote } : {}),
        pending: live.pending ?? null,
        pages: [],
        reactions: [],
        choices: [],
        turns: [],
        handoffs: [],
        retries: [],
      };
    }
    const seenPages: number[] = [];
    for (const n of this.liveSeen) if (n <= since.pages) seenPages.push(n);
    return {
      delta: true,
      id: live.id,
      rev: this.liveRev,
      ms,
      status: liveStatus,
      ...(live.screenNote ? { screenNote: live.screenNote } : {}),
      pending: live.pending ?? null,
      pages: live.pages.slice(since.pages),
      ...(seenPages.length > 0 ? { seenPages } : {}),
      reactions: live.reactions.slice(since.reactions),
      choices: live.choices.slice(since.choices),
      turns: live.turns.slice(since.turns),
      handoffs: handoffs.slice(since.handoffs),
      retries: retries.slice(since.retries),
      ...(memoEdits < memoLog.length ? { memo: live.memo ?? [], memoLog: memoLog.slice(memoEdits) } : {}),
    };
  }

  /** 指定レコード・スナップショット番号のステージ状態を返す（プレイ状況プレビュー用、未存在時は 404）。 */
  scene(id: string, index: number): StageState {
    const run = this.live?.id === id ? this.live : this.stored.runs.find((r) => r.id === id);
    const scene = run?.scenes?.[index];
    if (!scene) throw new StudioError(404, "その画面の記録はありません");
    return scene;
  }

  /** 新規テストプレイを非同期開始する（既に別のテストプレイが実行中なら `busy` を返す）。 */
  async start(o: PlaytestStart): Promise<{ started: true; id: string } | { started: false; reason: "busy" }> {
    if (this.live) return { started: false, reason: "busy" };
    const began = this.now();
    const id = randomUUID().slice(0, 12);
    // 起動準備中の重複開始を防ぐため、先に `this.live` へ実行中レコードをセットする
    const screenExclude = o.screen ? cleanScreenExclude(o.screenExclude) : [];
    const run: StoredRun = {
      id, at: new Date(began).toISOString(), start: o.start ?? "", entry: !o.start,
      persona: o.persona, personaKind: o.personaKind, agent: o.agent, status: "running", ms: 0,
      ...(o.screen ? { screen: true as const } : {}),
      ...(o.screen && screenExclude.length > 0 ? { screenExclude } : {}),
      ...(o.guide ? { guide: o.guide } : {}),
      ...(o.goal ? { goal: o.goal } : {}),
      ...(o.mode ? { mode: o.mode } : {}),
      ...(o.goalStrategy ? { goalStrategy: o.goalStrategy } : {}),
      ...(o.maxRetries !== undefined ? { maxRetries: o.maxRetries } : (o.mode ?? (o.goal ? "goal" : "blind")) === "blind" ? { maxRetries: PLAYTEST_DEFAULT_MAX_RETRIES } : {}),
      ...(o.priorKnowledge ? { priorKnowledge: o.priorKnowledge } : {}),
      pages: [], reactions: [], choices: [], turns: [], final: null, hashes: {},
    };
    this.launch(run, null, o.camera);
    return { started: true, id };
  }

  /**
   * 失敗・キャンセル・旧上限停止のテストプレイを AI 応答確定済み地点の次から再開する（旧完走レコードのバッドエンド分岐再開にも対応）。
   * 既存の選択列を高速リプレイし、AI への新規問い合わせ地点に追いついた時点でレスポンスを返す。シナリオ変更等でリプレイが乖離した場合は元レコードを維持したまま 409 を返す。
   * 再開後に元の記録より先へ進んだ場合（新規ターン完了・完走・ループ停止）のみ保存レコードを更新し、進まずに中断・再失敗した場合は元レコードの内容を保つ。
   */
  async resume(id: string, o: { camera?: PlaytestCamera } = {}): Promise<{ started: true; id: string; ended?: true } | { started: false; reason: "busy" }> {
    if (this.live || this.consulting.has(id)) return { started: false, reason: "busy" };
    const base = this.stored.runs.find((r) => r.id === id);
    if (!base) throw new StudioError(404, "そのテストプレイの記録はありません");
    if (!resumable(base)) throw new StudioError(409, "再開できる所がありません。再実行してください");
    // 応答確定済みページまでのデータを引き継いで開始する（終了ステータス・総評・ハッシュは再開実行側の結果で更新する）
    const copy = structuredClone(base);
    const upto = answeredUpto(copy);
    const handoffs = (copy.handoffs ?? []).filter((h) => h.after <= upto);
    const retries = (copy.retries ?? []).filter((x) => x.after <= upto);
    const run: StoredRun = {
      id: copy.id,
      at: copy.at,
      start: copy.start,
      entry: copy.entry,
      persona: copy.persona,
      personaKind: copy.personaKind,
      agent: copy.agent,
      status: "running",
      ms: copy.ms,
      ...(copy.screen ? { screen: true as const } : {}),
      ...(copy.screen && copy.screenExclude?.length ? { screenExclude: [...copy.screenExclude] } : {}),
      ...(copy.screen && copy.screenNote ? { screenNote: copy.screenNote } : {}),
      ...(copy.guide ? { guide: copy.guide } : {}),
      ...(copy.goal ? { goal: copy.goal } : {}),
      ...(copy.mode ? { mode: copy.mode } : {}),
      ...(copy.goalStrategy ? { goalStrategy: copy.goalStrategy } : {}),
      ...(copy.maxRetries !== undefined ? { maxRetries: copy.maxRetries } : {}),
      ...(copy.priorKnowledge ? { priorKnowledge: copy.priorKnowledge } : {}),
      pages: copy.pages.slice(0, upto),
      reactions: copy.reactions.filter((x) => x.page <= upto),
      choices: copy.choices,
      turns: copy.turns,
      ...(handoffs.length > 0 ? { handoffs } : {}),
      ...(retries.length > 0 ? { retries } : {}),
      // 読書メモも応答確定済みページ時点までの編集ログをリプレイして復元する
      ...(() => {
        const log = copy.memoLog ?? (copy.memo ?? []).map((m) => ({ ...m, op: "add" as const }));
        const at = memoUpto(log, upto);
        return at.log.length > 0 ? { memo: at.memo, memoLog: at.log } : {};
      })(),
      final: null,
      hashes: {},
      ...(copy.scenes ? { scenes: copy.scenes } : {}),
    };
    let ready!: (ended: boolean) => void;
    let refuse!: (e: Error) => void;
    const caught = new Promise<boolean>((done, fail) => {
      ready = done;
      refuse = fail;
    });
    const resuming: Resuming = { base, caught: false, ready: (ended) => ready(ended), refuse: (e) => refuse(e) };
    this.launch(run, resuming, o.camera);
    const ended = await caught;
    return { started: true, id, ...(ended ? { ended: true as const } : {}) };
  }

  /** 実行中のテストプレイを一時停止する（次の区切り送信前に待機し、経過時間タイマーも止める）。 */
  pause(id?: string): void {
    if (!this.live || (id && this.live.id !== id) || this.paused || this.live.status !== "running") return;
    if (this.clock && this.clock.began !== null) {
      this.clock.base += Math.max(0, this.now() - this.clock.began);
      this.clock.began = null;
      this.live.ms = this.clock.base;
    }
    this.paused = true;
    this.live.status = "paused";
    this.liveRev++;
  }

  /** 一時停止中のテストプレイを再開する（同一 AI セッションを維持したまま続行）。 */
  unpause(id?: string): void {
    if (!this.live || (id && this.live.id !== id) || !this.paused) return;
    this.paused = false;
    this.live.status = "running";
    if (this.clock && this.clock.began === null) this.clock.began = this.now();
    this.liveRev++;
    this.wakePaused();
  }

  /** 実行中のテストプレイをキャンセルする（一時停止中でも即時中断し、受信済みの反応は保存する）。 */
  cancel(id?: string): void {
    if (!this.live || (id && this.live.id !== id)) return;
    this.paused = false;
    this.wakePaused();
    this.stop?.abort();
  }

  private wakePaused(): void {
    const waiters = this.pauseWaiters.splice(0);
    for (const wake of waiters) wake();
  }

  private waitIfPaused(signal: AbortSignal): Promise<void> {
    if (!this.paused || signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        signal.removeEventListener("abort", done);
        const idx = this.pauseWaiters.indexOf(done);
        if (idx >= 0) this.pauseWaiters.splice(idx, 1);
        resolve();
      };
      this.pauseWaiters.push(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  /** 実行レコードをアクティブ状態にセットしてバックグラウンド実行を開始する（`resume` は再開時の元レコード情報）。 */
  private launch(run: StoredRun, resume: Resuming | null, camera?: PlaytestCamera): void {
    const began = this.now();
    this.live = run;
    this.liveRev++;
    this.liveSeen.clear();
    this.paused = false;
    this.pauseWaiters = [];
    this.clock = { began, base: run.ms };
    const stop = new AbortController();
    this.stop = stop;
    this.job = this.run(run, began, AbortSignal.any([stop.signal, this.closing.signal]), resume, camera).then(
      () => this.finish(run, resume),
      (e: unknown) => {
        run.status = "failed";
        run.error = (e instanceof Error ? e.message : String(e)).slice(0, 400);
        this.finish(run, resume);
      },
    );
  }

  /** 保存済みのテストプレイ履歴を削除する（実行中のレコードは削除不可）。 */
  remove(id: string): void {
    this.checkIdle(id);
    if (this.live?.id === id) throw new StudioError(409, "動いているテストプレイは消せません。先に中止してください");
    const rest = this.stored.runs.filter((r) => r.id !== id);
    if (rest.length === this.stored.runs.length) throw new StudioError(404, "そのテストプレイの記録はありません");
    const previous = this.stored.runs;
    this.stored.runs = rest;
    if (!this.save()) {
      this.stored.runs = previous;
      throw new StudioError(409, "履歴を保存できないため記録を削除しませんでした");
    }
    this.closeChatSession(id);
    removePlaytestNotes(this.root, id);
  }

  /**
   * テストプレイの蓄積型読書ノートを基に、AI による多観点シナリオ評価（S+〜D 総合ランクおよび 6 観点スコア）を生成・保存する。
   */
  async evaluate(id: string): Promise<PlaytestEvaluation> {
    if (this.live?.id === id) throw new StudioError(409, "実行中のテストプレイは評価できません。終わってから実行してください");
    const run = this.stored.runs.find((r) => r.id === id);
    if (!run) throw new StudioError(404, "そのテストプレイの記録はありません");
    return this.consult(run, "evaluate", "", (text) => {
      const evaluated = parseEvaluation(text, new Date(this.now()).toISOString());
      if (!evaluated) throw new StudioError(502, "シナリオ評価の結果を読み取れませんでした");
      run.evaluation = evaluated;
      this.save();
      return evaluated;
    });
  }

  /**
   * テストプレイ完了後の AI 読者とチャットする（蓄積型読書ノートを記憶として渡し、同一レコードへの連続質問ではセッションを再利用する）。
   */
  async chat(id: string, message: string): Promise<{ reply: PlaytestChatMessage; chat: PlaytestChatMessage[] }> {
    if (message.length > 4000) throw new StudioError(400, "メッセージは 4000 文字以内で送ってください");
    const trimmed = message.trim();
    if (!trimmed) throw new StudioError(400, "メッセージを送ってください");
    if (this.live?.id === id) throw new StudioError(409, "実行中のテストプレイとは話せません。終わってから話しかけてください");
    const run = this.stored.runs.find((r) => r.id === id);
    if (!run) throw new StudioError(404, "そのテストプレイの記録はありません");
    return this.consult(run, "chat", trimmed, (text) => {
      const at = new Date(this.now()).toISOString();
      const userMsg: PlaytestChatMessage = { role: "user", text: trimmed, at };
      const reply: PlaytestChatMessage = { role: "assistant", text: text.trim().slice(0, 8000), at };
      run.chat = [...(run.chat ?? []), userMsg, reply].slice(-100);
      this.save();
      return { reply, chat: [...run.chat] };
    });
  }

  private checkIdle(id: string): void {
    if (this.consulting.has(id)) throw new StudioError(409, "前の返事を待っています");
  }

  /** 接続・応答の合計時間を制限する。中止に反応しない接続は、遅れて開いても回答を送らず破棄する。 */
  private async consult<T>(run: StoredRun, kind: "evaluate" | "chat", trimmed: string, accept: (text: string) => T): Promise<T> {
    const id = run.id;
    const chat = kind === "chat";
    this.checkIdle(id);
    if (this.closing.signal.aborted) throw new StudioError(409, "中止しました");
    this.consulting.add(id);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.limits.turn ?? READ_LIMITS.turn);
    const signal = AbortSignal.any([timeout.signal, this.closing.signal]);
    let rejectStop!: (e: StudioError) => void;
    const stopped = new Promise<never>((_, reject) => { rejectStop = reject; });
    const onStop = () => rejectStop(timeout.signal.aborted
      ? new StudioError(504, "AI の返事がないため中止しました")
      : new StudioError(409, "中止しました"));
    signal.addEventListener("abort", onStop, { once: true });
    let session = chat ? this.chatSessions.get(id) : null;
    // 応答待ちの接続は finally 側で閉じる。close() が回収するのは待機中の接続だけ。
    if (session) this.chatSessions.set(id, null);
    let keep = false;
    try {
      let prompt = trimmed;
      if (!session) {
        if (chat) {
          // 接続待ちも最大 2 件に数え、別の質問が進行中のセッションは追い出さない。
          if (this.chatSessions.size >= 2) {
            const idle = [...this.chatSessions.keys()].find((key) => !this.consulting.has(key));
            if (!idle) throw new StudioError(409, "ほかの記録の返事を待っています");
            this.closeChatSession(idle);
          }
          this.chatSessions.set(id, null);
        }
        const notes = readOrBuildPlaytestNotes(this.root, run);
        if (!chat) prompt = evaluationPrompt(notes);
        else {
          // 新規セッション再作成時に過去のチャット履歴があれば直近 6 往復（12 メッセージ）を引き継ぐ
          const prev = (run.chat ?? []).slice(-12);
          if (prev.length > 0) {
            const history = prev.map((m) => `${m.role === "user" ? "作者" : "あなた"}: ${m.text}`).join("\n");
            prompt = `これまでの会話の続きです。\n${history}\n\n作者の新しい質問:\n${trimmed}`;
          }
        }
        const opening = this.host.openConsult(run.agent.id, {
          instructions: chat ? chatInstructions(run.persona, notes) : evaluationInstructions(run.persona),
          ...(run.agent.options ? { options: run.agent.options } : {}),
          signal,
        }).then((opened) => {
          if (signal.aborted) this.disposeConsult(opened);
          else session = opened;
        });
        await Promise.race([opening, stopped]);
      }
      if (signal.aborted) return await stopped;
      if (!session) throw new StudioError(502, "AI に接続できませんでした");
      const res = await Promise.race([session.ask(prompt, { signal, expectJson: !chat }), stopped]);
      if (signal.aborted) return await stopped;
      if (!this.stored.runs.includes(run)) throw new StudioError(409, "記録が更新されました。読み直してください");
      if (res.reason !== "done" || !res.text.trim()) throw new StudioError(502, res.error ?? (chat ? "AI から返事を受け取れませんでした" : "シナリオ評価を受け取れませんでした"));
      const result = accept(res.text);
      if (chat) {
        this.chatSessions.set(id, session);
        keep = true;
      }
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onStop);
      this.consulting.delete(id);
      if (chat && !keep) this.chatSessions.delete(id);
      if (!keep && session) this.disposeConsult(session);
    }
  }

  /** 指定レコードの AI 読者チャット履歴と保持セッションをリセットする。 */
  resetChat(id: string): void {
    this.checkIdle(id);
    const run = this.stored.runs.find((r) => r.id === id);
    if (!run) throw new StudioError(404, "そのテストプレイの記録はありません");
    const previous = run.chat;
    delete run.chat;
    if (!this.save()) {
      if (previous) run.chat = previous;
      throw new StudioError(409, "履歴を保存できないためチャットを削除しませんでした");
    }
    this.closeChatSession(id);
  }

  private closeChatSession(id: string): void {
    const session = this.chatSessions.get(id);
    this.chatSessions.delete(id);
    if (session) this.disposeConsult(session);
  }

  private disposeConsult(session: ConsultSession): void {
    void session.close().catch(() => {
      // セッションクローズ時のエラーは無視する
    });
  }

  /** 特定の反応 ID を無視リストへ追加または解除する（最大 `PLAYTEST_IGNORED_MAX` 件まで保持）。 */
  ignore(reaction: string, on: boolean): void {
    if (!/^[\w-]{1,64}$/.test(reaction)) throw new StudioError(400, "reaction を送ってください");
    const rest = this.stored.ignored.filter((x) => x !== reaction);
    this.stored.ignored = (on ? [...rest, reaction] : rest).slice(-PLAYTEST_IGNORED_MAX);
    this.save();
  }

  /** 現在実行中のジョブが完了するまで待機する（テストおよびサーバー終了処理用）。 */
  settled(): Promise<void> {
    return this.job;
  }

  /** 実行中のテストプレイを中断して完了を待機し、全チャットセッションもクローズする（開発サーバー終了時）。 */
  async close(): Promise<void> {
    this.paused = false;
    this.wakePaused();
    this.closing.abort();
    for (const id of [...this.chatSessions.keys()]) this.closeChatSession(id);
    await this.job;
  }

  // ---- 内部ヘルパー ----

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private elapsedMs(fallback: number): number {
    const clock = this.clock;
    if (!clock) return fallback;
    return clock.began !== null ? clock.base + Math.max(0, this.now() - clock.began) : clock.base;
  }

  private save(): boolean {
    if (this.expected === undefined) return false;
    try {
      const { runs, ignored } = this.stored;
      // 各レコードの区切りと JSON 外枠を含めて計測する。最新 1 件だけでも上限を超えたら既存ファイルを残す。
      const extra = Buffer.byteLength(JSON.stringify({ runs: [], ignored })) + 1;
      const sizes = runs.map((r) => Buffer.byteLength(JSON.stringify(r)));
      const keep = runsWithin(sizes.map((size, i) => size + (i ? 1 : 0)), extra, STORE_WRITE_MAX);
      // 大きすぎる記録が 2 件目以降へ移動した後も、それを境に過去の履歴をすべて消してしまわない。
      if (sizes.some((size) => extra + size > STORE_WRITE_MAX)) {
        this.storageWarning = "oversize";
        return false;
      }
      const next = runs.slice(0, keep);
      const data = JSON.stringify({ runs: next, ignored }) + "\n";
      if ((statSync(this.path, { throwIfNoEntry: false })?.size ?? 0) > STORE_READ_MAX || replaceFile(this.path, data, this.expected) !== undefined) {
        this.storageWarning = "conflict";
        return false;
      }
      this.expected = data;
      this.stored.runs = next;
      this.storageWarning = undefined;
      return true;
    } catch (e) {
      // 保存失敗時も履歴を間引かず、メモリ上の結果を表示する
      this.storageWarning = "write";
      console.error(e);
      return false;
    }
  }

  private summary(r: StoredRun, ignored: ReadonlySet<string>): PlaytestSummary {
    const last = r.pages.at(-1);
    const active = r.status === "running" || r.status === "paused";
    const isLive = active && this.live === r;
    const resume = active ? null : resumable(r);
    return {
      id: r.id,
      at: r.at,
      start: r.start,
      entry: r.entry,
      persona: r.persona,
      personaKind: r.personaKind,
      agent: r.agent,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      ...(r.timeout ? { timeout: true as const } : {}),
      ms: isLive ? this.elapsedMs(r.ms) : r.ms,
      ...(r.upto ? { upto: r.upto } : {}),
      ...(r.loop ? { loop: r.loop } : {}),
      ...(r.screen ? { screen: true as const } : {}),
      ...(r.screen && r.screenExclude?.length ? { screenExclude: [...r.screenExclude] } : {}),
      ...(r.screen && r.screenNote ? { screenNote: r.screenNote } : {}),
      ...(r.guide ? { guide: r.guide } : {}),
      ...(r.goal ? { goal: r.goal } : {}),
      ...(r.mode ? { mode: r.mode } : {}),
      ...(r.goalStrategy ? { goalStrategy: r.goalStrategy } : {}),
      ...(r.maxRetries !== undefined ? { maxRetries: r.maxRetries } : {}),
      ...(r.priorKnowledge ? { hasPriorKnowledge: true as const } : {}),
      ...(r.status === "done" && r.ending ? { ending: r.ending } : {}),
      pages: r.pages.length,
      findings: r.reactions.filter((x) => PLAYTEST_FINDING_KINDS.includes(x.kind) && !ignored.has(x.id)).length,
      ...(resume ? ("page" in resume ? { resumeFrom: resume.page } : { resumeChoice: true as const }) : {}),
      ...(isLive ? { rev: this.liveRev } : {}),
      last: last ? { file: last.file, line: last.line } : null,
    };
  }

  /**
   * 実行完了したレコードを履歴へ反映する。再開実行（`resume.base` あり）では元の記録より先へ進んだ場合のみレコード全体を置き換え、
   * 進まずに再度失敗・キャンセルされた場合は既存の読了内容を維持したまま終了ステータスとエラー理由のみ更新する（元が完走済みなら総評ごと維持）。
   * リプレイ追いつき前に失敗した場合は元レコードを一切変更せず再開リクエストへエラーを返す。
   */
  private finish(run: StoredRun, resume: Resuming | null): void {
    if (run.status === "running" || run.status === "paused") run.status = "failed";
    delete run.pending;
    const base = resume?.base ?? null;
    // リプレイ不一致時は乖離箇所を含むエラーで再開リクエストを 409 拒否する
    if (resume && !resume.caught) resume.refuse(new StudioError(409, run.status === "cancelled" ? "中止しました" : (run.error ?? "記録の終わりまで進めません")));
    else if (!base) this.stored.runs = [run, ...this.stored.runs.filter((r) => r.id !== run.id)].slice(0, PLAYTEST_RUNS_KEEP);
    else if (run.status === "done" || run.status === "loop" || progressed(run, base)) this.stored.runs = this.stored.runs.map((r) => (r.id === run.id ? run : r));
    else if (base.status !== "done") {
      base.status = run.status;
      if (run.error) base.error = run.error;
      else delete base.error;
      if (run.timeout) base.timeout = true;
      else delete base.timeout;
    }
    this.live = null;
    this.clock = null;
    this.paused = false;
    this.wakePaused();
    this.stop = null;
    if (!this.save()) return;
    // 確定したテストプレイ記録から蓄積型読書ノート（`.liminalia/playtest-notes/<id>.md`）を書き出す
    const saved = this.stored.runs.find((r) => r.id === run.id);
    if (saved) {
      try {
        writePlaytestNotes(this.root, saved);
      } catch (e) {
        console.error(e);
      }
    }
  }

  /**
   * テストプレイ 1 回分の本実行ループ。進行通知（`onLive`）のたびに `run` を更新して実行中プレビューを可能にする。
   * `resume` 指定時は冒頭から既存選択列を高速リプレイして応答確定済み地点の次から AI 問い合わせを再開する。
   */
  private async run(run: StoredRun, began: number, signal: AbortSignal, resume: Resuming | null, openCamera?: PlaytestCamera): Promise<void> {
    const scripts = await this.host.scripts();
    const from = resume ? replayOf(run, resume.base.status === "done") : undefined;
    /** 経過時間のベース値（再開時は元レコードの累積時間を引き継ぐ）。 */
    const base = run.ms;
    // 実行開始時点のシナリオテキストとハッシュを固定して読み進める（読了行テキストと変更検知ハッシュの整合性を保つため）
    const texts = new Map(scripts.map((s) => [s.file, s.text] as const));
    const lines = new Map(scripts.map((s) => [s.file, s.text.split(/\r?\n/)] as const));
    const labels = new Map(scripts.map((s) => [s.file, s.labels] as const));
    if (!run.start) run.start = await this.host.entry();
    const runtime = await this.host.runtime();
    const extra = (await this.host.avoidEndings?.()) ?? [];
    const projectScreenExclude = (await this.host.screenExclude?.()) ?? [];
    const allScreenExclude = cleanScreenExclude([...projectScreenExclude, ...(run.screenExclude ?? [])]);
    // StoryMap 構築に失敗してもテストプレイ自体は続行する（バッドエンド時は直近の選択肢へフォールバック）
    const map = await this.host.storyMap?.().catch((e: unknown) => {
      console.warn(e);
      return undefined;
    });
    if (signal.aborted) {
      run.status = "cancelled";
      return;
    }
    const ids = new Set<string>(run.reactions.map((r) => r.id));
    const copy = (live: ReadLive) => {
      const scenes = (run.scenes ??= []);
      for (let i = scenes.length; i < live.scenes.length; i++) scenes.push(live.scenes[i]!);
      if (scenes.length === 0) delete run.scenes;
      for (let i = run.pages.length; i < live.pages.length; i++) {
        const p = live.pages[i]!;
        run.pages.push({ n: p.n, file: p.file, line: p.line, speaker: p.speaker, ...(p.name ? { name: p.name } : {}), text: p.text, ...(p.scene !== undefined ? { scene: p.scene } : {}), ...(p.seen ? { seen: true as const } : {}) });
      }
      // スクリーンショット送信済みフラグ（seen）は区切り送信時に確定するため、既にコピー済みのページにも反映する
      for (const p of live.pending?.pages ?? []) {
        const mine = run.pages[p.n - 1];
        if (p.seen && mine && mine.n === p.n && !mine.seen) {
          mine.seen = true;
          this.liveSeen.add(mine.n);
        }
      }
      for (let i = run.reactions.length; i < live.reactions.length; i++) {
        const r = live.reactions[i]!;
        let id = reactionId(run.id, r.page, r.kind, r.text);
        // 同一ページに同一種別・同一文言の反応が複数ある場合は連番サフィックスで ID 衝突を避ける
        for (let k = 2; ids.has(id); k++) id = reactionId(run.id, r.page, r.kind, `${r.text}\0${k}`);
        ids.add(id);
        run.reactions.push({ id, page: r.page, kind: r.kind, text: r.text, ...(r.hit === undefined ? {} : { hit: r.hit }), file: r.file, line: r.line, source: lines.get(r.file)?.[r.line - 1] ?? "" });
      }
      for (let i = run.choices.length; i < live.choices.length; i++) {
        const c = live.choices[i]!;
        run.choices.push({ after: c.after, file: c.file, line: c.line, options: [...c.options], picked: c.picked, reason: c.reason, ...(c.fallback ? { fallback: true as const } : {}), ...(c.same ? { same: c.same } : {}), ...(c.seen ? { seen: true as const } : {}), ...(c.guided ? { guided: true as const } : {}) });
      }
      for (let i = run.turns.length; i < live.turns.length; i++) {
        const t = live.turns[i]!;
        run.turns.push({ from: t.from, to: t.to, interest: t.interest });
      }
      const handoffs = (run.handoffs ??= []);
      const prevHandoffs = handoffs.length;
      for (let i = handoffs.length; i < live.handoffs.length; i++) handoffs.push(structuredClone(live.handoffs[i]!));
      if (handoffs.length === 0) delete run.handoffs;
      // セッション引き継ぎが発生するたびに蓄積型読書ノートファイルを更新する
      if (handoffs.length > prevHandoffs) {
        try {
          writePlaytestNotes(this.root, run);
        } catch (e) {
          console.error(e);
        }
      }
      const retries = (run.retries ??= []);
      for (let i = retries.length; i < live.retries.length; i++) retries.push(structuredClone(live.retries[i]!));
      if (retries.length === 0) delete run.retries;
      // 読書メモは上限超過時に古い項目が削除されるため毎回最新配列をコピーする
      if (live.memo.length > 0) run.memo = live.memo.map((m) => ({ ...m }));
      else delete run.memo;
      if (live.memoLog.length > 0) run.memoLog = live.memoLog.map((e) => ({ ...e }));
      else delete run.memoLog;
      if (live.pending) run.pending = pendingOf(live.pending, live.pages.length + 1);
      else delete run.pending;
      run.ms = this.elapsedMs(base + Math.max(0, this.now() - began));
      this.liveRev++;
    };
    // 画面共有モードの設定（前回テキストのみへフォールバック済みの記録を再開する場合はテキストのみで継続）。カメラは初回撮影時に遅延起動し終了時に閉じる
    let camera: Promise<StillCamera> | null = null;
    const look: ReadLook | null =
      run.screen && !run.screenNote
        ? {
            async shoot(stage) {
              if (!openCamera) throw new Error("スクリーンショットを撮れません");
              camera ??= openCamera();
              return (await camera).shoot(stage);
            },
          }
        : null;
    // 読書メモ MCP ツールを準備する（利用不可の環境では JSON 応答フィールドで代替）
    const memoTool = memoToolFor(run.id);
    const result: ReadThroughResult = await readThrough({
      open: () =>
        this.host.openConsult(run.agent.id, {
          instructions: readerInstructions(run.persona, { guide: run.guide, goal: Boolean(run.goal), priorKnowledge: run.priorKnowledge }),
          ...(run.agent.options ? { options: run.agent.options } : {}),
          ...(memoTool ? { mcp: { name: MEMO_MCP, script: memoTool.script, args: [memoTool.file], tools: MEMO_TOOLS } } : {}),
        }),
      ...(memoTool ? { memoFile: memoTool.file } : {}),
      loadSource: async (file) => {
        const t = texts.get(file);
        if (t === undefined) throw new Error(`${file}.lim がありません`);
        return t;
      },
      runtime,
      ...(map ? { map } : {}),
      sources: texts,
      start: run.start,
      ...(run.goal ? { goal: run.goal } : {}),
      ...(run.mode ? { mode: run.mode } : {}),
      ...(run.goalStrategy ? { goalStrategy: run.goalStrategy } : {}),
      ...(run.maxRetries !== undefined ? { maxRetries: run.maxRetries } : {}),
      ...(from ? { resume: from } : {}),
      ...(extra.length > 0 ? { avoidEndings: [...DEFAULT_AVOID_ENDINGS, ...extra] } : {}),
      limits: this.limits,
      signal,
      waitIfPaused: () => this.waitIfPaused(signal),
      onLive: copy,
      onCaughtUp: (ended) => {
        if (!resume) return;
        resume.caught = true;
        resume.ready(ended);
      },
      ...(look
        ? {
            look,
            ...(allScreenExclude.length > 0 ? { screenExclude: (p: { file: string; line: number }) => matchesScreenExclude(p, allScreenExclude, labels) } : {}),
            onScreenNote: (note: PlaytestScreenNote) => {
              run.screenNote = note;
              this.liveRev++;
              // これ以降の撮影は発生しないためカメラをクローズする
              const c = camera as Promise<StillCamera> | null;
              camera = null;
              if (c) void c.then((x) => x.close(), () => undefined);
            },
          }
        : {}),
    }).finally(() => {
      const c = camera as Promise<StillCamera> | null;
      if (c) void c.then((x) => x.close(), () => undefined);
      if (memoTool) rmSync(memoTool.dir, { recursive: true, force: true });
    });
    run.status = result.status;
    if (result.error) run.error = result.error.slice(0, 400);
    // リプレイ追いつき前に中断・失敗した場合は元レコードを更新せず終了する
    if (resume && !resume.caught) return;
    copy({ pages: result.pages, scenes: result.scenes, reactions: result.reactions, choices: result.choices, turns: result.turns, handoffs: result.handoffs, retries: result.retries, memo: result.memo, memoLog: result.memoLog, pending: null });
    if (result.loop) run.loop = { ...result.loop };
    if (result.timeout) run.timeout = true;
    if (result.status === "done") run.ending = result.ending ? { ...result.ending } : null;
    run.ms = this.elapsedMs(base + result.ms);
    const where = (page: number) => run.pages[page - 1];
    const spot = (s: { page: number; why: string } | null): PlaytestFinal["best"] => {
      const p = s ? where(s.page) : undefined;
      return s && p ? { page: s.page, why: s.why, file: p.file, line: p.line, source: lines.get(p.file)?.[p.line - 1] ?? "" } : null;
    };
    run.final = result.final ? { overall: result.final.overall, best: spot(result.final.best), worst: spot(result.final.worst), recommend: result.final.recommend } : null;
    // 旧完走レコードをリプレイして同じ結末に到達し追加質問が発生しなかった場合は元の総評を維持する
    if (resume && !run.final && !progressed(run, resume.base)) run.final = resume.base.final;
    // 実際に通過したファイルのハッシュのみを記録する（未通過ファイルの編集で変更済み扱いにならないようにするため）。
    // 再開実行では元レコードで通過済みだったファイルの旧ハッシュを維持し、再開前に編集された行の反応も正しく変更済みとして表示させる
    const read = new Set([...run.pages.map((p) => p.file), ...run.choices.map((c) => c.file)]);
    run.hashes = { ...Object.fromEntries(scripts.filter((s) => read.has(s.file)).map((s) => [s.file, s.hash] as const)), ...(resume?.base.hashes ?? {}) };
    const last = run.pages.at(-1);
    if (last) {
      const list = labels.get(last.file) ?? [];
      const scene = sceneOf(list, last.line);
      const next = list.find((l) => l.line > last.line) ?? null;
      run.upto = { scene: scene?.name ?? null, next: next ? `${last.file}#${next.name}` : null };
    }
  }
}
