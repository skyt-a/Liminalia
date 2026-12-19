import { existsSync } from "node:fs";
import { join } from "node:path";
import { voiceAutoSettings, voiceScriptRows, type VoiceLock, type VoiceScriptRow } from "@liminalia/lang";
import { readVoiceLock } from "@liminalia/project";
import type { AssetUse, VoiceList } from "../protocol.ts";
import type { StudioWorkspace } from "./workspace.ts";

/**
 * ボイス割り当て一覧の集計（Node.js サーバー側）。各台詞行に対するボイスファイル解決は `lim voice-script` と同一仕様（`@liminalia/lang` の `voiceScriptRows`）。
 * シナリオへの `@voice` 等の書き込み自体はクライアント側から通常のファイル保存 API（PUT /file）経由で行う。
 */

/** `voice-lock.json` を読み取る（破損時は `lim voice-script` と同様に未存在扱いとし、構文エラー自体は `lim check` 側で報告させる）。 */
function lockOf(ws: StudioWorkspace): VoiceLock | null {
  try {
    return readVoiceLock(ws.project);
  } catch {
    return null;
  }
}

export type ParsedScriptsInput = readonly (readonly [string, ReturnType<StudioWorkspace["script"]>])[];

function rows(ws: StudioWorkspace, parsed?: ParsedScriptsInput, lock?: VoiceLock | null): { rows: VoiceScriptRow[]; hashes: Record<string, string>; scripts: Map<string, ReturnType<StudioWorkspace["script"]>["script"]> } {
  const ordered = parsed ? [...parsed].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true })) : [...ws.files()].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((file) => [file, ws.script(file)] as const);
  const scripts = new Map<string, { script: ReturnType<StudioWorkspace["script"]>["script"]; text: string }>();
  const scriptOnly = new Map<string, ReturnType<StudioWorkspace["script"]>["script"]>();
  const hashes: Record<string, string> = {};
  for (const [file, s] of ordered) {
    scripts.set(file, { script: s.script, text: s.text });
    scriptOnly.set(file, s.script);
    hashes[file] = s.hash;
  }
  const resolvedLock = lock === undefined ? lockOf(ws) : lock;
  // 演技メモコメント行の抽出設定も `lim voice-script` と揃える（`liminalia.json` の `voiceScript.notes`）
  return { rows: voiceScriptRows(scripts, resolvedLock, { notes: ws.project.config.voiceScript?.notes, entry: ws.project.config.entry }), hashes, scripts: scriptOnly };
}

/** ボイス割り当てとファイル存在状態の一覧を返す（GET /voices）。 */
export function voiceList(ws: StudioWorkspace): VoiceList {
  const { rows: list, hashes } = rows(ws);
  const assets = ws.assets();
  const scripts = new Map(ws.files().map((file) => [file, ws.script(file).script]));
  const auto = new Set(voiceAutoSettings(scripts).keys());
  // 大規模プロジェクトで行ごとのファイル検索を繰り返さないよう、対象フォルダ内のファイル一覧を事前に Set 化して照合する
  const sets = new Map<string, Set<string>>();
  const has = (folder: string, path: string) => {
    if (!assets[folder]) return existsSync(join(ws.project.paths.assets, folder, path));
    let set = sets.get(folder);
    if (!set) sets.set(folder, (set = new Set(assets[folder])));
    return set.has(path);
  };
  const linesOf = new Map<string, string[]>();
  const lineAt = (file: string, line: number) => {
    let lines = linesOf.get(file);
    if (!lines) linesOf.set(file, (lines = ws.script(file).text.split("\n")));
    return lines[line - 1] ?? "";
  };
  return {
    rows: list.map((r) => ({
      ...r,
      exists: r.voice !== "" && has(r.folder, r.voice),
      pendingAuto: r.how === "none" && auto.has(r.speaker),
      source: lineAt(r.file, r.line),
      voiceSource: r.voiceLine === null ? null : lineAt(r.file, r.voiceLine),
    })),
    hashes,
  };
}

/** `@voice-auto` のファイル名テンプレート内の `{n}`・`{n:桁数}` を数値マッチ正規表現へ変換する。 */
function patternRegex(pattern: string): RegExp {
  const parts = pattern.split(/\{n(?::(\d+))?\}/);
  let source = "";
  parts.forEach((part, i) => {
    // `split` のキャプチャ結果により奇数インデックスには桁数指定（省略時は undefined）が入る
    if (i % 2 === 1) source += part ? `\\d{${part},}` : "\\d+";
    else source += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`^${source}$`);
}

/**
 * `@voice-auto` で自動割り当てされるボイスファイルの使用箇所を収集する（静的な `assetReferences` には現れないため、未使用素材と誤判定されないよう補完）。
 * 番号固定済みの台詞はその台詞行に紐づけ、未固定時は再生順で番号が決まるためパターンに一致する全ファイルを `@voice-auto` 行からの参照として記録する。
 */
export function autoVoiceUses(ws: StudioWorkspace, parsed?: ParsedScriptsInput): { folder: string; path: string; use: AssetUse }[] {
  const out: { folder: string; path: string; use: AssetUse }[] = [];
  const lock = lockOf(ws);
  const computed = rows(ws, parsed, lock);
  for (const r of computed.rows) if (r.how === "auto") out.push({ folder: r.folder, path: r.voice, use: { in: "script", file: r.file, line: r.line } });
  if (lock) return out;
  const assets = ws.assets();
  for (const list of voiceAutoSettings(computed.scripts).values()) {
    for (const s of list) {
      const re = patternRegex(s.pattern);
      for (const path of assets[s.folder] ?? []) if (re.test(path)) out.push({ folder: s.folder, path, use: { in: "script", file: s.file, line: s.line } });
    }
  }
  return out;
}
