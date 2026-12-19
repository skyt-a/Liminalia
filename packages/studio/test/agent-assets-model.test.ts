import { describe, expect, it } from "vitest";
import type { AssetChange } from "@liminalia/editor/asset-change-types";
import { adoptRequest, assetConflict, canAdopt, counts, folderOf, isConflict, isPicked, prunePicks, sizeText } from "../src/client/model/agent-assets.ts";

/** 作業コピー素材レビュー画面の選択状態・リクエスト組み立てロジックの単体テスト（UI 非依存）。 */

const item = (path: string, more: Partial<AssetChange> = {}): AssetChange => {
  const at = path.lastIndexOf("/");
  return { path, kind: path.slice(0, path.indexOf("/")), name: path.slice(at + 1), status: "added", media: "image", size: 100, stamp: 1, existing: null, authorChanged: false, uses: null, alt: "x_2.png", folders: [path.slice(0, at)], ...more };
};

describe("素材の変更の選び", () => {
  it("反映できるのは、反映済みでも書けないものでもないもの。同じ名前があるのは、まだ反映していないもの", () => {
    expect(canAdopt(item("backgrounds/a.png"))).toBe(true);
    expect(canAdopt(item("backgrounds/a.png", { adopted: { to: "backgrounds/a.png" } }))).toBe(false);
    expect(canAdopt(item("backgrounds/a.png", { refused: "type" }))).toBe(false);
    expect(isConflict(item("backgrounds/a.png", { existing: { size: 1 } }))).toBe(true);
    expect(isConflict(item("backgrounds/a.png", { existing: { size: 1 }, adopted: { to: "backgrounds/a_2.png" } }))).toBe(false);
    expect(isConflict(item("backgrounds/a.png"))).toBe(false);
    expect(folderOf("backgrounds/night/a.png")).toBe("backgrounds/night");
    expect(folderOf("backgrounds/a.png")).toBe("backgrounds");
  });

  it("元素材を変更した案は同じ場所に上書きし、追加時の同名衝突と作者側の変更は区別する", () => {
    const modified = item("backgrounds/room.png", { status: "modified", existing: { size: 20 } });
    expect(assetConflict(modified, {})).toBe("replace-original");
    expect(assetConflict({ ...modified, status: "added" }, {})).toBe("rename");
    expect(assetConflict({ ...modified, authorChanged: true }, {})).toBe("rename");
    expect(assetConflict({ ...modified, unsure: true }, {})).toBe("rename");
    expect(assetConflict(modified, { dest: "backgrounds/night" })).toBe("rename");
    expect(assetConflict(modified, { conflict: "rename" })).toBe("rename");
  });

  it("新しいものと変更を数える（同じ名前があるものは変更）", () => {
    expect(counts([item("backgrounds/a.png"), item("sound/b.wav"), item("backgrounds/c.png", { status: "modified", existing: { size: 1 } }), item("backgrounds/d.png", { existing: { size: 1 } })])).toEqual({ added: 2, changed: 2 });
    expect(counts([])).toEqual({ added: 0, changed: 0 });
  });

  it("大きさは、B、KB、MB で短く出す", () => {
    expect([0, 999, 1024, 98_000, 388_000, 1_048_576, 5_452_595].map(sizeText)).toEqual(["0 B", "999 B", "1 KB", "96 KB", "379 KB", "1.0 MB", "5.2 MB"]);
  });

  it("選びの覚え: 反映できるものは、外していなければ選んだ状態。反映済みが元に戻れば、また選んだ状態。一覧に無くなった素材の覚えは捨てる", () => {
    const a = item("backgrounds/a.png");
    const b = item("backgrounds/b.png");
    const picks = new Map([["backgrounds/a.png", false], ["backgrounds/gone.png", true]]);
    expect(isPicked(a, picks)).toBe(false);
    expect(isPicked(b, picks)).toBe(true);
    // 反映不可（refused）および反映済み（adopted）の素材はデフォルト選択から除外されることを確認
    expect(isPicked(item("backgrounds/c.png", { refused: "type" }), new Map())).toBe(false);
    expect(isPicked(item("backgrounds/d.png", { adopted: { to: "backgrounds/d.png" } }), new Map([["backgrounds/d.png", true]]))).toBe(false);
    // 反映済み素材をロールバックして未反映に戻した場合、明示的な解除記録がなければ選択状態に戻ることを確認
    expect(isPicked(item("backgrounds/d.png"), new Map())).toBe(true);
    expect([...prunePicks([a, b], picks)]).toEqual([["backgrounds/a.png", false]]);
  });

  it("反映の頼み: 選んだものだけ。置き場は既定と違うときだけ、同じ名前があるものは扱い（既定は別の名前）を添える", () => {
    const items = [item("backgrounds/a.png"), item("backgrounds/b.png"), item("backgrounds/c.png", { existing: { size: 5 } }), item("backgrounds/d.png", { existing: { size: 5 } }), item("backgrounds/e.png", { adopted: { to: "backgrounds/e.png" } }), item("sound/f.wav")];
    // 明示的にチェックを外した素材のみを false として保持し、反映済み項目はリクエストに含めないことを確認
    const picks = new Map([["backgrounds/b.png", false], ["backgrounds/e.png", true]]);
    const choices = new Map([["backgrounds/a.png", { dest: "backgrounds/night" }], ["backgrounds/c.png", { conflict: "overwrite" as const }], ["sound/f.wav", { dest: "sound" }]]);
    expect(adoptRequest("t1", items, picks, choices, { scenario: true, keep: false })).toEqual({
      id: "t1",
      items: [
        { path: "backgrounds/a.png", dest: "backgrounds/night" },
        { path: "backgrounds/c.png", conflict: "overwrite" },
        { path: "backgrounds/d.png", conflict: "rename" },
        { path: "sound/f.wav" },
      ],
      scenario: true,
      keepOriginals: false,
    });
    // 素材を 1 件も選ばずシナリオ同時反映のみを指定した場合のリクエスト形式を確認
    expect(adoptRequest("t1", items, new Map(items.map((i) => [i.path, false])), new Map(), { scenario: true, keep: true })).toEqual({ id: "t1", items: [], scenario: true });
    expect(adoptRequest("t1", items, picks, new Map(), { scenario: false, keep: true }).scenario).toBeUndefined();
  });
});
