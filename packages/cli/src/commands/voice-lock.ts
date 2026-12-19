import { renameSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { PACK_COMBINATION_LIMIT, parse, updateVoiceLock, voiceAutoSettings, type Script, type VoiceLine } from "@liminalia/lang";
import { assertScenariosUtf8, listPackSources, listScenarioFiles, loadScenarioSource, readScenarioFile, readVoiceLock } from "@liminalia/project";
import { parsePacks } from "@liminalia/plugin-host";
import { observeVoiceNumbers } from "@liminalia/runtime";
import { loadContext, runtimeOptionsOf, type Context } from "../context.ts";

/**
 * lim voice-lock [プロジェクト] [--runs 8] — 自動連番ボイス（@voice-auto）の番号を台詞ごとに固定し、paths.voiceLock に書き出す。
 * - パック内シナリオ（packs/<id>/scenario）の台詞も、パックの任意の適用組み合わせを考慮して集計する（ランタイムはパック内台詞にも本体のロックファイルを参照する）。パック内台詞の位置は packs/<id>/scenario/<ファイル名>:<行> 形式で出力する。
 * - 既存の番号割り当ては維持したまま新規台詞に連番を追加する（@liminalia/lang の updateVoiceLock）。
 * - ロックファイルが未作成の初回実行時は、「はじめから」複数の選択肢ルートで試行実行して現在の連番ルールで再生される番号を記録し、収録済みボイス番号がそのまま固定されるようにする（未到達の台詞には新規番号を採番する）。
 */
export async function runVoiceLock(dir: string, runs: number, o: { clearRerecord?: boolean } = {}): Promise<boolean> {
  const ctx = await loadContext(dir);
  const { project } = ctx;
  // 文字化けした台詞キーでボイス番号が記録されないよう、事前にシナリオの UTF-8 妥当性を検証する
  assertScenariosUtf8(project.paths.scenario);
  const scripts = new Map<string, Script>();
  for (const { name, path: file } of listScenarioFiles(project.paths.scenario)) scripts.set(name, parse(readScenarioFile(file).text, name, { speakers: ctx.cast.speakers }));
  // パック内シナリオの読み込み（ランタイムはパック内台詞にも本体のロックファイルを使用するため、パック側の台詞にも採番し、使用中の番号が retired へ移らないようにする）
  const sources = listPackSources(project.root);
  const parsed = parsePacks(sources, ctx.cast.speakers);
  const packs = parsed.map((p) => p.scripts);
  const speakers = new Set([scripts, ...packs].flatMap((s) => [...voiceAutoSettings(s).keys()]));
  if (speakers.size === 0) {
    console.log("@voice-auto で pattern を指定した話者がいないため、固定するボイスがありません");
    return true;
  }
  const existing = readVoiceLock(project);
  // 再収録完了フラグ指定時（--clear-rerecord）は既存の要再収録マーカー（rerecord）をクリアする
  if (existing && o.clearRerecord) for (const e of Object.values(existing.lines)) delete e.rerecord;
  // 初回作成時は本体のみおよび各パック組み合わせでシナリオを試行実行し、実際に再生されるボイス番号を収集する
  const observed = existing ? undefined : await observe(ctx, scripts, runs, parsed.map((p, i) => ({ scripts: p.scripts, source: (file: string) => sources[i]!.scripts.get(file) })));
  const r = updateVoiceLock(existing, scripts, speakers, observed, { entry: project.config.entry, packs, packDirs: parsed.map((p) => p.dir) });
  const path = project.paths.voiceLock;
  writeFileSync(`${path}.tmp`, `${JSON.stringify(r.lock, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
  const total = Object.keys(r.lock.lines).length;
  console.log(`${relative(project.root, path)}: ${total} 行（${[...speakers].join("、")}）`);
  console.log(`  変更なし ${r.kept}、実行して取得 ${r.captured}、編集前の台詞から引き継ぎ ${r.carried}、新しく割り当て ${r.added}`);
  if (r.skippedSets > 0) console.log(skippedSetsMessage(packs.filter((p) => p.size > 0).length, r.skippedSets));
  if (r.rerecord.length > 0) {
    console.log(`要再収録（書き換える前の台詞から番号を引き継いだため、収録したボイスと原文が違います。録り直したら --clear-rerecord で印を消します）: ${r.rerecord.length} 行`);
    for (const l of r.rerecord.slice(0, 40)) console.log(`  ${voiceLinePlace(l)} ${l.speaker} → ${r.lock.lines[l.key]!.n} ${l.source}`);
  }
  if (r.varied.length > 0) {
    console.log(`ルートによって番号が変わった台詞と、ほかの台詞と同じ番号が再生された台詞（収録したファイルと合っているか確認してください）:`);
    for (const l of r.varied.slice(0, 40)) console.log(`  ${voiceLinePlace(l)} ${l.speaker} → ${r.lock.lines[l.key]!.n}`);
  }
  return true;
}

/** 台詞の位置文字列を返す（本体は ファイル名:行、パック内は packs/<id>/scenario/ファイル名:行。収録用の台本出力と同じ形式）。 */
export function voiceLinePlace(l: Pick<VoiceLine, "file" | "line" | "pack">): string {
  return `${l.pack ? `${l.pack}/scenario/` : ""}${l.file}:${l.line}`;
}

/** シナリオを含むパック数が多く全組み合わせの走査を省略した際の警告メッセージを生成する。 */
export function skippedSetsMessage(packs: number, skipped: number): string {
  return `台本のあるパックが ${packs} 個あり、組み合わせが多いため（上限 ${PACK_COMBINATION_LIMIT} 個）、本体だけ、本体にパックを一つずつ、本体にすべてのパックを重ねた組だけを読みました（読まなかった組み合わせ ${skipped} 通り）。その組み合わせでだけ連番が鳴る台詞には番号を振っていません`;
}

/** 「はじめから」複数ルートで試行実行し、台詞キーごとに再生された連番集合を収集する（packs がある場合はパックの各適用組み合わせでも実行する）。 */
function observe(ctx: Context, scripts: ReadonlyMap<string, Script>, runs: number, packs: { scripts: ReadonlyMap<string, Script>; source(file: string): string | undefined }[] = []): Promise<Map<string, Set<number>>> {
  return observeVoiceNumbers({
    scripts,
    entry: ctx.project.config.entry,
    loadSource: async (file) => loadScenarioSource(ctx.project.paths.scenario, file),
    runtime: runtimeOptionsOf(ctx),
    runs,
    packs,
  });
}
