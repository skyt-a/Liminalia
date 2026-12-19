import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { USAGE, usageCommands } from "../src/usage.ts";

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
const readmeEn = readFileSync(new URL("../../../README.en.md", import.meta.url), "utf8");

/** main.ts が受け付ける CLI サブコマンド名を抽出する（switch の case と、プロジェクト読み込み前に分岐する command === "…"）。 */
function handledCommands(): string[] {
  const names = new Set<string>();
  for (const m of main.matchAll(/case "([a-z][a-z0-9-]*)":/g)) names.add(m[1]!);
  for (const m of main.matchAll(/command === "([a-z][a-z0-9-]*)"/g)) names.add(m[1]!);
  for (const x of ["help"]) names.delete(x);
  return [...names].sort();
}

describe("lim の使い方", () => {
  it("main.ts が受ける命令が、すべて使い方に出る（命令を足したら src/usage.ts にも書く）", () => {
    expect(usageCommands().sort()).toEqual(handledCommands());
  });

  it("README と README.en のコマンド一覧に、すべての命令が載っている", () => {
    for (const [name, doc] of [["README.md", readme], ["README.en.md", readmeEn]] as const) {
      const block = /<!-- lim-commands -->\n```bash\n([\s\S]*?)```/.exec(doc)?.[1] ?? "";
      const listed = new Set([...block.matchAll(/^lim ([a-z][a-z0-9-]*)/gm)].map((m) => m[1]!));
      expect(handledCommands().filter((c) => !listed.has(c)), name).toEqual([]);
    }
  });

  it("lim help が使い方を出して 0 で終わり、知らない命令は 2 で終わる", () => {
    const bin = new URL("../bin/lim.mjs", import.meta.url).pathname;
    const help = spawnSync(process.execPath, [bin, "help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    expect(help.stdout.trim()).toBe(USAGE);
    const unknown = spawnSync(process.execPath, [bin, "no-such-command"], { encoding: "utf8", cwd: new URL("../../../templates/default", import.meta.url).pathname });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("no-such-command");
    // TypeScript を直接ロードして lim プロセスを 2 回起動するため、CI 環境では 5 秒を超えることがある
  }, 30_000);
});
