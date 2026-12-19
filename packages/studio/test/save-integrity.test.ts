import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replaceFile, writeAtomic } from "../src/server/versions.ts";

describe("保存の準備中に起きた変更や書き込み失敗", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-save-"));
    file = join(dir, "cast.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("変更、作成、削除のいずれでも、外で入った変更を取り消さない", () => {
    writeFileSync(file, "external");
    expect(replaceFile(file, "draft", "original")).toBe("external");
    expect(replaceFile(file, "draft", null)).toBe("external");
    expect(readFileSync(file, "utf8")).toBe("external");
    expect(readdirSync(dir)).toEqual(["cast.json"]);
    rmSync(file);
    expect(replaceFile(file, "draft", "original")).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    expect(replaceFile(file, "created", null)).toBeUndefined();
    expect(replaceFile(file, "updated", "created")).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe("updated");
  });

  it("一時ファイルを置き換えられなければ元のフォルダと内容を保ち、仮ファイルは残さない", () => {
    mkdirSync(file);
    const marker = join(file, "marker");
    writeFileSync(marker, "original");
    expect(() => writeAtomic(file, "draft")).toThrow();
    expect(readdirSync(dir)).toEqual(["cast.json"]);
    expect(readFileSync(marker, "utf8")).toBe("original");
  });
});
