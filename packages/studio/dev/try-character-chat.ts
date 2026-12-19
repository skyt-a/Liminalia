/**
 * 「キャラクターに聞く」機能のヘッドレス検証スクリプト。実エージェントに指定キャラクターとして応答させ、質問と回答を並べて出力する。
 * 開発時の動作確認用であり Studio UI からは呼び出されない（エージェントは実行ユーザーの認証セッション・利用枠で動作する）。
 *
 *   npx tsx packages/studio/dev/try-character-chat.ts <プロジェクトディレクトリ> --who ハル [--at start:58] [--memo メモ] --ask 質問 [--ask 質問 …] [--agent claude] [--show-prompt]
 */
import { parseArgs } from "node:util";
import { BUILT_IN_AGENTS, startConsult } from "@liminalia/agents";
import { loadProject } from "@liminalia/project";
import { characterBrief, characterInstructions, workspaceCharacterSource } from "../src/server/character/ask.ts";
import { answerLines } from "../src/server/character/prompt.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: "string", default: "claude" },
    who: { type: "string" },
    at: { type: "string" },
    memo: { type: "string", default: "" },
    ask: { type: "string", multiple: true, default: [] },
    "show-prompt": { type: "boolean", default: false },
  },
});
const dir = positionals[0];
const who = values.who;
if (!dir || !who) throw new Error("作品のフォルダと --who を渡します");
const def = BUILT_IN_AGENTS.find((a) => a.id === values.agent);
if (!def) throw new Error(`エージェント ${values.agent} がありません`);

const project = loadProject(dir);
const ws = await StudioWorkspace.open(project);
const src = workspaceCharacterSource(ws, () => ({ [who]: values.memo ?? "" }));
const [file, line] = values.at ? values.at.split(":") : [];
const brief = await characterBrief(src, { id: who, speakers: [who], ...(file ? { until: { file, line: Number(line) } } : {}) }, undefined);
if (!brief) throw new Error(`${values.at} に届く道筋が見つかりません`);
const instructions = characterInstructions(brief);
if (values["show-prompt"]) console.log(`${instructions}\n\n======`);
const session = await startConsult(def, { instructions, env: { ...process.env } });
for (const q of values.ask ?? []) {
  const began = Date.now();
  const r = await session.ask(q);
  console.log(`\n作者: ${q}\n（${Math.round((Date.now() - began) / 1000)} 秒、${r.reason}）`);
  for (const l of answerLines(r.text, [who])) console.log(`${who}「${l}」`);
}
await session.close();
process.exit(0);
