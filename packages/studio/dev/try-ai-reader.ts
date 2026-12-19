/**
 * 「AI でテストプレイ」機能のヘッドレス検証スクリプト。実エージェントにプロジェクトをプレイさせ、本文への反応・選択した分岐・読後感想を出力する。
 * 開発時の動作確認用であり Studio UI からは呼び出されない（エージェントは実行ユーザーの認証セッション・利用枠で動作する）。
 *
 *   npx tsx packages/studio/dev/try-ai-reader.ts <プロジェクトディレクトリ> [--agent claude] [--persona 読者像] [--start start] [--chunk 3000] [--talk 60000] [--out 結果.json]
 *
 * --talk は1セッションあたりに渡す文字数の目安（超過時はあらすじと予想を要約させて新規セッションへ引き継ぐ。小さい値にすると短編でも引き継ぎ動作を検証可能）。
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { BUILT_IN_AGENTS, startConsult } from "@liminalia/agents";
import { loadProject, loadScenarioSource } from "@liminalia/project";
import { readerInstructions } from "../src/server/reader/prompt.ts";
import { readThrough } from "../src/server/reader/run.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: "string", default: "claude" },
    persona: { type: "string", default: "" },
    start: { type: "string" },
    chunk: { type: "string" },
    talk: { type: "string" },
    out: { type: "string" },
  },
});
const dir = positionals[0];
if (!dir) throw new Error("作品のフォルダを渡します");
const def = BUILT_IN_AGENTS.find((a) => a.id === values.agent);
if (!def) throw new Error(`エージェント ${values.agent} がありません`);

const project = loadProject(dir);
const ws = await StudioWorkspace.open(project);
const start = values.start ?? (ws.readConfig().entry || project.config.entry);
const instructions = readerInstructions(values.persona ?? "");
const began = Date.now();
const result = await readThrough({
  open: () => startConsult(def, { instructions, env: { ...process.env } }),
  loadSource: async (file) => loadScenarioSource(project.paths.scenario, file),
  runtime: ws.runtimeOptions(),
  start,
  limits: { ...(values.chunk ? { chunk: Number(values.chunk) } : {}), ...(values.talk ? { talk: Number(values.talk) } : {}) },
  onLive: (p) => {
    if (p.pending) console.error(`… ${Math.round((Date.now() - began) / 1000)}s ページ ${p.pages.length}、区切り ${p.turns.length}、選択肢 ${p.choices.length}、引き継ぎ ${p.handoffs.length}${p.pending.handoff ? "（引き継ぎ中）" : ""}`);
  },
});

const LABEL: Record<string, string> = { moved: "心が動いた", funny: "笑った", surprised: "驚いた", bored: "退屈", confused: "分からない", odd: "引っかかる", guess: "予想", guessed: "答え合わせ" };
const lines: string[] = [];
lines.push(`# AI でテストプレイ（${def.name}）`, `読者像: ${values.persona || "（既定）"}`, `結果: ${result.status}${result.error ? `（${result.error}）` : ""}、${result.pages.length} ページ、${Math.round(result.ms / 1000)} 秒`, "");
const byPage = new Map<number, typeof result.reactions>();
for (const r of result.reactions) byPage.set(r.page, [...(byPage.get(r.page) ?? []), r]);
const choiceAfter = new Map(result.choices.map((c) => [c.after, c] as const));
const turnAt = new Map(result.turns.map((t) => [t.to, t] as const));
const handoffAfter = new Map(result.handoffs.map((h) => [h.after, h] as const));
for (const p of result.pages) {
  const who = p.name ?? p.speaker;
  lines.push(`[${p.n}] ${p.file}:${p.line}${p.stage ? ` 〔${p.stage.join("、")}〕` : ""} ${who ? `${who}：` : ""}${p.text.replace(/\n/g, "⏎")}`);
  for (const r of byPage.get(p.n) ?? []) lines.push(`      → ${LABEL[r.kind]}${r.hit === undefined ? "" : r.hit ? "（当たり）" : "（外れ）"}: ${r.text}`);
  const t = turnAt.get(p.n);
  if (t) lines.push(`   ---- 区切り: 続きを読みたい ${t.interest ?? "?"}${t.unread ? "（答えが読めなかった）" : ""}`);
  const c = choiceAfter.get(p.n);
  if (c) lines.push(`   ==== 選択肢 ${c.file}:${c.line}: ${c.options.map((o, i) => (i === c.picked ? `［${o}］` : o)).join(" / ")}${c.fallback ? "（読めず最初を選んだ）" : ""}${c.same ? `（どれを選んでも同じ所へ進む: ${c.same}）` : ""}`, `        理由: ${c.reason}`);
  const h = handoffAfter.get(p.n);
  if (h) lines.push(`   #### 会話の引き継ぎ: ${h.summary}`, ...(h.feeling ? [`        気持ち: ${h.feeling}`] : []), ...h.guesses.map((g) => `        予想: ${g}`));
}
if (result.final) {
  lines.push("", `感想: ${result.final.overall}`, `勧めたい: ${result.final.recommend ?? "?"}`);
  if (result.final.best) lines.push(`良かった [${result.final.best.page}]: ${result.final.best.why}`);
  if (result.final.worst) lines.push(`良くなかった [${result.final.worst.page}]: ${result.final.worst.why}`);
}
console.log(lines.join("\n"));
if (values.out) writeFileSync(values.out, `${JSON.stringify({ agent: def.id, persona: values.persona, start, result }, null, 2)}\n`);
process.exit(0);
