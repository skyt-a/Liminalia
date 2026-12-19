import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { englishDiagnostic } from "@liminalia/lang";
import { loadProject } from "../src/index.ts";
import { projectCode, projectCodeLine, RESTRICTED_PLUGIN_MESSAGE, restrictedFromEnv } from "../src/trust.ts";

/** プロジェクトに含まれる実行コード一覧（lim new --from の確認表示用）と、明示指定時の制限モード読み込みのテスト。 */

let work: string;
const config = (extra: Record<string, unknown> = {}) => ({ id: "t", title: "T", entry: "start", ...extra });

function project(name: string, extra: Record<string, unknown> = {}): string {
  const root = join(work, name);
  mkdirSync(join(root, "scenario"), { recursive: true });
  writeFileSync(join(root, "liminalia.json"), JSON.stringify(config(extra)));
  writeFileSync(join(root, "scenario", "start.lim"), "こんにちは\n");
  return root;
}

function plugin(root: string, name: string, exports: Record<string, string>): void {
  const dir = join(root, "plugins", name);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, type: "module", exports }));
  // 読み込まれたらマーカーファイルを書き出す（制限モードでは実行されないことを検証するため）
  writeFileSync(join(dir, "src", "commands.js"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "ran.txt"))}, "ran");\nexport default { name: ${JSON.stringify(name)}, commands: [] };\n`);
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-trust-"));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("作品を開くと動くもの", () => {
  it("プラグインとその入口、署名と包むコマンド、店の口、取り込みの設定を並べる（Git のフックは数えない）", () => {
    const root = project("a", {
      plugins: ["./plugins/mine"],
      import: { tyrano: { source: "../x", profile: "./plugins/profile" } },
      build: { windows: { sign: { command: ["jsign", "{file}"] }, wrap: ["drm", "{file}"] }, store: { desktop: { module: "plugins/gog/store.cjs" } } },
    });
    plugin(root, "mine", { "./commands": "./src/commands.js", "./web": "./src/web.js" });
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    const code = projectCode(root);
    expect(code.map((c) => c.kind)).toEqual(["plugin", "plugin", "sign", "wrap", "store"]);
    expect(projectCodeLine(code[0]!)).toBe("プラグイン ./plugins/mine（独自の命令、描画）");
    expect(projectCodeLine(code[0]!, "en")).toBe("Plugin ./plugins/mine (custom commands, rendering)");
    expect(projectCodeLine(code[2]!)).toBe("Windows 版の署名のコマンド: jsign {file}");
  });

  it("コードの無い作品（ひな形のまま）は空", () => {
    expect(projectCode(project("b"))).toEqual([]);
  });
});

describe("制限付きで読む", () => {
  it("LIMINALIA_RESTRICTED=1 のときだけ（作品を開くたびに信頼を尋ねたり覚えたりはしない）", () => {
    expect(restrictedFromEnv({})).toBe(false);
    expect(restrictedFromEnv({ LIMINALIA_RESTRICTED: "1" })).toBe(true);
    expect(restrictedFromEnv({ LIMINALIA_RESTRICTED: "0" })).toBe(false);
    // 旧バージョンの Studio が設定していた LIMINALIA_REQUIRE_TRUST は無視する
    expect(restrictedFromEnv({ LIMINALIA_REQUIRE_TRUST: "1" })).toBe(false);
  });

  it("制限付きの loadProject はプラグインを読まず、帯に出す理由を残す", () => {
    const root = project("a", { plugins: ["./plugins/mine"] });
    plugin(root, "mine", { "./commands": "./src/commands.js" });
    const p = loadProject(root, { skipBrokenPlugins: true, restricted: true });
    expect(p.restricted).toBe(true);
    expect(p.plugins).toHaveLength(1);
    expect(p.pluginErrors).toEqual([{ spec: "./plugins/mine", message: RESTRICTED_PLUGIN_MESSAGE, restricted: true }]);
    const free = loadProject(root, { skipBrokenPlugins: true });
    expect(free.restricted).toBeUndefined();
    expect(free.plugins).toHaveLength(2);
  });

  it("制限付きでは、作品の外（..、絶対パス、外へのリンク）を指す paths.* を既定の場所に戻して知らせる。制限なしは書いたとおり", () => {
    const outside = join(work, "outside");
    mkdirSync(outside);
    const paths = { lang: "../..", assets: outside, data: "linked", scenario: "story", cast: "./cast.json" };
    const root = project("a", { paths });
    // パス名はプロジェクト内だが実体が外部を指すシンボリックリンク
    symlinkSync(outside, join(root, "linked"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const p = loadProject(root, { restricted: true });
    warn.mockRestore();
    expect(p.paths.lang).toBe(join(root, "lang"));
    expect(p.paths.assets).toBe(join(root, "assets"));
    expect(p.paths.data).toBe(join(root, "data"));
    // プロジェクト内を指すパスはそのまま維持される
    expect(p.paths.scenario).toBe(join(root, "story"));
    expect(p.paths.cast).toBe(join(root, "cast.json"));
    expect(p.problems?.map((d) => [d.severity, d.code, d.message])).toEqual([
      ["warning", "bad-config", `liminalia.json の paths.assets ${JSON.stringify(outside)} は作品のフォルダの外を指すので、制限付きでは既定の場所 assets を使います`],
      ["warning", "bad-config", 'liminalia.json の paths.data "linked" は作品のフォルダの外を指すので、制限付きでは既定の場所 data を使います'],
      ["warning", "bad-config", 'liminalia.json の paths.lang "../.." は作品のフォルダの外を指すので、制限付きでは既定の場所 lang を使います'],
    ]);
    expect(englishDiagnostic(p.problems![2]!).message).toBe('paths.lang "../.." in liminalia.json points outside the project folder, so restricted mode uses the default location lang');
    const free = loadProject(root);
    expect(free.paths.lang).toBe(resolve(root, "../.."));
    expect(free.paths.assets).toBe(outside);
    expect(free.paths.data).toBe(join(root, "linked"));
    expect(free.problems).toBeUndefined();
  });
});
