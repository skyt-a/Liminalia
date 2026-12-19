import { describe, expect, it } from "vitest";
import { applyHunks, merge3, mergedText } from "@liminalia/editor/merge3";
import { hunks } from "@liminalia/editor/line-diff";
import { applyInline, inlineDiff } from "../src/client/model/agent-inline.ts";

/**
 * エディタ内インライン差分表示・部分反映ロジックの単体テスト。
 * クライアント側で選択ハンクを適用した結果が、サーバー側の反映処理（3-way マージ＋`applyHunks`）と完全に一致することを検証する。
 */

const doc = (n: number) => Array.from({ length: n }, (_, i) => `行 ${i + 1}`);

/** サーバー側で指定ハンク ID 群のみを反映した場合の結果行配列をシミュレートする（競合時は null）。 */
function served(base: string[], current: string[], theirs: string[], ids: readonly number[]): string[] | null {
  const target = applyHunks(base.join("\n"), theirs.join("\n"), ids);
  const m = merge3(base.join("\n"), current.join("\n"), target);
  return m.clean ? mergedText(m).split("\n") : null;
}

describe("シナリオの中の差分", () => {
  it("作者が変えていなければ、案の変更がそのままの行に出る（置き換え、追加、削除）", () => {
    const base = doc(20);
    const theirs = [...base];
    theirs[2] = "行 3 改";
    theirs.splice(10, 0, "足した行 A", "足した行 B");
    theirs.splice(17, 1);
    const d = inlineDiff(base, theirs, base);
    expect(d.same).toBe(0);
    expect(d.hunks).toEqual([
      { ids: [0], del: { from: 3, to: 3 }, after: 3, add: ["行 3 改"], addFrom: 3, conflict: false },
      { ids: [1], del: null, after: 10, add: ["足した行 A", "足した行 B"], addFrom: 11, conflict: false },
      { ids: [2], del: { from: 16, to: 16 }, after: 16, add: [], addFrom: 18, conflict: false },
    ]);
    // インライン差分のハンク ID がサーバー側の `hunks(base, theirs)` の添字と一致することを確認
    expect(d.hunks.flatMap((h) => h.ids)).toEqual(hunks(base, theirs).map((_, i) => i));
    expect(applyInline(base, d.hunks)).toEqual(theirs);
  });

  it("上の行を編集してずれていても、いまの行に出て、選んだ変更だけを当てた結果が反映と同じ", () => {
    const base = doc(30);
    const theirs = [...base];
    theirs[9] = "行 10 改";
    theirs.splice(20, 0, "足した行");
    theirs[27] = "行 27 改";
    const current = [...base];
    current.splice(1, 0, "作者が足した行 1", "作者が足した行 2");
    current.splice(16, 1);
    const d = inlineDiff(base, theirs, current);
    expect(d.hunks.map((h) => h.conflict)).toEqual([false, false, false]);
    expect(d.hunks[0]!.del).toEqual({ from: 12, to: 12 });
    expect(current[11]).toBe("行 10");
    // 既存編集がある状態でも追加ハンクが現在の「行 20」の直後へ正しく配置されることを確認
    expect(current[d.hunks[1]!.after - 1]).toBe("行 20");
    expect(applyInline(current, d.hunks)).toEqual(served(base, current, theirs, [0, 1, 2]));
    for (const h of d.hunks) expect(applyInline(current, [h])).toEqual(served(base, current, theirs, h.ids));
    expect(applyInline(current, [d.hunks[0]!, d.hunks[2]!])).toEqual(served(base, current, theirs, [0, 2]));
  });

  it("同じ行を編集していたら競合にし、ほかの変更だけを選べば反映は競合しない", () => {
    const base = doc(20);
    const theirs = [...base];
    theirs[4] = "行 5 案";
    theirs[14] = "行 15 案";
    const current = [...base];
    current[4] = "行 5 作者";
    const d = inlineDiff(base, theirs, current);
    expect(d.hunks).toEqual([
      { ids: [0], del: { from: 5, to: 5 }, after: 5, add: ["行 5 案"], addFrom: 5, conflict: true },
      { ids: [1], del: { from: 15, to: 15 }, after: 15, add: ["行 15 案"], addFrom: 15, conflict: false },
    ]);
    // 競合ハンクを含めて全送信するとサーバー側で拒否され、競合ハンクを除外すれば反映できることを確認
    expect(served(base, current, theirs, [0, 1])).toBeNull();
    const clean = d.hunks.filter((h) => !h.conflict);
    expect(applyInline(current, clean)).toEqual(served(base, current, theirs, clean.flatMap((h) => h.ids)));
    // 競合ハンクで提案側を採用すると現在テキストが提案と一致し競合状態が解消されることを確認
    const used = applyInline(current, [d.hunks[0]!]);
    expect(used[4]).toBe("行 5 案");
    const after = inlineDiff(base, theirs, used);
    expect(after.same).toBe(1);
    expect(after.hunks.map((h) => h.ids)).toEqual([[1]]);
  });

  it("同じ位置に行を足していたら競合にする（いまの行と案の行を並べる）", () => {
    const base = doc(10);
    const theirs = [...base];
    theirs.splice(5, 0, "案が足した行");
    const current = [...base];
    current.splice(5, 0, "作者が足した行");
    const d = inlineDiff(base, theirs, current);
    expect(d.hunks).toEqual([{ ids: [0], del: { from: 6, to: 6 }, after: 6, add: ["案が足した行"], addFrom: 6, conflict: true }]);
    expect(served(base, current, theirs, [0])).toBeNull();
  });

  it("作者が同じ変更を済ませていれば、変更として出さない", () => {
    const base = doc(10);
    const theirs = [...base];
    theirs[3] = "行 4 改";
    theirs[7] = "行 8 改";
    const current = [...base];
    current[3] = "行 4 改";
    const d = inlineDiff(base, theirs, current);
    expect(d.same).toBe(1);
    expect(d.hunks.map((h) => h.ids)).toEqual([[1]]);
    expect(applyInline(current, d.hunks)).toEqual(served(base, current, theirs, [0, 1]));
  });

  it("一部を反映したあとは、最後に反映した中身を元にして、残りだけが出る", () => {
    const base = doc(20);
    const theirs = [...base];
    theirs[2] = "行 3 改";
    theirs[9] = "行 10 改";
    theirs[16] = "行 17 改";
    // ハンク 0 と 2 を先行して部分反映した状態を作る
    const taken = applyHunks(base.join("\n"), theirs.join("\n"), [0, 2]).split("\n");
    const current = [...taken];
    const d = inlineDiff(taken, theirs, current);
    expect(d.hunks).toEqual([{ ids: [0], del: { from: 10, to: 10 }, after: 10, add: ["行 10 改"], addFrom: 10, conflict: false }]);
    // 残りハンクの添字が直近反映済みテキスト（taken）と提案の差分から再計算され、サーバー側と一致することを確認
    expect(applyInline(current, d.hunks)).toEqual(served(taken, current, theirs, [0]));
    expect(applyInline(current, d.hunks)).toEqual(theirs);
  });

  it("末尾への追加と、先頭への追加", () => {
    const base = ["一", "二", ""];
    const theirs = ["先頭", "一", "二", "", "末尾", ""];
    const d = inlineDiff(base, theirs, base);
    expect(d.hunks.map((h) => ({ after: h.after, add: h.add, del: h.del }))).toEqual([
      { after: 0, add: ["先頭"], del: null },
      // ファイル末尾の改行による空行が共通行として揃い、その手前に追加行が入ることを確認
      { after: 2, add: ["", "末尾"], del: null },
    ]);
    expect(applyInline(base, d.hunks)).toEqual(theirs);
    const current = ["一", "二 作者", ""];
    const e = inlineDiff(base, theirs, current);
    expect(e.hunks.map((h) => h.conflict)).toEqual([false, false]);
    expect(applyInline(current, e.hunks)).toEqual(served(base, current, theirs, [0, 1]));
  });

  it("変更が隣り合う行でも、選んだ変更ごとに反映と同じ結果になる", () => {
    const base = doc(12);
    const theirs = [...base];
    theirs[3] = "行 4 改";
    theirs.splice(6, 0, "足した行");
    const current = [...base];
    current[4] = "行 5 作者";
    current.splice(8, 0, "作者が足した行");
    const d = inlineDiff(base, theirs, current);
    for (const h of d.hunks) {
      const want = served(base, current, theirs, h.ids);
      if (h.conflict) expect(want).toBeNull();
      else expect(applyInline(current, [h])).toEqual(want);
    }
    const clean = d.hunks.filter((h) => !h.conflict);
    expect(applyInline(current, clean)).toEqual(served(base, current, theirs, clean.flatMap((h) => h.ids)));
  });
});
