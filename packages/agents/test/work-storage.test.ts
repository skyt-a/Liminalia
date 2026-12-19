import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createWorkcopy, folderWriter, TaskManager, type TaskRecord } from "../src/index.ts";
import { WORK_BYTES, WORK_DAYS } from "../src/work-storage.ts";

let home: string;
let root: string;
let store: string;
const id = "sample";
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "lim-storage-")));
  root = join(home, "sample");
  store = join(home, "store");
  mkdirSync(join(root, "scenario"), { recursive: true });
  mkdirSync(join(root, "assets"), { recursive: true });
  mkdirSync(join(store, "tasks"), { recursive: true });
  writeFileSync(join(root, "scenario/start.lim"), "# start\n");
  writeFileSync(join(root, "assets/a.png"), "example");
});
afterEach(() => rmSync(home, { force: true, recursive: true }));

async function setup(status: TaskRecord["status"] = "ready", age = 0) {
  const dir = join(store, "work", id);
  const { kind } = await createWorkcopy(root, dir);
  const updated = new Date(Date.now() - age).toISOString();
  const task = { id, group: id, created: updated, updated, status, changes: [], events: [], workcopy: { path: dir, kind },
    agent: { name: "sample", id: "sample", protocol: "cli" }, prompt: "test", gate: null };
  const record = join(store, "tasks", id + ".json");
  writeFileSync(record, JSON.stringify(task));
  const m = new TaskManager({ root, store, title: "test", env: process.env, writer: folderWriter(root), changed: () => undefined,
    gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }) });
  return { m, dir, record, task };
}

it("git の作業コピーを整理し、追加依頼時に現在の保存内容から再作成する", async () => {
  git("init", "-q");
  git("add", ".");
  git("-c", "user.email=test@example.invalid", "-c", "user.name=test", "commit", "-qm", "sample");
  const { m, dir } = await setup();
  expect(existsSync(join(dir, ".git"))).toBe(true);
  expect(await m.storage()).toMatchObject({ eligible: 1, compact: 0 });
  expect((await m.storage("clean")).cleaned).toBe(1);
  expect(git("worktree", "list", "--porcelain")).not.toContain(dir);
  expect(existsSync(join(dir, "assets/a.png"))).toBe(false);
  expect((await m.storage("clean")).cleaned).toBe(0);
  writeFileSync(join(root, "scenario/start.lim"), "new\n");
  try {
    await m.followUp(id, "edit", { id: "sample", name: "sample", protocol: "cli", source: "local", command: process.execPath, args: [resolve(import.meta.dirname, "fixtures/fake-cli.mjs")] });
    expect(readFileSync(join(dir, "scenario/start.lim"), "utf8")).toContain("new\n");
    expect(readFileSync(join(dir, "assets/a.png"), "utf8")).toBe("example");
    expect(m.get(id)?.changes).toHaveLength(1);
  } finally {
    await m.closeAll();
  }
});

it("保存期間を過ぎた変更なしの失敗は整理する", async () => {
  const { m } = await setup("failed", (WORK_DAYS + 1) * 86400000);
  expect((await m.storage("auto")).cleaned).toBe(1);
  expect(m.get(id)?.status).toBe("failed");
});

it("上限を超えた変更なしのコピーは期限より前に整理する", async () => {
  const { m, dir } = await setup("cancelled");
  expect((await m.storage("auto")).cleaned).toBe(0);
  // 巨大ファイルを実際にコピーせず、保護中の別の依頼の容量を加算する。
  const other = join(store, "work", "other");
  mkdirSync(other);
  writeFileSync(join(other, "large"), "");
  truncateSync(join(other, "large"), WORK_BYTES + 1);
  const task = m.get(id)!;
  writeFileSync(join(store, "tasks", "other.json"), JSON.stringify({ ...task, id: "other", workcopy: { path: other, kind: "copy" }, status: "running" }));
  const next = new TaskManager({ root, store, title: "test", env: process.env, writer: folderWriter(root), changed: () => undefined, gate: async () => { throw new Error("unexpected"); } });
  expect((await next.storage("auto")).cleaned).toBe(1);
  expect(existsSync(join(other, "large"))).toBe(true);
  expect(existsSync(join(dir, "assets/a.png"))).toBe(false);
});

it.each(["scenario/start.lim", "assets/a.png", "assets/new.png", "extra.bin", ".liminalia-task/base-text.json"])("変更一覧にない %s の変更を保護する", async (file) => {
  const { m, dir } = await setup();
  writeFileSync(join(dir, file), "edited by another editor");
  expect((await m.storage("clean")).cleaned).toBe(0);
  expect(readFileSync(join(dir, file), "utf8")).toBe("edited by another editor");
});

it("他の Studio で開始された依頼を保護する", async () => {
  const { m, record, task } = await setup();
  writeFileSync(record, JSON.stringify({ ...task, status: "running" }));
  expect((await m.storage("clean")).cleaned).toBe(0);
});

it("テストプレイ開始直後の作業コピーを保護する", async () => {
  const { m } = await setup();
  await m.ensureFull(id, true);
  expect((await m.storage("clean")).cleaned).toBe(0);
});

it("ステージにだけ残っている変更を保護する", async () => {
  git("init", "-q");
  git("add", ".");
  git("-c", "user.email=test@example.invalid", "-c", "user.name=test", "commit", "-qm", "sample");
  const { m, dir } = await setup();
  const path = "scenario/start.lim";
  writeFileSync(join(dir, path), "staged");
  git("-C", dir, "add", path);
  writeFileSync(join(dir, path), "# start\n");
  expect((await m.storage()).eligible).toBe(0);
  expect(git("-C", dir, "show", ":" + path)).toBe("staged");
});

it("削除した素材を検出する", async () => {
  const { m, dir } = await setup();
  rmSync(join(dir, "assets/a.png"));
  expect((await m.storage("clean")).cleaned).toBe(0);
});

it("外部へのリンクをたどらない", async () => {
  const { m, dir } = await setup();
  symlinkSync(root, join(dir, "outside"), "junction");
  expect((await m.storage("clean")).cleaned).toBe(0);
  expect(readFileSync(join(root, "assets/a.png"), "utf8")).toBe("example");
});
