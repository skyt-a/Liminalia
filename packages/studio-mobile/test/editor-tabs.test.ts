import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorTabs } from "../src/sw/editor-tabs.ts";
import { kvSet } from "../src/sw/db.ts";

const memory = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../src/sw/db.ts", () => ({
  kvGet: async (key: string) => memory.get(key),
  kvSet: vi.fn(async (key: string, value: unknown) => void memory.set(key, value)),
}));
beforeEach(() => memory.clear());

describe("制作画面と作業場の対応", () => {
  it("同じ作品を開いたタブと位置調整画面を SW 再起動後も区別する", async () => {
    const tabs = new EditorTabs();
    await Promise.all([tabs.register("first", "a"), tabs.register("other", "a"), tabs.register("cast", "a")]);
    const resumed = new EditorTabs();
    for (const id of ["first", "other", "cast"]) {
      expect(await resumed.matches(id, "a")).toBe(true);
      expect(await resumed.matches(id, "b")).toBe(false);
    }
    await resumed.register("new", "b");
    const reopened = new EditorTabs();
    expect(await reopened.matches("new", "b")).toBe(true);
    expect(await reopened.matches("first", "b")).toBe(false);
    expect(await reopened.matches("other", "b")).toBe(false);
    expect(await reopened.matches("cast", "b")).toBe(false);
  });

  it("登録できなかった画面を付け替えず、開き直した画面だけ保存できる", async () => {
    const tabs = new EditorTabs();
    await tabs.register("", "a");
    expect(await tabs.matches("", "a")).toBe(false);
    vi.mocked(kvSet).mockRejectedValueOnce(new Error("busy"));
    await tabs.register("missed", "a");
    expect(await tabs.matches("missed", "a")).toBe(false);
    await tabs.register("new", "a");
    expect(await tabs.matches("new", "a")).toBe(true);
    expect(await tabs.matches("missed", "a")).toBe(false);
  });

  it("保存中の作業場は並行する最後の処理が終わるまで解放しない", async () => {
    const tabs = new EditorTabs();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => { finish = resolve; });
    const writes: string[] = [];
    const slow = tabs.track(async () => {
      await held;
      writes.push("flush");
    });
    const fast = tabs.track(async () => { writes.push("fast"); });
    const leaving = tabs.drain().then(() => writes.push("leave"));
    await fast;
    expect(writes).toEqual(["fast"]);
    finish();
    await Promise.all([slow, leaving]);
    expect(writes).toEqual(["fast", "flush", "leave"]);
  });

  it("失敗した処理も解放し、次の保存と切替を妨げない", async () => {
    const tabs = new EditorTabs();
    await expect(tabs.track(async () => { throw new Error("retry"); })).rejects.toThrow("retry");
    await tabs.drain();
    expect(await tabs.track(async () => "saved")).toBe("saved");
  });
});
