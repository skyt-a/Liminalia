import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installSteamPlugin, stageSteamPlugin, steamPlugin, steamPluginInstalled } from "../src/steam-plugin.ts";
import { afterEach, describe, expect, it } from "vitest";
import { steamFor } from "../src/commands/build.ts";

describe("書き出しの Steam の版（--steam）", () => {
  const steam = { appId: 100, achievements: { a: "ACH_A" }, variants: { demo: 200, global: 300 } };
  afterEach(() => {
    delete process.env.LIMINALIA_STEAM;
  });

  it("省くと既定の App ID、名前なら variants、数字ならその App ID、off ならつながない", () => {
    expect(steamFor(steam, undefined)).toEqual({ appId: 100, achievements: { a: "ACH_A" } });
    expect(steamFor(steam, "demo")).toEqual({ appId: 200, achievements: { a: "ACH_A" } });
    expect(steamFor(steam, "480")).toEqual({ appId: 480, achievements: { a: "ACH_A" } });
    expect(steamFor(steam, "off")).toBeNull();
    expect(steamFor(undefined, undefined)).toBeNull();
    expect(() => steamFor(steam, "beta")).toThrow(/Steam のエディション設定に beta がありません/);
  });

  it("配信のみでも版の App ID は保持し、off だけが Steam 向けでない版になる", () => {
    const project = { ...steam, integration: false };
    expect(steamFor(project, "demo")).toMatchObject({ appId: 200, integration: false });
    expect(steamFor(project, "480")).toMatchObject({ appId: 480, integration: false });
    expect(steamFor(project, "off")).toBeNull();
  });

  it("未導入や改変されたファイルを判別し、未確認のアーカイブを展開しない", async () => {
    const dir = mkdtempSync(join(tmpdir(), "steam-plugin-"));
    try {
      const file = join(dir, "plugin.tgz");
      const env = { LIMINALIA_STEAMWORKS_ARCHIVE: file };
      expect(steamPlugin(env)).toBeNull();
      const data = Buffer.alloc(3149968);
      writeFileSync(file, data);
      expect(steamPluginInstalled(env)).toBe(false);
      await expect(installSteamPlugin(file)).rejects.toThrow(/steamworks/);
      expect(() => stageSteamPlugin(dir, "win32", data)).toThrow(/steamworks/);
      expect(existsSync(join(dir, "node_modules/steamworks.js/index.js"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("環境変数 LIMINALIA_STEAM でも選べる（引数が優先）", () => {
    process.env.LIMINALIA_STEAM = "global";
    expect(steamFor(steam, undefined)?.appId).toBe(300);
    expect(steamFor(steam, "demo")?.appId).toBe(200);
  });
});
