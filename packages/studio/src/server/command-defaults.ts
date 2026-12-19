import { checkCommandDefaults, projectMacros, type CommandDefaults } from "@liminalia/lang";
import type { PartWrite } from "../protocol.ts";
import { configPartHash, updateConfigPart } from "./manage.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

/** プロジェクトのコマンド既定値（`liminalia.json` の `commandDefaults`、未設定時は空オブジェクト）を返す。 */
export function readCommandDefaults(ws: StudioWorkspace): CommandDefaults {
  return ws.readConfig().commandDefaults ?? {};
}

/** 読み取り時点のコマンド既定値のハッシュ値を返す（更新時の競合検出用 baseHash）。 */
export function commandDefaultsHash(ws: StudioWorkspace): string {
  return configPartHash(readCommandDefaults(ws));
}

/**
 * プロジェクトのコマンド既定値を更新する（ゲーム設定の「コマンドの既定値」、空なら項目自体を削除）。未知のコマンド・パラメータ・型不一致は 400 で拒否する。
 * 保存後、StudioWorkspace のコマンド仕様へ即時再適用され、プレビューの次回「はじめから」またはロード時から新しい既定値が有効になる。
 * baseHash（読み取り時の commandDefaultsHash）指定時に外部変更と競合していた場合は書き込まず現在の値を返す（`ok: false`）。
 */
export function setCommandDefaults(ws: StudioWorkspace, defaults: unknown, baseHash?: string): PartWrite<CommandDefaults> {
  const problems = checkCommandDefaults(defaults ?? {}, ws.baseCommands, new Set(Object.keys(ws.castFile.cast)), projectMacros(ws.files().map((f) => [f, ws.script(f).script] as const)));
  if (problems.length > 0) throw new StudioError(400, problems.map((p) => p.message).join("\n"));
  const value = Object.fromEntries(Object.entries((defaults ?? {}) as CommandDefaults).filter(([, params]) => Object.keys(params).length > 0));
  return updateConfigPart(ws, (raw) => (raw.commandDefaults ?? {}) as CommandDefaults, baseHash, (raw) => {
    if (JSON.stringify(raw.commandDefaults ?? {}) === JSON.stringify(value)) return;
    if (Object.keys(value).length === 0) {
      delete raw.commandDefaults;
      return;
    }
    if ("commandDefaults" in raw) {
      raw.commandDefaults = value;
      return;
    }
    // 既存キーがない場合は variables・ui・extra のうち最後に現れるキーの直後へ挿入し、他のキー順を維持する
    const entries = Object.entries(raw);
    const after = Math.max(...["variables", "ui", "extra"].map((k) => entries.findIndex(([key]) => key === k)));
    entries.splice(after < 0 ? entries.length : after + 1, 0, ["commandDefaults", value]);
    for (const k of Object.keys(raw)) delete raw[k];
    Object.assign(raw, Object.fromEntries(entries));
  });
}
