import { describe, expect, it } from "vitest";
import { CORE_COMMANDS } from "@liminalia/lang";
import { combinePlugins } from "@liminalia/plugin-host";
import std from "../src/commands/index.ts";

/**
 * 名前なしパラメータ（位置指定）の設計規約テスト: 誤った順序で記述しても型チェックで検出できなくなるのを防ぐため、
 * 同一型の名前なしパラメータを2つ以上並べない（2つ目以降は名前付き専用にする）ことを全組み込み・標準コマンドで検証する。
 */
describe("位置引数", () => {
  it("同じ型の位置引数を二つ持つ命令はない", () => {
    const bad = [...CORE_COMMANDS, ...combinePlugins([std]).specs].flatMap((c) => {
      const kinds = c.positional.map((p) => c.params[p]?.type.kind);
      return new Set(kinds).size === kinds.length ? [] : [`${c.name}(${c.positional.join(", ")})`];
    });
    expect(bad).toEqual([]);
  });
});
