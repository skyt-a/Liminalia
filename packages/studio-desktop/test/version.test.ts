import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkWindowsAppVersion, engineVersion, stampEngineVersion } from "../scripts/package.ts";

/** デスクトップ版 Studio のバージョン管理テスト。既定ではエンジンのバージョンを使い、--version 指定時は同梱エンジンのバージョンも揃える。 */

const dir = mkdtempSync(join(tmpdir(), "liminalia-studio-version-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

describe("制作アプリの版", () => {
  it("Windows 版の更新で照合するアプリ情報が、公開する版と完全に一致する", () => {
    const folder = join(dir, "windows");
    const resources = join(folder, "resources/app");
    mkdirSync(resources, { recursive: true });
    const pkg = join(resources, "package.json");
    writeFileSync(pkg, JSON.stringify({ name: "liminalia-studio", version: "0.7.0.0" }));
    expect(() => checkWindowsAppVersion(folder, "0.7.0")).toThrow();
    writeFileSync(pkg, JSON.stringify({ name: "liminalia-studio", version: "0.7.0" }));
    expect(() => checkWindowsAppVersion(folder, "0.7.0")).not.toThrow();
  });

  it("既定の版は、リポジトリ直下の package.json のエンジンの版（制作アプリの package.json と同じ）", () => {
    const root = resolve(import.meta.dirname, "../../..");
    expect(engineVersion()).toBe(json(join(root, "package.json")).version);
    expect(json(join(root, "packages/studio-desktop/package.json")).version).toBe(engineVersion());
    expect(json(join(root, "packages/cli/package.json")).version).toBe(engineVersion());
  });

  it("写したエンジンのパッケージの version を、アプリの版にそろえる（ほかの項目は変えない）", () => {
    const modules = join(dir, "node_modules/@liminalia");
    for (const name of ["cli", "project"]) {
      mkdirSync(join(modules, name), { recursive: true });
      writeFileSync(join(modules, name, "package.json"), JSON.stringify({ name: `@liminalia/${name}`, version: "0.1.17", type: "module", dependencies: { "@liminalia/lang": "0.1.17" } }));
    }
    // package.json を持たないディレクトリ（デスクトップ書き出し用ランタイム desktop/）は書き換えない
    mkdirSync(join(modules, "desktop"));
    expect(stampEngineVersion(modules, "0.1.18")).toBe(2);
    expect(json(join(modules, "cli/package.json"))).toEqual({ name: "@liminalia/cli", version: "0.1.18", type: "module", dependencies: { "@liminalia/lang": "0.1.17" } });
    expect(stampEngineVersion(modules, "0.1.18")).toBe(0);
    expect(stampEngineVersion(join(dir, "missing"), "0.1.18")).toBe(0);
  });
});
