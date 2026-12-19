import type { ApprovalKind, ApprovalRule } from "@liminalia/editor/agent-types";
import { AI_AGENT_PREFS_MAX, AI_AGENT_VARIANTS_MAX, AI_RECIPE_AGENTS_MAX, AI_RECIPE_NAME_MAX, AI_RECIPE_PROMPT_MAX, AI_RECIPES_MAX, AI_RULES_MAX, type AiAgentPref, type AiRecipe, type StudioState } from "../protocol.ts";

/**
 * AI 関連の永続化設定（保存した依頼・承認ルール・エージェント別初期選択・通知設定）のサニタイズと正規化。
 * Git で共有される設定ファイルと Studio 設定画面からの書き込みの双方で使用し、不正形式の除外・文字数と件数の上限適用・
 * 出力オブジェクトのキー順序固定（同一内容での不要なファイル差分防止）を行う。
 */

const ID = /^[\w-]{1,64}$/;
const KINDS: readonly ApprovalKind[] = ["edit", "command", "tool", "read"];
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);

/** エージェントオプションのキー・値ペア（ともに非空文字列）を最大 20 組まで抽出する（0組なら `undefined`）。 */
export function cleanOptions(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const kept: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw).slice(0, 20)) if (k !== "" && k.length <= 60 && typeof v === "string" && v !== "" && v.length <= 200) kept[k] = v;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** レシピに紐づくエージェントリストを正規化する（同一エージェント・同一オプションの完全重複は除外し、オプション違いは保持）。 */
function cleanRecipeAgents(raw: unknown): AiRecipe["agents"] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: NonNullable<AiRecipe["agents"]> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const id = text((item as { id?: unknown }).id, 100);
    if (!id) continue;
    const options = cleanOptions((item as { options?: unknown }).options);
    const key = `${id}\0${JSON.stringify(options ?? {})}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ id, ...(options ? { options } : {}) });
    if (kept.length >= AI_RECIPE_AGENTS_MAX) break;
  }
  return kept.length > 0 ? kept : undefined;
}

/** 保存した依頼（レシピ）配列を正規化する（空の名前/本文・不正 ID・重複 ID を除外し、最大 `AI_RECIPES_MAX` 件まで）。 */
export function cleanRecipes(raw: unknown): AiRecipe[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: AiRecipe[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" && ID.test(r.id) ? r.id : null;
    const name = text(r.name, AI_RECIPE_NAME_MAX);
    const prompt = text(r.prompt, AI_RECIPE_PROMPT_MAX);
    if (!id || !name || !prompt || kept.some((k) => k.id === id)) continue;
    const kind = r.kind === "consult" ? "consult" : "task";
    const target = r.target === "scene" || r.target === "project" ? r.target : "selection";
    // 承認レベル指定は依頼（task）モードのみ保持する。プロジェクト既定が「毎回尋ねる」でも個別レシピで標準（「編集は任せる」=""）を指定できるよう空文字も保持する
    const approval = kind === "task" && (r.approval === "" || r.approval === "ask" || r.approval === "all") ? r.approval : undefined;
    const agents = cleanRecipeAgents(r.agents);
    kept.push({ id, name, prompt, kind, target, ...(approval !== undefined ? { approval } : {}), ...(agents ? { agents } : {}) });
    if (kept.length >= AI_RECIPES_MAX) break;
  }
  return kept;
}

/** エージェント単位の永続承認ルール（`origin === "agent"`）を検証・正規化する（不正形式・重複 ID を除外し最大 `AI_RULES_MAX` 件まで）。 */
export function cleanRules(raw: unknown): ApprovalRule[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: ApprovalRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" && ID.test(r.id) ? r.id : null;
    const key = text(r.key, 200);
    const agent = text(r.agent, 100);
    const created = text(r.created, 40);
    if (!id || !key || !agent || !created || r.origin !== "agent" || !KINDS.includes(r.kind as ApprovalKind) || (r.action !== "allow" && r.action !== "ask") || kept.some((k) => k.id === id)) continue;
    kept.push({ id, kind: r.kind as ApprovalKind, key, label: text(r.label, 120) ?? key, action: r.action, origin: "agent", agent, created });
    if (kept.length >= AI_RULES_MAX) break;
  }
  return kept;
}

/**
 * エージェント別の初期選択と既定オプション・追加バリエーション（最大5件）を正規化する（設定が空のエージェントや全件空の場合は `undefined`）。
 */
export function cleanAgentPrefs(raw: unknown): Record<string, AiAgentPref> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const kept: Record<string, AiAgentPref> = {};
  for (const [id, v] of Object.entries(raw)) {
    if (id === "" || id.length > 100 || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const options = cleanOptions((v as { options?: unknown }).options);
    // 追加バリエーションは全オプション既定（空オブジェクト {}）も1案として有効なため、非オブジェクト要素のみ除外する
    const variants = Array.isArray((v as { variants?: unknown }).variants)
      ? (v as { variants: unknown[] }).variants.flatMap((x) => (x && typeof x === "object" && !Array.isArray(x) ? [cleanOptions(x) ?? {}] : [])).slice(0, AI_AGENT_VARIANTS_MAX)
      : [];
    const pick = (v as { pick?: unknown }).pick === true;
    if (!pick && !options && variants.length === 0) continue;
    kept[id] = { ...(pick ? { pick: true as const } : {}), ...(options ? { options } : {}), ...(variants.length > 0 ? { variants } : {}) };
    if (Object.keys(kept).length >= AI_AGENT_PREFS_MAX) break;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** 通知設定を正規化する（無効化した種別のみ `false` として残し、全種別オンなら `undefined`）。 */
export function cleanNotify(raw: unknown): StudioState["aiNotify"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: NonNullable<StudioState["aiNotify"]> = {};
  if (r.approval === false) out.approval = false;
  if (r.done === false) out.done = false;
  if (r.failed === false) out.failed = false;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** コメント起因の依頼紐付け履歴の最大保持件数と、1依頼あたりの最大コメント ID 数。 */
const COMMENT_ASKS_MAX = 200;
const COMMENT_ASK_IDS_MAX = 100;

/** コメントからの依頼紐付けマップを正規化する（有効エントリが0件なら `undefined`）。 */
export function cleanCommentAsks(raw: unknown): StudioState["aiCommentAsks"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const id = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x);
  const out: NonNullable<StudioState["aiCommentAsks"]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(-COMMENT_ASKS_MAX)) {
    if (!id(key) || !value || typeof value !== "object") continue;
    const v = value as { ids?: unknown; resolve?: unknown; resolved?: unknown };
    const ids = Array.isArray(v.ids) ? [...new Set(v.ids.filter(id))].slice(0, COMMENT_ASK_IDS_MAX) : [];
    if (ids.length === 0) continue;
    out[key] = { ids, ...(v.resolve === true ? { resolve: true as const } : {}), ...(v.resolved === true ? { resolved: true as const } : {}) };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 素材・キャラクター・画面パーツ起因の依頼紐付け履歴の最大保持件数とラベル最大長。 */
const THING_ASKS_MAX = 200;
const THING_LABEL_MAX = 200;

/** 素材・キャラクター・画面パーツ対象の依頼紐付けマップを正規化する（0件なら `undefined`）。 */
export function cleanThingAsks(raw: unknown): StudioState["aiThingAsks"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: NonNullable<StudioState["aiThingAsks"]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(-THING_ASKS_MAX)) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(key) || !value || typeof value !== "object") continue;
    const v = value as { kind?: unknown; label?: unknown; face?: unknown; image?: unknown };
    if (v.kind !== "asset" && v.kind !== "character" && v.kind !== "part") continue;
    const label = typeof v.label === "string" ? v.label.trim().slice(0, THING_LABEL_MAX) : "";
    if (label === "") continue;
    // 素材サムネイルパスは安全な「カテゴリ/相対パス」形式のみ許可し、親ディレクトリ遡り（..）や先頭スラッシュ・制御文字を拒否する
    const image = v.kind === "asset" && typeof v.image === "string" && /^[^/\\\u0000-\u001f]+\/[^\\\u0000-\u001f]+$/.test(v.image) && !v.image.split("/").includes("..") && v.image.length <= 400 ? v.image : "";
    out[key] = { kind: v.kind, label, ...(v.kind === "character" && typeof v.face === "string" && v.face !== "" ? { face: v.face.slice(0, THING_LABEL_MAX) } : {}), ...(image ? { image } : {}) };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** スレッド整理メタデータの最大保持件数とカスタムタイトル最大文字数。 */
const THREAD_META_MAX = 500;
const THREAD_TITLE_MAX = 120;

const validIso = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : undefined);

/** AI スレッド整理状態マップ（ピン留め・解決済み・未読・カスタムタイトル）を正規化する（0件なら `undefined`）。 */
export function cleanThreadMeta(raw: unknown): StudioState["aiThreadMeta"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: NonNullable<StudioState["aiThreadMeta"]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(-THREAD_META_MAX)) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(key) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    const pinned = v.pinned === true ? (true as const) : undefined;
    const settledAt = !pinned ? validIso(v.settledAt) : undefined;
    const reopened = !settledAt && v.reopened === true ? (true as const) : undefined;
    const unread = v.unread === true ? (true as const) : undefined;
    const title = text(v.title, THREAD_TITLE_MAX) ?? undefined;
    const entry = {
      ...(pinned ? { pinned } : {}),
      ...(settledAt ? { settledAt } : {}),
      ...(reopened ? { reopened } : {}),
      ...(unread ? { unread } : {}),
      ...(title ? { title } : {}),
    };
    if (Object.keys(entry).length > 0) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 相談実行時に渡すプロジェクト共通指示と有効な参照資料リスト（一時オフにされていないもの）を取り出す。 */
export function consultSettings(state: Pick<StudioState, "aiInstructions" | "aiReferences" | "aiReferencesOff">): { instructions: string; references: string[] } {
  const off = new Set(state.aiReferencesOff ?? []);
  return { instructions: state.aiInstructions ?? "", references: (state.aiReferences ?? []).filter((p) => !off.has(p)) };
}
