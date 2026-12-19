import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { matchesReview, reviewCode, reviewJob, versionedJob } from "../src/shared/code-review.ts";
import { allowPlugins } from "../src/shared/restricted-open.ts";

const version = "test-studio";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(plugins: string[] = []) {
  const folder = mkdtempSync(join(tmpdir(), "liminalia-code-review-"));
  dirs.push(folder);
  const root = join(folder, "work");
  function put(name: string, text: string) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  }
  const settings = (extra: object = {}) => put("liminalia.json", JSON.stringify({ plugins, ...extra }));
  function plugin(name: string) {
    put(`${name}/package.json`, JSON.stringify({ exports: { "./commands": "./commands.ts", "./package.json": "./package.json" } }));
    put(`${name}/commands.ts`, 'import "./lib/a.ts"; export default {};');
    put(`${name}/lib/a.ts`, "export const value = 1;");
  }
  settings();
  return { root, put, plugin, settings };
}

describe("デスクトップのコード許可", () => {
  it("自前のひな形で、作品名・台本・画像・履歴が変わっても版は変わらない", async () => {
    const { root, settings, put } = project();
    const first = await reviewCode(root, version);
    expect(first?.custom).toBe(false);
    settings({ title: "物語" });
    put("scenario/start.lim", "新しい文章");
    put("assets/cover.png", "画像");
    put(".liminalia/build-cache/chunk.js", "作業ファイル");
    expect(await matchesReview(root, version, first?.digest)).toBe(true);
    expect(await matchesReview(root, "other-studio", first?.digest)).toBe(true);
    put("ui/screens/title/title.js", "export default {};");
    expect(await matchesReview(root, version, first?.digest)).toBe(false);
    expect((await reviewCode(root, version))?.custom).toBe(true);
  });

  it("制作ツールだけでは実行許可を求めず、登録された画面の JS は確認する", async () => {
    const { root, settings, put } = project();
    put("tools/helper.ts", "throw new Error()");
    settings({ ui: { templates: { title: "custom/start.html" } } });
    const clean = await reviewCode(root, version);
    expect(clean?.custom).toBe(false);
    put("tools/helper.ts", "export default 123");
    expect(await matchesReview(root, version, clean?.digest)).toBe(true);
    put("custom/start.js", 'import "../tools/helper.ts";');
    const withScript = await reviewCode(root, version);
    expect(withScript?.custom).toBe(true);
    expect(await reviewJob("build", root, version, clean?.digest, false)).toBe("stop");
    put("tools/helper.ts", "export default 234");
    expect(await matchesReview(root, version, withScript?.digest)).toBe(false);
  });

  it("作品そのものがプラグインでも、未使用のコードや Studio の更新は許可に影響しない", async () => {
    const { root, plugin, put } = project(["."]);
    plugin(".");
    put("commands.ts", 'export * from "./lib/a.ts";');
    put("lib/a.ts", 'export const run = () => import("../shared/run.ts");');
    put("shared/run.ts", "export default 1");
    const first = await reviewCode(root, version);
    expect(first?.custom).toBe(true);
    put("lib/unused.ts", "export default 2");
    put("tools/package.json", "{}");
    expect(await matchesReview(root, "other", first?.digest)).toBe(true);
    put("shared/run.ts", "export default 3");
    expect(await matchesReview(root, version, first?.digest)).toBe(false);
  });

  it("作品直下の dist を入口にしたときも、読み込むコードと JSON を確認する", async () => {
    const { root, put } = project(["."]);
    put("package.json", JSON.stringify({ exports: { "./commands": "./dist/index.js" } }));
    put("dist/index.js", 'import "./helper.js";');
    put("dist/helper.js", 'import "./settings.json";');
    put("dist/settings.json", "{}");
    expect(await reviewCode(root, version, { codeFreeOnly: true })).toBeNull();
    const first = await reviewCode(root, version);
    expect(first?.custom).toBe(true);
    put("dist/settings.json", '{"enabled":true}');
    expect(await matchesReview(root, version, first?.digest)).toBe(false);
    const second = await reviewCode(root, version);
    put("dist/helper.js", "export default 2;");
    expect(await matchesReview(root, version, second?.digest)).toBe(false);
  });

  it("動的な依存先が不明なら広い範囲を照合する", async () => {
    const { root, put, plugin } = project(["./p"]);
    plugin("p");
    put("p/commands.ts", "export const run = (path: string) => import(path)");
    const first = await reviewCode(root, version);
    expect(first?.custom).toBe(true);
    put("p/lib/a.ts", "export default 2");
    expect(await matchesReview(root, version, first?.digest)).toBe(false);
  });

  it("同じパスに置き直した別の作品を同一扱いしない", async () => {
    const { root, settings } = project();
    const first = await reviewCode(root, version);
    expect(first?.digest).toBeTruthy();
    renameSync(root, root + "-before");
    settings();
    expect(await matchesReview(root, version, first?.digest)).toBe(false);
  });

  it("同じ時刻・長さの補助コード、パッケージ、共有コード、ロックファイルも別の版になる", async () => {
    const { root, put, plugin } = project(["./plugins/p"]);
    plugin("plugins/p");
    const imports = 'import "./lib/a.ts"; import "./style.css"; import "../../src/common.ts";';
    put("plugins/p/commands.ts", imports);
    put("plugins/p/style.css", "");
    put("src/common.ts", "export const shared = 1;");
    for (const path of ["plugins/p/lib/a.ts", "plugins/p/commands.ts", "plugins/p/style.css", "src/common.ts", "tsconfig.json", "pnpm-lock.yaml"]) {
      const prefix = path.endsWith("commands.ts") ? imports : "";
      const file = put(path, prefix + "one");
      const at = new Date(1_700_000_000_000);
      utimesSync(file, at, at);
      const first = await reviewCode(root, version);
      expect(first?.custom).toBe(true);
      put(path, prefix + "two");
      utimesSync(file, at, at);
      expect(await matchesReview(root, version, first?.digest)).toBe(false);
    }
    const before = await reviewCode(root, version);
    put("plugins/p/package.json", JSON.stringify({ exports: { "./web": "./commands.ts" } }));
    expect(await matchesReview(root, version, before?.digest)).toBe(false);
  });

  it("指定した外部フォルダ、npm プラグイン、Tyrano プロファイルの実体を含める", async () => {
    const { root, settings, put, plugin } = project(["../external", "test-addon"]);
    plugin("node_modules/test-addon");
    plugin("profile");
    settings({ import: { tyrano: { profile: "./profile" } } });
    const missing = await reviewCode(root, version);
    expect(missing?.digest).toBeTruthy();
    plugin("../external");
    expect(await matchesReview(root, version, missing?.digest)).toBe(false);
    for (const path of ["../external", "node_modules/test-addon", "profile"]) {
      const first = await reviewCode(root, version);
      expect(first?.plugins).toBe(3);
      put(`${path}/commands.ts`, "export default { name: 'v2' };");
      expect(await matchesReview(root, version, first?.digest)).toBe(false);
    }
  });

  it("命令の並びと設定の引数の区切りを保持し、実行時のコマンドは起動しない", async () => {
    const { root, settings, plugin } = project(["./p", "./q"]);
    plugin("p");
    plugin("q");
    const before = await reviewCode(root, version);
    expect(before?.digest).toBeTruthy();
    settings({ plugins: ["./q", "./p"] });
    expect(await matchesReview(root, version, before?.digest)).toBe(false);
    const wrap = (args: string[]) => settings({ build: { windows: { wrap: args } } });
    wrap(["test tool", "argument"]);
    const first = await reviewCode(root, version);
    expect(first?.digest).toBeTruthy();
    wrap(["test", "tool argument"]);
    expect(await matchesReview(root, version, first?.digest)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("走査済みのディレクトリの別名と仮想環境を扱い、コードの変更や外部へのリンクを見逃さない", async () => {
    const { root, put, plugin } = project(["."]);
    plugin(".");
    put("commands.ts", 'import "./shared/a.ts";');
    put("shared/a.ts", "export default 1;");
    put("video/public/index.html", "");
    symlinkSync("../../shared", join(root, "video/public/shared"));
    put(".venv/bin/activate", "");
    const python = put("../tools/python3", "");
    symlinkSync(python, join(root, ".venv/bin/python"));
    const first = await reviewCode(root, version);
    expect(first?.plugins).toBe(1);
    put("shared/a.ts", "export default 2;");
    const second = await reviewCode(root, version);
    expect(second?.plugins).toBe(1);
    expect(second?.digest).not.toBe(first?.digest);
    symlinkSync("../tools", join(root, "outside"));
    expect(await reviewCode(root, version)).toBeNull();
  });

  it("対象の読取失敗や不正なマニフェストは照合不能にする", async () => {
    const { root, plugin, put } = project(["./p"]);
    expect(await reviewCode(root, version)).toBeNull();
    plugin("p");
    put("p/package.json", "{");
    expect(await reviewCode(root, version)).toBeNull();
    plugin("p");
    if (process.platform !== "win32") {
      symlinkSync("commands.ts", join(root, "p/link.ts"));
      expect(await reviewCode(root, version)).toBeNull();
    }
  });

  it("ネイティブ確認と保存の間に内容が変われば許可も再起動もしない", async () => {
    const { root, plugin, put } = project(["./p"]);
    plugin("p");
    const calls: string[] = [];
    const result = await allowPlugins({
      restricted: true, busy: false,
      confirm: async () => {
        const before = await reviewCode(root, version);
        calls.push("確認");
        put("p/lib/a.ts", "export const value = 2;");
        return matchesReview(root, version, before?.digest);
      },
      remember: () => { calls.push("許可"); },
      restart: async () => { calls.push("起動"); },
    });
    expect(result).toBe("cancelled");
    expect(calls).toEqual(["確認"]);
  });

  it("再起動・書き出し・パッチ・録画は、以前の起動済み状態だけを信用しない", async () => {
    const { root, plugin, put } = project(["./p"]);
    plugin("p");
    const digest = (await reviewCode(root, version))?.digest;
    const jobs = ["serve", "build", "patch", "video"];
    for (const job of jobs) {
      expect(versionedJob(job)).toBe(true);
      expect(await reviewJob(job, root, version, digest, false)).toBe("allow");
      expect(await reviewJob(job, root, version, digest, true)).toBe(job === "serve" ? "restrict" : "stop");
      expect(await reviewJob(job, root, version, undefined, false)).toBe(job === "serve" ? "restrict" : "stop");
    }
    put("p/commands.ts", "export default { name: 'updated' };");
    for (const job of jobs) expect(await reviewJob(job, root, version, digest, false)).toBe(job === "serve" ? "restrict" : "stop");
    for (const job of ["lim", "mcp", "new"]) expect(versionedJob(job)).toBe(false);
  });
});
