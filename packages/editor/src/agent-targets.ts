/**
 * エージェントへの依頼・相談で指定するターゲット項目の定義と正規化（docs/design/ai-mode.md 第 7 章）。
 * 入力欄にピン留めした対象（行範囲、シーン、キャラクター、アセット、UI パーツ、レビューコメント、診断エラー、プレビュー選択要素）を、
 * タスクレコード（TaskRecord.targets）および開発サーバー API（依頼、相談、追加依頼）で共通の配列形式で扱う。
 *
 * - 後方互換のため旧形式の `target`（先頭の行範囲またはシーン 1 件）もレコードに残す。`targets` は省略可能で、旧バージョンのレコードには含まれない
 * - 表示名（name、label）や診断メッセージは UI 表示用のスナップショットであり、エージェントへのプロンプト前置きには検証済みの ID・ファイルパス・行番号のみを含める
 * - 補足コンテキスト（メモ、参照箇所、コメント本文、エラーメッセージ等）は従来どおり UI 側がプロンプトに添付する
 */

export type TaskTargetItem =
  /** シナリオの行範囲。text は選択行の本文（開発サーバーが保存済みシナリオから抽出して付与する）。 */
  | { kind: "lines"; file: string; line: number; to?: number; label?: string; text?: string }
  /**
   * シナリオのシーン（label 省略時はファイル全体）。
   * line / to は依頼時点での該当シーンの行範囲、text は本文（本文添付時のみ開発サーバーが保存済みシナリオから抽出して付与する）。
   */
  | { kind: "scene"; file: string; label?: string; line?: number; to?: number; text?: string }
  /** キャラクター（cast.json のキャラクター ID）。 */
  | { kind: "character"; id: string; name?: string }
  /** アセットファイル（assets/ ディレクトリからの相対パス。例: "backgrounds/cape_night.png"）。 */
  | { kind: "asset"; path: string }
  /** UI 画面パーツ（part 省略時は対象画面全体）。 */
  | { kind: "part"; screen: string; part?: string; name?: string }
  /** レビューコメント（reviews/ のスレッド ID と付与位置）。 */
  | { kind: "comment"; id: string; file: string; line: number }
  /** 構文・検証チェックの診断結果や定期チェックの指摘事項（固有 ID を持たないため依頼時点のスナップショットを保持）。 */
  | { kind: "problem"; message: string; file?: string; line?: number; type?: string; look?: "error" | "warning" }
  /** プレビュー上で選択した要素（対応するシナリオ行番号と要素種別）。 */
  | { kind: "element"; file: string; line: number; element: string; name?: string };

export type TaskTargetKind = TaskTargetItem["kind"];

/** 1 回の依頼に添付できるターゲットの最大件数（コメントや診断項目は 1 件ずつカウントするため一括指定を想定して余裕を持たせる）。 */
export const TASK_TARGETS_MAX = 40;

/** 表示名やメッセージの最大文字数（1 行に正規化したうえで切り詰める）。 */
const NAME_MAX = 120;
const MESSAGE_MAX = 300;
const PATH_MAX = 300;
/** レコードに保持する選択テキストの最大文字数（開発サーバーの SELECTED_MAX_CHARS より少し広めに取った破損レコード防止用の上限）。 */
const TEXT_MAX = 13_000;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v !== "" && v.length <= max && !v.includes("\0") ? v : null);
/** UI 表示用の文字列に正規化する（空白を 1 行にまとめ、上限を超えれば切り詰める。空なら undefined）。 */
const shown = (v: unknown, max = NAME_MAX): string | undefined => {
  if (typeof v !== "string") return undefined;
  const one = v.replace(/\s+/g, " ").trim();
  return one === "" ? undefined : one.length > max ? `${one.slice(0, max)}…` : one;
};
const lineNo = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10_000_000 ? v : null);
/** プロジェクト内の安全な相対パスに検証する（"/" 区切り。ディレクトリトラバーサルおよび絶対パスは拒否）。 */
const relPath = (v: unknown): string | null => {
  const p = str(v, PATH_MAX);
  if (p === null || /^[\\/]|^[A-Za-z]:|\\/.test(p)) return null;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..") ? p : null;
};
const idLike = (v: unknown): string | null => (typeof v === "string" && /^[\w.-]{1,64}$/.test(v) ? v : null);

