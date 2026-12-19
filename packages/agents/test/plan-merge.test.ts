import { describe, expect, it } from "vitest";
import { mergeChildren, type ChildResult } from "../src/plan-merge.ts";

/** 分割実行されたサブタスクの結果マージテスト（担当範囲が重複しないサブタスクの変更を1つの変更セットに統合する）。 */

const BASE = ["# a", "a1", "a2", "a3", "# b", "b1", "b2", "b3", "# c", "c1"].join("\n");
const PATH = "scenario/start.lim";
const lines = (text: string | undefined) => (text ?? "").split("\n");

/** サブタスクの実行結果を生成する（作業コピー作成時のベースを BASE とし、編集後のテキストを渡す）。 */
const child = (job: number, scenes: string[], after: string, more: Partial<ChildResult> = {}): ChildResult => ({ job, scope: { file: "start", scenes }, base: new Map([[PATH, BASE]]), files: new Map([[PATH, after]]), ...more });
const edit = (f: (l: string[]) => void): string => {
  const l = lines(BASE);
  f(l);
  return l.join("\n");
};
const merge = (children: ChildResult[], now: string | null = BASE) => mergeChildren((p) => (p === PATH ? now : null), children, "scenario");

describe("計画の子の結果のまとめ", () => {
  it("隣り合うシーンを別々の子が変えたら（担当の最後の行と次の担当の最初の行、行の数も増える）、両方を重ねる", () => {
    const a = child(0, ["a"], edit((l) => l.splice(3, 1, "a3'", "a4")));
    const b = child(1, ["b"], edit((l) => (l[4] = "# b（直した）")));
    const r = merge([b, a]);
    expect(r.merged).toEqual([0, 1]);
    expect(r.conflicts).toEqual([]);
    expect(r.outside).toEqual([]);
    expect(lines(r.files.get(PATH))).toEqual(["# a", "a1", "a2", "a3'", "a4", "# b（直した）", "b1", "b2", "b3", "# c", "c1"]);
  });

  it("担当の境目に、それぞれが行を足したら（同じ位置への挿入）、番号の順に両方を残す", () => {
    const a = child(0, ["a"], edit((l) => l.splice(4, 0, "a の最後に足す")));
    const b = child(1, ["b"], edit((l) => l.splice(4, 0, "b の最初に足す")));
    const r = merge([a, b]);
    expect(r.conflicts).toEqual([]);
    expect(lines(r.files.get(PATH)).slice(3, 7)).toEqual(["a3", "a の最後に足す", "b の最初に足す", "# b"]);
  });

  it("作者が子の動いている間に、担当の外を変えていても、その変更を残して子の変更を重ねる", () => {
    const now = edit((l) => (l[9] = "c1（作者が直した）"));
    const a = child(0, ["a"], edit((l) => (l[1] = "a1'")));
    const r = merge([a], now);
    expect(r.merged).toEqual([0]);
    expect(lines(r.files.get(PATH))).toEqual(["# a", "a1'", "a2", "a3", "# b", "b1", "b2", "b3", "# c", "c1（作者が直した）"]);
  });

  it("子の一つを通常の反映で入れたあとでも、まとめられる（同じ変更は一つにする）", () => {
    const a = child(0, ["a"], edit((l) => (l[1] = "a1'")));
    const b = child(1, ["b"], edit((l) => (l[5] = "b1'")));
    // サブタスク a の変更が既にプロジェクト側のファイルに反映されているケース
    const r = merge([a, b], edit((l) => (l[1] = "a1'")));
    expect(r.merged).toEqual([0, 1]);
    expect(lines(r.files.get(PATH))).toEqual(["# a", "a1'", "a2", "a3", "# b", "b1'", "b2", "b3", "# c", "c1"]);
  });

  it("担当の外を変えた行は、数えて知らせる（まとめるのは止めない）。担当のファイルでないファイルは、変えた行のすべて", () => {
    const a = child(0, ["a"], edit((l) => {
      l[1] = "a1'";
      l[9] = "c1'";
    }), { files: new Map([[PATH, edit((l) => {
      l[1] = "a1'";
      l[9] = "c1'";
    })], ["cast.json", "{}\n"]]), base: new Map([[PATH, BASE]]) });
    const r = merge([a]);
    expect(r.merged).toEqual([0]);
    expect(r.outside).toEqual([{ job: 0, path: PATH, lines: 1 }, { job: 0, path: "cast.json", lines: 2 }]);
    expect(r.files.get("cast.json")).toBe("{}\n");
  });

  it("同じ行を二つの子が変えたら、あとの子は一つも重ねない（先の子だけが入る）", () => {
    const a = child(0, ["a"], edit((l) => (l[1] = "a1 の A")));
    const b = child(1, ["b"], edit((l) => {
      l[1] = "a1 の B";
      l[5] = "b1'";
    }));
    const r = merge([a, b]);
    expect(r.merged).toEqual([0]);
    expect(r.conflicts).toEqual([{ path: PATH, job: 1 }]);
    expect(lines(r.files.get(PATH))[1]).toBe("a1 の A");
    // 競合時は担当範囲（シーン b）の変更も適用しない（部分マージを行わない）
    expect(lines(r.files.get(PATH))[5]).toBe("b1");
  });

  it("新しく作ったファイル: 別々のファイルは両方入り、同じ名前で中身が違えばぶつかる。消したファイルは、まとめられない", () => {
    const a = child(0, ["a"], edit((l) => (l[1] = "a1'")), { files: new Map([[PATH, edit((l) => (l[1] = "a1'"))], ["scenario/extra.lim", "# x\n"]]) });
    const b = child(1, ["b"], BASE, { files: new Map([["scenario/extra.lim", "# y\n"]]) });
    const c = child(2, ["c"], BASE, { files: new Map([["scenario/other.lim", "# z\n"]]) });
    const d = child(3, ["c"], BASE, { files: new Map([[PATH, null]]) });
    const r = merge([a, b, c, d]);
    expect(r.merged).toEqual([0, 2]);
    expect(r.conflicts).toEqual([{ path: "scenario/extra.lim", job: 1 }, { path: PATH, job: 3 }]);
    expect(r.files.get("scenario/extra.lim")).toBe("# x\n");
    expect(r.files.get("scenario/other.lim")).toBe("# z\n");
  });

  it("子が動き始めたときの中身（base）が違っても、子ごとの base で変更を取り出す（あとから始めた子は、作者の変更を base に含む）", () => {
    const authorChanged = edit((l) => (l[9] = "c1（作者）"));
    const a = child(0, ["a"], edit((l) => (l[1] = "a1'")));
    // サブタスク b は、ユーザーが c1 を編集した後に開始された（base に編集後の内容が入っている）
    const b: ChildResult = { job: 1, scope: { file: "start", scenes: ["b"] }, base: new Map([[PATH, authorChanged]]), files: new Map([[PATH, authorChanged.replace("b1", "b1'")]]) };
    const r = merge([a, b], authorChanged);
    expect(r.merged).toEqual([0, 1]);
    expect(lines(r.files.get(PATH))).toEqual(["# a", "a1'", "a2", "a3", "# b", "b1'", "b2", "b3", "# c", "c1（作者）"]);
  });
});
