import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import { lockVoices } from "../src/server/voice-lock.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

// 旧版の作成は許可し、間引きのための一覧取得だけを失敗させる。
const failure = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readdirSync(...args: Parameters<typeof fs.readdirSync>) {
      if (args[0] === failure.dir) throw Object.assign(new Error("history unavailable"), { code: "EACCES" });
      return fs.readdirSync(...args);
    },
  };
});

let dir: string;
let ws: StudioWorkspace;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-prune-"));
  cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
});

afterEach(() => {
  failure.dir = "";
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("保存後の履歴整理が失敗しても、本文と旧版を残し、返したハッシュで続けて保存できる", () => {
  const before = ws.fileText("start");
  const text = before.text + "追記。\n";
  const history = join(dir, ".liminalia", "history", "start");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  failure.dir = history;
  const result = ws.write("start", text, before.hash);
  failure.dir = "";
  expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: "EACCES" }));
  if (!result.ok) throw new Error("保存が競合しました");
  expect(ws.fileText("start")).toMatchObject({ text, hash: result.result.hash });
  expect(ws.historyItem("start", result.result.history!).text).toBe(before.text);
  expect(ws.write("start", text + "次の行。\n", result.result.hash).ok).toBe(true);
});

it("ボイス番号の保存後の履歴整理だけが失敗しても、固定結果と旧版が一致する", async () => {
  const start = ws.fileText("start");
  ws.write("start", '@voice-auto アカリ pattern="akari/{n:3}.ogg"\n' + start.text, start.hash);
  await lockVoices(ws, 2);
  const path = join(dir, "voice-lock.json");
  const old = readFileSync(path, "utf8");
  const next = ws.fileText("start");
  ws.write("start", next.text + "アカリ「もう一行」\n", next.hash);
  const history = join(dir, ".liminalia", "history", "@voice-lock");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  failure.dir = history;
  const saved = await lockVoices(ws, 2);
  failure.dir = "";
  expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: "EACCES" }));
  expect(saved.added).toBeGreaterThan(0);
  expect(readFileSync(path, "utf8")).not.toBe(old);
  expect(readFileSync(join(history, readdirSync(history)[0]!), "utf8")).toBe(old);
  expect((await lockVoices(ws, 2)).kept).toBe(saved.total);
});
