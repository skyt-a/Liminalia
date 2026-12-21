import { providerStopReason, type AgentCapabilities, type AgentDefinition, type CharacterAsk, type ConsultActionId, type ConsultFailure, type ConsultInfo, type ConsultIssue, type ConsultPhase, type ConsultResult, type ConsultSession, type ConsultSource, type PromptAttachment, type TaskManager, type TaskRecord } from "@liminalia/agents";
import { CONSULT_REPLACE_ONLY, REHEARSAL_CAST_MAX, REHEARSAL_SEPARATE_MAX, threadOf, type RehearsalCast, type RehearsalLine, type RehearsalMode } from "@liminalia/editor/agent-types";
import { isPlaceTarget, primaryTarget, type TaskTargetItem } from "@liminalia/editor/agent-targets";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
import { CONSULT_BUSY, CONSULT_NEEDS_LINES, CONSULT_ONE_RANGE, CHARACTER_EMPTY_ANSWER, CHARACTER_NEEDS_QUESTION, CHARACTER_SLOW_ROUTE, CHARACTER_UNREACHABLE, REHEARSAL_REQUEST, REHEARSAL_SEPARATE_LIMIT, REHEARSAL_SPEAKERS, REHEARSAL_THREAD, characterMissing, selectionError } from "../consult-request.ts";
import { characterBrief, characterInstructions, characterResult, reaches, type CharacterSource } from "../character/ask.ts";
import { createMemoryTool, storyOverflowsBudget, type MemoryToolHandle } from "../character/memory.ts";
import { CHARACTER_BUDGET, characterQuestion, ROUTE_BUDGET_MS, type CharacterTurn } from "../character/prompt.ts";
import { rehearsalCharacterInstructions, rehearsalInstructions, rehearsalPrompt, rehearsalResult, rehearsalResultFromLines, rehearsalSpeech, rehearsalStory, rehearsalTurnPrompt } from "../character/rehearsal.ts";
import { StudioError } from "../workspace.ts";
import { checkExpansion, checkProofread, extractLim, lineKind, lintProposal, safeJson, withoutFence } from "../../model/lim-lines.ts";
import type { ConsultProject } from "./project.ts";
import { ACTION_LABELS, buildContext, commandGuide, commandsIn, consultInstructions, makePrompt, rangesSection, reviewPrompt, stagingCommandGuide, type Context } from "./prompt.ts";

/**
 * AI 相談サービス（読み取り専用の AI リクエスト）。作業コピーを作成せずテキスト回答のみを受け取り、依頼と同じ履歴（`TaskRecord`、`stage: "consult"`）に記録する。
 * 旧公式プラグイン「AI 相談」の機能（8 種の定型アクションと自由相談、提案の校閲、参照資料の添付、やりたいことからのコマンド検索）を本体へ統合したもの
 * （docs/design/ai-mode.md 第 3・6 章）。エージェントは `@liminalia/agents` の `startConsult` により空ディレクトリで起動される。
 *
 * 進捗は `consult.phase` とストリーミング断片（`message` イベント）でクライアントに通知する。完了時は結果を `consult.result` に格納し、
 * 旧バージョンのクライアント互換のため途中の断片を整理して最終回答テキスト 1 件のみを `message` として残す（test/records.test.ts）。
 * シナリオ案は必ず校閲（自動セルフレビュー）を通してから返し、構造を保てなければ未検証の案は出さずエラーとする。
 */

export interface ConsultHost {
  manager(): Pick<TaskManager, "start" | "list" | "push" | "touch" | "setCanceler">;
  /** 相談セッションを開始する（エージェント定義の確認と選択オプションの検証を含む）。 */
  open(agent: string, o: { instructions: string; options?: Record<string, string>; mcp?: { name: string; script: string; args: string[]; tools: readonly string[] } }): Promise<ConsultSession>;
  /** 読み込み済みのプロジェクト情報を取得する。 */
  project(): Promise<ConsultProject>;
  /** プロジェクト共通の AI 指示文と参照資料パス一覧（Studio 共有設定）を取得する。 */
  settings(): { instructions: string; references: readonly string[] };
  /** 「キャラクターに聞く」用のデータソース（メモ・台詞・指定範囲までの物語履歴）を取得する（未提供時は機能を拒否）。 */
  character?(): Promise<CharacterSource>;
}

/** 依頼先エージェント定義と検証済みオプション値（`agents.resolvePicks` の解決結果）。 */
export interface ConsultPick {
  def: AgentDefinition;
  options?: Record<string, string>;
  /** UI に表示する選択オプション名ラベル（例: `Sonnet`、`high`）。 */
  label?: string;
}

export interface ConsultRequest {
  mode: "chat" | "action";
  action?: ConsultActionId;
  message?: string;
  instruction?: string;
  /** 選択行範囲。3 つとも未指定の場合は行範囲なしの自由相談（テキスト回答のみ）。 */
  file?: string;
  from?: number;
  to?: number;
  thread?: string;
  blind?: boolean;
  /** 選択行の前後に含めるコンテキスト行数（consult-request.ts）。 */
  around?: number;
  /** 添付する参照資料の選択リスト（登録済み資料のうち今回渡すもの）。 */
  references?: readonly string[];
  /**
   * 検証済みの相談対象リスト（../agent-targets.ts）。TaskRecord に保存し、継続相談時にも同じ対象を引き継ぐ。
   * 本文付きの行範囲（lines）が含まれるのは複数行範囲を選択した相談のみ（このとき file・from・to は未設定で、回答はテキストのみ）。
   */
  targets?: readonly TaskTargetItem[];
  /** プロジェクト外から添付されたファイル一覧（テキストおよび画像のみ）。 */
  attachments?: readonly PromptAttachment[];
  /** 「キャラクターに聞く」設定（mode は chat。file・from・to は質問に引用する対象行）。 */
  character?: CharacterAsk;
  rehearsal?: readonly string[];
  rehearsalMode?: RehearsalMode;
  /** キャラ別 AI モードにおけるキャラクター ID ごとの担当エージェント（省略時は `picks[0]`）。 */
  rehearsalAgents?: Readonly<Record<string, ConsultPick>>;
  picks: readonly ConsultPick[];
}

/** タイムアウトと保持セッション数の上限設定。 */
export interface ConsultLimits {
  /** 相談 1 回あたり（提案生成＋自動セルフレビュー合計）の制限時間（ミリ秒）。 */
  run: number;
  /** 自動セルフレビュー単体の制限時間（ミリ秒）。 */
  review: number;
  /** 継続相談用セッションのアイドル保持時間（ミリ秒）。 */
  idle: number;
  /** 同時保持するアイドルセッションの最大数。 */
  live: number;
}

export const LIMITS: ConsultLimits = { run: 5 * 60_000, review: 60_000, idle: 10 * 60_000, live: 4 };

const CAPABILITIES: AgentCapabilities = { streaming: true, cancel: true, approvals: false, followUp: false, mcp: false, toolEvents: false };
const ACTIVE = new Set(["preparing", "running", "waiting", "checking"]);

/** キャンセルされたことを表す内部例外。 */
class CancelledError extends Error {}

/** システム前置きの SHA-256 ハッシュを計算する（保持中セッションの前置きと一致するか判定する用）。 */
const briefHash = (text: string): string => createHash("sha256").update(text).digest("hex");

