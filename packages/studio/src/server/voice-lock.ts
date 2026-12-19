import { readFileSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { updateVoiceLock, voiceAutoSettings, type Script } from "@liminalia/lang";
import { listPackSources, readVoiceLock } from "@liminalia/project";
import { parsePacks } from "@liminalia/plugin-host";
import { observeVoiceNumbers } from "@liminalia/runtime";
import type { VoiceLockResult } from "../protocol.ts";
import { pruneAfterSave, replaceFile, stageVersion } from "./versions.ts";
import { HISTORY_DIR, StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * ボイス画面の「番号を固定」（POST /voice-lock、`lim voice-lock` 相当）。連番ボイス（`@voice-auto`）の割り当て番号を台詞ごとに `voice-lock.json` へ固定する。
 * 既存の固定番号は維持したまま新規台詞に連番を採番し、`voice-lock.json` が未作成の場合はエントリからの複数ルート実行で現在の再生順番号をそのまま固定する。
 * 更新前の内容は変更履歴（`.liminalia/history/@voice-lock/`）に保存する。
 */
export async function lockVoices(ws: StudioWorkspace, runs = 8): Promise<VoiceLockResult> {
  const scripts = new Map<string, Script>(ws.files().map((f) => [f, ws.script(f).script] as const));
  // パック内のシナリオも集計対象に含める（`lim voice-lock` と同仕様、ランタイムはパック台詞にも本体側の固定テーブルを適用するため）
  const sources = listPackSources(ws.project.root);
  const parsed = parsePacks(sources, ws.castFile.speakers);
  const packs = parsed.map((p) => p.scripts);
  const speakers = new Set([scripts, ...packs].flatMap((s) => [...voiceAutoSettings(s).keys()]));
  const path = ws.project.paths.voiceLock;
  const rel = relative(ws.project.root, path).split(sep).join("/");
  if (speakers.size === 0) return { path: rel, speakers: [], total: 0, kept: 0, captured: 0, carried: 0, added: 0, varied: [], skippedSets: 0 };
  let existing;
  try {
    existing = readVoiceLock(ws.project);
  } catch (e) {
    throw new StudioError(400, `${rel} を JSON として読み込めません: ${e instanceof Error ? e.message : String(e)}`);
  }
  // 初回作成時は本体単体および各パック組み合わせでの再生順を観測して既存の鳴り順を引き継ぐ
  const observed = existing
    ? undefined
    : await observeVoiceNumbers({ scripts, entry: ws.project.config.entry, loadSource: async (file) => ws.script(file).text, runtime: ws.runtimeOptions(), runs, packs: parsed.map((p, i) => ({ scripts: p.scripts, source: (file: string) => sources[i]!.scripts.get(file) })) });
  // 観測の待機中に別リクエストや外部エディタが voice-lock.json を作成・更新している可能性があるため読み直して既存固定を引き継ぐ
  let before: string | null = null;
  try {
    before = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  let latest = existing;
  if (before !== null) {
    try {
      latest = readVoiceLock(ws.project);
    } catch (e) {
      throw new StudioError(400, `${rel} を JSON として読み込めません: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    latest = null;
  }
  const r = updateVoiceLock(latest, scripts, speakers, latest ? undefined : observed, { packs, packDirs: parsed.map((p) => p.dir) });
  const text = `${JSON.stringify(r.lock, null, 2)}\n`;
  if (text !== before) {
    const histDir = join(ws.project.root, HISTORY_DIR, "@voice-lock");
    const histId = before !== null ? stageVersion(histDir, ".json", before) : null;
    let changed: string | null | undefined;
    try {
      changed = replaceFile(path, text, before);
    } catch (e) {
      if (histId !== null) rmSync(join(histDir, `${histId}.json`), { force: true });
      throw e;
    }
    if (changed !== undefined) {
      if (histId !== null) rmSync(join(histDir, `${histId}.json`), { force: true });
      throw new StudioError(409, `${rel} がほかの操作で変更されたため、番号の固定を中止しました。もう一度実行してください`);
    }
    if (histId !== null) pruneAfterSave(histDir, ".json");
  }
  return {
    path: rel,
    speakers: [...speakers],
    total: Object.keys(r.lock.lines).length,
    kept: r.kept,
    captured: r.captured,
    carried: r.carried,
    added: r.added,
    // パック内の台詞には `pack` フォルダ名を付与する（Studio エディタではパック内ファイルを直接開かないため位置情報のみ表示）
    varied: r.varied.map((l) => ({ file: l.file, line: l.line, speaker: l.speaker, n: r.lock.lines[l.key]!.n, ...(l.pack ? { pack: l.pack } : {}) })),
    skippedSets: r.skippedSets,
  };
}
