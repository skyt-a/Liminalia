import { describe, expect, it } from "vitest";
import { StageControls, stageKey, type KeyValueStore } from "../src/client/model/stage-controls.ts";

class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

/** 読み書き時に常に例外を投げるモックストレージ（localStorage が利用できない環境の再現）。 */
const broken: KeyValueStore = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

const press = (key: string, mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }> = {}) => ({
  key,
  metaKey: !!mods.meta,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
});

describe("舞台の操作", () => {
  it("既定は動いていて音あり・元の大きさ", () => {
    const c = new StageControls(new MemoryStore());
    expect({ paused: c.paused, muted: c.muted, large: c.large }).toEqual({ paused: false, muted: false, large: false });
  });

  it("消音を初期値にしても利用者が解除した設定を優先する", () => {
    const store = new MemoryStore();
    const c = new StageControls(store, true);
    expect(c.muted).toBe(true);
    expect(c.toggle("muted")).toBe(false);
    expect(new StageControls(store, true).muted).toBe(false);
    expect(new StageControls(broken, true).muted).toBe(true);
    expect(new StageControls(null, true).muted).toBe(true);
  });

  it("切り替えると切り替えた後の値を返す", () => {
    const c = new StageControls(new MemoryStore());
    expect(c.toggle("paused")).toBe(true);
    expect(c.toggle("paused")).toBe(false);
    expect(c.toggle("muted")).toBe(true);
    expect(c.muted).toBe(true);
  });

  it("音を消す・大きくは覚え、開き直しても保つ。止めるは覚えない", () => {
    const store = new MemoryStore();
    const c = new StageControls(store);
    c.toggle("muted");
    c.toggle("large");
    c.toggle("paused");
    const again = new StageControls(store);
    expect({ paused: again.paused, muted: again.muted, large: again.large }).toEqual({ paused: false, muted: true, large: true });
    again.toggle("muted");
    expect(new StageControls(store).muted).toBe(false);
    expect([...store.data.keys()].sort()).toEqual(["liminalia.studio.stageLarge", "liminalia.studio.stageMuted"]);
  });

  it("追従は既定で切れていて、入れたら覚える", () => {
    const store = new MemoryStore();
    const c = new StageControls(store);
    expect(c.follow).toBe(false);
    expect(c.toggle("follow")).toBe(true);
    expect(new StageControls(store).follow).toBe(true);
    expect(store.data.get("liminalia.studio.stageFollow")).toBe("1");
  });

  it("覚えられない環境でも切り替わる", () => {
    const c = new StageControls(broken);
    expect(c.muted).toBe(false);
    expect(c.toggle("muted")).toBe(true);
    expect(c.muted).toBe(true);
    const none = new StageControls(null);
    expect(none.toggle("large")).toBe(true);
  });

  it("キー: ⌘⇧P・⌘⇧M・⌘⇧B・⌘⇧Enter（Ctrl でも）", () => {
    expect(stageKey(press("P", { meta: true, shift: true }))).toBe("pause");
    expect(stageKey(press("m", { ctrl: true, shift: true }))).toBe("mute");
    expect(stageKey(press("B", { meta: true, shift: true }))).toBe("large");
    expect(stageKey(press("Enter", { meta: true, shift: true }))).toBe("fullscreen");
    expect(stageKey(press("J", { meta: true, shift: true }))).toBe("follow");
    expect(stageKey(press("j", { ctrl: true, shift: true }))).toBe("follow");
  });

  it("キー: 画面のほかのキーとはぶつからない", () => {
    // ⌘P（開く）、⌘S（保存）、⌘⇧F（検索）、⌘1、⌘0、⌘⇧K（行削除）、⌘⇧L（同一語選択）などのエディタショートカットと競合しない
    for (const [key, shift] of [["p", false], ["s", false], ["f", true], ["1", false], ["0", false], ["k", true], ["l", true], ["Enter", false], ["m", false], ["j", false]] as const) {
      expect(stageKey(press(key, { meta: true, shift }))).toBeNull();
    }
    expect(stageKey(press("p", { shift: true }))).toBeNull();
    expect(stageKey(press("p", { meta: true, shift: true, alt: true }))).toBeNull();
  });
});
