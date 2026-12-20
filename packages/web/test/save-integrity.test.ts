import { afterEach, describe, expect, it, vi } from "vitest";
import { createState, toSaveData } from "@liminalia/runtime";
import { SaveCache } from "../src/system/save-cache.ts";
import type { SlotRecord } from "../src/system/storage.ts";

const record = (title: string): SlotRecord => ({
  version: 1, title, date: "2026-01-01T00:00:00Z", save: toSaveData(createState("chapter1")),
});
const source = "liminalia:game:slot:0";
const destination = "liminalia:game:slot:1";

describe("セーブの確定と移行", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.doUnmock("../src/system/idb-store.ts");
    vi.resetModules();
  });

  it("IPC で移動先の永続化が失敗した場合、元のセーブも表示も消さない", async () => {
    const remove = vi.fn();
    let finish!: (value: { ok: false; code: string; message: string }) => void;
    const result = new Promise<{ ok: false; code: string; message: string }>((resolve) => { finish = resolve; });
    const replace = vi.fn(() => result);
    vi.stubGlobal("window", { liminaliaDesktop: { storage: { load: () => ({ [source]: JSON.stringify(record("元")) }), remove, replace } } });
    const { Storage } = await import("../src/system/storage.ts");
    const game = new Storage("game");
    const pending = game.copySlot(0, 1, true);
    await Promise.resolve();
    expect(replace).toHaveBeenCalledWith({ [source]: JSON.stringify(record("元")), [destination]: null }, { [source]: null, [destination]: JSON.stringify(record("元")) });
    expect(game.loadSlot(0)?.title).toBe("元");
    expect(game.loadSlot(1)).toBeNull();
    finish({ ok: false, code: "ENOSPC", message: "full" });
    expect(await pending).toBe("failed");
    expect(remove).not.toHaveBeenCalled();
    expect(game.loadSlot(0)?.title).toBe("元");
    expect(game.loadSlot(1)).toBeNull();
  });

  it("空・不正なバックアップでは変更せず、復元の書き込み失敗時にも旧データを維持する", async () => {
    const data = new SaveCache([[source, JSON.stringify(record("元"))]]);
    const commit = vi.fn(async () => false);
    const { Storage } = await import("../src/system/storage.ts");
    const game = new Storage("game", {
      get length() { return data.size; },
      key: (i) => data.key(i), getItem: (key) => data.get(key) ?? null,
      setItem: vi.fn(), removeItem: vi.fn(), commit,
    });
    const base = game.exportAll();
    for (const entries of [{}, [], { "slot:1": "{}" }, { "slot:1": JSON.stringify({ ...record("壊れた"), save: {} }) },
      { "slot:1": JSON.stringify({ ...record("壊れた"), choices: [{}] }) }, { "slot:xyz": JSON.stringify(record("不明")) },
      { "read@device": "{}" }, { "read": "false" }]) {
      expect(await game.importAll({ ...base, entries })).toBe("invalid");
    }
    expect(commit).not.toHaveBeenCalled();
    const backup = { ...base, entries: { "slot:1": JSON.stringify(record("新")) } };
    expect(await game.importAll(backup)).toBe("full");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(game.exportAll().entries).toEqual(base.entries);
  });

  it("同じ保存日時のまま別タブでメモ変更・保護された場合も上書きと移動を止める", async () => {
    const data = new SaveCache([[source, JSON.stringify(record("元"))], [destination, JSON.stringify(record("別"))]]);
    const { Storage } = await import("../src/system/storage.ts");
    const game = new Storage("game", {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k),
    });
    const snapshot = game.slotVersion(1);
    for (const patch of [{ memo: "変更" }, { locked: true }]) {
      data.set(destination, JSON.stringify({ ...record("別"), ...patch }));
      expect(await game.commitSlot(1, snapshot, record("上書き"), "save")).toBe(false);
      expect(await game.copySlot(0, 1, true, game.slotVersion(0), snapshot)).not.toBe("ok");
      expect(game.loadSlot(1)).toMatchObject(patch);
      expect(game.loadSlot(0)?.title).toBe("元");
    }
  });

  it("iOS の初期値が読めない場合には空のデータで上書きしない", async () => {
    const set = vi.fn();
    const refresh = vi.fn(async () => { throw new Error("read failed"); });
    vi.stubGlobal("window", { LiminaliaSaves: { previous: "indexeddb", load: () => "{}", set, refresh } });
    const { prepareSaveStore, Storage } = await import("../src/system/storage.ts");
    await prepareSaveStore(["game"]);
    expect(new Storage("game").saveSlot(0, record("新"))).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });

  it("旧 IndexedDB を開けない場合と iOS の保存失敗では完了印を付けず、再試行成功後だけ記録する", async () => {
    const marker = "liminalia-store:carried";
    const old = { length: 1, key: () => source, getItem: () => JSON.stringify(record("旧")) };
    const open = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(old);
    vi.doMock("../src/system/idb-store.ts", () => ({ openBrowserIndexedStore: open }));
    const saved: Record<string, string> = {};
    let full = true;
    const set = vi.fn(async (k: string, value: string) => {
      if (full) return false;
      saved[k] = value;
      return true;
    });
    vi.stubGlobal("window", { LiminaliaSaves: { previous: "indexeddb", load: () => JSON.stringify(saved), set } });
    const { prepareSaveStore } = await import("../src/system/storage.ts");
    await prepareSaveStore(["game"]);
    expect(set).not.toHaveBeenCalled();
    await prepareSaveStore(["game"]);
    expect(set.mock.calls.map(([key]) => key)).toEqual([source]);
    expect(saved[marker]).toBeUndefined();
    full = false;
    await prepareSaveStore(["game"]);
    expect(set.mock.calls.map(([key]) => key)).toEqual([source, source, marker]);
    expect(saved[source]).toBe(JSON.stringify(record("旧")));
    await prepareSaveStore(["game"]);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("全件走査ではキー配列を 1 回だけ作り、キー追加や同数の入れ替え時は作り直す", () => {
    const data = new SaveCache();
    for (let i = 0; i < 1024; i++) data.set(String(i), "v");
    const keys = vi.spyOn(data, "keys");
    for (let i = 0; i < data.size; i++) expect(data.key(i)).toBe(String(i));
    expect(keys).toHaveBeenCalledTimes(1);
    data.set("0", "next");
    expect(data.key(0)).toBe("0");
    expect(keys).toHaveBeenCalledTimes(1);
    data.delete("0");
    data.set("new", "v");
    expect(data.key(0)).toBe("1");
    expect(data.key(1023)).toBe("new");
    expect(keys).toHaveBeenCalledTimes(2);
  });
});
