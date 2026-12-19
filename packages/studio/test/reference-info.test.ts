import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { referenceInfo } from "../src/server/reference-info.ts";

/** 参照資料ファイルの種別判定とサイズ集計（設定画面「資料と指示」の一覧表示用）のテスト。 */
let dir: string;
let outside: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-refinfo-"));
  outside = mkdtempSync(join(tmpdir(), "liminalia-refinfo-out-"));
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "a.md"), "あ".repeat(10));
  writeFileSync(join(dir, "docs", "b.md"), "x".repeat(5));
  writeFileSync(join(dir, "docs", ".hidden"), "x".repeat(100));
  mkdirSync(join(dir, "docs", "node_modules"), { recursive: true });
  writeFileSync(join(dir, "docs", "node_modules", "z.js"), "x".repeat(100));
  writeFileSync(join(outside, "secret.md"), "secret");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("資料の種類と大きさ", () => {
  it("ファイルは大きさ、フォルダは中のファイルの数と合計（隠しファイルと node_modules は数えない）", () => {
    const [file, folder] = referenceInfo(dir, ["docs/a.md", "docs"]);
    expect(file).toEqual({ path: "docs/a.md", kind: "file", size: 30 });
    expect(folder).toEqual({ path: "docs", kind: "dir", size: 35, count: 2 });
  });

  it("無いものは missing、プロジェクトの外へ出る記号リンクも missing", () => {
    symlinkSync(join(outside, "secret.md"), join(dir, "docs", "link.md"));
    symlinkSync(outside, join(dir, "linked"));
    const info = referenceInfo(dir, ["nothing.md", "docs/link.md", "linked", "linked/secret.md"]);
    expect(info.map((i) => i.kind)).toEqual(["missing", "missing", "missing", "missing"]);
  });

  it("プロジェクトのフォルダが無ければ、どれも missing", () => {
    expect(referenceInfo(join(dir, "gone"), ["docs"])).toEqual([{ path: "docs", kind: "missing", size: 0 }]);
  });

  it("多すぎるフォルダは、数えるのを打ち切って more を付ける", () => {
    mkdirSync(join(dir, "many"), { recursive: true });
    for (let i = 0; i < 1005; i++) writeFileSync(join(dir, "many", `f${i}.txt`), "x");
    const [info] = referenceInfo(dir, ["many"]);
    expect(info).toMatchObject({ kind: "dir", count: 1000, more: true });
  });
});
