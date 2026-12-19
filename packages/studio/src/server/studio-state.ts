import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HeadMark } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import { AI_INSTRUCTIONS_MAX, CAST_NOTE_MAX, FAVORITES_MAX, STUDIO_SHARED_KEYS, type FaceCrop, type StoredBreakpoint, type StudioBookmark, type StudioFavorite, type StudioState } from "../protocol.ts";
import { cleanAgentPrefs, cleanCommentAsks, cleanNotify, cleanRecipes, cleanRules, cleanThingAsks, cleanThreadMeta } from "../model/ai-settings.ts";
import { cleanReferences } from "../model/ai-references.ts";
import { cleanRoutines } from "../model/ai-routines.ts";
import { cleanMarks } from "../model/scene-marks.ts";
import { StudioError, writeAtomic } from "./workspace.ts";

/** Studio 設定データのうち個人ローカル専用項目（前回開いていた位置・ブックマークなど）の保存パス（プロジェクト相対、Git 管理対象外）。 */
export const STUDIO_STATE_FILE = join(".liminalia", "studio.json");
/**
 * Studio 設定データのうちプロジェクトメンバー間で共有する項目（`STUDIO_SHARED_KEYS`: シーンのタグ/ステータス・キャラクターメモ・顔切り抜き・フローチャート配置）の保存パス。
 * Git 管理対象とし（テンプレートの `.gitignore` でも `.liminalia/` 配下でこれのみ除外しない）、共同制作者やスマホ版へ共有する（ビルド成果物には含まれない）。
 */
export const STUDIO_SHARED_FILE = join(".liminalia", "shared.json");
/** 旧公式プラグイン「AI 相談」の設定ファイルパス（接続先・モデル・参照資料）。初回起動時に 1 度だけ本体設定へ移行する（元ファイルは変更しない）。 */
export const LEGACY_AI_SETTINGS = join(".liminalia", "plugins", "ai", "settings.json");

const SHARED: ReadonlySet<string> = new Set(STUDIO_SHARED_KEYS);

/** JSON ファイルをオブジェクトとして読み取る（未存在・パース失敗時は null）。 */
function readObject(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    // 設定ファイルが破損していても Studio の起動を妨げず初期状態として扱う
    return null;
  }
}

/** `StudioState` を共有項目（`shared`）と個人ローカル項目（`personal`）に分離する。 */
function split(state: StudioState): { shared: StudioState; personal: StudioState } {
  const shared: Record<string, unknown> = {};
  const personal: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(state)) (SHARED.has(k) ? shared : personal)[k] = v;
  return { shared: shared as StudioState, personal: personal as StudioState };
}

/** 旧 `studio.json` に残っていた共有項目（`old`）へ `shared.json`（`now`）をマージする（レコード型項目はキー単位で `now` を優先）。 */
function mergeShared(old: StudioState, now: StudioState): StudioState {
  const out: Record<string, unknown> = { ...old };
  for (const [k, v] of Object.entries(now)) {
    const was = out[k];
    // 配列項目（参照資料リストなど）は要素結合せず `shared.json` 側の配列で上書きする
    const objects = was && typeof was === "object" && !Array.isArray(was) && v && typeof v === "object" && !Array.isArray(v);
    out[k] = objects ? { ...(was as object), ...(v as object) } : v;
  }
  return out as StudioState;
}

/**
 * 旧公式プラグイン「AI 相談」の設定（`LEGACY_AI_SETTINGS`）を本体設定の形式へ変換する。
 * 参照資料リストは共有設定（`aiReferences`）、接続先・モデル選択はローカル設定（`aiConsult`）へ振り分け、非対応の独自 CLI 設定等は移行しない。
 */
function legacyAiSettings(project: Project): { references?: string[]; consult?: NonNullable<StudioState["aiConsult"]> } {
  const raw = readObject(join(project.root, LEGACY_AI_SETTINGS));
  if (!raw) return {};
  const references = cleanReferences(raw.references);
  const provider = typeof raw.provider === "string" ? raw.provider : "";
  const options: Record<string, string> = {};
  for (const key of ["model", "effort", "serviceTier"]) if (typeof raw[key] === "string" && raw[key] !== "") options[key] = raw[key] as string;
  const consult = provider.startsWith("engine:") ? cleanConsult({ agent: provider.slice("engine:".length), options }) : undefined;
  return { ...(references ? { references } : {}), ...(consult ? { consult } : {}) };
}

