import { chooseProjectId, PROJECT_ID_MAX, PROJECT_ID_PATTERN } from "@liminalia/project/project-id";
import { tr } from "./i18n.ts";

/**
 * 新規プロジェクトのフォルダ名およびプロジェクト ID の生成・検証ユーティリティ（ユーザー入力のタイトルから自動導出する）。
 */

/** Windows および macOS のファイル名で使用禁止されている文字パターン。 */
const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/g;
/** Windows の予約デバイス名パターン。 */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** タイトル未入力時のデフォルトタイトル（兼フォルダ名）。 */
export function defaultTitle(): string {
  return tr("新規プロジェクト", "New Project");
}

/** タイトル文字列から安全なフォルダ名を生成する（禁止文字は `_` に置換し、前後の空白や末尾の `.` を除去）。 */
export function folderNameFromTitle(title: string): string {
  let name = title.normalize("NFC").replace(FORBIDDEN, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (name.startsWith(".")) name = name.replace(/^\.+/, "");
  if (name === "" || RESERVED.test(name)) name = defaultTitle();
  // Windows の最大パス長制限に抵触しないよう 60 文字で切り詰める
  return [...name].slice(0, 60).join("");
}

/** 同名フォルダが既に存在する場合は末尾に ` 2`, ` 3`... の連番を付与して重複しない名前を返す。 */
export function uniqueFolderName(name: string, exists: (name: string) => boolean): string {
  if (!exists(name)) return name;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${name} ${i}`;
    if (!exists(candidate)) return candidate;
  }
  throw new Error(tr(`「${name}」という名前のフォルダが多すぎます`, `Too many folders named "${name}"`));
}

/** プロジェクト ID として有効か検証する（lim new と同一規則: 英数字・`_`・`-` のみ、先頭は英数字、最大 40 文字）。 */
export function validProjectId(id: string): boolean {
  return id.length <= PROJECT_ID_MAX && PROJECT_ID_PATTERN.test(id);
}

/**
 * プロジェクト ID の自動導出元。
 * - "title": タイトル（フォルダ名）全体をローマ字・英数字に変換できた
 * - "partial": 一部のみ変換できた（漢字等を除外して生成）
 * - "date": タイトルから変換できず作成日時からフォールバック生成した（UI 上で手動指定を案内する）
 */
export type ProjectIdSource = "title" | "partial" | "date";

/**
 * プロジェクト ID を自動生成する（セーブ保存先キー、ビルド出力フォルダ名、アプリ識別子に使用）。
 * フォルダ名に含まれる英数字と仮名（ローマ字変換、@liminalia/project の chooseProjectId と共通）から生成し、
 * 漢字のみで抽出できない場合はプロジェクト間のセーブ競合を防ぐため作成日時ベースの ID を生成する。
 */
export function projectIdOf(folderName: string, now: Date = new Date()): { id: string; from: ProjectIdSource } {
  const guess = chooseProjectId([folderName]);
  if (guess) return { id: guess.id, from: guess.complete ? "title" : "partial" };
  const p = (n: number) => String(n).padStart(2, "0");
  return { id: `work_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`, from: "date" };
}

/** フォルダ名からプロジェクト ID 文字列のみを返す（projectIdOf の糖衣関数）。 */
export function projectId(folderName: string, now: Date = new Date()): string {
  return projectIdOf(folderName, now).id;
}
