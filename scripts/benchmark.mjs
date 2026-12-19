/** 実行: node --import tsx scripts/benchmark.mjs。各ベンチマークを 1 回ウォームアップしたあと 5 回計測し、実行時間の中央値と出力の SHA-256 ダイジェストを表示する。 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assetRenameLeft } from "../packages/editor/src/asset-rename.ts";
import { checkFlow } from "../packages/lang/src/flow-check.ts";
import { checkProject, CORE_COMMANDS, createRegistry, parse } from "../packages/lang/src/index.ts";
import { walk } from "../packages/runtime/src/route.ts";
import { evaluate } from "../packages/runtime/src/value.ts";

const registry = createRegistry(CORE_COMMANDS);
const calls = Array(10000).fill("@call #scene").concat("# scene", "本文", "@return").join("\n");
const scripts = new Map([["start", parse(calls, "start")]]);
const text = Array(2200).fill("bg/room.png").join("\n");
const project = { scenarios: [], scriptLeft: [], config: {}, texts: [{ where: "data/events.txt", text, source: "data" }] };
const moves = new Map([["bg/room.png", "new/room.png"]]);
const values = Array.from({ length: 12000 }, (_, i) => i);
const unique = { kind: "call", callee: "unique", args: [{ kind: "name", name: "values" }] };
const book = Array.from({ length: 1000 }, (_, i) => [`# chapter_${i}`, ...Array(12).fill("台詞の本文。")].join("\n")).join("\n");
const exampleDir = join(import.meta.dirname, "../examples/lighthouse/scenario");
const example = new Map(readdirSync(exampleDir).filter((file) => file.endsWith(".lim")).map((file) => {
  const name = file.slice(0, -4);
  return [name, parse(readFileSync(join(exampleDir, file), "utf8"), name)];
}));

async function measure(label, run) {
  const samples = [];
  let digest;
  for (let i = 0; i <= 5; i++) {
    const start = performance.now();
    const result = await run();
    const elapsed = performance.now() - start;
    const hash = createHash("sha256").update(JSON.stringify(result)).digest("hex").slice(0, 16);
    if (i > 0) {
      if (digest !== hash) throw new Error(`${label} の出力が一致しません`);
      samples.push(elapsed);
    }
    digest = hash;
  }
  samples.sort((a, b) => a - b);
  console.log(`${label}\t${samples[2].toFixed(3)} ms\t${digest}`);
}

await measure("素材移動後の参照候補 2,200 行", () => assetRenameLeft(project, registry, "backgrounds", moves));
await measure("フロー検査 10,000 call", () => checkFlow({ scripts, registry }));
await measure("プロジェクト検査 10,000 call", () => checkProject(scripts, { registry }));
await measure("unique() 12,000 件", () => evaluate(unique, { lookup: () => values }));
await measure("同梱サンプルの台本検査", () => checkProject(example, { registry }));
await measure("画面なしの再生 1,000 シーン 12,000 ページ", async () => {
  let pages = 0;
  const run = await walk({ start: "a", loadSource: async () => book, runtime: { maxSteps: 100000 }, page: () => { pages++; } });
  return { pages, visits: run.walk.runtime.state.visits, reason: run.result.reason };
});
