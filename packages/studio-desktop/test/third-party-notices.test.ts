import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyPackage } from "../scripts/package.ts";
import { appPackages, LICENSE_FALLBACKS, mitText, packageDirsUnder, readPackageNotice, renderAppNotices } from "../scripts/third-party-notices.ts";

// デスクトップ版 Studio に同梱するサードパーティ製パッケージのライセンス一覧（Resources/app/THIRD-PARTY-NOTICES.txt）を、アプリの node_modules と esbuild の metafile から生成するテスト

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "lim-studio-notices-"));
  dirs.push(root);
  return root;
}

function fakePackage(root: string, rel: string, pkg: Record<string, unknown>, files: Record<string, string> = {}): string {
  const dir = join(root, rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe("制作アプリに入れる署名用パッケージ", () => {
  it.each(["signtool.exe", "SignTool.exe"])("%s を除外し、モジュールとライセンスを残す", (name) => {
    const root = tempRoot();
    const source = fakePackage(root, "node_modules/@electron/windows-sign", { name: "@electron/windows-sign", version: "2.1.0", license: "BSD-2-Clause" }, { LICENSE: "BSD text", "index.js": "export {}" });
    const dest = join(root, "app/node_modules/@electron/windows-sign");
    mkdirSync(join(source, "vendor"));
    writeFileSync(join(source, "vendor", name), "tool");
    writeFileSync(join(source, "vendor/other.exe"), "other");

    copyPackage(source, dest);

    expect(existsSync(join(dest, "vendor", name))).toBe(false);
    expect(readFileSync(join(source, "vendor", name), "utf8")).toBe("tool");
    expect(readFileSync(join(dest, "vendor/other.exe"), "utf8")).toBe("other");
    expect(readFileSync(join(dest, "index.js"), "utf8")).toBe("export {}");
    expect(readPackageNotice(dest)).toMatchObject({ name: "@electron/windows-sign", license: "BSD-2-Clause", text: "BSD text" });
  });
});

describe("packageDirsUnder", () => {
  it("スコープつきと入れ子の node_modules のパッケージも拾い、. で始まるものは見ない", () => {
    const root = tempRoot();
    const modules = join(root, "node_modules");
    fakePackage(root, "node_modules/a", { name: "a", version: "1.0.0" });
    fakePackage(root, "node_modules/@s/b", { name: "@s/b", version: "1.0.0" });
    fakePackage(root, "node_modules/a/node_modules/c", { name: "c", version: "1.0.0" });
    fakePackage(root, "node_modules/.cache/d", { name: "d", version: "1.0.0" });
    expect(
      packageDirsUnder(modules)
        .map((d) => d.slice(modules.length + 1))
        .sort(),
    ).toEqual(["@s/b", "a", "a/node_modules/c"].map((p) => join(...p.split("/"))));
  });
});

describe("readPackageNotice", () => {
  it("LICENSE のファイルがあればその文を使う", () => {
    const root = tempRoot();
    const dir = fakePackage(root, "node_modules/x", { name: "x", version: "1.2.3", license: "ISC" }, { LICENSE: "Copyright (c) X\nISC text\n" });
    expect(readPackageNotice(dir)).toEqual({ name: "x", version: "1.2.3", license: "ISC", text: "Copyright (c) X\nISC text" });
  });

  it("solid-js と @solidjs/web は LICENSE が無いので、上流の著作権の行を MIT License の文に入れて補う", () => {
    const root = tempRoot();
    for (const name of ["solid-js", "@solidjs/web", "@solidjs/compiler", "@solidjs/compiler-win32-x64-msvc"]) {
      const dir = fakePackage(root, `node_modules/${name}`, { name, version: "2.0.3", license: "MIT", author: "Ryan Carniato" });
      const p = readPackageNotice(dir);
      expect(p.text).toContain("Copyright (c) 2016-2025 Ryan Carniato");
      expect(p.text).toContain("Permission is hereby granted, free of charge");
    }
  });

  it("OS と CPU ごとの実行ファイルのパッケージは、本体のパッケージの LICENSE を借りる（Windows と Intel の Mac の分も）", () => {
    const root = tempRoot();
    fakePackage(root, "node_modules/esbuild", { name: "esbuild", version: "0.28.2", license: "MIT" }, { "LICENSE.md": "MIT License\n\nCopyright (c) 2020 Evan Wallace" });
    fakePackage(root, "node_modules/rolldown", { name: "rolldown", version: "1.2.19", license: "MIT" }, { LICENSE: "Copyright (c) 2024-present VoidZero Inc. & Contributors" });
    for (const name of ["@esbuild/darwin-arm64", "@esbuild/darwin-x64", "@esbuild/win32-x64"]) {
      const dir = fakePackage(root, `node_modules/${name}`, { name, version: "0.28.2", license: "MIT" });
      expect(readPackageNotice(dir).text).toContain("Evan Wallace");
    }
    // ネストした node_modules 配下に配置されていても親パッケージのライセンスを参照する
    const nested = fakePackage(root, "node_modules/esbuild/node_modules/@esbuild/win32-x64", { name: "@esbuild/win32-x64", version: "0.28.2", license: "MIT" });
    expect(readPackageNotice(nested).text).toContain("Evan Wallace");
    for (const name of ["@rolldown/binding-darwin-x64", "@rolldown/binding-win32-x64-msvc"]) {
      const dir = fakePackage(root, `node_modules/${name}`, { name, version: "1.2.19", license: "MIT" });
      expect(readPackageNotice(dir).text).toContain("VoidZero");
    }
  });

  it("借りる先が無い、補いの表と license が食い違う、補い方が無い部品は止める", () => {
    const root = tempRoot();
    const lone = fakePackage(root, "node_modules/@esbuild/linux-x64", { name: "@esbuild/linux-x64", version: "0.28.2", license: "MIT" });
    expect(() => readPackageNotice(lone)).toThrow(/esbuild/);
    const changed = fakePackage(root, "node_modules/solid-js", { name: "solid-js", version: "3.0.0", license: "Apache-2.0" });
    expect(() => readPackageNotice(changed)).toThrow(/Apache-2\.0/);
    const unknown = fakePackage(root, "node_modules/no-license", { name: "no-license", version: "1.0.0", license: "MIT", author: "Someone" });
    expect(() => readPackageNotice(unknown)).toThrow(/no-license@1\.0\.0/);
  });

  it("@napi-rs/wasm-runtime は上流の LICENSE の二つの MIT License を並べる", () => {
    const entry = LICENSE_FALLBACKS.find((f) => f.name.test("@napi-rs/wasm-runtime"));
    expect(entry?.mit).toHaveLength(2);
    expect(mitText(entry!.mit!).match(/^MIT License$/gm)).toHaveLength(2);
  });
});

describe("appPackages と renderAppNotices", () => {
  it.each(["lightningcss", "lightningcss-darwin-arm64", "lightningcss-darwin-x64", "lightningcss-win32-x64-msvc"])("%s の対応ソースをライセンスとともに示す", (name) => {
    const pkg = { name, version: "1.33.0", license: "MPL-2.0", text: "MPL text" };
    const text = renderAppNotices([pkg]);
    expect(text).toContain("https://github.com/parcel-bundler/lightningcss/tree/1d680fa14e9a089c92dc0929f869d6757ae91c30");
    expect(text).toContain("MPL text");
    expect(() => renderAppNotices([{ ...pkg, version: "1.34.0" }])).toThrow(/ソース入手先/);
  });

  it("node_modules の部品と束ねた部品を一つずつ名前の順に並べ、自分の部品は入れない", () => {
    const root = tempRoot();
    const app = join(root, "app");
    fakePackage(app, "node_modules/zeta", { name: "zeta", version: "1.0.0", license: "MIT" }, { LICENSE: "Copyright (c) Zeta" });
    fakePackage(app, "node_modules/solid-js", { name: "solid-js", version: "2.0.3", license: "MIT" });
    fakePackage(app, "node_modules/@liminalia/studio", { name: "@liminalia/studio", version: "0.10.0", license: "MIT" });
    // dist/ にバンドルされたパッケージ。リポジトリとアプリ双方の node_modules にある重複分は 1 件に統合する
    fakePackage(root, "repo/node_modules/cross-spawn", { name: "cross-spawn", version: "7.1.2", license: "MIT" }, { LICENSE: "Copyright (c) 2018 Made With MOXY Lda" });
    fakePackage(root, "repo/node_modules/zeta", { name: "zeta", version: "1.0.0", license: "MIT" }, { LICENSE: "Copyright (c) Zeta" });
    const bundled = [join(root, "repo/node_modules/cross-spawn/index.js"), join(root, "repo/node_modules/zeta/lib/a.js"), join(root, "repo/packages/studio-desktop/src/main/main.ts")];
    const packages = appPackages(join(app, "node_modules"), bundled);
    expect(packages.map((p) => `${p.name}@${p.version}`)).toEqual(["cross-spawn@7.1.2", "solid-js@2.0.3", "zeta@1.0.0"]);
    const text = renderAppNotices(packages);
    expect(text).toContain("Copyright (c) 2026 skyta");
    expect(text).toContain("- solid-js@2.0.3 (MIT)");
    expect(text).toContain("Copyright (c) 2016-2025 Ryan Carniato");
    expect(text).toContain("Copyright (c) 2018 Made With MOXY Lda");
    expect(text).not.toContain("@liminalia/studio");
  });

  it("ライセンスの文が作れない部品があれば止める", () => {
    const root = tempRoot();
    fakePackage(root, "node_modules/mystery", { name: "mystery", version: "0.1.0", license: "MIT" });
    expect(() => appPackages(join(root, "node_modules"), [])).toThrow(/mystery@0\.1\.0/);
  });
});