/**
 * Studio 設定データ（`studio.json` と `shared.json` の統合ビュー）を読み込む（未存在・破損時は空オブジェクト）。
 * 旧 `studio.json` 内に共有項目が含まれていれば `shared.json` へ初回移行し、旧「AI 相談」プラグイン設定も本体側が未設定の項目に限り 1 度だけ引き継ぐ。
 */
export function readStudioState(project: Project, { migrate = true }: { migrate?: boolean } = {}): StudioState {
  const personalPath = join(project.root, STUDIO_STATE_FILE);
  const sharedPath = join(project.root, STUDIO_SHARED_FILE);
  const rawPersonal = readObject(personalPath);
  const split0 = split(cleanState(rawPersonal ?? {}));
  let personal = split0.personal;
  let shared = split(cleanState(readObject(sharedPath) ?? {})).shared;
  const moveShared = !!rawPersonal && Object.keys(rawPersonal).some((k) => SHARED.has(k));
  if (moveShared) shared = mergeShared(split0.shared, shared);
  let writeSharedNow = moveShared;
  let writePersonalNow = moveShared;
  const old = migrate ? legacyAiSettings(project) : {};
  if (old.references && shared.aiReferences === undefined) {
    shared = { ...shared, aiReferences: old.references };
    writeSharedNow = true;
  }
  if (old.consult && personal.aiConsult === undefined) {
    personal = { ...personal, aiConsult: old.consult };
    writePersonalNow = true;
  }
  if (migrate && (writeSharedNow || writePersonalNow)) {
    try {
      if (writeSharedNow) writeShared(sharedPath, shared);
      if (writePersonalNow) writeAtomic(personalPath, `${JSON.stringify(personal, null, 2)}\n`);
    } catch {
      // 読み取り専用環境等で移行ファイルの書き出しに失敗した場合はメモリ上の統合結果のみ返し、次回読み込み時に再試行する
    }
  }
  return { ...personal, ...shared };
}

/**
 * Studio 設定データを検証して保存する（形式不正は 400）。共有項目は内容が変化したときのみ `shared.json` に書き込み（空かつ未作成ならファイルを作らない）、
 * 個人項目は `studio.json` に書き込む。ウォッチャーは `shared.json` の外部変更（Git 同期など）のみをクライアントへ通知する。
 */
export function writeStudioState(project: Project, value: unknown): StudioState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StudioError(400, "state をオブジェクトで送ってください");
  const state = cleanState(value);
  const { shared, personal } = split(state);
  writeShared(join(project.root, STUDIO_SHARED_FILE), shared);
  writeAtomic(join(project.root, STUDIO_STATE_FILE), `${JSON.stringify(personal, null, 2)}\n`);
  return state;
}

/** サーバー自身が直近に書き込んだ共有設定ファイルの内容マップ（パス → 文字列、ウォッチャーの自己変更エコーバック抑止用）。 */
const ownWrites = new Map<string, string>();

/** 共有設定を書き込む（正規化後の JSON 内容が既存ファイルと同一であれば不要な Git 差分を出さないよう書き込みを省略する）。 */
function writeShared(path: string, shared: StudioState): void {
  const now = readObject(path);
  if (now === null && !existsSync(path) && Object.keys(shared).length === 0) return;
  if (now !== null && Object.keys(now).every((k) => SHARED.has(k)) && JSON.stringify(cleanState(now)) === JSON.stringify(cleanState(shared))) return;
  const text = `${JSON.stringify(shared, null, 2)}\n`;
  ownWrites.set(path, text);
  writeAtomic(path, text);
}

