import { CONSULT_ACTIONS, CONSULT_NEEDS_INSTRUCTION, REHEARSAL_CAST_MAX, REHEARSAL_SEPARATE_MAX, type CharacterAsk, type ConsultActionId, type RehearsalMode } from "@liminalia/editor/agent-types";
import { cleanReferences } from "../model/ai-references.ts";
import { isText, type LineKind } from "../model/lim-lines.ts";
import { isFileName, StudioError } from "./workspace.ts";

/**
 * AI 相談リクエスト（POST STUDIO_API/agents/consult）のパースと選択範囲バリデーション。
 * リクエスト拒否時のエラー文言（`{ error }` で返却され、英語 UI では `errors-en.ts` で英訳される）はこのファイルに集約する。
 * `test/errors-en.test.ts` が `src/server` 直下のファイルのエラー文言を検査するため、`consult/` サブディレクトリではなくここに配置している。
 */

export interface ConsultInput {
  mode: "chat" | "action";
  action?: ConsultActionId;
  message?: string;
  instruction?: string;
  /**
   * 選択行を含むシナリオファイル名と行範囲（1 始まり、両端を含む）。3 つとも未指定の場合は行範囲なしの自由相談となる
   * （素材や画面パーツなどシナリオ行以外の相談用。テキスト回答のみを返し、行の置換案・挿入案は生成しない）。
   */
  file?: string;
  from?: number;
  to?: number;
  /** 選択行の前後に含めるコンテキスト行数（0 なら前後文脈なし、未指定時は文字数予算内で広めに取得）。 */
  around?: number;
  /** 今回の相談に添付する参照資料パス一覧（空配列なら資料なし、未指定時は有効な登録資料すべて）。 */
  references?: string[];
  /**
   * 相談対象アイテム配列（`./agent-targets.ts` の形式。ここでは未検証のまま保持し、呼び出し側が `parseTaskTargets` で検証する）。
   * 行範囲またはシーンを 2 件以上指定する場合は `file`・`from`・`to` を使わずこちらに並べる（回答はテキストのみとなり、置換・挿入案は単一範囲のときのみ生成）。
   */
  targets?: unknown;
  /** 一時添付ファイル ID 配列（POST /agents/attachments。呼び出し側が `agents.attachments.resolve` で検証・解決する）。 */
  attachments?: unknown;
  /** 継続相談時のスレッド（会話）ID。定型アクションも同じスレッドに履歴追加できる（アクション自体は単発実行でセッションは保持しない）。 */
  thread?: string;
  blind: boolean;
  /** 依頼先エージェント一覧（ID 文字列または `{ id, options }`。`agents.resolvePicks` で検証する）。 */
  agents: unknown[];
  /** 「キャラクターに聞く」設定（自由相談モード専用。`file`・`from`・`to` は質問に引用する対象行）。 */
  character?: CharacterAsk;
  rehearsal?: string[];
  rehearsalMode?: RehearsalMode;
  /** キャラ別 AI モードにおけるキャラクター ID ごとの担当エージェント指定（検証前の生データ）。 */
  rehearsalAgents?: Record<string, unknown>;
  /** 通信リトライ時の重複実行を防ぐクライアント生成リクエスト ID（任意）。 */
  requestId?: string;
}

/** 相談メッセージおよび追加指示の最大文字数。 */
export const CONSULT_TEXT_MAX = 20_000;

/** 前後コンテキスト行数（around）の上限。 */
export const CONSULT_AROUND_MAX = 200;

/** 同一スレッドで前回の応答が完了していない場合のエラーメッセージ（409）。 */
export const CONSULT_BUSY = "同じ相談の前の返事が終わるまでお待ちください";

/** `file`/`from`/`to` と `targets` 内の複数行範囲・シーンが重複指定された場合のエラーメッセージ（400）。 */
export const CONSULT_ONE_RANGE = "行の範囲が二つ以上あるときは、file、from、to を送らず、targets に並べてください";

/** 定型アクションを行範囲指定なしで呼び出した場合のエラーメッセージ（400）。 */
export const CONSULT_NEEDS_LINES = "操作には、シナリオの行（file と from、to）を送ってください";

/** 「キャラクターに聞く」を定型アクションで呼んだ、または質問文が空の場合のエラーメッセージ（400）。 */
export const CHARACTER_NEEDS_QUESTION = "キャラクターに聞くには、問いを書いてください";

/** 「キャラクターに聞く」のキャラクター ID または範囲指定（until）が不正な場合のエラーメッセージ（400）。 */
export const CHARACTER_BAD_ID = "character.id（キャラクターの名前）を送ってください";
export const CHARACTER_BAD_UNTIL = "character.until（話の範囲の行）を送ってください";

/** 指定されたキャラクターが cast.json に存在しない場合のエラーメッセージ生成（400）。 */
export const characterMissing = (id: string) => `キャラクター ${id} が見つかりません`;