/** クライアント側で構造化エラーコードからローカライズ表示できる失敗例外（message はフォールバック用文言）。 */
class ConsultFailureError extends Error {
  constructor(
    message: string,
    readonly failure: ConsultFailure,
  ) {
    super(message);
  }
}

/** 継続相談用にプールしているアクティブ/アイドルセッション。 */
interface Live {
  session: ConsultSession;
  thread: string;
  busy: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** このセッションへコンテキスト同期済みの依頼グループ ID 集合（他エージェントのターンとの差分注入に使用）。 */
  syncedGroups: Set<string>;
  /** 「キャラクターに聞く」セッション作成時点のシナリオリビジョンと前置きハッシュ（シナリオ編集時に前置きの再構築要否を判定）。 */
  brief?: { rev: number; hash: string };
  /** セッションに紐づく一時リソース（過去記憶 MCP の一時ファイルなど）のクリーンアップ関数。 */
  cleanup?: () => void;
}

/** 同一リクエストグループ内で共有される通常相談の実行コンテキスト。 */
interface Job {
  kind?: undefined;
  req: Omit<ConsultRequest, "picks">;
  project: ConsultProject;
  context: Context;
  instructions: string;
  /** 提案の適用方式（選択行の置換か直後への挿入か）。提案検証時の仮適用方法を決める。 */
  how: "replace" | "insert";
  /** 複数行範囲を選択した相談か（true の場合はテキスト回答のみ）。 */
  many: boolean;
  /** プロジェクト外からの添付ファイル一覧（初回プロンプト送信時のみ渡す）。 */
  attachments?: readonly PromptAttachment[];
}

/** 同一リクエストグループ内で共有される「キャラクターに聞く」用の実行コンテキスト（物語履歴を含む前置きはセッション起動時に構築）。 */
interface CharacterJob {
  kind: "character";
  req: { mode: "chat"; message: string };
  ask: CharacterAsk;
  /** 呼びかけに使う表示名（またはキャラクター ID）と、回答行から除去する話者名候補（表示名＋話者名一覧）。 */
  name: string;
  names: string[];
  display?: string;
  /** 質問時に提示・引用されたシナリオ行範囲。 */
  shown?: { file: string; from: number; to: number; text: string };
  project: ConsultProject;
  src: CharacterSource;
}

interface RehearsalJob {
  kind: "rehearsal";
  mode: RehearsalMode;
  req: { mode: "chat"; message: string };
  cast: RehearsalCast[];
  source: ConsultSource;
  src: CharacterSource;
}

const SEPARATE_REHEARSAL_ROUNDS = 2;

