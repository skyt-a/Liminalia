import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkUi, isPortrait, PLUGIN_API_VERSION, UI_THEMES, uiThemeValues } from "@liminalia/lang";
import { listUiThemes } from "@liminalia/project";
import type { AssetTrashResult, ThemeSaveResult } from "../protocol.ts";
import { moveToTrash, THEME_TRASH } from "./manage.ts";
import { StudioError, writeAtomic, type StudioWorkspace } from "./workspace.ts";

/**
 * プロジェクト内のカスタム UI テーマ（`themes/<id>/theme.json`）の保存とゴミ箱移動（一覧取得は `@liminalia/project` の `listUiThemes`）。
 * テーマは `liminalia.json` の `ui` へ設定値を展開するためのプリセット定義であり、ビルド後のゲームには直接含まれない。
 */

/** テーマ表示名の最大文字数（UI カード表示用）。 */
const NAME_MAX = 40;

/**
 * テーマ表示名からディレクトリ名用の ID を生成する（英数字・`_`・`-` のみ、日本語のみの名前は `theme` をベースにする）。
 * 組み込みテーマと同名の ID は上書き隠蔽を防ぐため避け、既存 ID と重複する場合は `-2`・`-3`…を付与する。
 */
export function themeIdFor(name: string, taken: ReadonlySet<string>): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = slug === "" ? "theme" : slug;
  const used = (id: string) => taken.has(id) || UI_THEMES.some((t) => t.id === id);
  if (!used(base)) return base;
  for (let i = 2; ; i++) if (!used(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * 現在の外観設定（`liminalia.json` の `ui` のうちテーマ対象項目）に名前を付けてプロジェクトのカスタムテーマとして保存する。
 * 縦画面プロジェクトで保存したテーマは縦画面専用フラグを付与する（ウィンドウ座標や幅が画面向き前提の数値であるため）。
 */
export function saveTheme(ws: StudioWorkspace, rawName: string, overwrite: boolean): ThemeSaveResult {
  const name = rawName.trim();
  if (name === "") throw new StudioError(400, "テーマの名前を入れてください");
  if (name.length > NAME_MAX) throw new StudioError(400, `テーマの名前は ${NAME_MAX} 字までです`);
  if (UI_THEMES.some((t) => t.name === name || t.nameEn === name)) throw new StudioError(400, `「${name}」は用意されたテーマの名前なので使えません`);
  const local = listUiThemes(ws.project.root).filter((t) => t.local);
  const same = local.find((t) => t.name === name);
  if (same && !overwrite) return { ok: false, exists: same.id };
  const ui = uiThemeValues(ws.readUi() ?? {});
  const problems = checkUi(ui);
  if (problems.length > 0) throw new StudioError(400, problems.map((p) => p.message).join("\n"));
  const id = same?.id ?? themeIdFor(name, new Set(local.map((t) => t.id)));
  const nameEn = same && same.nameEn !== same.name ? { nameEn: same.nameEn } : {};
  const orientation = isPortrait(ws.project.screen) ? { orientation: "portrait" } : {};
  // `engines.liminalia`: 現行プラグイン API バージョン以上のエンジンを要求として記録する（古いエンジンでは `lim check` が警告する）
  const engines = { liminalia: `>=${PLUGIN_API_VERSION}` };
  writeAtomic(join(themeDir(ws, id), "theme.json"), `${JSON.stringify({ name, ...nameEn, ...orientation, engines, ui }, null, 2)}\n`);
  return { ok: true, id };
}

/** プロジェクトのカスタムテーマを（`themes/<id>/assets/` ごと）ゴミ箱へ移動する（組み込みテーマは削除不可）。 */
export function trashTheme(ws: StudioWorkspace, id: string): AssetTrashResult {
  const dir = themeDir(ws, id);
  const file = join(dir, "theme.json");
  if (!existsSync(file)) {
    if (UI_THEMES.some((t) => t.id === id)) throw new StudioError(400, "用意されたテーマは削除できません");
    throw new StudioError(404, `テーマがありません: ${id}`);
  }
  return { id: moveToTrash(ws, dir, THEME_TRASH, id), moved: [`themes/${id}`] };
}

function themeDir(ws: StudioWorkspace, id: string): string {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(id)) throw new StudioError(400, `テーマの ID として使えません: ${id}`);
  return join(ws.project.root, "themes", id);
}
