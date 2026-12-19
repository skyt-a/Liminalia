import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  itemFiles,
  missingReferences,
  NPM_PACKAGES,
  packageItems,
  publishManifest,
  publishProblems,
  referenceTarget,
  relativeReferences,
  rewriteDeclarationImports,
} from "../npm-pack.mjs";

/** npm 配布パッケージ構成（scripts/npm-pack.mjs）の単体テスト。実ビルドと一時ディレクトリでの E2E 検証は重いので `node scripts/npm-pack.mjs --verify` で別途実行する。 */

const root = resolve(import.meta.dirname, "../..");
const pkgOf = (dir) => JSON.parse(readFileSync(join(root, "packages", dir, "package.json"), "utf8"));
const specOf = (dir) => NPM_PACKAGES.find((p) => p.dir === dir);
const packed = NPM_PACKAGES.map((p) => pkgOf(p.dir).name);
const base = { version: "1.2.3", packed, engines: ">=22", peerVersions: { vite: "^7.0.0", "playwright-core": "^1.56.0" } };

describe("npm で配る package.json", () => {
  it("中核は型（types）、tsx の無い Node 向けの JavaScript（node）、TypeScript のまま（default）の順で指し、private を外して版をそろえる", () => {
    const m = publishManifest(pkgOf("sdk"), { ...base, spec: specOf("sdk") });
    expect(m.private).toBeUndefined();
    expect(m.version).toBe("1.2.3");
    expect(m.exports["."]).toEqual({ types: "./types/src/index.d.ts", node: "./dist/src/index.js", default: "./src/index.ts" });
    expect(Object.keys(m.exports["."])[0]).toBe("types");
    expect(m.exports["./package.json"]).toBe("./package.json");
    // @liminalia/sdk はプラグイン向け公開 API のみを含み、内部エンジンパッケージには依存しない（MIT）
    expect(m.dependencies).toBeUndefined();
    expect(m.files).toEqual(["src", "types", "dist"]);
    expect(Object.keys(m.exports)).toEqual([".", "./std", "./web", "./studio", "./studio-server", "./cli", "./build", "./import", "./host", "./package.json"]);
    // エンジンホスト側の plugin-host は lang、runtime、sdk に同一バージョンで依存する
    expect(publishManifest(pkgOf("plugin-host"), { ...base, spec: specOf("plugin-host") }).dependencies).toEqual({ "@liminalia/lang": "1.2.3", "@liminalia/runtime": "1.2.3", "@liminalia/sdk": "1.2.3" });
    expect(m.engines).toEqual({ node: ">=22" });
    expect(m.publishConfig).toEqual({ access: "public" });
    expect(m.devDependencies).toBeUndefined();
  });

  it("描画側は JavaScript を作らず、lim の中でだけ読むものを入れなくてよい peerDependencies にする", () => {
    const m = publishManifest(pkgOf("web"), { ...base, spec: specOf("web"), items: packageItems(specOf("web")) });
    expect(m.exports["."]).toEqual({ types: "./types/src/index.d.ts", default: "./src/index.ts" });
    expect(m.exports["./pwa-icons"]).toEqual({ types: "./types/pwa-icons.d.ts", default: "./pwa-icons.ts" });
    expect(m.peerDependencies).toEqual({ "@liminalia/project": "1.2.3", "@liminalia/ks-import": "1.2.3", "@liminalia/studio": "1.2.3", vite: "^7.0.0" });
    expect(Object.values(m.peerDependenciesMeta).every((x) => x.optional)).toBe(true);
    expect(m.files).toEqual(expect.arrayContaining(["src", "types", "index.html", "vite.config.ts", "dev-allow.ts", "player-info.ts", "pwa-icons.ts"]));
    // Studio クライアント UI は npm 配布対象外の studio/src/client にあるため、web パッケージには studio.html を含めない
    expect(m.files).not.toContain("studio.html");
  });

  it("studio の制作画面の画面（src/client）は、入口にも依存にも入れるものにも入れない。プラグインの口（src/plugin）は入れる", () => {
    const items = packageItems(specOf("studio"));
    const m = publishManifest(pkgOf("studio"), { ...base, spec: specOf("studio"), items });
    expect(m.exports["./client"]).toBeUndefined();
    expect(m.exports["./plugin"]).toBeDefined();
    expect(m.exports["./server"]).toBeDefined();
    expect(Object.keys(m.dependencies ?? {}).filter((d) => d.startsWith("@codemirror/") || d.startsWith("@fontsource/"))).toEqual([]);
    for (const name of ["solid-js", "@solidjs/web", "@solidjs/compiler"]) expect(m.dependencies?.[name]).toBeUndefined();
    const files = itemFiles(join(root, "packages/studio"), items, ["src/client/"]);
    expect([...itemFiles(join(root, "packages/studio"), items)].some((f) => f.startsWith("src/client/"))).toBe(true);
    expect([...files].some((f) => f.startsWith("src/client/"))).toBe(false);
    expect(files.has("src/plugin.ts") && files.has("src/plugin/api.ts") && files.has("src/plugin/strings.ts")).toBe(true);
  });

  it("Claude SDK は Studio の依存に限定し、npm の CLI に含めない", () => {
    const sdk = "@anthropic-ai/claude-agent-sdk";
    const agents = pkgOf("agents");
    const desktopVersion = pkgOf("studio-desktop").dependencies[sdk];
    expect(desktopVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(agents.peerDependencies[sdk]).toBe(desktopVersion);
    expect(agents.peerDependenciesMeta[sdk]).toEqual({ optional: true });
    for (const spec of NPM_PACKAGES) {
      const m = publishManifest(pkgOf(spec.dir), { ...base, spec });
      expect(m.dependencies?.[sdk], spec.dir).toBeUndefined();
      expect(m.optionalDependencies?.[sdk], spec.dir).toBeUndefined();
    }
  });

  it("lim は Electron 本体を入れず版だけを書き、Steam の部品は自動で入れない。ひな形と外枠と公式のプラグインを中に持つ", () => {
    const m = publishManifest(pkgOf("cli"), { ...base, spec: specOf("cli"), electron: "45.0.0" });
    expect(m.dependencies.electron).toBeUndefined();
    expect(m.liminalia).toEqual({ electron: "45.0.0" });
    expect(m.optionalDependencies?.["steamworks.js"]).toBeUndefined();
    expect(m.dependencies["steamworks.js"]).toBeUndefined();
    expect(m.bin).toEqual({ lim: "./bin/lim.mjs" });
    expect(m.files).toEqual(["src", "bin", "templates", "desktop"]);
    // プラグインテスト用サブパス（@liminalia/cli/testing）とデスクトップ版 Studio が参照する内部サブパス
    expect(m.exports["./testing"]).toEqual({ types: "./src/testing.d.ts", default: "./src/testing.mjs" });
    expect(m.exports["./src/*"]).toBe("./src/*");
  });

  it("LICENSE があるときだけ license を書く（利用条件の文書は人が用意する）", () => {
    expect(publishManifest(pkgOf("lang"), { ...base, spec: specOf("lang") }).license).toBeUndefined();
    expect(publishManifest(pkgOf("lang"), { ...base, spec: specOf("lang"), license: true }).license).toBe("MIT");
    expect(publishManifest(pkgOf("sdk"), { ...base, spec: specOf("sdk"), license: "MIT" }).license).toBe("MIT");
    expect(publishProblems("0.0.0", false)).toHaveLength(2);
    expect(publishProblems("1.0.0", true)).toEqual([]);
  });

  it("自作コードのライセンスは各パッケージとルートで MIT にそろえる", () => {
    const license = readFileSync(join(root, "LICENSE"), "utf8");
    expect(license).toMatch(/^MIT License/);
    expect(license).toContain("Copyright (c) 2026 skyta");
    const files = ["package.json", "site/package.json", ...readdirSync(join(root, "packages")).map((x) => `packages/${x}/package.json`)].filter((f) => existsSync(join(root, f)));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const own = existsSync(join(root, f.replace(/package\.json$/, "LICENSE"))) && f !== "package.json";
      expect(JSON.parse(readFileSync(join(root, f), "utf8")).license, f).toBe("MIT");
      if (own) expect(readFileSync(join(root, f.replace(/package\.json$/, "LICENSE")), "utf8"), f).toBe(license);
    }
  });

  it("配るパッケージの依存の @liminalia/… は、すべて一緒に配る", () => {
    for (const spec of NPM_PACKAGES) expect(() => publishManifest(pkgOf(spec.dir), { ...base, spec }), spec.dir).not.toThrow();
    expect(() => publishManifest({ name: "@liminalia/x", dependencies: { "@liminalia/nope": "0.0.0" } }, { ...base, spec: { dir: "x" } })).toThrow(/@liminalia\/nope/);
  });

  it("型の宣言の中の相対の読み込みを .js にする（宣言のファイルを指す）", () => {
    expect(rewriteDeclarationImports('export { a } from "./a.ts";\nimport type { B } from "../b/c.ts";\ntype X = import("./x.ts").X;\nexport * from "@liminalia/lang";')).toBe(
      'export { a } from "./a.js";\nimport type { B } from "../b/c.js";\ntype X = import("./x.js").X;\nexport * from "@liminalia/lang";',
    );
  });
});

