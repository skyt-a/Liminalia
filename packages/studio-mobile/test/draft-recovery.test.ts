import { describe, expect, it } from "vitest";
import { draftKeys, savedDrafts, UnsavedBackups } from "../../studio/src/client/unsaved-backup.ts";

function memory() {
  const items = new Map<string, string>();
  return {
    get length() { return items.size; },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  };
}

describe("フォルダ別の原稿の控え", () => {
  it("作品 ID とファイル名が同じでも、別フォルダの保存や削除を混ぜない", () => {
    const local = memory();
    const first = new UnsavedBackups("project", local, "a");
    const other = new UnsavedBackups("project", local, "b");
    first.save("start", "first", "same");
    expect(other.load("start")).toBeNull();
    expect(other.files()).toEqual([]);
    other.save("start", "second", "same");
    other.clear("start");
    expect(first.load("start")?.text).toBe("first");
    expect(first.files()).toEqual(["start"]);
  });

  it("旧形式は控えの画面から読み取れるが、作品を開いても自動適用・削除しない", () => {
    const local = memory();
    const old = new UnsavedBackups("project", local);
    old.save("start", "old draft", "same");
    const now = new UnsavedBackups("project", local, "a");
    expect(now.load("start")).toBeNull();
    now.clear("start");
    expect(savedDrafts(local)).toMatchObject([{ label: "project:start", text: "old draft", legacy: true }]);
    expect(old.load("start")?.text).toBe("old draft");
  });

  it("読取専用の一覧は他の設定を表示せず、壊れた項目も消さない", () => {
    const local = memory();
    local.setItem("unrelated", "settings");
    local.setItem("liminalia.studio.unsaved:broken", "{");
    new UnsavedBackups("project", local, "a").save("end", "draft", "base", true);
    expect(draftKeys(local)).toHaveLength(2);
    expect(savedDrafts(local)).toMatchObject([{ label: "project:end", text: "draft", legacy: false }]);
    expect(local.length).toBe(3);
  });
});
