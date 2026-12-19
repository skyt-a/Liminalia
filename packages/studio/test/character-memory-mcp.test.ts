import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { createMemoryTool, MEMORY_MCP, MEMORY_TOOLS, storyOverflowsBudget } from "../src/server/character/memory.ts";
import { characterInstructions } from "../src/server/character/prompt.ts";
import type { ReadPage } from "../src/server/reader/reader-host.ts";

/** memory-mcp.mjs を子プロセスで起動し、JSON-RPC で対話するヘルパー。 */
function startMcp(script: string, file: string) {
  const proc = spawn(process.execPath, [script, file], { stdio: ["pipe", "pipe", "pipe"] });
  const rl = createInterface({ input: proc.stdout });
  const pending = new Map<number, (v: unknown) => void>();
  let nextId = 1;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line) as { id?: number };
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)!(msg);
      pending.delete(msg.id);
    }
  });
  const call = (method: string, params?: unknown) =>
    new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve as (v: unknown) => void);
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) })}\n`);
    });
  const close = () =>
    new Promise<void>((resolve) => {
      proc.once("close", () => resolve());
      proc.stdin.end();
    });
  return { call, close };
}

const SAMPLE_PAGES: ReadPage[] = [
  { n: 1, file: "ch1", line: 10, speaker: "ソウ", text: "天文台の鍵は僕が預かっているんだ。", stage: ["背景 observatory"] },
  { n: 2, file: "ch1", line: 12, speaker: "アカリ", text: "すごい、本当に星がよく見える！" },
  { n: 3, file: "ch1", line: 15, speaker: null, text: "夜の風が丘を吹き抜けた。" },
  { n: 4, file: "ch2", line: 20, speaker: "ソウ", text: "流星群は午前零時ごろが本番だよ。" },
];

describe("過去記憶 MCP（memory-mcp.mjs）", () => {
  it("search_memory と read_memory で過去の履歴を検索・閲覧でき、cleanup で一時ファイルを消す", async () => {
    const handle = createMemoryTool(SAMPLE_PAGES, "test");
    expect(handle).not.toBeNull();
    expect(handle!.mcp.name).toBe(MEMORY_MCP);
    expect(handle!.mcp.tools).toEqual(MEMORY_TOOLS);
    const dataFile = handle!.mcp.args[0]!;
    expect(existsSync(dataFile)).toBe(true);

    const mcp = startMcp(handle!.mcp.script, dataFile);
    try {
      const init = await mcp.call("initialize", { protocolVersion: "2025-06-18" });
      expect(init.result).toMatchObject({ serverInfo: { name: "character-memory" } });

      const listed = (await mcp.call("tools/list")).result as { tools: { name: string }[] };
      expect(listed.tools.map((t) => t.name)).toEqual(["search_memory", "read_memory"]);

      // キーワード検索（ファイル名・行番号を露出しない）
      const searched = (await mcp.call("tools/call", { name: "search_memory", arguments: { query: "鍵" } })).result as { content: { text: string }[] };
      const searchText = searched.content[0]!.text;
      expect(searchText).toContain("［1］ ソウ「天文台の鍵は僕が預かっているんだ。」");
      expect(searchText).not.toContain("ch1");

      // 話者名で絞り込み
      const bySpeaker = (await mcp.call("tools/call", { name: "search_memory", arguments: { speaker: "アカリ" } })).result as { content: { text: string }[] };
      expect(bySpeaker.content[0]!.text).toContain("［2］ アカリ「すごい、本当に星がよく見える！」");
      expect(bySpeaker.content[0]!.text).not.toContain("ソウ");

      // 範囲読み出し
      const read = (await mcp.call("tools/call", { name: "read_memory", arguments: { from_page: 1, to_page: 2 } })).result as { content: { text: string }[] };
      expect(read.content[0]!.text).toContain("［1］ 〔背景 observatory〕");
      expect(read.content[0]!.text).toContain("［2］\nアカリ「すごい、本当に星がよく見える！」");
      expect(read.content[0]!.text).not.toContain("［3］");
    } finally {
      await mcp.close();
      handle!.cleanup();
    }
    expect(existsSync(dataFile)).toBe(false);
  });

  it("予算超過判定とプロンプトの記憶ツール案内が連動する", () => {
    expect(storyOverflowsBudget(SAMPLE_PAGES, 1000)).toBe(false);
    expect(storyOverflowsBudget(SAMPLE_PAGES, 50)).toBe(true);
    const withTool = characterInstructions({ id: "ソウ", memo: "", says: [], story: SAMPLE_PAGES }, undefined, { hasMemoryTool: true });
    const withoutTool = characterInstructions({ id: "ソウ", memo: "", says: [], story: SAMPLE_PAGES });
    expect(withTool).toContain("search_memory");
    expect(withTool).toContain("read_memory");
    expect(withoutTool).not.toContain("search_memory");
  });
});
