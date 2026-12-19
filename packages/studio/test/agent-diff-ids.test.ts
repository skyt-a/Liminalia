import { describe, expect, it } from "vitest";
import { applyHunks } from "@liminalia/editor/merge3";
import { hunks } from "@liminalia/editor/line-diff";
import { diffHunks } from "../src/client/model/agent-diff.ts";

/** レビュー画面の差分グループが保持するハンク添字配列がサーバー側の `hunks(base, theirs)` と一致することを検証するテスト。 */

const lines = (n: number) => Array.from({ length: n }, (_, i) => `行 ${i + 1}`);

describe("まとまりの変更の添字", () => {
  it("離れた変更は別のまとまりで、近い変更は一つのまとまりにまとめて添字を並べる", () => {
    const before = lines(40);
    const after = [...before];
    after[2] = "行 3 改";
    after[4] = "行 5 改";
    after[30] = "行 31 改";
    const a = before.join("\n");
    const b = after.join("\n");
    const raw = hunks(before, after);
    expect(raw).toHaveLength(3);
    const groups = diffHunks(a, b);
    expect(groups.map((g) => g.ids)).toEqual([[0, 1], [2]]);
    // 全ハンク添字が欠落・重複なく昇順に並ぶことを確認
    expect(groups.flatMap((g) => g.ids)).toEqual(raw.map((_, i) => i));
  });

  it("まとまりの添字で、そのまとまりだけを当てられる", () => {
    const before = lines(30);
    const after = [...before];
    after[1] = "行 2 改";
    after.splice(20, 0, "足した行");
    const a = before.join("\n");
    const b = after.join("\n");
    const [first, second] = diffHunks(a, b);
    const onlySecond = applyHunks(a, b, second!.ids!);
    expect(onlySecond).toContain("足した行");
    expect(onlySecond).not.toContain("行 2 改");
    expect(applyHunks(a, b, first!.ids!)).toContain("行 2 改");
  });
});
