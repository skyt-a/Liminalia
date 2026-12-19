import { createHash } from "node:crypto";
import nodePath from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createHash as miniHash } from "../src/shims/node-crypto.ts";
import * as path from "../src/shims/node-path.ts";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, vfsGet, vfsOnWrite, vfsPut, vfsReset, writeFileSync } from "../src/shims/vfs.ts";

describe("node:crypto の代わり", () => {
  it.each(["", "abc", "あいうえお", "x".repeat(55), "x".repeat(56), "x".repeat(64), "y".repeat(1000)])("sha256 が同じ結果になる: %s", (text) => {
    expect(miniHash("sha256").update(text).digest("hex")).toBe(createHash("sha256").update(text).digest("hex"));
  });
});

describe("node:path の代わり", () => {
  it("POSIX の node:path と同じ結果になる", () => {
    for (const p of ["/a/b/../c", "a/./b", "/", "../x", "a//b/", "/repo/scenario/start.lim"]) {
      expect(path.normalize(p).replace(/\/$/, "") || "/").toBe(nodePath.posix.normalize(p).replace(/\/$/, "") || "/");
      expect(path.dirname(p)).toBe(nodePath.posix.dirname(nodePath.posix.normalize(p).replace(/(.)\/$/, "$1")));
      expect(path.extname(p)).toBe(nodePath.posix.extname(p));
    }
    expect(path.relative("/repo/a", "/repo/b/c")).toBe(nodePath.posix.relative("/repo/a", "/repo/b/c"));
    expect(path.resolve("/repo", "./plugins/x")).toBe("/repo/plugins/x");
    expect(path.resolve("/repo", "/abs")).toBe("/abs");
    expect(path.join("/repo", "", "a")).toBe("/repo/a");
  });
});

describe("ブラウザの中のファイル", () => {
  beforeEach(() => vfsReset());

  it("書いて読み、フォルダの中を列挙する", () => {
    writeFileSync("/repo/scenario/a.lim", "本文");
    writeFileSync("/repo/scenario/sub/b.lim", "二");
    expect(readFileSync("/repo/scenario/a.lim", "utf8")).toBe("本文");
    expect(readdirSync("/repo/scenario")).toEqual(["a.lim", "sub"]);
    const entries = readdirSync("/repo/scenario", { withFileTypes: true }) as unknown as { name: string; isDirectory(): boolean }[];
    expect(entries.map((e) => [e.name, e.isDirectory()])).toEqual([
      ["a.lim", false],
      ["sub", true],
    ]);
    expect((statSync("/repo/scenario/a.lim") as unknown as { size: number }).size).toBe(6);
  });

  it("recursive で下の階まで列挙する（立ち絵の位置調整の背景の一覧）", () => {
    writeFileSync("/repo/assets/backgrounds/a.webp", "1");
    writeFileSync("/repo/assets/backgrounds/room/b.webp", "2");
    expect(readdirSync("/repo/assets/backgrounds")).toEqual(["a.webp", "room"]);
    expect(readdirSync("/repo/assets/backgrounds", { recursive: true })).toEqual(["a.webp", "room", "room/b.webp"]);
  });

  it("無いファイルは ENOENT、まだ読んでいない素材は ENOTLOADED", () => {
    expect(() => readFileSync("/none")).toThrow(/ENOENT/);
    vfsPut("/repo/assets/a.png", { data: null, sha: "abc", size: 10, mtimeMs: 0 });
    expect(() => readFileSync("/repo/assets/a.png")).toThrow(/ENOTLOADED: \/repo\/assets\/a\.png/);
    expect(existsSync("/repo/assets/a.png")).toBe(true);
  });

  it("動かしても blob の sha を保つ（素材を読み直さない）", () => {
    vfsPut("/repo/assets/a.png", { data: null, sha: "abc", size: 10, mtimeMs: 0 });
    renameSync("/repo/assets/a.png", "/repo/assets/b/c.png");
    expect(vfsGet("/repo/assets/b/c.png")?.sha).toBe("abc");
    expect(existsSync("/repo/assets/a.png")).toBe(false);
    copyFileSync("/repo/assets/b/c.png", "/repo/assets/d.png");
    expect(vfsGet("/repo/assets/d.png")?.sha).toBe("abc");
  });

  it("フォルダごと動かす・消す", () => {
    writeFileSync("/a/x/1.txt", "1");
    writeFileSync("/a/x/y/2.txt", "2");
    renameSync("/a/x", "/a/z");
    expect(readFileSync("/a/z/y/2.txt", "utf8")).toBe("2");
    expect(existsSync("/a/x")).toBe(false);
    rmSync("/a/z", { recursive: true });
    expect(existsSync("/a/z/1.txt")).toBe(false);
    expect(() => rmSync("/none")).toThrow(/ENOENT/);
    rmSync("/none", { force: true });
    mkdirSync("/empty/in", { recursive: true });
    expect(() => rmdirSync("/empty")).toThrow(/ENOTEMPTY/);
    rmdirSync("/empty/in");
    rmdirSync("/empty");
    expect(existsSync("/empty")).toBe(false);
    expect(() => rmdirSync("/empty")).toThrow(/ENOENT/);
  });

  it("recursive の mkdirSync は、Node と同じく最初に作ったフォルダを返す（作らなければ undefined。⌘Z で作ったフォルダを片付けるのに使う）", () => {
    writeFileSync("/repo/assets/a.png", "1");
    expect(mkdirSync("/repo/assets/bg/room", { recursive: true })).toBe("/repo/assets/bg");
    expect(mkdirSync("/repo/assets/bg/room", { recursive: true })).toBeUndefined();
    expect(mkdirSync("/repo/assets/bg/hall")).toBeUndefined();
  });

  it("空のフォルダを作れて、書き込みを知らせる", () => {
    mkdirSync("/a/b/c", { recursive: true });
    expect(readdirSync("/a/b")).toEqual(["c"]);
    const seen: (string | null)[] = [];
    const stop = vfsOnWrite((p, f) => seen.push(f ? p : null));
    writeFileSync("/a/f", "1");
    rmSync("/a/f");
    stop();
    writeFileSync("/a/g", "1");
    expect(seen).toEqual(["/a/f", null]);
  });
});
