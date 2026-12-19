import { SCENE_COLORS, SCENE_STATUSES, type SceneColor, type SceneMark, type SceneStatus } from "../protocol.ts";

/**
 * シーンのタグ・色・ステータス管理（UI 非依存）。
 * Studio 用メタデータ（.liminalia/studio.json の sceneMarks。キーはフローチャートと同じシーン ID `ファイル#ラベル`、ファイル先頭は `ファイル`）に保存し、ゲーム本体のビルドには含めない。
 * フローチャートのカード、シーン一覧のドット、絞り込み、コマンドパレット（⌘K）で使用する。
 */

export type SceneMarks = Record<string, SceneMark>;

/** タグの最大個数と 1 タグあたりの最大文字数。 */
export const TAGS_MAX = 12;
export const TAG_LENGTH = 40;

/** 個別色が未設定のシーンに適用するステータス別のドット色。 */
const STATUS_COLOR: Record<SceneStatus, SceneColor> = { draft: "gray", review: "yellow", done: "green" };

/** 入力されたタグ文字列（読点・カンマ・空白区切り、先頭の # は除去）を重複のないタグ配列に正規化する。 */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const w of text.split(/[、,，\s]+/)) {
    const tag = w.trim().replace(/^[#＃]+/, "").slice(0, TAG_LENGTH);
    if (tag !== "" && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, TAGS_MAX);
}

/** 妥当なフィールドのみを残した SceneMark を返す（有効な項目がなければ null）。開発サーバーの保存時とクライアントの更新時で共用する。 */
export function cleanMark(raw: unknown): SceneMark | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { status, color, tags } = raw as Record<string, unknown>;
  const out: SceneMark = {};
  if (typeof status === "string" && (SCENE_STATUSES as readonly string[]).includes(status)) out.status = status as SceneStatus;
  if (typeof color === "string" && (SCENE_COLORS as readonly string[]).includes(color)) out.color = color as SceneColor;
  if (Array.isArray(tags)) {
    const kept = parseTags(tags.filter((t): t is string => typeof t === "string").join(","));
    if (kept.length > 0) out.tags = kept;
  }
  return out.status || out.color || out.tags ? out : null;
}

/** 保存データ全体から妥当な SceneMark のみを抽出して返す。 */
export function cleanMarks(raw: unknown): SceneMarks {
  const out: SceneMarks = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, m] of Object.entries(raw)) {
    const mark = id === "" ? null : cleanMark(m);
    if (mark) out[id] = mark;
  }
  return out;
}

/** シーン一覧およびカードのドット色を返す（個別色があれば優先し、なければステータス色、どちらもなければ null）。 */
export function dotColor(mark: SceneMark | undefined): SceneColor | null {
  return mark?.color ?? (mark?.status ? STATUS_COLOR[mark.status] : null);
}

/** 使用中の全タグ一覧を返す（使用件数の降順、同数なら名前順）。 */
export function allTags(marks: SceneMarks): string[] {
  const count = new Map<string, number>();
  for (const m of Object.values(marks)) for (const t of m.tags ?? []) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).map(([t]) => t);
}

/**
 * マーク条件での絞り込み判定。"" は全件、"marked" はいずれかのマーク付き、"status:…"・"color:…"・"tag:…" は該当値を持つシーンに一致する。
 */
export function matchesMark(mark: SceneMark | undefined, filter: string): boolean {
  if (filter === "") return true;
  if (filter === "marked") return mark !== undefined;
  const at = filter.indexOf(":");
  const kind = filter.slice(0, at);
  const value = filter.slice(at + 1);
  if (kind === "status") return mark?.status === value;
  if (kind === "color") return mark?.color === value;
  if (kind === "tag") return mark?.tags?.includes(value) === true;
  return true;
}

/** 絞り込みドロップダウンの選択肢一覧（すべて・マークあり・ステータス・色・使用中タグ）を UI 表示言語のラベル付きで構築する。 */
export function markFilterChoices(marks: SceneMarks, names: { all: string; marked: string; status: Record<string, string>; color: Record<string, string>; tag: (tag: string) => string }): { value: string; label: string }[] {
  const used = Object.values(marks);
  return [
    { value: "", label: names.all },
    { value: "marked", label: names.marked },
    ...SCENE_STATUSES.filter((s) => used.some((m) => m.status === s)).map((s) => ({ value: `status:${s}`, label: names.status[s] ?? s })),
    ...SCENE_COLORS.filter((c) => used.some((m) => m.color === c)).map((c) => ({ value: `color:${c}`, label: names.color[c] ?? c })),
    ...allTags(marks).map((t) => ({ value: `tag:${t}`, label: names.tag(t) })),
  ];
}

/** コマンドパレット（⌘K）検索用のキーワード文字列（ステータス名とタグ一覧）を返す。 */
export function markWords(mark: SceneMark | undefined, statusName: (s: SceneStatus) => string): string {
  if (!mark) return "";
  return [mark.status ? statusName(mark.status) : "", ...(mark.tags ?? []).map((t) => `#${t}`)].filter(Boolean).join(" ");
}

/** マウスオーバー用のマーク要約文字列（ステータス・色・タグ）を組み立てる。 */
export function markSummary(mark: SceneMark | undefined, names: { status: Record<string, string>; color: Record<string, string> }, sep: string): string {
  if (!mark) return "";
  return [mark.status ? names.status[mark.status] : "", mark.color ? names.color[mark.color] : "", ...(mark.tags ?? []).map((t) => `#${t}`)].filter(Boolean).join(sep);
}