describe("配る形に入れるもの（読み込みをたどって決める）", () => {
  it("import、export … from、import()、require()、(…, import.meta.url)、CSS と HTML の参照を拾う", () => {
    const ts = [
      'import { a } from "./a.ts";',
      'import type { B } from "../b/c.ts";',
      'export * from "./d.ts";',
      'import "./style.css";',
      'const e = await import("./e.ts");',
      'const f = require("./f.cjs");',
      'const g = new URL("../g.json", import.meta.url);',
      'register("./hooks.mjs", import.meta.url);',
      "const s = new URL(`../schemas/${name}.schema.json`, import.meta.url);",
      'import raw from "./h.txt?raw";',
      'import { x } from "@liminalia/lang";',
      'const label = "./not-a-reference";',
    ].join("\n");
    expect(relativeReferences(ts, "src/x.ts")).toEqual(["./a.ts", "../b/c.ts", "./d.ts", "./style.css", "./h.txt", "./e.ts", "./f.cjs", "../g.json", "./hooks.mjs", "../schemas/"]);
    expect(relativeReferences('@import "./base.css";\n.a { background: url("../img/a.png"); }', "src/a.css")).toEqual(["./base.css", "../img/a.png"]);
    expect(relativeReferences('<link rel="stylesheet" href="/src/style.css" /><a href="/">戻る</a><script type="module" src="/src/main.ts"></script>', "index.html")).toEqual([
      "/src/style.css",
      "/src/main.ts",
    ]);
  });

  it("参照の先をパッケージの直下からの道筋にする（HTML の / は直下から、型の宣言の .js は .d.ts、外は ../）", () => {
    expect(referenceTarget("vite.config.ts", "./dev-allow.ts")).toBe("dev-allow.ts");
    expect(referenceTarget("src/system/a.ts", "../../player-info.ts")).toBe("player-info.ts");
    expect(referenceTarget("index.html", "/src/main.ts")).toBe("src/main.ts");
    expect(referenceTarget("types/src/a.d.ts", "./b.js")).toBe("types/src/b.d.ts");
    expect(referenceTarget("src/index.ts", "../schemas/")).toBe("schemas/");
    expect(referenceTarget("src/project.ts", "../../..")).toBe("../..");
  });

  it("配る形に入るファイルが相対で読むファイル（vite.config.ts の ./dev-allow.ts など）は、すべて files に入る", () => {
    for (const spec of NPM_PACKAGES) {
      const dir = join(root, "packages", spec.dir);
      const m = publishManifest(pkgOf(spec.dir), { ...base, spec, items: packageItems(spec) });
      // types/、dist/、および cli の templates/ と desktop/ はステージング時に生成される（ビルド後の完全性は npm-pack.mjs の pack で検証）
      const files = itemFiles(
        dir,
        m.files.filter((f) => existsSync(join(dir, f))),
      );
      expect(missingReferences(dir, files), spec.dir).toEqual([]);
    }
    expect(packageItems(specOf("web"))).toEqual(expect.arrayContaining(["vite.config.ts", "dev-allow.ts", "player-info.ts", "pwa-icons.ts"]));
    expect(packageItems(specOf("project"))).toContain("schemas");
  });

  it("手で並べた一覧の抜けを見つける（0.1.20 の web には、vite.config.ts が読む dev-allow.ts が無かった）", () => {
    const dir = join(root, "packages/web");
    const old = packageItems(specOf("web")).filter((entry) => entry !== "dev-allow.ts");
    expect(missingReferences(dir, itemFiles(dir, old))).toEqual(["vite.config.ts が読む ./dev-allow.ts が入っていません"]);
  });

  it("パッケージの外のファイル、配る形に入れないフォルダのファイル、無いファイルを読んでいれば止める", () => {
    const work = mkdtempSync(join(tmpdir(), "liminalia-npm-pack-test-"));
    const write = (path, text) => {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), text);
    };
    try {
      write("outside.ts", "export const o = 1;\n");
      write("pkg/package.json", JSON.stringify({ name: "@liminalia/x", exports: { ".": "./src/index.ts", "./extra": "./extra.ts" } }));
      write("pkg/extra.ts", 'export { b } from "./lib/b.ts";\n');
      write("pkg/lib/b.ts", "export const b = 1;\n");
      write("pkg/test/helper.ts", "export const h = 1;\n");
      const spec = { dir: "x" };
      const from = join(work, "pkg");
      // パッケージ外のディレクトリ参照（リポジトリルートの参照など）はエラーにしない
      write("pkg/src/index.ts", 'export { b } from "../lib/b.ts";\nconst top = new URL("../../..", import.meta.url);\n');
      expect(packageItems(spec, from)).toEqual(["src", "extra.ts", "lib/b.ts"]);
      write("pkg/src/index.ts", 'export { o } from "../../outside.ts";\n');
      expect(() => packageItems(spec, from)).toThrow("パッケージの外の ../../outside.ts");
      write("pkg/src/index.ts", 'export { h } from "../test/helper.ts";\n');
      expect(() => packageItems(spec, from)).toThrow("配る形に入れない test/helper.ts");
      write("pkg/src/index.ts", 'export { n } from "./nope.ts";\n');
      expect(() => packageItems(spec, from)).toThrow("./nope.ts がありません");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("公開パッケージの構成", () => {
  it("npm に出すのは sdk（約束だけ）と cli（ほかの部品を同梱）の二つで、同梱するものは配る部品の中で閉じ、ソースの場所を公開用のリポジトリにする", async () => {
    const { NPM_PUBLIC, PUBLIC_REPOSITORY } = await import("../npm-pack.mjs");
    const { NPM_PACKAGE_DIRS, NPM_EXCLUSIONS } = await import("../public-boundary.mjs");
    expect(NPM_PUBLIC).toEqual(["sdk", "cli"]);
    const names = Object.fromEntries(NPM_PACKAGES.map((p) => [pkgOf(p.dir).name, p.dir]));
    for (const spec of NPM_PACKAGES) {
      expect(NPM_PACKAGE_DIRS, spec.dir).toContain(spec.dir);
      const hiddenDeps = NPM_EXCLUSIONS[spec.dir]?.dependencies ?? [];
      const deps = Object.keys(pkgOf(spec.dir).dependencies ?? {}).filter((n) => n.startsWith("@liminalia/") && !hiddenDeps.includes(n));
      for (const d of deps) expect(names[d], `${spec.dir} の依存 ${d}`).toBeDefined();
    }
    for (const dir of NPM_PUBLIC) expect(publishManifest(pkgOf(dir), { ...base, spec: specOf(dir) }).repository).toEqual({ type: "git", url: `git+${PUBLIC_REPOSITORY}.git`, directory: `packages/${dir}` });
    // @liminalia/sdk がランタイム値として内部エンジンパッケージを import していない（import type のみである）ことを検証する
    for (const f of readdirSync(join(root, "packages/sdk/src"))) {
      const text = readFileSync(join(root, "packages/sdk/src", f), "utf8");
      const values = [...text.matchAll(/^import (?!type )[^;]*from "(@liminalia\/[^"]+)"/gm)].map((m) => m[1]);
      expect(values, f).toEqual([]);
    }
    expect(NPM_PUBLIC).not.toContain("studio-desktop");
  });
});

describe("lim（cli）にエンジンの部品を入れる", () => {
  it("部品を src/node_modules/@liminalia/ に入れ、部品の名前を依存の欄にも bundleDependencies にも書かない", async () => {
    const { bundleCli, CLI_ENGINE_DIR } = await import("../npm-pack-public.mjs");
    const { spawnSync } = await import("node:child_process");
    const dir = mkdtempSync(join(tmpdir(), "liminalia-bundle-cli-"));
    try {
      const part = join(dir, "part", "package");
      mkdirSync(part, { recursive: true });
      writeFileSync(join(part, "package.json"), JSON.stringify({ name: "@liminalia/lang", version: "1.2.3", dependencies: { "@liminalia/sdk": "1.2.3", yaml: "^2.0.0" } }));
      const file = join(dir, "lang.tgz");
      expect(spawnSync("tar", ["-czf", file, "-C", join(dir, "part"), "package"]).status).toBe(0);
      const stage = join(dir, "cli");
      mkdirSync(stage);
      writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "@liminalia/cli", dependencies: { "@liminalia/lang": "1.2.3", tsx: "^4.0.0" } }));
      const m = bundleCli(stage, [{ name: "@liminalia/lang", dir: "lang", file }]);
      expect(m.dependencies).toEqual({ tsx: "^4.0.0", yaml: "^2.0.0" });
      expect(m.bundleDependencies).toBeUndefined();
      expect(existsSync(join(stage, CLI_ENGINE_DIR, "lang", "package.json"))).toBe(true);
      expect(CLI_ENGINE_DIR.startsWith("node_modules")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
