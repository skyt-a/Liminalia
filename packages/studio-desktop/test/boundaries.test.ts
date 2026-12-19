import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * パッケージ間の依存境界テスト:
 * 1. エクスポートされるゲームに含まれるパッケージ群（lang, runtime, web, std, sdk, desktop）が studio-desktop や不要な外部依存を持たず、`lim build` が `packages/desktop` のランタイムシェルのみを使用すること
 * 2. デスクトップ版 Studio のメインプロセス（src/main）がエンジン本体を直接 import せず、ワーカープロセス分離を維持していること
 */

const ROOT = resolve(import.meta.dirname, "../../..");
const GAME_PACKAGES = ["lang", "runtime", "web", "std", "sdk"];

function sources(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(ts|mts|js|mjs|cjs|html)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("制作アプリとゲームの境目", () => {
  it("ゲームの部品は制作アプリに依存しない", () => {
    for (const name of GAME_PACKAGES) {
      const pkg = JSON.parse(readFileSync(join(ROOT, "packages", name, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
      expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }), name).not.toContain("@liminalia/studio-desktop");
    }
    const files = [...GAME_PACKAGES.map((n) => join(ROOT, "packages", n)), join(ROOT, "packages/desktop")].flatMap((d) => sources(d)).filter((f) => !f.includes("node_modules"));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) => /studio-desktop/.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });

  it("lim build のデスクトップ版は packages/desktop の殻だけを入れる", () => {
    const build = [join(ROOT, "packages/cli/src/commands/build.ts"), ...sources(join(ROOT, "packages/cli/src/commands/build"))].map((f) => readFileSync(f, "utf8")).join("\n");
    expect(build).toContain("const desktop = desktopDir();");
    expect(build).not.toMatch(/studio-desktop/);
    // デスクトップゲーム用ランタイムシェルの解決先は cli 配下（npm 配布時）または ../desktop（モノレポ・Studio 同梱時）のみ
    const paths = readFileSync(join(ROOT, "packages/cli/src/engine-paths.ts"), "utf8");
    expect(paths).toContain('join(CLI_ROOT, "desktop")');
    expect(paths).toContain('resolve(CLI_ROOT, "../desktop")');
    expect(paths).not.toMatch(/studio-desktop/);
  });

  it("制作アプリのメインのプロセスはエンジンを読まない（エンジンは別のプロセスで動かす）", () => {
    const main = sources(join(import.meta.dirname, "../src/main"));
    // 他モジュールへ推移依存しない軽量な型・定数・単一ファイルヘルパー（protocol, project-look, file-names, playtest-drive, serve-folder, steam-plugin）のみ直接参照を許可
    const offenders = main.filter((f) => /from "@liminalia\/(?!studio\/protocol"|studio\/project-look"|project\/file-names"|cli\/src\/(?:playtest-drive|serve-folder|steam-plugin)\.ts")/.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
    // Steam の追加は Node の標準モジュールだけを使い、エンジンやネイティブの連携モジュールを読み込まない。
    expect(readFileSync(join(ROOT, "packages/cli/src/steam-plugin.ts"), "utf8")).not.toMatch(/(?:from |import\(|require\()["'](?!node:)/);
    // playtest-drive.ts が外部モジュールを import するとメインプロセスにエンジン依存が引き込まれるため、import 文を持たないことを検証
    expect(readFileSync(join(ROOT, "packages/cli/src/playtest-drive.ts"), "utf8")).not.toMatch(/^\s*import\s/m);
    // カバー・冒頭行抽出ヘルパー（スマホ版ランチャーとも共有）も外部 import を持たないことを検証
    expect(readFileSync(join(ROOT, "packages/studio/src/project-look.ts"), "utf8")).not.toMatch(/^\s*import\s/m);
  });
});