/** 単一のターゲット入力を検証・正規化する（スキーマに合わない場合は null。ID の実在確認は開発サーバー側で別途行う）。 */
export function cleanTaskTarget(raw: unknown): TaskTargetItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case "lines": {
      const file = relPath(r.file);
      const line = lineNo(r.line);
      if (file === null || line === null) return null;
      const to = lineNo(r.to);
      const label = shown(r.label);
      const text = typeof r.text === "string" && r.text !== "" && r.text.length <= TEXT_MAX ? r.text : undefined;
      return { kind: "lines", file, line, ...(to !== null && to > line ? { to } : {}), ...(label ? { label } : {}), ...(text ? { text } : {}) };
    }
    case "scene": {
      const file = relPath(r.file);
      if (file === null) return null;
      const label = shown(r.label);
      const line = lineNo(r.line);
      const to = lineNo(r.to);
      const text = typeof r.text === "string" && r.text !== "" && r.text.length <= TEXT_MAX ? r.text : undefined;
      return { kind: "scene", file, ...(label ? { label } : {}), ...(line !== null ? { line, ...(to !== null && to > line ? { to } : {}) } : {}), ...(line !== null && text ? { text } : {}) };
    }
    case "character": {
      const id = str(r.id, NAME_MAX);
      if (id === null || /[\n\r]/.test(id)) return null;
      const name = shown(r.name);
      return { kind: "character", id, ...(name ? { name } : {}) };
    }
    case "asset": {
      const path = relPath(r.path);
      return path !== null && path.includes("/") ? { kind: "asset", path } : null;
    }
    case "part": {
      const screen = idLike(r.screen);
      if (screen === null) return null;
      const part = r.part === undefined ? undefined : idLike(r.part);
      if (part === null) return null;
      const name = shown(r.name);
      return { kind: "part", screen, ...(part ? { part } : {}), ...(name ? { name } : {}) };
    }
    case "comment": {
      const id = idLike(r.id);
      const file = relPath(r.file);
      const line = lineNo(r.line);
      return id !== null && file !== null && line !== null ? { kind: "comment", id, file, line } : null;
    }
    case "problem": {
      const message = shown(r.message, MESSAGE_MAX);
      if (!message) return null;
      const file = r.file === undefined ? undefined : relPath(r.file);
      if (file === null) return null;
      const line = lineNo(r.line);
      const type = shown(r.type, 40);
      return { kind: "problem", message, ...(file ? { file } : {}), ...(file && line !== null ? { line } : {}), ...(type ? { type } : {}), ...(r.look === "error" || r.look === "warning" ? { look: r.look } : {}) };
    }
    case "element": {
      const file = relPath(r.file);
      const line = lineNo(r.line);
      const element = typeof r.element === "string" && /^[\w-]{1,40}$/.test(r.element) ? r.element : null;
      if (file === null || line === null || element === null) return null;
      const name = shown(r.name);
      return { kind: "element", file, line, element, ...(name ? { name } : {}) };
    }
    default:
      return null;
  }
}

/** 同一ターゲットの重複ピン留めを防ぐための一意キーを生成する。 */
export function taskTargetKey(t: TaskTargetItem): string {
  switch (t.kind) {
    case "lines":
      return `lines:${t.file}:${t.line}-${t.to ?? t.line}`;
    case "scene":
      return `scene:${t.file}#${t.label ?? ""}`;
    case "character":
      return `character:${t.id}`;
    case "asset":
      return `asset:${t.path}`;
    case "part":
      return `part:${t.screen}/${t.part ?? ""}`;
    case "comment":
      return `comment:${t.id}`;
    case "problem":
      return `problem:${t.file ?? ""}:${t.line ?? 0}:${t.message}`;
    case "element":
      return `element:${t.file}:${t.line}:${t.element}`;
  }
}

/**
 * ターゲット配列を検証・正規化する（レコード読み込み・API 入力用）。
 * 不正な要素の除外、重複排除、最大件数（max）での切り詰めを行い、配列以外の入力には空配列を返す。
 */
export function cleanTaskTargets(raw: unknown, max = TASK_TARGETS_MAX): TaskTargetItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TaskTargetItem[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    const t = cleanTaskTarget(v);
    if (!t) continue;
    const key = taskTargetKey(t);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/** 旧バージョンとの後方互換用ターゲット型（TaskRecord.target の形式）。 */
export interface LegacyTarget {
  file: string;
  line?: number;
  to?: number;
  label?: string;
  text?: string;
}

/** ターゲット配列から先頭の行範囲またはシーンを旧形式の target として抽出する（該当なしの場合は undefined）。 */
export function primaryTarget(targets: readonly TaskTargetItem[]): LegacyTarget | undefined {
  for (const t of targets) {
    if (t.kind === "lines") return { file: t.file, line: t.line, ...(t.to ? { to: t.to } : {}), ...(t.label ? { label: t.label } : {}), ...(t.text ? { text: t.text } : {}) };
    if (t.kind === "scene") return { file: t.file, ...(t.label ? { label: t.label } : {}) };
  }
  return undefined;
}

/** レコードからターゲット配列を取得する。`targets` があればそれを返し、無ければ旧レコードの `target` を単一要素の配列に変換して返す。 */
export function targetsOf(t: { target?: LegacyTarget | undefined; targets?: readonly TaskTargetItem[] | undefined }): TaskTargetItem[] {
  if (t.targets && t.targets.length > 0) return [...t.targets];
  const one = t.target;
  if (!one) return [];
  if (one.line) return [{ kind: "lines", file: one.file, line: one.line, ...(one.to && one.to > one.line ? { to: one.to } : {}), ...(one.label ? { label: one.label } : {}), ...(one.text ? { text: one.text } : {}) }];
  return [{ kind: "scene", file: one.file, ...(one.label ? { label: one.label } : {}) }];
}

/** シナリオ上の位置（ファイル・行）を持つターゲットか判定する型ガード（シーンの現在行番号は呼び出し側が最新シナリオから解決する）。 */
export const isPlaceTarget = (t: TaskTargetItem): t is Extract<TaskTargetItem, { kind: "lines" | "scene" }> => t.kind === "lines" || t.kind === "scene";