type ConsultJob = Job | CharacterJob | RehearsalJob;

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sameOptions = (a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

/** 構造化された相談結果を旧クライアント互換・履歴表示用の単一テキスト（説明＋シナリオ案＋指摘一覧）に整形する。 */
export function displayText(result: ConsultResult): string {
  const parts = [result.text.trim()];
  if (result.kind === "lim" && result.lim) parts.push(`\`\`\`lim\n${result.lim}\n\`\`\``);
  if (result.kind === "issues") for (const i of result.issues) parts.push(`- ${i.line ? `${i.line} 行目 ` : ""}${i.title}: ${i.detail}`);
  return parts.filter(Boolean).join("\n\n");
}

/** AI が返した整合性チェック指摘配列からスキーマに合致する項目のみを抽出する。 */
function cleanIssues(raw: unknown[]): ConsultIssue[] {
  return raw.flatMap((v): ConsultIssue[] => {
    const i = v as Partial<Record<keyof ConsultIssue, unknown>> | null;
    if (!i || typeof i !== "object" || typeof i.title !== "string") return [];
    const severity = i.severity === "error" || i.severity === "warning" ? i.severity : "info";
    return [{ severity, line: typeof i.line === "number" && Number.isInteger(i.line) && i.line >= 1 ? i.line : null, title: i.title, detail: typeof i.detail === "string" ? i.detail : "" }];
  });
}

export class ConsultService {
  private readonly live = new Map<string, Live>();
  /** 到達可能性チェック結果のメモリキャッシュ（`リビジョン:ファイル:行` → 到達可否）。 */
  private readonly reached = new Map<string, boolean>();
  /** 現在実行中の到達可能性チェック（常に最新 1 件のみ実行）。 */
  private reaching: { key: string; ctl: AbortController; done: Promise<boolean> } | null = null;

  constructor(
    private readonly host: ConsultHost,
    private readonly limits: ConsultLimits = LIMITS,
  ) {}

  /** 相談を開始する。picks の数だけ TaskRecord を作成してバックグラウンド実行を開始し、即座にレコード配列を返す（入力不正は 400、同一スレッド応答中は 409）。 */
  async start(req: ConsultRequest): Promise<TaskRecord[]> {
    if (req.rehearsal) return this.startRehearsal(req, req.rehearsal);
    if (req.thread && this.host.manager().list().some((t) => threadOf(t) === req.thread && t.consult?.rehearsal)) {
      throw new StudioError(409, REHEARSAL_THREAD);
    }
    // 「キャラクターに聞く」では通常の前後シナリオ文脈や参照資料を渡さないため、コンテキスト構築前に分岐する
    if (req.character) return this.startCharacter(req, req.character);
    const manager = this.host.manager();
    const project = await this.host.project();
    // 行範囲なしの相談（素材や画面パーツなどシナリオ行以外の相談）ではシナリオファイルを読み込まない
    const ranged = req.file !== undefined;
    if (!ranged && req.mode === "action") throw new StudioError(400, CONSULT_NEEDS_LINES);
    // targets 内の行範囲・シーン要素を抽出。file/from/to と併用できるのは同一範囲を表す 1 件のみ（会話ヘッダ表示用）。
    // 2 件以上の範囲がある場合はどの範囲への置換案か特定できないためエラーとする。単一範囲の本文はコンテキスト側に入るため targets 側からは外す
    const places = (req.targets ?? []).filter(isPlaceTarget);
    if (ranged && places.length > 1) throw new StudioError(400, CONSULT_ONE_RANGE);
    const targets = ranged ? (req.targets ?? []).map((t) => ((t.kind === "lines" || t.kind === "scene") && t.text ? (({ text: _text, ...rest }) => rest)(t) : t)) : (req.targets ?? []);
    const many = !ranged && places.length > 0;
    const text = ranged ? project.read(req.file!) : "";
    const lines = text.split("\n");
    const from = clamp(req.from ?? 1, 1, lines.length);
    const to = clamp(req.to ?? from, from, lines.length);
    if (req.mode === "action") {
      const refused = selectionError(req.action!, lines.slice(from - 1, to).map((l) => lineKind(l, project.speakers)));
      if (refused) throw new StudioError(400, refused);
    }
    const settings = this.host.settings();
    // 参照資料の選択リストが指定されていれば、プロジェクト登録済み資料のうち該当するものだけに絞り込む
    const references = req.references ? settings.references.filter((r) => req.references!.includes(r)) : settings.references;
    const staging = req.action === "expandMemo" || req.action === "direction" || req.action === "command";
    // 到達状態を確認できないときは推測した背景や立ち絵を渡さない。
    const stageBefore = ranged && staging ? await project.stageBefore?.(req.file!, text, from).catch(() => "") : undefined;
    const context = buildContext({
      ...(stageBefore ? { stageBefore } : {}),
      root: project.root,
      scenarioDir: project.scenarioDir,
      ...(ranged ? { file: req.file!, text, from, to } : {}),
      ...(req.action ? { action: req.action } : {}),
      references,
      ...(req.around !== undefined ? { around: req.around } : {}),
      speakers: project.speakers,
      cast: project.cast,
      assets: Object.entries(project.assets).flatMap(([kind, files]) => files.map((f) => `${kind}/${f}`)).sort(),
      used: commandsIn(project.texts().join("\n")),
    });
    // 複数行範囲の相談では、サーバー側で保存済みシナリオから取得した各範囲の本文を引用セクションとしてコンテキストに追記する
    if (many) {
      const quoted = places.flatMap((t) => (t.text && t.line ? [{ path: relative(project.root, join(project.scenarioDir, `${t.file}.lim`)).split(sep).join("/"), from: t.line, to: t.to ?? t.line, text: t.text }] : []));
      if (quoted.length > 0) context.text = `${rangesSection(quoted)}\n\n${context.text}`;
    }
    // 提案の構文チェック時に未知コマンド扱いしないよう、プロンプト構築後にプロジェクトで利用可能な全コマンドを追加する
    for (const c of project.commands) context.commands.add(c.name);
    if (req.action === "command" && project.commands.length > 0) context.text = `${context.text}\n\n## 使えるコマンド（やりたいことに近いものから）\n${commandGuide(project.commands, req.instruction ?? "")}`;
    if (req.action === "expandMemo" && project.commands.length > 0) context.text = `${context.text}\n\n## 使えるコマンド（やりたいことに近いものから）\n${stagingCommandGuide(project.commands, `${context.selected}\n${req.instruction ?? ""}`)}`;
    const info: ConsultInfo = {
      mode: req.mode,
      ...(req.action ? { action: req.action } : {}),
      ...(req.message ? { message: req.message } : {}),
      ...(req.instruction ? { instruction: req.instruction } : {}),
      ...(context.references > 0 ? { references: context.references } : {}),
      ...(ranged ? { source: { file: req.file!, from: context.from, to: context.to, expect: context.selected } } : {}),
      phase: "connecting",
    };
    const job: Job = {
      req: { mode: req.mode, ...(req.action ? { action: req.action } : {}), ...(req.message ? { message: req.message } : {}), ...(req.instruction ? { instruction: req.instruction } : {}), ...(ranged ? { file: req.file!, from: context.from, to: context.to } : {}) },
      project,
      context,
      instructions: consultInstructions(settings.instructions),
      how: req.action && CONSULT_REPLACE_ONLY.includes(req.action) ? "replace" : "insert",
      many,
      ...(req.attachments && req.attachments.length > 0 ? { attachments: req.attachments } : {}),
    };
    // 同一スレッドで前回の相談がまだ実行中の場合は 409 で拒否する（判定からレコード登録まで同期的に行う）
    if (req.thread && manager.list().some((x) => x.stage === "consult" && threadOf(x) === req.thread && ACTIVE.has(x.status))) throw new StudioError(409, CONSULT_BUSY);
    // 旧互換の TaskRecord.target を設定。複数範囲選択時は先頭の範囲のみを格納する（本文は targets 側にあるため省略）
    const primary = many ? primaryTarget(targets) : undefined;
    const first = primary ? { file: primary.file, ...(primary.line ? { line: primary.line } : {}), ...(primary.to ? { to: primary.to } : {}), ...(primary.label ? { label: primary.label } : {}) } : undefined;
    // 履歴一覧や通知に表示する依頼タイトル（定型アクションの場合はアクション名と追加指示を連結）
    const prompt = req.mode === "chat" ? (req.message ?? "") : [ACTION_LABELS[req.action!], req.instruction].filter(Boolean).join(": ");
    return manager.start({
      prompt,
      agents: req.picks.map((p) => ({ ...p.def, ...(p.options ? { options: p.options } : {}), ...(p.label ? { label: p.label } : {}) })),
      ...(ranged ? { target: { file: req.file!, line: context.from, ...(context.to > context.from ? { to: context.to } : {}) } } : first ? { target: first } : {}),
      ...(targets.length > 0 ? { targets } : {}),
      ...(req.attachments && req.attachments.length > 0 ? { attachments: req.attachments } : {}),
      ...(req.blind ? { blind: true } : {}),
      consult: { info, ...(req.thread ? { thread: req.thread } : {}), run: (t) => this.run(t, job) },
    });
  }

  private async startRehearsal(req: ConsultRequest, ids: readonly string[]): Promise<TaskRecord[]> {
    const message = req.message?.trim();
    const fromLine = req.from;
    const toLine = req.to;
    const pick = req.picks[0];
    if (req.mode !== "chat" || !req.file || !fromLine || !toLine || !Number.isInteger(fromLine) || !Number.isInteger(toLine) || fromLine < 1 || fromLine > toLine || !message ||
        req.picks.length !== 1 || !pick || pick.def.protocol === "cli" || ids.length < 2 || ids.length > REHEARSAL_CAST_MAX ||
        new Set(ids).size !== ids.length) throw new StudioError(400, REHEARSAL_REQUEST);
    const src = await this.host.character?.();
    if (!src) throw new StudioError(400, REHEARSAL_REQUEST);
    const project = await this.host.project();
    const manager = this.host.manager();
    const group = req.thread ? manager.list().filter((t) => threadOf(t) === req.thread) : [];
    const previous = group.at(-1);
    const mode: RehearsalMode = req.rehearsalMode ?? previous?.consult?.rehearsalMode ?? "single";
    if (mode === "separate" && ids.length > REHEARSAL_SEPARATE_MAX) throw new StudioError(400, REHEARSAL_SEPARATE_LIMIT);
    if (req.rehearsalAgents && mode !== "separate") throw new StudioError(400, REHEARSAL_REQUEST);
    for (const assigned of Object.values(req.rehearsalAgents ?? {})) {
      if (assigned.def.protocol === "cli") throw new StudioError(400, REHEARSAL_REQUEST);
    }
    const cast: RehearsalCast[] = ids.map((id) => {
      const entries = project.cast.cast as Record<string, { speaker?: unknown }>;
      if (!Object.hasOwn(entries, id) || !entries[id]) throw new StudioError(400, characterMissing(id));
      const configured = entries[id].speaker;
      const speaker = typeof configured === "string" && configured ? configured : id;
      if (!project.speakers.includes(speaker)) throw new StudioError(400, REHEARSAL_SPEAKERS);
      const assigned = mode === "separate" ? req.rehearsalAgents?.[id] : undefined;
      const inherited = !req.rehearsalAgents && mode === "separate" ? previous?.consult?.rehearsal?.find((c) => c.id === id)?.agent : undefined;
      const agent = assigned
        ? { id: assigned.def.id, name: assigned.def.name, ...(assigned.options ? { options: assigned.options } : {}), ...(assigned.label ? { label: assigned.label } : {}) }
        : inherited;
      return { id, speaker, ...(agent ? { agent } : {}) };
    });
    if (new Set(cast.map((who) => who.speaker)).size !== cast.length) throw new StudioError(400, REHEARSAL_SPEAKERS);
    let source: ConsultSource;
    if (req.thread) {
      const origin = previous?.consult?.source;
      const prevMode: RehearsalMode = previous?.consult?.rehearsalMode ?? "single";
      const sameCast =
        !!previous?.consult?.rehearsal &&
        previous.consult.rehearsal.length === cast.length &&
        previous.consult.rehearsal.every((c, i) => c.id === cast[i]?.id && c.speaker === cast[i]?.speaker && c.agent?.id === cast[i]?.agent?.id && sameOptions(c.agent?.options, cast[i]?.agent?.options));
      if (!origin || !sameCast || origin.file !== req.file || origin.to !== toLine ||
          (fromLine !== toLine && origin.from !== fromLine) ||
          previous.agent.id !== pick.def.id ||
          !sameOptions(previous.agent.options, pick.options) || prevMode !== mode) throw new StudioError(409, REHEARSAL_THREAD);
      if (group.some((t) => ACTIVE.has(t.status))) throw new StudioError(409, CONSULT_BUSY);
      source = origin;
    } else {
      const lines = project.read(req.file).split("\n");
      if (toLine > lines.length) throw new StudioError(400, REHEARSAL_REQUEST);
      const from = fromLine === toLine ? Math.max(1, toLine - 2) : fromLine;
      source = { file: req.file, from, to: toLine, expect: lines.slice(from - 1, toLine).join("\n") };
    }
    const info: ConsultInfo = { mode: "chat", message, source, rehearsal: cast, ...(mode === "separate" ? { rehearsalMode: mode } : {}), phase: "connecting" };
    const job: RehearsalJob = { kind: "rehearsal", mode, req: { mode: "chat", message }, source, cast, src };
    return manager.start({
      prompt: message,
      agents: [{ ...pick.def, ...(pick.options ? { options: pick.options } : {}), ...(pick.label ? { label: pick.label } : {}) }],
      target: { file: source.file, line: source.from, ...(source.to > source.from ? { to: source.to } : {}) },
      consult: { info, ...(req.thread ? { thread: req.thread } : {}), run: (task) => this.run(task, job) },
    });
  }

  /**
   * 「キャラクターに聞く」を開始する。質問文・引用行（file/from/to）・範囲指定を検証して TaskRecord を作成する
   * （指定範囲までのストーリー収集はセッション起動時に行い、到達不能なら該当レコードを失敗にする。送信前の事前確認は `reaches`）。
   */
  private async startCharacter(req: ConsultRequest, ask: CharacterAsk): Promise<TaskRecord[]> {
    const manager = this.host.manager();
    const src = await this.host.character?.();
    const message = (req.message ?? "").trim();
    if (!src || req.mode !== "chat" || !message) throw new StudioError(400, CHARACTER_NEEDS_QUESTION);
    const project = await this.host.project();
    const entry = (project.cast.cast as Record<string, { speaker?: unknown } | undefined>)[ask.id];
    if (!entry) throw new StudioError(400, characterMissing(ask.id));
    // 話者名はプロジェクトに登録されている有効な話者のみに絞る（最大 8 件）
    const speakers = [...new Set(ask.speakers)].filter((n) => project.speakers.includes(n)).slice(0, 8);
    const display = typeof entry.speaker === "string" && entry.speaker !== "" && entry.speaker !== ask.id ? entry.speaker : speakers.includes(ask.id) || !speakers[0] ? undefined : speakers[0];
    // 引用行を取得（存在しないファイルは 404、行番号はファイル行数内にクランプ）
    let source: ConsultSource | undefined;
    if (req.file !== undefined) {
      const lines = project.read(req.file).split("\n");
      const from = clamp(req.from ?? 1, 1, lines.length);
      const to = clamp(req.to ?? from, from, lines.length);
      source = { file: req.file, from, to, expect: lines.slice(from - 1, to).join("\n") };
    }
    let until: { file: string; line: number } | undefined;
    if (ask.until) until = { file: ask.until.file, line: clamp(ask.until.line, 1, project.read(ask.until.file).split("\n").length) };
    const character: CharacterAsk = { id: ask.id, speakers, name: display ?? ask.id, ...(until ? { until } : {}) };
    const info: ConsultInfo = { mode: "chat", message, ...(source ? { source } : {}), character, phase: "connecting" };
    const job: CharacterJob = {
      kind: "character",
      req: { mode: "chat", message },
      ask: character,
      name: display ?? ask.id,
      names: [...new Set([display ?? ask.id, ask.id, ...speakers])],
      ...(display ? { display } : {}),
      ...(source ? { shown: { file: source.file, from: source.from, to: source.to, text: source.expect } } : {}),
      project,
      src,
    };
    if (req.thread && manager.list().some((x) => x.stage === "consult" && threadOf(x) === req.thread && ACTIVE.has(x.status))) throw new StudioError(409, CONSULT_BUSY);
    return manager.start({
      prompt: message,
      agents: req.picks.map((p) => ({ ...p.def, ...(p.options ? { options: p.options } : {}), ...(p.label ? { label: p.label } : {}) })),
      ...(source ? { target: { file: source.file, line: source.from, ...(source.to > source.from ? { to: source.to } : {}) } } : {}),
      consult: { info, ...(req.thread ? { thread: req.thread } : {}), run: (t) => this.run(t, job) },
    });
  }

  /** 「キャラクターに聞く」の指定行へエントリポイントから到達可能か事前確認する（結果はシナリオが変更されるまでキャッシュ）。 */
  async reaches(until: { file: string; line: number }): Promise<boolean> {
    const src = await this.host.character?.();
    if (!src) return false;
    const key = `${src.revision()}|${until.file}:${until.line}`;
    const known = this.reached.get(key);
    if (known !== undefined) return known;
    // 到達チェックは同時に 1 本のみ走らせる（同一キーなら実行中の Promise を共有し、別キーなら前の探索をキャンセルする）
    if (this.reaching?.key === key) return this.reaching.done;
    this.reaching?.ctl.abort();
    const ctl = new AbortController();
    const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(Math.min(this.limits.review, ROUTE_BUDGET_MS))]);
    const done = reaches(src, until, signal).then(
      (ok) => {
        if (this.reaching?.ctl === ctl) this.reaching = null;
        // キャンセルやタイムアウト時は到達不能と区別できないため送信をブロックせず、キャッシュにも保存しない（送信後の本実行で判定する）
        if (signal.aborted) return true;
        this.reached.set(key, ok);
        // キャッシュ件数が上限を超えたら古いエントリから削除する
        while (this.reached.size > 64) this.reached.delete(this.reached.keys().next().value!);
        return ok;
      },
      // プロジェクト読み込み失敗等で判定できなかった場合も送信自体は妨げずキャッシュもしない
      () => {
        if (this.reaching?.ctl === ctl) this.reaching = null;
        return true;
      },
    );
    this.reaching = { key, ctl, done };
    return done;
  }

  /** タスク履歴削除時に該当スレッドの保持セッションをクローズする（残りの履歴レコードは次回相談時の過去ログとして使われる）。 */
  forget(task: TaskRecord): void {
    this.closeThread(threadOf(task));
  }

  closeThread(thread: string): void {
    for (const [key, l] of this.live) if (l.thread === thread) void this.drop(key, l);
  }

  /** 保持している全相談セッションをクローズする（開発サーバー終了時）。 */
  async close(): Promise<void> {
    await Promise.all([...this.live.entries()].map(([key, l]) => this.drop(key, l)));
  }

  // ---- 内部実装 ----

  /** 単一 TaskRecord の相談処理を実行する。キャンセル時は cancelled、失敗時は failed（構造化エラーは failure 付き）を記録する。 */
  private async run(t: TaskRecord, job: ConsultJob): Promise<void> {
    if (job.kind === "rehearsal" && job.mode === "separate") return this.runSeparateRehearsal(t, job);
    const m = this.host.manager();
    const info = t.consult!;
    const ctl = new AbortController();
    m.setCanceler(t.id, () => ctl.abort());
    // 「キャラクターに聞く」はセッション起動時にキャラクター・範囲別の前置きを設定するため、キャッシュキーにも含める
    const who = job.kind === "character" ? `|${job.ask.id}@${job.ask.until ? `${job.ask.until.file}:${job.ask.until.line}` : ""}` : "";
    const key = `${threadOf(t)}|${t.agent.id}|${JSON.stringify(Object.entries(t.agent.options ?? {}).sort())}${who}${job.kind === "rehearsal" ? "|rehearsal" : ""}`;
    let live: Live | null = null;
    let ok = false;
    try {
      const opened = await this.session(key, t, job, ctl.signal);
      live = opened.live;
      if (ctl.signal.aborted) throw new CancelledError();
      t.capabilities = CAPABILITIES;
      t.status = "running";
      info.phase = "writing";
      m.touch(t);
      const priorGroups = this.priorThreadGroups(t).map((g) => g.group);
      const result = job.kind === "character"
        ? await this.answerCharacter(t, live.session, job, ctl, opened.fresh, live.syncedGroups)
        : job.kind === "rehearsal"
          ? await this.answerRehearsal(t, live.session, job, ctl, opened.fresh)
          : await this.answer(t, live.session, job, ctl, opened.fresh, live.syncedGroups);
      if (job.req.mode === "chat") {
        for (const g of priorGroups) live.syncedGroups.add(g);
        live.syncedGroups.add(t.group);
      }
      info.result = result;
      delete info.phase;
      delete info.failure;
      // ストリーミング中の断片（message・thought）を整理し、最終回答テキスト 1 件のみを message として残す（旧クライアント互換）
      t.events = t.events.filter((e) => e.type !== "message" && e.type !== "thought");
      m.push(t, { type: "message", id: "result", text: displayText(result), done: true });
      t.status = "ready";
      delete t.error;
      m.touch(t);
      ok = true;
    } catch (e) {
      delete info.phase;
      if (e instanceof CancelledError || ctl.signal.aborted) t.status = "cancelled";
      else {
        t.status = "failed";
        t.error = message(e);
        if (e instanceof ConsultFailureError) info.failure = e.failure;
      }
      m.touch(t);
    } finally {
      m.setCanceler(t.id, null);
      // 継続相談用セッションは chat モードで正常完了した場合のみプールに戻し、キャンセル・失敗時は破棄して次回新規作成する
      if (live) this.release(key, live, ok && job.req.mode === "chat");
    }
  }

  /** 相談セッションを取得する。再利用可能な保持セッションがあればそれを使い（`fresh: false`）、なければ新規に開く（`fresh: true`）。 */
  private async session(key: string, t: TaskRecord, job: ConsultJob, signal: AbortSignal): Promise<{ live: Live; fresh: boolean }> {
    const kept = job.req.mode === "chat" ? this.live.get(key) : undefined;
    let instructions: string | null = null;
    let memoryTool: MemoryToolHandle | null = null;
    if (kept && !kept.busy) {
      if (kept.timer) clearTimeout(kept.timer);
      kept.timer = null;
      kept.busy = true;
      // 「キャラクターに聞く」で前回からシナリオが編集されていた場合、前置きを再構築してハッシュが変わっていればセッションを作り直す
      if (job.kind !== "character" || kept.brief?.rev === job.src.revision()) return { live: kept, fresh: false };
      const rev = job.src.revision();
      try {
        const prepared = await this.characterPrepOf(job, signal);
        instructions = prepared.instructions;
        memoryTool = prepared.memoryTool;
      } catch (e) {
        this.release(key, kept, true);
        throw e;
      }
      if (kept.brief?.hash === briefHash(instructions)) {
        memoryTool?.cleanup();
        kept.brief.rev = rev;
        return { live: kept, fresh: false };
      }
      void this.drop(key, kept);
    }
    const rev = job.kind === "character" ? job.src.revision() : 0;
    if (instructions === null) {
      switch (job.kind) {
        case "character": {
          const prepared = await this.characterPrepOf(job, signal);
          instructions = prepared.instructions;
          memoryTool = prepared.memoryTool;
          break;
        }
        case "rehearsal": {
          const timeout = AbortSignal.timeout(this.limits.review);
          instructions = await rehearsalInstructions(job.src, job.cast, job.source, AbortSignal.any([signal, timeout]));
          if (timeout.aborted) throw new Error(CHARACTER_SLOW_ROUTE);
          break;
        }
        default: instructions = job.instructions;
      }
    }
    if (signal.aborted) {
      memoryTool?.cleanup();
      throw new CancelledError();
    }
    let session: ConsultSession;
    try {
      session = await this.host.open(t.agent.id, {
        instructions,
        ...(t.agent.options ? { options: t.agent.options } : {}),
        ...(memoryTool ? { mcp: memoryTool.mcp } : {}),
      });
    } catch (e) {
      memoryTool?.cleanup();
      throw e;
    }
    const live: Live = {
      session,
      thread: threadOf(t),
      busy: true,
      timer: null,
      syncedGroups: new Set<string>(),
      ...(job.kind === "character" ? { brief: { rev, hash: briefHash(instructions) } } : {}),
      ...(memoryTool ? { cleanup: memoryTool.cleanup } : {}),
    };
    if (job.req.mode === "chat") {
      // 同一キーのアイドルセッションが既に残っていればクローズして置き換える
      const old = this.live.get(key);
      if (old && !old.busy) void this.drop(key, old);
      this.live.set(key, live);
    }
    return { live, fresh: true };
  }

  /** 使用後のセッションをプールへ戻すかクローズする（保持数上限とアイドルタイマーを管理）。 */
  private release(key: string, live: Live, keep: boolean): void {
    live.busy = false;
    if (!keep) return void this.drop(key, live);
    live.timer = setTimeout(() => void this.drop(key, live), this.limits.idle);
    live.timer.unref?.();
    // 保持上限を超過している場合は最も古いアイドルセッションから順にクローズする（Map の挿入順）
    const idle = [...this.live.entries()].filter(([, l]) => !l.busy);
    for (const [k, l] of idle.slice(0, Math.max(0, idle.length - this.limits.live))) void this.drop(k, l);
  }

  private async drop(key: string, live: Live): Promise<void> {
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    if (key && this.live.get(key) === live) this.live.delete(key);
    // セッションクローズ時のエラー（既に終了済みなど）は無視する
    await live.session.close().catch(() => undefined);
    live.cleanup?.();
  }

  /** 「キャラクターに聞く」セッション用のシステム前置きと（履歴が文字数予算を超える場合の）過去記憶 MCP を構築する。 */
  private async characterPrepOf(job: CharacterJob, signal: AbortSignal): Promise<{ instructions: string; memoryTool: MemoryToolHandle | null }> {
    const timeout = AbortSignal.timeout(this.limits.review);
    const brief = await characterBrief(job.src, job.ask, job.display, AbortSignal.any([signal, timeout]));
    if (signal.aborted) throw new CancelledError();
    // 探索タイムアウトは到達不能と区別して専用エラーメッセージを返す
    if (timeout.aborted) throw new Error(CHARACTER_SLOW_ROUTE);
    if (!brief) throw new ConsultFailureError(CHARACTER_UNREACHABLE, { code: "unreachable" });
    const memoryTool = storyOverflowsBudget(brief.story, CHARACTER_BUDGET.story) ? createMemoryTool(brief.story!, job.ask.id) : null;
    return { instructions: characterInstructions(brief, CHARACTER_BUDGET, { hasMemoryTool: memoryTool !== null }), memoryTool };
  }

  /** キャラクター相談セッションへ質問を投げ、台詞リストと（対象行がある場合の）修正案を取得する。 */
  private async answerCharacter(t: TaskRecord, session: ConsultSession, job: CharacterJob, ctl: AbortController, fresh: boolean, syncedGroups: ReadonlySet<string>): Promise<ConsultResult> {
    const deadline = Date.now() + this.limits.run;
    // 新規セッション作成時、または別エージェントで途中ターンが進行していた場合は未同期の会話履歴を添付する
    const history = this.characterHistory(t, syncedGroups, fresh);
    const prompt = characterQuestion({ question: job.req.message, name: job.name, ...(job.shown ? { shown: job.shown } : {}), ...(history.length > 0 ? { history } : {}) });
    const raw = await this.ask(t, session, prompt, ctl, deadline, "writing");
    const commands = commandsIn(job.project.texts().join("\n"));
    for (const c of job.project.commands) commands.add(c.name);
    const assets = new Set(Object.entries(job.project.assets).flatMap(([kind, files]) => files.map((f) => `${kind}/${f}`)));
    let result = characterResult(raw, job.names, { ranged: !!job.shown, speakers: job.project.speakers, commands, assets });
    if (!result) throw new Error(CHARACTER_EMPTY_ANSWER);
    if (result.kind === "lim" && result.lim && job.shown) {
      const lines = job.project.read(job.shown.file).split("\n");
      const added = result.lim.split("\n");
      const start = job.shown.from - 1;
      const text = [...lines.slice(0, start), ...added, ...lines.slice(job.shown.to)].join("\n");
      const errors = job.project
        .check(job.shown.file, text)
        .filter((d) => d.severity === "error" && d.line > start && d.line <= start + added.length)
        .map((d) => ({ line: d.line - start, message: `チェック: ${d.message}` }));
      if (errors.length > 0) result = { ...result, warnings: [...result.warnings, ...errors] };
    }
    return result;
  }

  private rehearsalHistory(t: TaskRecord) {
    return this.host.manager().list()
      .filter((task) => task.id !== t.id && threadOf(task) === threadOf(t) && task.consult?.result?.dialogue)
      .reverse()
      .map((task) => ({ direction: task.prompt, dialogue: task.consult!.result!.dialogue! }));
  }

  private async answerRehearsal(t: TaskRecord, session: ConsultSession, job: RehearsalJob, ctl: AbortController, fresh: boolean): Promise<ConsultResult> {
    const history = fresh ? this.rehearsalHistory(t) : [];
    const prompt = rehearsalPrompt(job.req.message, history);
    const result = rehearsalResult(await this.ask(t, session, prompt, ctl, Date.now() + this.limits.run, "writing"), job.cast);
    if (!result) throw new Error(CHARACTER_EMPTY_ANSWER);
    return result;
  }

  /** キャラ別 AI モードの読み合わせ: 参加キャラクターごとに独立したセッションを開き、発言順に呼び出して逐次ストリーミング配信する。 */
  private async runSeparateRehearsal(t: TaskRecord, job: RehearsalJob): Promise<void> {
    const m = this.host.manager();
    const info = t.consult!;
    const ctl = new AbortController();
    m.setCanceler(t.id, () => ctl.abort());
    const opened: { who: RehearsalCast; key: string; live: Live; fresh: boolean }[] = [];
    let ok = false;
    try {
      const deadline = Date.now() + this.limits.run;
      const history = this.rehearsalHistory(t);
      let storyPromise: ReturnType<typeof rehearsalStory> | null = null;
      const getStory = async () => {
        if (!storyPromise) {
          const timeout = AbortSignal.timeout(this.limits.review);
          storyPromise = rehearsalStory(job.src, job.source, AbortSignal.any([ctl.signal, timeout])).then((s) => {
            if (timeout.aborted) throw new Error(CHARACTER_SLOW_ROUTE);
            return s;
          });
        }
        return storyPromise;
      };
      for (const who of job.cast) {
        if (ctl.signal.aborted) throw new CancelledError();
        const targetAgent = who.agent ?? t.agent;
        const optKey = JSON.stringify(Object.entries(targetAgent.options ?? {}).sort());
        const key = `${threadOf(t)}|${targetAgent.id}|${optKey}|rehearsal-separate:${who.id}`;
        const kept = this.live.get(key);
        if (kept && !kept.busy) {
          if (kept.timer) clearTimeout(kept.timer);
          kept.timer = null;
          kept.busy = true;
          opened.push({ who, key, live: kept, fresh: false });
        } else {
          const story = await getStory();
          if (ctl.signal.aborted) throw new CancelledError();
          const memoryTool = storyOverflowsBudget(story, 12_000) ? createMemoryTool(story!, `rehearsal-${who.id}`) : null;
          const instructions = rehearsalCharacterInstructions(job.src, who, job.cast, job.source, story, { hasMemoryTool: memoryTool !== null });
          let session: ConsultSession;
          try {
            session = await this.host.open(targetAgent.id, {
              instructions,
              ...(targetAgent.options ? { options: targetAgent.options } : {}),
              ...(memoryTool ? { mcp: memoryTool.mcp } : {}),
            });
          } catch (e) {
            memoryTool?.cleanup();
            throw e;
          }
          const live: Live = { session, thread: threadOf(t), busy: true, timer: null, syncedGroups: new Set<string>(), ...(memoryTool ? { cleanup: memoryTool.cleanup } : {}) };
          const old = this.live.get(key);
          if (old && !old.busy) void this.drop(key, old);
          this.live.set(key, live);
          opened.push({ who, key, live, fresh: true });
        }
      }
      if (ctl.signal.aborted) throw new CancelledError();
      t.capabilities = CAPABILITIES;
      t.status = "running";
      info.phase = "writing";
      m.touch(t);

      const dialogue: RehearsalLine[] = [];
      for (let round = 0; round < SEPARATE_REHEARSAL_ROUNDS; round++) {
        for (const entry of opened) {
          if (ctl.signal.aborted) throw new CancelledError();
          const prompt = rehearsalTurnPrompt(
            entry.who,
            job.cast,
            job.req.message,
            entry.fresh && round === 0 ? history : [],
            dialogue,
            round,
            SEPARATE_REHEARSAL_ROUNDS,
          );
          const raw = await this.ask(t, entry.live.session, prompt, ctl, deadline, "writing", undefined, true);
          const speech = rehearsalSpeech(raw, entry.who.speaker);
          if (!speech) continue;
          const line: RehearsalLine = { character: entry.who.id, text: speech };
          dialogue.push(line);
          m.push(t, { type: "message", id: "rehearsal", text: `${JSON.stringify(line)}\n` });
        }
      }
      const result = rehearsalResultFromLines(dialogue, job.cast);
      if (!result) throw new Error(CHARACTER_EMPTY_ANSWER);
      info.result = result;
      delete info.phase;
      delete info.failure;
      t.events = t.events.filter((e) => e.type !== "message" && e.type !== "thought");
      m.push(t, { type: "message", id: "result", text: displayText(result), done: true });
      t.status = "ready";
      delete t.error;
      m.touch(t);
      ok = true;
    } catch (e) {
      delete info.phase;
      if (e instanceof CancelledError || ctl.signal.aborted) t.status = "cancelled";
      else {
        t.status = "failed";
        t.error = message(e);
        if (e instanceof ConsultFailureError) info.failure = e.failure;
      }
      m.touch(t);
    } finally {
      m.setCanceler(t.id, null);
      for (const entry of opened) this.release(entry.key, entry.live, ok);
    }
  }

  /** 同一スレッド内で既に完了している相談・依頼グループを時系列順（古い順）に収集する。 */
  private priorThreadGroups(t: TaskRecord): { group: string; list: TaskRecord[] }[] {
    const groups = new Map<string, TaskRecord[]>();
    const thread = threadOf(t);
    for (const x of [...this.host.manager().list()].reverse()) {
      if (x.id === t.id || x.group === t.group || threadOf(x) !== thread || ACTIVE.has(x.status)) continue;
      const completedConsult = x.stage === "consult" && !!x.consult?.result;
      const completedTask = x.stage !== "consult" && (x.status === "ready" || x.status === "adopted");
      if (!completedConsult && !completedTask) continue;
      const bucket = groups.get(x.group);
      if (bucket) bucket.push(x);
      else groups.set(x.group, [x]);
    }
    return [...groups.entries()].map(([group, list]) => ({ group, list }));
  }

  /** 並列比較グループ内から履歴引き継ぎに使う代表レコードを 1 件選ぶ（反映済み → 同一エージェント → 先頭の優先順）。 */
  private pickGroupRecord(list: readonly TaskRecord[], agentId: string): TaskRecord {
    return (
      list.find((x) => x.consult?.applied || x.status === "adopted") ??
      list.find((x) => x.agent.id === agentId) ??
      list[0]!
    );
  }

  /** 新規セッション作成時または他エージェントのターン後に注入する未同期の会話履歴を組み立てる（「キャラクターに聞く」用）。 */
  private characterHistory(t: TaskRecord, syncedGroups: ReadonlySet<string>, fresh: boolean): CharacterTurn[] {
    const groups = this.priorThreadGroups(t).filter((g) => fresh || !syncedGroups.has(g.group));
    const turns: CharacterTurn[] = [];
    for (const { list } of groups) {
      const candidates = list.filter((x) => x.stage === "consult" && x.consult?.result && ((x.consult.result.say?.length ?? 0) > 0 || !!x.consult.result.lim));
      if (candidates.length === 0) continue;
      const x = this.pickGroupRecord(candidates, t.agent.id);
      turns.push({
        question: x.consult!.message ?? x.prompt,
        answer: x.consult!.result!.say ?? [],
        ...(x.consult!.result!.lim ? { lim: x.consult!.result!.lim } : {}),
      });
    }
    return turns;
  }

  /** エージェントに問い合わせて相談結果を構築する（シナリオ案は自動セルフレビューを通し、コマンド系アクションは構文エラー時に 1 回だけ自己修正させる）。 */
  private async answer(t: TaskRecord, session: ConsultSession, job: Job, ctl: AbortController, fresh: boolean, syncedGroups: ReadonlySet<string>): Promise<ConsultResult> {
    const { req, context } = job;
    const deadline = Date.now() + this.limits.run;
    // 新規セッションにはスレッド全履歴、継続セッションには未同期の他モデルターン（およびタスク変更要約）のみを差分注入する
    const history = req.mode === "chat" ? this.history(t, syncedGroups, fresh) : "";
    const first = await this.ask(t, session, makePrompt(req, context, history, req.file !== undefined, job.many), ctl, deadline, "writing", job.attachments);
    // 行範囲なしの相談はテキスト回答のみ返す（```lim ブロックが含まれていても挿入先がないため提案化・校閲・構文チェックは行わない）
    if (req.file === undefined) return { kind: "text", text: first.trim(), lim: "", issues: [], warnings: [], review: null };
    let result = buildResult(first, req.action, context);
    if (result.kind === "lim" && req.action === "expand") {
      const errors = checkExpansion(context.selected, result.lim, context.speakers);
      if (errors.length > 0) throw new ConsultFailureError(`膨らませた案が、もとのコマンド・話者・ラベルを保てませんでした（${errors.slice(0, 3).join("、")}）。もう一度お試しください。`, { code: "expansion", detail: errors.slice(0, 3).join("、") });
    }
    if (result.kind === "lim" && (req.action === "command" || req.action === "expandMemo")) {
      // コマンド提案・演出メモ展開ではエンジンの構文チェックと素材参照検証に通し、エラーがあれば 1 度だけ修正を依頼する
      let errors = this.checkProposal(job, result.lim);
      const lintErrors =
        req.action === "expandMemo"
          ? result.warnings
              .filter((w) => w.line !== null && /^(?:素材にないファイルです|コマンドにありません):/.test(w.message))
              .map((w) => ({ line: w.line!, message: w.message }))
          : [];
      const combined: { line: number; message: string; hint?: string }[] = [
        ...errors,
        ...lintErrors.filter((w) => !errors.some((e) => e.line === w.line && e.message === w.message)),
      ];
      if (combined.length > 0 && Date.now() < deadline) {
        const guidance =
          req.action === "expandMemo"
            ? "いまの案をチェックしたら、次のエラーが出ました。直した案だけを ```lim の囲みで返してください（プロジェクトにない素材は架空のファイル名を書かず、`// TODO: 素材を追加（…）` のコメント行にしてください）。"
            : "いまの案をチェックしたら、次のエラーが出ました。直したコマンドの行だけを ```lim の囲みで返してください。";
        const fix = await this.ask(
          t,
          session,
          [guidance, ...combined.map((e) => `- 案の ${e.line} 行目: ${e.message}${e.hint ? `（${e.hint}）` : ""}`)].join("\n"),
          ctl,
          deadline,
          "fixing",
        );
        const fixed = buildResult(fix, req.action, context);
        if (fixed.kind === "lim") {
          result = fixed;
          errors = this.checkProposal(job, result.lim);
        }
      }
      result = { ...result, warnings: [...result.warnings, ...errors.map((e) => ({ line: e.line, message: `チェック: ${e.message}` }))] };
    }
    const commandOnly = result.kind === "lim" && result.lim.split("\n").every((l) => ["command", "comment", "empty"].includes(lineKind(l, context.speakers)));
    if (result.kind === "lim" && req.action === "proofread") result = finishProofread(result, context.selected, context, false, "");
    else if (result.kind === "lim" && !((req.action === "command" || req.action === "expandMemo") && commandOnly)) {
      // シナリオ案は必ず自動校閲（セルフレビュー）を通す
      const remaining = Math.min(this.limits.review, deadline - Date.now());
      if (remaining <= 0) throw this.timeout();
      const proposal = result;
      const raw = await this.ask(t, session, reviewPrompt(proposal.lim, context, { automatic: true }), ctl, Date.now() + remaining, "reviewing");
      // 校閲によってシナリオ案が修正される場合があるため、最終的な構造チェックは校閲後のテキストに対して行う
      result = finishProofread(buildResult(raw, "proofread", context), proposal.lim, context, true, proposal.text);
    }
    // 提案を選択位置へ仮適用してエンジンの構文チェックを実行する（command・expandMemo は前段でチェック済みのため除外）
    if (result.kind === "lim" && req.action !== "command" && req.action !== "expandMemo") {
      const errors = this.checkProposal(job, result.lim);
      result = { ...result, warnings: [...result.warnings, ...errors.map((e) => ({ line: e.line, message: `チェック: ${e.message}` }))] };
    }
    return result;
  }

  /** シナリオ案を選択行へ仮挿入した状態でエンジンの構文チェックを実行し、提案範囲内に発生したエラー一覧（提案内 1 始まり行番号）を返す。 */
  private checkProposal(job: Job, lim: string): { line: number; message: string; hint?: string }[] {
    const { context, project, req } = job;
    const added = lim.split("\n");
    // replace なら選択行範囲を置換し、insert なら選択範囲の直後へ挿入する
    const start = job.how === "replace" ? context.from - 1 : context.to;
    const text = [...context.lines.slice(0, start), ...added, ...context.lines.slice(context.to)].join("\n");
    // 行範囲なしの相談では提案を作らないため空配列を返す
    if (req.file === undefined) return [];
    return project
      .check(req.file, text)
      .filter((d) => d.severity === "error" && d.line > start && d.line <= start + added.length)
      .map((d) => ({ line: d.line - start, message: d.message, ...(d.hint ? { hint: d.hint } : {}) }));
  }

  /** プロンプトに添える過去ターン履歴文字列を構築する（fresh 時はスレッド全体、継続時は未同期の他エージェント相談・タスク完了要約の差分のみ）。 */
  private history(t: TaskRecord, syncedGroups: ReadonlySet<string>, fresh: boolean): string {
    const groups = this.priorThreadGroups(t).filter((g) => fresh || !syncedGroups.has(g.group));
    if (groups.length === 0) return "";
    const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);
    const heading = fresh ? "## これまでのやり取り（この会話の前の分）" : "## 直近の別エージェントとのやり取り（未同期の差分）";
    const lines = groups.flatMap((g) => {
      const x = this.pickGroupRecord(g.list, t.agent.id);
      if (x.stage === "consult" && x.consult?.result) {
        const who = x.agent.name ?? x.agent.id;
        const label = x.agent.id === t.agent.id ? "AI" : `AI (${who})`;
        return [`作者: ${clip(x.prompt, 800)}`, `${label}: ${clip(displayText(x.consult.result), 1500)}`];
      }
      const who = x.agent.name ?? x.agent.id;
      const files = x.changes.map((f) => f.path).slice(0, 6).join("、");
      const lastMsg = [...x.events].reverse().find((e) => e.type === "message");
      return [
        `作者（作業依頼 → ${who}）: ${clip(x.prompt, 600)}`,
        `作業結果 (${who}): ${files ? `変更ファイル: ${files} ` : ""}${lastMsg && lastMsg.type === "message" ? clip(lastMsg.text.trim(), 900) : x.status}`,
      ];
    });
    return [heading, ...lines].join("\n").slice(-6000);
  }

  private timeout(): ConsultFailureError {
    return new ConsultFailureError(`AI の返事が ${Math.round(this.limits.run / 60_000)} 分を超えたので止めました`, { code: "timeout" });
  }

  /** セッションへプロンプトを送信して応答全文を返す（中断時は CancelledError、期限超過時はタイムアウトエラー。quiet=true のときはイベントへのデルタ配信を抑止）。 */
  private async ask(t: TaskRecord, session: ConsultSession, prompt: string, ctl: AbortController, deadline: number, phase: ConsultPhase, attachments?: readonly PromptAttachment[], quiet = false): Promise<string> {
    const m = this.host.manager();
    const info = t.consult!;
    info.phase = phase;
    m.touch(t);
    const timer = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    // フェーズごとに別 ID の message イベントとして追加する（UI 側は最新の message をストリーミング表示する）
    const id = `${phase}-${t.events.length}`;
    const r = await session.ask(prompt, {
      signal: AbortSignal.any([ctl.signal, timer]),
      ...(quiet ? {} : { onDelta: (delta: string) => m.push(t, { type: "message", id, text: delta }) }),
      onThought: (delta) => m.push(t, { type: "thought", text: delta }),
      onTool: (event) => m.push(t, event),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    });
    if (r.reason === "cancelled") throw ctl.signal.aborted ? new CancelledError() : this.timeout();
    if (r.reason === "failed") throw new Error((r.error ? providerStopReason(r.error)?.message : undefined) ?? r.error ?? "AI の相談が失敗しました");
    if (r.reason === "refused") throw new ConsultFailureError("AI が答えるのを断りました", { code: "refused" });
    if (r.reason === "limit") throw new Error("AI が答えられる長さか回数の上限に届きました");
    return r.text;
  }
}

