import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { packageName } from "../bin/hooks.mjs";
import { CLI_ROOT, desktopDir, electronVersion, installedFromPackage, nodeEngines, webDir } from "../src/engine-paths.ts";

/** CLI から参照するエンジン各ディレクトリのパス解決テスト（モノレポ、デスクトップ版 Studio、npm パッケージ版のいずれでも解決できること。npm パッケージ構成は scripts/npm-pack.mjs 参照）。 */

const repo = resolve(import.meta.dirname, "../../..");

describe("エンジンの場所", () => {
  it("このリポジトリでは cli の隣の desktop と web を使う", () => {
    expect(CLI_ROOT).toBe(join(repo, "packages/cli"));
    expect(desktopDir()).toBe(join(repo, "packages/desktop"));
    expect(existsSync(join(desktopDir(), "update.cjs"))).toBe(true);
    expect(webDir()).toBe(join(repo, "packages/web"));
    expect(installedFromPackage()).toBe(false);
    // モノレポ環境では公式プラグイン一覧をリポジトリ直下の catalog/ から読む（cli 配下の plugins/ は npm 配布パッケージにのみ存在する）
  });

  it("Node の版は直下の package.json の engines、Electron の版は electron のパッケージから", () => {
    expect(nodeEngines()).toBe((JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { engines: { node: string } }).engines.node);
    expect(electronVersion()).toBe((JSON.parse(readFileSync(join(repo, "node_modules/electron/package.json"), "utf8")) as { version: string }).version);
  });

  it("lim の読み込みの口は、パッケージの名前で lim の依存かを見る", () => {
    expect(packageName("vite")).toBe("vite");
    expect(packageName("vite/dist/node/index.js")).toBe("vite");
    expect(packageName("@liminalia/web/pwa-icons")).toBe("@liminalia/web");
    expect(packageName("./a.ts")).toBeNull();
    expect(packageName("node:fs")).toBeNull();
    expect(packageName("file:///a.mjs")).toBeNull();
    expect(packageName("C:\\a.mjs")).toBeNull();
  });
});
