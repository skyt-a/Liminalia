import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoBook, memoUpto } from "../src/server/reader/memo.ts";

/** AI テストプレイ時の読書メモ管理（MemoBook と読者エージェント向け MCP サーバー memo-mcp.mjs）のテスト。 */

const SCRIPT = fileURLToPath(new URL("../src/server/reader/memo-mcp.mjs", import.meta.url));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-memo-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** memo-mcp.mjs を子プロセスで起動し、JSON-RPC リクエスト群を順次送信して応答一覧を返す（stdin クローズで終了）。 */
function call(file: string, requests: object[]): Record<string, unknown>[] {
  const input = requests.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const r = spawnSync(process.execPath, [SCRIPT, file], { input, encoding: "utf8" });
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}
const tool = (id: number, name: string, args: Record<string, unknown>) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const textOf = (r: Record<string, unknown>) => ((r.result as { content: { text: string }[] }).content[0]!.text);

describe("読書メモの道具（memo-mcp.mjs）", () => {
  it("名乗って道具を並べ、渡したファイルだけを読み書きして、書き足す、探す、書き直す、消すを出来事と一緒に残す", () => {
    const file = join(dir, "memo.json");
    new MemoBook().writeFile(file, 12);
    const [init, list] = call(file, [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }]);
    expect((init!.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
    expect((list!.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(["memo_list", "memo_add", "memo_edit", "memo_remove"]);

    const added = call(file, [tool(1, "memo_add", { text: "墓地の地面が浅く掘られていた" }), tool(2, "memo_add", { text: "犯人は非力かもしれない" }), tool(3, "memo_list", { query: "地面" })]);
    expect(textOf(added[0]!)).toContain("#1 ［12］墓地の地面が浅く掘られていた");
    expect(textOf(added[2]!)).toBe("#1 ［12］墓地の地面が浅く掘られていた");

    const changed = call(file, [tool(1, "memo_edit", { id: 2, text: "犯人は非力ではなかった" }), tool(2, "memo_remove", { id: 1 }), tool(3, "memo_remove", { id: 9 }), tool(4, "memo_list", {})]);
    expect(textOf(changed[2]!)).toContain("#9 の読書メモはありません");
    expect((changed[2]!.result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(changed[3]!)).toBe("#2 ［12］犯人は非力ではなかった");

    // ファイルから MemoBook に再読み込みすると、最新のメモ一覧と操作ログが両方復元される
    const book = new MemoBook();
    book.readBack(file);
    expect(book.items).toEqual([{ id: 2, page: 12, text: "犯人は非力ではなかった" }]);
    expect(book.log.map((e) => [e.op, e.id])).toEqual([["add", 1], ["add", 2], ["edit", 2], ["remove", 1]]);
    // 次に採番されるメモ ID は削除済みエントリの ID と重複しない
    book.add(13, "新しい手がかり");
    expect(book.items.at(-1)).toEqual({ id: 3, page: 13, text: "新しい手がかり" });
  });

  it("知らない道具と、読めない行には誤りを返し、通知には答えない", () => {
    const file = join(dir, "memo.json");
    writeFileSync(file, "{}");
    const out = call(file, [tool(1, "read_file", { path: "/etc/passwd" }), { jsonrpc: "2.0", method: "notifications/initialized" }]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 1, error: { code: -32602 } });
    const bad = spawnSync(process.execPath, [SCRIPT, file], { input: "not json\n", encoding: "utf8" });
    expect(JSON.parse(bad.stdout.trim())).toMatchObject({ error: { code: -32700 } });
  });
});

describe("読書メモの帳面", () => {
  it("答えの JSON で書き足し、書き直し、消し、渡す形には番号を付ける", () => {
    const book = new MemoBook();
    book.applyAnswer(3, { memo: ["鍵は棚にある", "ハルは嘘をついている"] });
    book.applyAnswer(8, { memo_edit: [{ id: 1, text: "鍵は棚にあった（解けた）" }], memo_drop: [2, 99] });
    expect(book.items).toEqual([{ id: 1, page: 3, text: "鍵は棚にあった（解けた）" }]);
    expect(book.log).toEqual([
      { op: "add", id: 1, page: 3, text: "鍵は棚にある" },
      { op: "add", id: 2, page: 3, text: "ハルは嘘をついている" },
      { op: "edit", id: 1, page: 8, text: "鍵は棚にあった（解けた）", before: "鍵は棚にある" },
      { op: "remove", id: 2, page: 8, before: "ハルは嘘をついている" },
    ]);
    expect(book.text(1000)).toBe("あなたの読書メモ:\n- #1 ［3］鍵は棚にあった（解けた）");
  });

  it("字数の上限を越えたら新しいものだけを渡し、道具で引ける会話ではそう案内する", () => {
    const book = new MemoBook();
    for (let i = 0; i < 20; i++) book.add(i, `手がかり${i}`.padEnd(40, "。"));
    expect(book.text(200)).toContain("（古いものは省きました）");
    expect(book.text(200, true)).toContain("memo_list で引けます");
    expect(book.text(200)).toContain("#20");
    expect(book.text(200)).not.toContain("#1 ");
  });

  it("再開するときは、答えの届いたページまでの書き換えをなぞって、そのときの中身に戻す", () => {
    const book = new MemoBook();
    book.add(3, "A");
    book.add(5, "B");
    book.edit(9, 1, "A を直した");
    book.remove(12, 2);
    expect(memoUpto(book.log, 10).memo).toEqual([{ id: 1, page: 3, text: "A を直した" }, { id: 2, page: 5, text: "B" }]);
    expect(memoUpto(book.log, 4).memo).toEqual([{ id: 1, page: 3, text: "A" }]);
    expect(memoUpto(book.log, 10).log).toHaveLength(3);
  });

  it("道具のファイルが読めなければ、その回の書き換えは無かったものとする", () => {
    const book = new MemoBook([{ id: 1, page: 1, text: "前から" }]);
    const file = join(dir, "memo.json");
    writeFileSync(file, "壊れた");
    book.readBack(file);
    expect(book.items).toEqual([{ id: 1, page: 1, text: "前から" }]);
    expect(JSON.parse(JSON.stringify(readFileSync(file, "utf8")))).toBe("壊れた");
  });
});
