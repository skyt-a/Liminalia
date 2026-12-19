import { describe, expect, it } from "vitest";
import type { LoadedPlugins, PluginBundle, PluginsInfo } from "../src/protocol.ts";
import { pluginUpdate } from "../src/app/plugin-session.ts";
import { pluginAsset, shareCheck } from "../src/sw/plugin-use.ts";

describe("使用するプラグインの版", () => {
  it("サーバーごとに進行中の照合だけ共有し、終了後は再検査する", async () => {
    let checks = 0;
    const verify = shareCheck(async (_server: object) => ++checks);
    const first = {};
    const second = {};
    expect(await Promise.all([verify(first), verify(first), verify(second)])).toEqual([1, 1, 2]);
    expect(await verify(first)).toBe(3);
  });

  it("照合に失敗した場合も次の読み取りは新たに行う", async () => {
    let checks = 0;
    const verify = shareCheck(async (_server: object) => {
      if (!checks++) throw new Error("再試行");
      return true;
    });
    const source = {};
    expect(await verify(source).catch(() => false)).toBe(false);
    expect(await verify(source)).toBe(true);
  });

  it("現在の許可の JS と CSS を別の版や版指定のない画面へ配らない", () => {
    const bundle: PluginBundle = { stamp: "approved", inputs: [], commands: "", studio: "", web: "", css: "a{}" };
    expect(pluginAsset(bundle, "approved")).toBe(bundle);
    expect(pluginAsset(bundle, "older")).toBeNull();
    expect(pluginAsset(bundle, null)).toBeNull();
    expect(pluginAsset(null, "approved")).toBeNull();
  });

  it("同じ版の再構築と、開き直し・許可の取り消しを区別する", () => {
    const loaded: LoadedPlugins = { folderSession: "a", stamp: "one", active: true, css: false };
    const current: PluginsInfo = { folderSession: "a", stamp: "one", built: false, consent: true, plugins: [], outside: [] };
    expect(pluginUpdate(loaded, current)).toBeNull();
    expect(pluginUpdate(loaded, { ...current, consent: false })).toBe("plugins");
    expect(pluginUpdate(loaded, { ...current, stamp: "two" })).toBe("plugins");
    expect(pluginUpdate(loaded, { ...current, folderSession: "b" })).toBe("folder");
    expect(pluginUpdate({ ...loaded, stamp: null, active: false }, { ...current, consent: null })).toBeNull();
  });
});