/** 指定パスの現在のファイル内容がサーバー自身の直近の書き込みと一致するか判定する（一致時はウォッチャー通知を抑止）。 */
export function isOwnSharedWrite(path: string): boolean {
  const own = ownWrites.get(path);
  if (own === undefined) return false;
  try {
    return readFileSync(path, "utf8") === own;
  } catch {
    // ファイルが削除されている場合は外部変更として扱う
    return false;
  }
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** 日別執筆文字数ログの最大保持日数（クライアント側 `model/text-progress.ts` の `DAILY_KEEP` と同一）。 */
const DAILY_DAYS = 400;

/** AI 相談の前回選択エージェント・オプション設定をサニタイズする（非空文字列のキー・値ペアを最大 20 件まで保持）。 */
function cleanConsult(raw: unknown): StudioState["aiConsult"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { agent, options } = raw as { agent?: unknown; options?: unknown };
  if (typeof agent !== "string" || agent.trim() === "" || agent.length > 100) return undefined;
  const kept: Record<string, string> = {};
  if (options && typeof options === "object" && !Array.isArray(options))
    for (const [k, v] of Object.entries(options).slice(0, 20)) if (k !== "" && k.length <= 60 && typeof v === "string" && v !== "" && v.length <= 200) kept[k] = v;
  return { agent: agent.trim(), ...(Object.keys(kept).length > 0 ? { options: kept } : {}) };
}

/** 既知フィールドのうちスキーマに合致する値のみを抽出して正規化する。 */
function cleanState(raw: unknown): StudioState {
  const out: StudioState = {};
  if (!raw || typeof raw !== "object") return out;
  const { faces, heads, mapPositions, reviewer, lastOpen, favorites, textGoal, textDaily, bookmarks, breakpoints, castNotes, todoWords, sceneMarks, ai, aiInstructions, aiReferences, aiConsult, aiReferencesOff, aiRecipes, aiInstructionsInTasks, aiApprovalRules, aiAgents, aiNotify, aiApprovalDefault, aiCommentAsks, aiThingAsks, aiThreadMeta } = raw as Record<string, unknown>;
  // AI 有効フラグは明示的に `enabled: false` の場合のみ保存する（省略時は有効扱い）
  if (ai && typeof ai === "object" && !Array.isArray(ai) && (ai as { enabled?: unknown }).enabled === false) out.ai = { enabled: false };
  if (typeof aiInstructions === "string" && aiInstructions.trim() !== "") out.aiInstructions = aiInstructions.trim().slice(0, AI_INSTRUCTIONS_MAX);
  // 空配列の `aiReferences` は「参照資料なし」の明示選択および旧設定からの移行完了マーカーとして保持する
  const references = cleanReferences(aiReferences);
  if (references) out.aiReferences = references;
  // 無効化リスト（`aiReferencesOff`）には登録済み参照資料に含まれるパスのみを残す
  const off = (cleanReferences(aiReferencesOff) ?? []).filter((p) => references?.includes(p));
  if (off.length > 0) out.aiReferencesOff = off;
  const recipes = cleanRecipes(aiRecipes);
  if (recipes && recipes.length > 0) out.aiRecipes = recipes;
  // ローカル専用フラグ・リストは有効値が存在する場合のみ出力する
  if (aiInstructionsInTasks === true) out.aiInstructionsInTasks = true;
  const rules = cleanRules(aiApprovalRules);
  if (rules && rules.length > 0) out.aiApprovalRules = rules;
  const prefs = cleanAgentPrefs(aiAgents);
  if (prefs) out.aiAgents = prefs;
  if (aiApprovalDefault === "ask" || aiApprovalDefault === "all") out.aiApprovalDefault = aiApprovalDefault;
  const notify = cleanNotify(aiNotify);
  if (notify) out.aiNotify = notify;
  const commentAsks = cleanCommentAsks(aiCommentAsks);
  if (commentAsks) out.aiCommentAsks = commentAsks;
  const thingAsks = cleanThingAsks(aiThingAsks);
  if (thingAsks) out.aiThingAsks = thingAsks;
  const threadMeta = cleanThreadMeta(aiThreadMeta);
  if (threadMeta) out.aiThreadMeta = threadMeta;
  const consult = cleanConsult(aiConsult);
  if (consult) out.aiConsult = consult;
  const marks = cleanMarks(sceneMarks);
  if (Object.keys(marks).length > 0) out.sceneMarks = marks;
  if (bookmarks && typeof bookmarks === "object" && !Array.isArray(bookmarks)) {
    const kept: Record<string, StudioBookmark[]> = {};
    for (const [file, list] of Object.entries(bookmarks)) {
      if (file === "" || !Array.isArray(list)) continue;
      const marks = list
        .filter((b): b is StudioBookmark => finite(b?.line) && b.line >= 1 && typeof b.text === "string")
        .slice(0, FAVORITES_MAX)
        .map((b) => ({ line: Math.floor(b.line), text: b.text.slice(0, 200), ...(typeof b.hash === "string" && b.hash !== "" ? { hash: b.hash.slice(0, 64) } : {}) }));
      if (marks.length > 0) kept[file] = marks;
    }
    if (Object.keys(kept).length > 0) out.bookmarks = kept;
  }
  if (finite(textGoal) && textGoal > 0) out.textGoal = Math.floor(textGoal);
  if (textDaily && typeof textDaily === "object" && !Array.isArray(textDaily)) {
    const kept: Record<string, [number, number]> = {};
    for (const [date, v] of Object.entries(textDaily).sort(([a], [b]) => a.localeCompare(b)).slice(-DAILY_DAYS)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]) && v[0] >= 0 && v[1] >= 0) kept[date] = [Math.floor(v[0]), Math.floor(v[1])];
    }
    if (Object.keys(kept).length > 0) out.textDaily = kept;
  }
  if (Array.isArray(favorites)) {
    const kept = favorites
      .filter((f): f is StudioFavorite => typeof f?.label === "string" && Array.isArray(f.lines) && f.lines.length > 0 && f.lines.every((l: unknown) => typeof l === "string"))
      .slice(0, FAVORITES_MAX)
      .map((f) => ({ label: f.label.slice(0, 100), lines: [...f.lines] }));
    if (kept.length > 0) out.favorites = kept;
  }
  if (faces && typeof faces === "object") {
    const kept: Record<string, FaceCrop> = {};
    for (const [who, f] of Object.entries(faces)) {
      const c = f as Partial<FaceCrop> | null;
      if (c && finite(c.x) && finite(c.y) && finite(c.size) && c.size > 0) kept[who] = { x: c.x, y: c.y, size: c.size };
    }
    if (Object.keys(kept).length > 0) out.faces = kept;
  }
  if (heads && typeof heads === "object") {
    const kept: Record<string, HeadMark> = {};
    for (const [image, m] of Object.entries(heads)) {
      const c = m as Partial<HeadMark> | null;
      // 画像のコンテンツハッシュ（`imageHash`: `sha256-` + 64 桁 16 進数）および旧バージョンのハッシュ未付与・簡易測定データも後方互換で読み込む
      const hash = typeof c?.imageHash === "string" && c.imageHash !== "" && c.imageHash.length <= 128 ? { imageHash: c.imageHash } : {};
      if (c && finite(c.chinX) && finite(c.chinY) && finite(c.top) && finite(c.width) && finite(c.imageWidth) && finite(c.imageHeight)) kept[image] = { chinX: c.chinX, chinY: c.chinY, top: c.top, width: c.width, imageWidth: c.imageWidth, imageHeight: c.imageHeight, ...hash };
    }
    if (Object.keys(kept).length > 0) out.heads = kept;
  }
  if (mapPositions && typeof mapPositions === "object") {
    const kept: Record<string, { x: number; y: number }> = {};
    for (const [id, p] of Object.entries(mapPositions)) {
      const at = p as { x?: unknown; y?: unknown } | null;
      if (at && finite(at.x) && finite(at.y)) kept[id] = { x: at.x, y: at.y };
    }
    if (Object.keys(kept).length > 0) out.mapPositions = kept;
  }
  if (typeof reviewer === "string" && reviewer.trim() !== "") out.reviewer = reviewer.trim().slice(0, 100);
  if (lastOpen && typeof lastOpen === "object") {
    const { file, line } = lastOpen as { file?: unknown; line?: unknown };
    if (typeof file === "string" && file !== "" && finite(line) && line >= 1) out.lastOpen = { file, line: Math.floor(line) };
  }
  if (castNotes && typeof castNotes === "object" && !Array.isArray(castNotes)) {
    const kept: Record<string, string> = {};
    for (const [who, note] of Object.entries(castNotes)) if (who !== "" && typeof note === "string" && note.trim() !== "") kept[who] = note.slice(0, CAST_NOTE_MAX);
    if (Object.keys(kept).length > 0) out.castNotes = kept;
  }
  if (Array.isArray(todoWords)) {
    const kept = [...new Set(todoWords.filter((w): w is string => typeof w === "string").map((w) => w.trim().slice(0, 30)).filter((w) => w !== ""))].slice(0, 20);
    if (kept.length > 0) out.todoWords = kept;
  }
  if (Array.isArray(breakpoints)) {
    const kept: StoredBreakpoint[] = [];
    for (const b of breakpoints.slice(0, 1000)) {
      const { file, line, text, hash, cond } = (b ?? {}) as Record<string, unknown>;
      if (typeof file !== "string" || file === "" || !finite(line) || line < 1 || typeof text !== "string" || typeof hash !== "string") continue;
      kept.push({ file, line: Math.floor(line), text: text.slice(0, 2000), hash, ...(typeof cond === "string" && cond.trim() !== "" ? { cond: cond.trim().slice(0, 500) } : {}) });
    }
    if (kept.length > 0) out.breakpoints = kept;
  }
  // 定期実行設定（ローカル専用、妥当なエントリのみ残し空配列なら省略）
  const routines = cleanRoutines((raw as { aiRoutines?: unknown }).aiRoutines);
  if (routines && routines.length > 0) out.aiRoutines = routines;
  return out;
}
