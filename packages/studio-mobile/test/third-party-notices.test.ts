import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GO_LICENSE, inputsFromBundle, mobileNoticePackages, noticeCoverageProblems, renderMobileNotices, virtualPackageFile } from "../scripts/third-party-notices.ts";

// ブラウザ版 Studio（dist/m、sw.js、esbuild.wasm、フォント）に含まれるサードパーティ製パッケージのライセンスを dist/THIRD-PARTY-NOTICES.txt に集約するテスト（監査 W-4）

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "lim-mobile-notices-"));
  dirs.push(root);
  return root;
}

function fakePackage(root: string, rel: string, pkg: Record<string, unknown>, files: Record<string, string> = {}): string {
  const dir = join(root, rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const OFL = "Copyright 2021 The X Project Authors\n\nThis Font Software is licensed under the SIL Open Font License, Version 1.1.";

describe("inputsFromBundle", () => {
  it("束の中のモジュールと、アセットの元のファイル（CSS の url() で入る書体など）を集め、\\0 と ?query を落とす", () => {
    const bundle = {
      "m/a.js": { type: "chunk", moduleIds: ["/r/node_modules/solid-js/dist/solid.js", "/r/packages/studio/src/client/index.ts", "\0vite/preload-helper.js", "/r/node_modules/x/y.css?inline"] },
      // アセットの originalFileNames は Vite の root からの相対パスで格納される
      "m/f.woff2": { type: "asset", originalFileNames: ["../../node_modules/@fontsource/zen-old-mincho/files/a.woff2"] },
      "m/b.css": { type: "asset", originalFileNames: [] },
    };
    expect(inputsFromBundle(bundle as never, "/r/packages/studio-mobile").sort()).toEqual(
      ["/r/node_modules/solid-js/dist/solid.js", "/r/packages/studio/src/client/index.ts", "vite/preload-helper.js", "/r/node_modules/x/y.css", "/r/node_modules/@fontsource/zen-old-mincho/files/a.woff2"].sort(),
    );
  });
});

describe("virtualPackageFile", () => {
  it("Vite の補助と rolldown の実行時の部品（仮想のモジュール）を、それぞれのパッケージに結び付ける", () => {
    expect(virtualPackageFile("vite/preload-helper.js")).toMatch(/node_modules[\\/]vite[\\/]package\.json$/);
    expect(virtualPackageFile("vite/modulepreload-polyfill.js")).toMatch(/node_modules[\\/]vite[\\/]package\.json$/);
    expect(virtualPackageFile("rolldown/runtime.js")).toMatch(/node_modules[\\/]rolldown[\\/]package\.json$/);
    expect(virtualPackageFile("/r/packages/studio/src/a.ts")).toBeUndefined();
  });
});

describe("mobileNoticePackages と renderMobileNotices", () => {
  it("部品を名前の順に一つずつ並べ、自分の部品は入れず、esbuild.wasm を入れたら Go のライセンスも足す", () => {
    const root = tempRoot();
    const nm = join(root, "node_modules");
    fakePackage(root, "node_modules/esbuild-wasm", { name: "esbuild-wasm", version: "0.28.2", license: "MIT" }, { "LICENSE.md": "MIT License\n\nCopyright (c) 2020 Evan Wallace", "esbuild.wasm": "" });
    fakePackage(root, "node_modules/@fontsource/zen-old-mincho", { name: "@fontsource/zen-old-mincho", version: "5.3.1", license: "OFL-1.1" }, { LICENSE: OFL });
    fakePackage(root, "node_modules/solid-js", { name: "solid-js", version: "2.0.3", license: "MIT" });
    fakePackage(root, "node_modules/@liminalia/web", { name: "@liminalia/web", version: "0.10.0", license: "UNLICENSED" });
    const packages = mobileNoticePackages([
      join(nm, "esbuild-wasm/esbuild.wasm"),
      join(nm, "@fontsource/zen-old-mincho/files/a.woff2"),
      join(nm, "solid-js/dist/solid.js"),
      join(nm, "@liminalia/web/src/a.ts"),
      join(root, "packages/studio/src/client/index.ts"),
    ]);
    expect(packages.map((p) => p.name)).toEqual(["@fontsource/zen-old-mincho", "esbuild-wasm", "solid-js", "Go"]);
    const text = renderMobileNotices(packages);
    expect(text).toContain("Copyright (c) 2026 skyta");
    expect(text).toContain("- solid-js@2.0.3 (MIT)");
    expect(text).toContain("Copyright (c) 2016-2025 Ryan Carniato");
    expect(text).toContain("SIL Open Font License");
    expect(text).toContain("Copyright 2009 The Go Authors.");
    expect(text).toContain("esbuild.wasm");
    expect(text).not.toContain("@liminalia/web");
  });

  it("esbuild-wasm の JS だけでも Go の項を足し（Go の wasm_exec.js が入っている）、esbuild-wasm が無ければ足さない", () => {
    const root = tempRoot();
    fakePackage(root, "node_modules/esbuild-wasm", { name: "esbuild-wasm", version: "0.28.2", license: "MIT" }, { "LICENSE.md": "MIT", "lib/browser.js": "" });
    fakePackage(root, "node_modules/crelt", { name: "crelt", version: "1.0.7", license: "MIT" }, { LICENSE: "Copyright (C) 2020 by Marijn Haverbeke" });
    expect(mobileNoticePackages([join(root, "node_modules/esbuild-wasm/lib/browser.js")]).map((p) => p.name)).toEqual(["esbuild-wasm", "Go"]);
    expect(mobileNoticePackages([join(root, "node_modules/crelt/index.js")]).map((p) => p.name)).toEqual(["crelt"]);
  });

  it("Go のライセンスは BSD 3 条項の全文", () => {
    expect(GO_LICENSE).toMatch(/^Copyright 2009 The Go Authors\./);
    expect(GO_LICENSE).toContain("Redistributions in binary form must reproduce the above");
    expect(GO_LICENSE).toContain("EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.");
  });

  it("書体のパッケージに OFL の文が無い、ライセンスの文が作れない部品があれば止める", () => {
    const root = tempRoot();
    fakePackage(root, "node_modules/@fontsource/odd", { name: "@fontsource/odd", version: "1.0.0", license: "OFL-1.1" }, { LICENSE: "Copyright X" });
    expect(() => mobileNoticePackages([join(root, "node_modules/@fontsource/odd/files/a.woff")])).toThrow(/@fontsource\/odd/);
    fakePackage(root, "node_modules/mystery", { name: "mystery", version: "0.1.0", license: "MIT" });
    expect(() => mobileNoticePackages([join(root, "node_modules/mystery/index.js")])).toThrow(/mystery@0\.1\.0/);
  });

  it("部品が一つも無ければ止める（集め方が壊れて空の一覧を出さないように）", () => {
    expect(() => mobileNoticePackages([])).toThrow();
  });
});

describe("noticeCoverageProblems", () => {
  const font = { name: "@fontsource/x", version: "1.0.0", license: "OFL-1.1", text: OFL };
  const zip = { name: "@zip.js/zip.js", version: "2.25.0", license: "BSD-3-Clause", text: "Copyright" };

  it("書体を出したのに OFL の部品が無い、esbuild.wasm を出したのに Go が無いと不足を返す", () => {
    expect(noticeCoverageProblems(["m/a.woff2", "esbuild.wasm"], [zip])).toHaveLength(2);
    expect(noticeCoverageProblems(["m/a.woff"], [zip]).join()).toMatch(/SIL Open Font License/);
  });

  it("足りていれば空", () => {
    const root = tempRoot();
    fakePackage(root, "node_modules/esbuild-wasm", { name: "esbuild-wasm", version: "0.28.2", license: "MIT" }, { "LICENSE.md": "MIT", "esbuild.wasm": "" });
    const withGo = mobileNoticePackages([join(root, "node_modules/esbuild-wasm/esbuild.wasm")]);
    expect(noticeCoverageProblems(["m/a.woff2", "esbuild.wasm"], [font, ...withGo])).toEqual([]);
    expect(noticeCoverageProblems(["m/a.js"], [zip])).toEqual([]);
  });
});

// ビルド済みの dist/ が存在する場合は出力された THIRD-PARTY-NOTICES.txt の収録内容も検証する（npx tsx packages/studio-mobile/scripts/build.ts 実行後）
const distNotices = join(import.meta.dirname, "../dist/THIRD-PARTY-NOTICES.txt");
describe.skipIf(!existsSync(join(import.meta.dirname, "../dist/sw.js")))("組み立てた dist の THIRD-PARTY-NOTICES.txt", () => {
  it("制作画面の主な部品、書体、esbuild-wasm と Go、ZIP.js、Vite の補助が入り、自分の部品は入らない", () => {
    expect(existsSync(distNotices)).toBe(true);
    const text = existsSync(distNotices) ? readFileSync(distNotices, "utf8") : "";
    for (const name of ["@codemirror/view", "@lezer/common", "solid-js", "@solidjs/web", "@radix-ui/colors", "@fontsource/zen-kaku-gothic-new", "@fontsource/zen-old-mincho", "@fontsource/jetbrains-mono", "esbuild-wasm", "@zip.js/zip.js", "vite", "rolldown"]) {
      expect(text, name).toMatch(new RegExp(`^- ${name.replace(/[/.]/g, "\\$&")}@`, "m"));
    }
    expect(text).toMatch(/^- Go \(BSD-3-Clause\)$/m);
    expect(text).toContain("SIL Open Font License");
    expect(text).not.toMatch(/^- @liminalia\//m);
  });
});
