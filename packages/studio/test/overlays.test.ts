import { describe, expect, it } from "vitest";
import type { MergeResult } from "../src/client/model/merge3.ts";
import { overlaysSlice, type OverlaysHost } from "../src/client/app/overlays-store.ts";

const host: OverlaysHost = { paint: () => undefined, historyClosed: () => undefined };

describe("合わせ直しの欄", () => {
  it("頼みが重なっても、先の頼みを捨てずに順に決める", async () => {
    const merge = overlaysSlice(host).merge;
    const first = merge.resolve("a.lim", {} as MergeResult);
    const second = merge.resolve("b.lim", {} as MergeResult);
    expect(merge.isOpen()).toBe(true);
    // 先行リクエストの Promise が後続リクエストで上書きされず正常に解決されることを確認する
    merge.finish(["ours"]);
    await expect(first).resolves.toEqual(["ours"]);
    // キューに残っている後続リクエストのダイアログは閉じずに開いたまま維持される
    expect(merge.isOpen()).toBe(true);
    merge.finish(null);
    await expect(second).resolves.toBeNull();
    expect(merge.isOpen()).toBe(false);
  });

  it("閉じているのに決めても何もしない", () => {
    const merge = overlaysSlice(host).merge;
    merge.finish([]);
    expect(merge.isOpen()).toBe(false);
  });
});
