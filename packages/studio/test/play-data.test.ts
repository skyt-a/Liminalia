import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clearPlayData, PLAY_CHANNEL, PLAY_DB, PLAY_DB_STORE, PLAY_JOURNAL, type PlayDataStores } from "@liminalia/web/play-data";

/** テストプレイ用セーブデータの一括消去処理（Studio の「…」メニューおよび ⌘K）のテスト。 */

function memoryStorage(entries: Record<string, string>): PlayDataStores["local"] & { data: Map<string, string> } {
  const data = new Map(Object.entries(entries));
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("テストプレイのセーブデータの削除", () => {
  it("このプロジェクトの鍵だけを IndexedDB と localStorage と書き終わらなかった分から消し、開いているテストプレイに知らせる", async () => {
    const idb = new Map([
      ["liminalia:game:slot:1", "{}"],
      ["liminalia:game:read", "[]"],
      ["liminalia:other:slot:1", "{}"],
    ]);
    let closed = false;
    const local = memoryStorage({
      "liminalia.studio.language": "ja",
      "liminalia:game:config": "{}",
      "liminalia:gamex:config": "{}",
      [PLAY_JOURNAL]: JSON.stringify({ "liminalia:game:system": "{}", "liminalia:other:read": "[]" }),
    });
    const posted: string[] = [];
    const n = await clearPlayData("game", {
      idb: { keys: async () => [...idb.keys()], remove: async (keys) => keys.forEach((k) => idb.delete(k)), close: () => void (closed = true) },
      local,
      post: (m) => posted.push(m.key),
    });
    expect(n).toBe(4);
    expect([...idb.keys()]).toEqual(["liminalia:other:slot:1"]);
    expect(closed).toBe(true);
    expect([...local.data.keys()].sort()).toEqual([PLAY_JOURNAL, "liminalia.studio.language", "liminalia:gamex:config"].sort());
    expect(JSON.parse(local.data.get(PLAY_JOURNAL)!)).toEqual({ "liminalia:other:read": "[]" });
    expect(posted.sort()).toEqual(["liminalia:game:config", "liminalia:game:read", "liminalia:game:slot:1", "liminalia:game:system"]);
  });

  it("何も無ければ 0 を返し、書き終わらなかった分が空になれば鍵ごと消す", async () => {
    const local = memoryStorage({ [PLAY_JOURNAL]: JSON.stringify({ "liminalia:game:read": "[]" }) });
    expect(await clearPlayData("game", { idb: null, local, post: () => undefined })).toBe(1);
    expect(local.data.has(PLAY_JOURNAL)).toBe(false);
    expect(await clearPlayData("game", { idb: null, local: null, post: () => undefined })).toBe(0);
  });

  it("置き場所の名前はプレイヤー（web の system/idb-store.ts）と同じ", () => {
    const web = readFileSync(join(import.meta.dirname, "../../web/src/system/idb-store.ts"), "utf8");
    expect(web).toContain(`const DB_NAME = "${PLAY_DB}";`);
    expect(web).toContain(`const DB_STORE = "${PLAY_DB_STORE}";`);
    expect(web).toContain(`export const JOURNAL = "${PLAY_JOURNAL}";`);
    expect(web).toContain(`const CHANNEL = "${PLAY_CHANNEL}";`);
  });
});