/** 指定行までの到達ルートが見つからない場合・探索タイムアウト時のエラーメッセージ（TaskRecord 保存用。UI 側は専用文言で表示）。 */
export const CHARACTER_UNREACHABLE = "この行に届くルートが見つかりません";
export const CHARACTER_SLOW_ROUTE = "この行までの話を集めるのに時間がかかりすぎたので中止しました";

/** キャラクター応答から台詞が 1 行も抽出できなかった場合および読み合わせ条件不足時のエラーメッセージ。 */
export const CHARACTER_EMPTY_ANSWER = "回答に台詞がありませんでした";
export const REHEARSAL_REQUEST = "読み合わせにはシナリオの一行と、異なるキャラクターを2人以上指定してください";
export const REHEARSAL_THREAD = "この会話では同じ参加者とエージェントで読み合わせを続けてください";
export const REHEARSAL_SPEAKERS = "読み合わせには異なる話者名を持つキャラクターを選んでください";
export const REHEARSAL_SEPARATE_LIMIT = `キャラ別 AI の読み合わせは ${REHEARSAL_SEPARATE_MAX} 人まで選べます`;

/** 到達可能性チェック（POST STUDIO_API/agents/character/reach）のリクエスト形式エラーメッセージ（400）。 */
export const CHARACTER_BAD_REACH = "file と line を送ってください";

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/** 相談リクエストのボディを検証・パースする（形式不正は 400。エージェント定義の解決は呼び出し側の `agents.resolvePicks` で行う）。 */
export function parseConsultRequest(body: unknown): ConsultInput {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (b.mode !== "chat" && b.mode !== "action") throw new StudioError(400, "mode（chat か action）を送ってください");
  const action = typeof b.action === "string" ? (CONSULT_ACTIONS as readonly string[]).find((a) => a === b.action) : undefined;
  if (b.mode === "action" && !action) throw new StudioError(400, "action（操作の名前）を送ってください");
  const message = text(b.message);
  const instruction = text(b.instruction);
  if (b.mode === "chat" && !message) throw new StudioError(400, "相談の内容を書いてください");
  if (b.mode === "action" && CONSULT_NEEDS_INSTRUCTION.includes(action as ConsultActionId) && !instruction) throw new StudioError(400, "やりたいことを書いてください（例: 画面を揺らしてから暗転）");
  if ((message?.length ?? 0) > CONSULT_TEXT_MAX || (instruction?.length ?? 0) > CONSULT_TEXT_MAX) throw new StudioError(400, "相談の内容が長すぎます");
  // 行範囲なし（file・from・to がすべて未指定）は自由相談（chat）のみ許可。定型アクションは選択行に対して適用するため行範囲が必須
  const absent = (v: unknown) => v === undefined || v === null;
  const ranged = !(absent(b.file) && absent(b.from) && absent(b.to));
  if (!ranged && b.mode === "action") throw new StudioError(400, CONSULT_NEEDS_LINES);
  if (ranged && (typeof b.file !== "string" || !isFileName(b.file))) throw new StudioError(400, "file を送ってください");
  if (ranged && (!Number.isInteger(b.from) || !Number.isInteger(b.to))) throw new StudioError(400, "from と to（行番号）を送ってください");
  if (!Array.isArray(b.agents) || b.agents.length === 0 || b.agents.length > 6) throw new StudioError(400, "agents（1〜6 件）を送ってください");
  const thread = typeof b.thread === "string" && /^[\w-]{1,64}$/.test(b.thread) ? b.thread : undefined;
  const around = Number.isInteger(b.around) && (b.around as number) >= 0 && (b.around as number) <= CONSULT_AROUND_MAX ? (b.around as number) : undefined;
  const references = Array.isArray(b.references) ? cleanReferences(b.references) : undefined;
  const character = b.character !== undefined && b.character !== null ? parseCharacter(b.character, b.mode) : undefined;
  const rehearsal = b.rehearsal === undefined ? undefined : parseRehearsal(b.rehearsal);
  const rehearsalMode = parseRehearsalMode(b.rehearsalMode, rehearsal);
  const rehearsalAgents = parseRehearsalAgents(b.rehearsalAgents, rehearsal, rehearsalMode);
  const requestId = typeof b.requestId === "string" && /^[\w:-]{1,96}$/.test(b.requestId) ? b.requestId : undefined;
  if (rehearsal && (b.mode !== "chat" || character || !ranged || !Number.isInteger(b.from) || !Number.isInteger(b.to) || (b.from as number) < 1 || (b.from as number) > (b.to as number) || b.agents.length !== 1)) {
    throw new StudioError(400, REHEARSAL_REQUEST);
  }
  return {
    mode: b.mode,
    ...(b.mode === "action" ? { action: action as ConsultActionId } : {}),
    ...(message ? { message } : {}),
    ...(instruction ? { instruction } : {}),
    ...(ranged ? { file: b.file as string, from: b.from as number, to: b.to as number } : {}),
    ...(around !== undefined ? { around } : {}),
    ...(references ? { references } : {}),
    ...(thread ? { thread } : {}),
    ...(b.targets !== undefined && b.targets !== null ? { targets: b.targets } : {}),
    ...(b.attachments !== undefined && b.attachments !== null ? { attachments: b.attachments } : {}),
    blind: b.blind === true && b.agents.length > 1 && !character,
    agents: b.agents,
    ...(character ? { character } : {}),
    ...(rehearsal ? { rehearsal } : {}),
    ...(rehearsalMode ? { rehearsalMode } : {}),
    ...(rehearsalAgents ? { rehearsalAgents } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

function parseRehearsalAgents(value: unknown, rehearsal: string[] | undefined, mode: RehearsalMode | undefined): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!rehearsal || mode !== "separate" || typeof value !== "object" || Array.isArray(value)) {
    throw new StudioError(400, REHEARSAL_REQUEST);
  }
  const out: Record<string, unknown> = {};
  for (const [id, pick] of Object.entries(value as Record<string, unknown>)) {
    if (!rehearsal.includes(id)) throw new StudioError(400, REHEARSAL_REQUEST);
    if (pick === undefined || pick === null || pick === "") continue;
    if (typeof pick !== "string" && !(typeof pick === "object" && !Array.isArray(pick) && typeof (pick as { id?: unknown }).id === "string")) {
      throw new StudioError(400, REHEARSAL_REQUEST);
    }
    out[id] = pick;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseRehearsalMode(value: unknown, rehearsal: string[] | undefined): RehearsalMode | undefined {
  if (value === undefined || value === null) return undefined;
  if (!rehearsal || (value !== "single" && value !== "separate")) throw new StudioError(400, REHEARSAL_REQUEST);
  if (value === "separate" && rehearsal.length > REHEARSAL_SEPARATE_MAX) throw new StudioError(400, REHEARSAL_SEPARATE_LIMIT);
  return value;
}

function parseRehearsal(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > REHEARSAL_CAST_MAX ||
      value.some((id) => typeof id !== "string" || !id.trim() || id.length > 200) || new Set(value).size !== value.length) {
    throw new StudioError(400, REHEARSAL_REQUEST);
  }
  return value;
}

/** キャラクター指定オブジェクトを検証・パースする（話者名は最大 8 件、until はシナリオ行）。相談と依頼の双方で共用する。 */
export function parseCharacterAsk(v: unknown): CharacterAsk {
  const c = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as { id?: unknown; speakers?: unknown; until?: unknown };
  if (typeof c.id !== "string" || c.id === "" || c.id.length > 200) throw new StudioError(400, CHARACTER_BAD_ID);
  const speakers = Array.isArray(c.speakers) ? [...new Set(c.speakers.filter((s): s is string => typeof s === "string" && s !== "" && s.length <= 200))].slice(0, 8) : [];
  if (c.until === undefined || c.until === null) return { id: c.id, speakers };
  const u = c.until as { file?: unknown; line?: unknown };
  if (typeof u !== "object" || typeof u.file !== "string" || !isFileName(u.file) || !Number.isInteger(u.line) || (u.line as number) < 1) throw new StudioError(400, CHARACTER_BAD_UNTIL);
  return { id: c.id, speakers, until: { file: u.file, line: u.line as number } };
}

/** 「キャラクターに聞く」パラメータを検証・パースする（自由相談モード専用）。 */
function parseCharacter(v: unknown, mode: unknown): CharacterAsk {
  if (mode !== "chat") throw new StudioError(400, CHARACTER_NEEDS_QUESTION);
  return parseCharacterAsk(v);
}

/** 到達可能性チェック（POST STUDIO_API/agents/character/reach）のリクエストボディを検証・パースする（不正時は 400）。 */
export function parseCharacterReach(body: unknown): { file: string; line: number } {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as { file?: unknown; line?: unknown };
  if (typeof b.file !== "string" || !isFileName(b.file) || !Number.isInteger(b.line) || (b.line as number) < 1) throw new StudioError(400, CHARACTER_BAD_REACH);
  return { file: b.file, line: b.line as number };
}

/** 定型アクションが選択行に要求する行種別条件を検証する（推敲は本文のみ、展開・校正は本文を含むこと、演出メモ展開はコメントを含むこと）。条件不一致ならエラー文言、満たせば null。 */
export function selectionError(action: ConsultActionId, kinds: readonly LineKind[]): string | null {
  if (action === "polish" && !kinds.every((k) => isText(k) || k === "empty")) return "地の文か台詞だけの行を選んでください";
  if ((action === "expand" || action === "proofread") && !kinds.some(isText)) return "本文を含む行を選んでください";
  if (action === "expandMemo" && !kinds.includes("comment")) return "演出メモのコメント行を選んでください";
  return null;
}