/** AI の生応答テキストを ConsultResult に変換する（整合性チェックは指摘リスト、```lim フェンスがあればシナリオ案、それ以外はテキスト回答）。 */
function buildResult(raw: string, action: ConsultActionId | undefined, context: Context): ConsultResult {
  const base: ConsultResult = { kind: "text", text: raw.trim(), lim: "", issues: [], warnings: [], review: null };
  const structured = safeJson(raw) as { summary?: unknown; issues?: unknown } | null;
  if (action === "consistency" || (structured && Array.isArray(structured.issues))) {
    if (structured && Array.isArray(structured.issues)) return { ...base, kind: "issues", text: typeof structured.summary === "string" ? structured.summary : "", issues: cleanIssues(structured.issues) };
    return { ...base, kind: "issues", warnings: [{ line: null, message: "整合性チェックの結果を読み取れませんでした（答えをそのまま出しています）" }] };
  }
  const explicit = action === undefined;
  const lim = extractLim(raw, { explicit });
  if (!lim) return base;
  return { ...base, kind: "lim", text: withoutFence(raw, { explicit }), lim, warnings: lintProposal(lim, context.speakers, context.commands, context.assets) };
}

/** 校閲結果が行構造の制約を満たしていれば校閲済み提案として確定し、満たしていなければ未検証の案を返さずエラーにする。 */
function finishProofread(candidate: ConsultResult, original: string, context: Context, automatic: boolean, proposal: string): ConsultResult {
  const fail = (why: string, detail: string) => new ConsultFailureError(`${why} 校閲していない案は出していません。もう一度お試しください。`, { code: "proofread", detail });
  if (candidate.kind !== "lim" || !candidate.lim) throw fail("校閲した全文を受け取れませんでした。", "");
  const errors = checkProofread(original, candidate.lim, context.speakers);
  if (errors.length > 0) throw fail(`校閲結果が行の作りを保てませんでした（${errors.slice(0, 3).join("、")}）。`, errors.slice(0, 3).join("、"));
  const review = candidate.text.trim() || "全行を監査し、校正案を確かめました。";
  return {
    ...candidate,
    text: automatic ? [proposal.trim() ? `### 案の意図\n${proposal.trim()}` : "", `### 校閲結果\n${review}`].filter(Boolean).join("\n\n") : review,
    review: { automatic, changed: original !== candidate.lim },
  };
}
