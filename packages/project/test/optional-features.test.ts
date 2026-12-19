import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  enabledFeaturesFromPlugins,
  isStdCommandEnabled,
  OPTIONAL_CLI_COMMANDS,
  OPTIONAL_STD_COMMANDS,
  OPTIONAL_STUDIO_VIEWS,
  RETIRED_BUILTIN_PLUGINS,
} from "../src/index.ts";

describe("標準機能への統合", () => {
  it("標準コマンド、Studio の組み込み画面、CLI サブコマンドはすべてプラグイン不要で有効になる", () => {
    expect(OPTIONAL_STD_COMMANDS).toEqual({});
    expect(OPTIONAL_STUDIO_VIEWS).toEqual({});
    expect(OPTIONAL_CLI_COMMANDS).toEqual({});
    expect(isStdCommandEnabled("investigate", "minimal", new Set())).toBe(true);
    expect(isStdCommandEnabled("speedlines", "minimal", new Set())).toBe(true);
  });

  it("本体へ統合済みの旧公式プラグイン 16 本が登録されており、現行の公式プラグインは含まれない", () => {
    expect(RETIRED_BUILTIN_PLUGINS.size).toBe(16);
    expect(RETIRED_BUILTIN_PLUGINS.has("std-adventure")).toBe(true);
    expect(RETIRED_BUILTIN_PLUGINS.has("live2d")).toBe(false);
    expect(RETIRED_BUILTIN_PLUGINS.has("spine")).toBe(false);
    expect(RETIRED_BUILTIN_PLUGINS.has("remote-connect")).toBe(false);
  });
});

describe("機能トークンの集め方", () => {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-optional-features-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const plugin = (name: string, pkg: object): string => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "package.json"), JSON.stringify(pkg));
    return path;
  };

  it("liminalia.enables の機能トークンを集め、重ねて並べる", () => {
    const a = plugin("a", { name: "a", liminalia: { enables: ["studio:timeline", " std:hud "] } });
    const b = plugin("b", { name: "b", liminalia: { enables: ["studio:timeline", ""] } });
    expect(enabledFeaturesFromPlugins([a, b, join(dir, "missing")])).toEqual(["std:hud", "studio:timeline"]);
  });
});
