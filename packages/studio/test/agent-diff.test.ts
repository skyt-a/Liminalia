import { describe, expect, it } from "vitest";
import { CONTEXT, diffHunks, oldRange } from "../src/client/model/agent-diff.ts";

/** 提案差分ハンク構築ロジック（UI 非依存: 変更グループ化・前後コンテキスト行・旧新 2 列の行番号・プロジェクト側範囲）の単体テスト。 */
const NOW = ["# morning", "@if a", "　鍵が入っていた。", "@elif b", "　紙が貼ってあった。", "@else", "　岬には、だれもいなかった。", "@end", "　終わり。"].join("\n");

describe("案の差分", () => {
  it("変わっていなければ、まとまりはない", () => {
    expect(diffHunks(NOW, NOW)).toEqual([]);
    expect(oldRange([])).toBeNull();
  });

  it("追加は、前後の行を付け、案の側の行番号を持つ", () => {
    const next = NOW.replace("@elif b", "ハル「持っていきなさい」\n@elif b");
    const groups = diffHunks(NOW, next);
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.added).toBe(1);
    expect(g.removed).toBe(0);
    const add = g.rows.find((r) => r.kind === "add")!;
    expect(add.text).toBe("ハル「持っていきなさい」");
    expect(add.old).toBeNull();
    // 追加行の新ファイル側行番号が 4 行目になることを確認
    expect(add.neu).toBe(4);
    // 前方コンテキストが CONTEXT 行分あり、旧新の行番号が一致していることを確認
    const before = g.rows.filter((r) => r.kind === "same" && r.neu! < 4);
    expect(before).toHaveLength(CONTEXT);
    expect(before.every((r) => r.old === r.neu)).toBe(true);
    // 後方コンテキストでは新ファイル側の行番号が +1 ずれることを確認
    const after = g.rows.filter((r) => r.kind === "same" && r.neu! > 4);
    expect(after.map((r) => [r.old, r.neu])).toEqual([[4, 5], [5, 6]]);
  });

  it("置き換えは、消した行と足した行の両方を持つ", () => {
    const next = NOW.replace("　紙が貼ってあった。", "　扉は閉じていた。");
    const [g] = diffHunks(NOW, next);
    expect(g!.added).toBe(1);
    expect(g!.removed).toBe(1);
    expect(g!.rows.find((r) => r.kind === "del")!.old).toBe(5);
    expect(g!.rows.find((r) => r.kind === "add")!.neu).toBe(5);
  });

  it("離れた二か所の変更は、別のまとまりになる", () => {
    const long = Array.from({ length: 20 }, (_, i) => `行 ${i + 1}`).join("\n");
    const next = long.replace("行 2", "行 2 改").replace("行 18", "行 18 改");
    const groups = diffHunks(long, next);
    expect(groups).toHaveLength(2);
    // 2 つ目のハンクの前方コンテキストが 1 つ目の後方コンテキストと重複しないことを確認
    const firstEnd = Math.max(...groups[0]!.rows.map((r) => r.old ?? 0));
    const secondStart = Math.min(...groups[1]!.rows.map((r) => r.old ?? Infinity));
    expect(secondStart).toBeGreaterThan(firstEnd);
  });

  it("今のプロジェクトの側で、まとまりが覆う行の範囲を返す", () => {
    const long = Array.from({ length: 20 }, (_, i) => `行 ${i + 1}`).join("\n");
    const next = long.replace("行 5", "行 5 改").replace("行 15", "行 15 改");
    const range = oldRange(diffHunks(long, next));
    expect(range).toEqual({ from: 5 - CONTEXT, to: 15 + CONTEXT });
  });

  it("近い二か所の変更（間の変わらない行が 4 行以内）は、一つのまとまりにまとめ、行を重ねも落としもしない", () => {
    const lines = Array.from({ length: 12 }, (_, i) => `行 ${i + 1}`);
    const before = lines.join("\n");
    const edit = (changed: number[]) => lines.map((l, i) => (changed.includes(i + 1) ? `${l} 改` : l)).join("\n");
    for (const gap of [1, 2, 3, 4]) {
      const after = edit([4, 4 + 1 + gap]);
      const groups = diffHunks(before, after);
      expect(groups, `間 ${gap} 行`).toHaveLength(1);
      const g = groups[0]!;
      expect(g.added).toBe(2);
      expect(g.removed).toBe(2);
      // 旧行番号・新行番号ともに重複や欠落なく単調増加で並ぶことを確認
      const olds = g.rows.flatMap((r) => (r.old === null ? [] : [r.old]));
      const neus = g.rows.flatMap((r) => (r.neu === null ? [] : [r.neu]));
      expect(olds).toEqual(olds.slice().sort((a, b) => a - b));
      expect(new Set(olds).size).toBe(olds.length);
      expect(new Set(neus).size).toBe(neus.length);
      // 変更行が未変更行（same）に誤分類されていないことを確認
      expect(g.rows.filter((r) => r.kind === "del").map((r) => r.text)).toEqual([`行 4`, `行 ${5 + gap}`]);
      expect(g.rows.filter((r) => r.kind === "add").map((r) => r.text)).toEqual([`行 4 改`, `行 ${5 + gap} 改`]);
      // 行数不変の置換では未変更行の旧新テキストおよび行番号が一致することを確認
      for (const r of g.rows.filter((r) => r.kind === "same")) {
        expect(r.old).toBe(r.neu);
        expect(r.text).toBe(`行 ${r.old}`);
      }
      // ハンク見出しの開始・終了行が新ファイル側の最小・最大行番号と一致することを確認
      expect(g.from).toBe(Math.min(...neus));
      expect(g.to).toBe(Math.max(...neus));
    }
  });

  it("間が離れていれば（5 行以上）、別のまとまりのまま、前後の行は重ならない", () => {
    const lines = Array.from({ length: 14 }, (_, i) => `行 ${i + 1}`);
    const after = lines.map((l, i) => (i + 1 === 3 || i + 1 === 9 ? `${l} 改` : l)).join("\n");
    const groups = diffHunks(lines.join("\n"), after);
    expect(groups).toHaveLength(2);
    const firstEnd = Math.max(...groups[0]!.rows.map((r) => r.old ?? 0));
    const secondStart = Math.min(...groups[1]!.rows.map((r) => r.old ?? Infinity));
    expect(secondStart).toBeGreaterThan(firstEnd);
  });

  it("行の数が変わる変更が続いても、案の側の行番号が合う", () => {
    const before = ["一", "二", "三", "四", "五", "六", "七", "八"].join("\n");
    // 複数箇所の追加・削除が混在するケースのハンク分割を検証
    const after = ["一", "二", "甲", "乙", "三", "四", "五", "七", "八", "丙"].join("\n");
    const groups = diffHunks(before, after);
    const all = groups.flatMap((g) => g.rows);
    const afterLines = after.split("\n");
    for (const r of all) {
      if (r.neu !== null) expect(afterLines[r.neu - 1], `案の ${r.neu} 行`).toBe(r.text);
      if (r.old !== null && r.kind !== "add") expect(before.split("\n")[r.old - 1], `今の ${r.old} 行`).toBe(r.text);
    }
  });
});
