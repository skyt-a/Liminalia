import { describe, expect, it } from "vitest";
import { SCREEN_CATALOG } from "../../web/src/system/screen-catalog.ts";
import type { WebPlugin } from "../../web/src/plugin.ts";
import { replacedScreens } from "../../web/src/ui-probe.ts";

/**
 * ゲーム設定画面の「差し替えた画面」バッジ判定（../../web/src/ui-probe.ts の replacedScreens）が、プラグインの画面差し替えフック定義と一致していることを検証するテスト。
 * 標準画面カタログ（screen-catalog.ts、plugin.ts の StandardScreens と整合済み）の screens.* エントリと突き合わせる。
 */
describe("差し替えた画面の知らせ", () => {
  /** 標準画面カタログに登録されている screens.* の画面識別子一覧（choice など）。 */
  const screens = [...new Set(SCREEN_CATALOG.flatMap((e) => e.replace).filter((r) => r.startsWith("screens.")).map((r) => r.slice("screens.".length)))].sort();

  it("screens のどの口を差し替えても、その画面を差し替えたと知らせる", () => {
    expect(screens.length).toBeGreaterThan(10);
    const plugin = { name: "look", screens: Object.fromEntries(screens.map((k) => [k, () => undefined])) } as unknown as WebPlugin;
    const out = replacedScreens([plugin]);
    expect(screens.filter((k) => out[k as keyof typeof out] !== "look")).toEqual([]);
  });

  it("差し替えを知らせる画面には、どれもゲームの設定のまとまりの札が付く", async () => {
    const { SECTION_SCREENS } = await import("../src/client/game-view.tsx");
    const shown = new Set(Object.values(SECTION_SCREENS).flat());
    const all = Object.keys(replacedScreens([{ name: "all", system: true, title: () => undefined, splash: async () => undefined, screens: Object.fromEntries(screens.map((k) => [k, () => undefined])), extensions: { text: { glyph: () => undefined } } } as unknown as WebPlugin]));
    expect(all.filter((k) => !shown.has(k as never)).sort()).toEqual([]);
  });
});
