import { SEVERITY_LEVELS, type SeverityLevel } from "@liminalia/lang";
import { StudioError } from "./workspace.ts";
import { updateConfig } from "./manage.ts";
import type { StudioWorkspace } from "./workspace.ts";

/**
 * Studio UI からの操作に応じて構文チェック設定およびシーンメタデータを `liminalia.json` に書き込む。
 * - `check.severity`: 問題ポップアップやチェック一覧の「この種類を出さない」（off）と解除（null で削除）
 * - `scenes`: シーン一覧やフローチャートの「シーンの情報」（視点人物 `pov`・作中日時 `date`・場所 `place`。未知のプロパティは保持）
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 指定した診断コードの重要度（severity）を設定する（null 指定時は個別設定を削除し、空になった severity・check オブジェクトも除去する）。 */
export function setCheckSeverity(ws: StudioWorkspace, code: unknown, level: unknown): void {
  if (typeof code !== "string" || !/^[a-z][a-z0-9-]*$/.test(code)) throw new StudioError(400, "code は診断の code（英小文字、数字、-）で送ってください");
  if (level !== null && !(SEVERITY_LEVELS as readonly unknown[]).includes(level)) throw new StudioError(400, `level は ${SEVERITY_LEVELS.join("、")} か null で送ってください`);
  updateConfig(ws, (raw) => {
    const check = isObj(raw.check) ? { ...raw.check } : {};
    const severity = isObj(check.severity) ? { ...check.severity } : {};
    if (level === null) {
      if (!(code in severity)) return false;
      delete severity[code];
    } else {
      if (severity[code] === level) return false;
      severity[code] = level as SeverityLevel;
    }
    if (Object.keys(severity).length > 0) check.severity = severity;
    else delete check.severity;
    if (Object.keys(check).length > 0) raw.check = check;
    else delete raw.check;
  });
}

/** シーン情報キー（`ファイル` または `ファイル#ラベル`）の形式と対象シーンの実在を検証する。 */
function sceneKey(ws: StudioWorkspace, key: unknown): string {
  if (typeof key !== "string") throw new StudioError(400, "key は `ファイル` か `ファイル#ラベル` で送ってください");
  const [file = "", label] = key.split("#");
  if (!ws.files().includes(file)) throw new StudioError(404, `ファイル ${file} がありません`);
  if (label !== undefined && !ws.script(file).script.body.some((s) => s.kind === "label" && s.name === label)) throw new StudioError(404, `ラベル #${label} が ${file} にありません`);
  return key;
}

/** 現在のシーン情報マップ（`liminalia.json` の `scenes`、未設定時は空オブジェクト）を返す。 */
export function readScenes(ws: StudioWorkspace): Record<string, Record<string, unknown>> {
  const scenes = (ws.readConfig() as { scenes?: unknown }).scenes;
  return isObj(scenes) ? (scenes as Record<string, Record<string, unknown>>) : {};
}

/** シーンの `pov`・`date`・`place` を更新する（空文字列は削除し、他のカスタム項目は保持。空になったシーンエントリや `scenes` 自体は除去する）。 */
export function setSceneInfo(ws: StudioWorkspace, key: unknown, info: unknown): void {
  const at = sceneKey(ws, key);
  if (!isObj(info)) throw new StudioError(400, "info は { pov, date, place } で送ってください");
  for (const k of ["pov", "date", "place"]) if (info[k] !== undefined && typeof info[k] !== "string") throw new StudioError(400, `${k} は文字で送ってください`);
  updateConfig(ws, (raw) => {
    const scenes = isObj(raw.scenes) ? { ...raw.scenes } : {};
    const before = isObj(scenes[at]) ? (scenes[at] as Record<string, unknown>) : {};
    const next: Record<string, unknown> = { ...before };
    for (const k of ["pov", "date", "place"]) {
      const v = typeof info[k] === "string" ? (info[k] as string).trim() : "";
      if (v === "") delete next[k];
      else next[k] = v;
    }
    if (JSON.stringify(next) === JSON.stringify(before)) return false;
    if (Object.keys(next).length > 0) scenes[at] = next;
    else delete scenes[at];
    if (Object.keys(scenes).length > 0) raw.scenes = scenes;
    else delete raw.scenes;
  });
}
