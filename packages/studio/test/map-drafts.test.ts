import { describe, expect, it } from "vitest";
import type { AgentDraftMap } from "@liminalia/editor/agent-types";
import { DRAFT_GAP, placeDrafts, type DraftHost, type MapDraft } from "../src/client/model/map-drafts.ts";
import { NODE_H, NODE_W } from "../src/client/model/map-layout.ts";

/**
 * フローチャート上で AI 提案が追加したシーンカードと破線エッジの自動配置計算（model/map-drafts.ts）のテスト。
 * 遷移元シーンの右側にある空き領域へ重ならないよう配置する。
 */

/** 現行プロジェクトのノード座標マップとエッジ一覧から DraftHost モックを生成する。 */
function host(nodes: Record<string, { x: number; y: number; file?: string }>, edges: [string, string][] = []): DraftHost {
  return {
    place: (id) => (nodes[id] ? { x: nodes[id]!.x, y: nodes[id]!.y } : null),
    boxes: () => Object.values(nodes).map((n) => ({ x: n.x, y: n.y, file: n.file ?? "start" })),
    hasEdge: (from, to) => edges.some(([a, b]) => a === from && b === to),
    hasFile: (file) => Object.values(nodes).some((n) => (n.file ?? "start") === file),
  };
}
const map = (m: Partial<AgentDraftMap>): AgentDraftMap => ({ added: [], removed: [], edges: [], cut: [], ...m });
const draft = (m: Partial<AgentDraftMap>, task = "t1", letter = "案 A"): MapDraft => ({ task, letter, hue: 200, map: map(m) });
const scene = (id: string, text = "") => {
  const [file, label] = id.split("#");
  return { id, file: file!, label: label ?? null, line: 1, text };
};
const STEP = NODE_W + DRAFT_GAP;

describe("追加のカードの置き場", () => {
  it("そのシーンへ飛ぶシーンの右の、同じ高さに置き、破線の線で結ぶ", () => {
    const p = placeDrafts([draft({ added: [scene("start#letter", "封筒がひとつ。")], edges: [{ from: "start#morning", to: "start#letter", kind: "jump" }] })], host({ "start#morning": { x: 400, y: 630 }, "start#night": { x: 400, y: 420 } }));
    expect(p.cards).toEqual([{ key: "t1\nstart#letter", task: "t1", letter: "案 A", hue: 200, id: "start#letter", file: "start", label: "letter", text: "封筒がひとつ。", newFile: false, x: 400 + STEP, y: 630 }]);
    expect(p.lines).toEqual([{ key: "t1\nstart#morning\nstart#letter", task: "t1", hue: 200, from: "start#morning", to: "start#letter", a: { x: 400, y: 630 }, b: { x: 400 + STEP, y: 630 } }]);
  });

  it("右にカードがあれば、空いている所まで右へずらす。追加のシーンから追加のシーンへ続くときは、順に右へ並ぶ", () => {
    const p = placeDrafts(
      [
        draft({
          added: [scene("start#b"), scene("start#a")],
          edges: [
            { from: "start#a", to: "start#b", kind: "jump" },
            { from: "start#one", to: "start#a", kind: "choice", label: "右へ" },
          ],
        }),
      ],
      host({ "start#one": { x: 0, y: 0 }, "start#two": { x: STEP, y: 0 } }),
    );
    const at = Object.fromEntries(p.cards.map((c) => [c.id, [c.x, c.y]]));
    // start#one のすぐ右には既存ノードがあるためさらに右列へ配置し、start#b は start#a の右列に置く
    expect(at).toEqual({ "start#a": [STEP * 2, 0], "start#b": [STEP * 3, 0] });
    expect(p.lines.map((l) => `${l.from}>${l.to}`).sort()).toEqual(["start#a>start#b", "start#one>start#a"]);
    // ドラフトカードと既存カードの矩形どうしが一切重ならないことを確認する
    const boxes = [...p.cards, { x: 0, y: 0 }, { x: STEP, y: 0 }];
    for (const a of boxes) for (const b of boxes) if (a !== b) expect(a.x + NODE_W <= b.x || b.x + NODE_W <= a.x || a.y + NODE_H <= b.y || b.y + NODE_H <= a.y).toBe(true);
  });

  it("飛んでくるシーンが無ければ、同じファイルのいちばん下のカードの右。新しいシナリオのファイルのシーンは、いちばん下のカードの右に置き、印を付ける", () => {
    const now = host({ "start#one": { x: 0, y: 0 }, "start#two": { x: 100, y: 210 }, "other#x": { x: 600, y: 420, file: "other" } });
    const p = placeDrafts([draft({ added: [scene("start#alone"), scene("extra#new")] })], now);
    expect(p.cards.map((c) => [c.id, c.x, c.y, c.newFile])).toEqual([
      ["start#alone", 100 + STEP, 210, false],
      ["extra#new", 600 + STEP, 420, true],
    ]);
    expect(p.lines).toEqual([]);
  });

  it("今のプロジェクトにあるシーン（反映したあと）は、追加のカードにしない。すでにある移り方は、線にしない", () => {
    const now = host({ "start#one": { x: 0, y: 0 }, "start#letter": { x: 0, y: 210 } }, [["start#one", "start#letter"]]);
    const p = placeDrafts([draft({ added: [scene("start#letter")], edges: [{ from: "start#one", to: "start#letter", kind: "jump" }, { from: "start#letter", to: "start#one", kind: "jump" }] })], now);
    expect(p.cards).toEqual([]);
    // 既存シーンどうしを結ぶ新規ジャンプは、追加カードなしで破線エッジのみ生成する
    expect(p.lines.map((l) => `${l.from}>${l.to}`)).toEqual(["start#letter>start#one"]);
  });

  it("案が消すシーンと移り方は、今のプロジェクトにあるものだけ、案の名前つきで返す（そのまま次へ続く線は、数えない）", () => {
    const now = host({ "start#one": { x: 0, y: 0 }, "start#two": { x: 0, y: 210 } }, [["start#one", "start#two"]]);
    const p = placeDrafts(
      [
        draft({
          removed: ["start#two", "start#gone"],
          cut: [
            { from: "start#one", to: "start#two", kind: "jump" },
            { from: "start#one", to: "start#nowhere", kind: "jump" },
            { from: "start#two", to: "start#one", kind: "next" },
          ],
        }),
      ],
      now,
    );
    expect([...p.removed]).toEqual([["start#two", "案 A"]]);
    expect([...p.cut]).toEqual([["start#one>start#two", "案 A"]]);
  });

  it("案が二つあれば、案ごとに置く（同じシーンを足した案は、別々のカードで、重ならない）", () => {
    const edges = [{ from: "start#one", to: "start#letter", kind: "jump" as const }];
    const p = placeDrafts([draft({ added: [scene("start#letter")], edges }, "t1", "案 A"), draft({ added: [scene("start#letter")], edges }, "t2", "案 B")], host({ "start#one": { x: 0, y: 0 } }));
    expect(p.cards.map((c) => [c.task, c.letter, c.x])).toEqual([
      ["t1", "案 A", STEP],
      ["t2", "案 B", STEP * 2],
    ]);
    expect(p.lines.map((l) => l.key)).toEqual(["t1\nstart#one\nstart#letter", "t2\nstart#one\nstart#letter"]);
  });
});
