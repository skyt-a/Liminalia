import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { runBuild } from "../../../cli/src/commands/build.ts";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * プロジェクト CSS（liminalia.json の ui.css）の優先順位とアセット解決を検証する。
 * - テーマおよびプラグインの CSS（import した CSS と setup で追加した <style>）より後に適用され、内部の url() アセットを解決すること
 * - 開発サーバーでは保存時にリロードなしでホットリロードされ、ui.css へのファイル追加・削除も即座に反映されること
 * - ビルド済みゲームでも適用され、url() 参照アセットが出力に含まれること
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../../templates/default");
const ICON = resolve(import.meta.dirname, "fixtures/layer-top.png");
const SCENARIO = "@window show\n本文の一行目。\n二行目。\n@stop\n";
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".lim": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json", ".png": "image/png", ".webp": "image/webp", ".wav": "audio/wav" };

/** CSS を import しつつ setup で <style> も追加するテスト用プラグイン（どちらも本文色を指定する）。 */
const PLUGIN = `import { defineWebPlugin } from "@liminalia/web";
import "./t.css";
export default defineWebPlugin({ name: "t", setup() {
  const s = document.createElement("style");
  s.textContent = ".message .text { color: rgb(2, 2, 2); }";
  document.head.append(s);
} });
`;
const PLUGIN_CSS = ".message .text { color: rgb(1, 1, 1); }\n.message .name { color: rgb(1, 1, 1); }\n";
/** プロジェクトの ui/ ディレクトリに配置するカスタム CSS を生成する。 */
const WORK_CSS = (color: string) => `.message .text { color: ${color}; }\n.message { background-color: rgb(4, 4, 4); background-image: url(img/frame.png); }\n.message .name { border-image-source: url(../assets/images/sun.png); }\n.stage { --work-marker: work-css-ok; }\n`;

/** プロジェクトディレクトリ内にカスタム CSS と参照画像アセットを配置する。 */
function placeWorkCss(dir: string): void {
  mkdirSync(join(dir, "ui", "img"), { recursive: true });
  cpSync(ICON, join(dir, "ui", "img", "frame.png"));
  mkdirSync(join(dir, "assets", "images"), { recursive: true });
  cpSync(ICON, join(dir, "assets", "images", "sun.png"));
  writeFileSync(join(dir, "ui", "screens.css"), WORK_CSS("rgb(3, 3, 3)"));
}

const textColor = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector(".message .text")!).color);
/** 指定要素の CSS プロパティ内の url() 画像を読み込み、自然幅を返す（読み込み失敗時は 0）。 */
const imageWidth = (page: Page, selector: string, property: string) =>
  page.evaluate(
    async ([sel, prop]) => {
      const value = getComputedStyle(document.querySelector(sel!)!).getPropertyValue(prop!);
      const url = /url\("?([^")]+)"?\)/.exec(value)?.[1];
      if (!url) return 0;
      const img = new Image();
      img.src = url;
      try {
        await img.decode();
      } catch {
        return 0;
      }
      return img.naturalWidth;
    },
    [selector, property],
  );

describe.skipIf(!e2e)("作品の CSS（ui.css）", { timeout: 600_000 }, () => {
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
  });

  describe("開発サーバー", () => {
    let project: TestProject;
    beforeAll(async () => {
      project = await startProject({
        scenario: { a: SCENARIO },
        plugin: PLUGIN,
        // テーマプリセット（night）も同時に有効化する
        config: { ui: { system: { preset: "night" }, css: ["ui/screens.css"] } },
        before: (dir) => {
          writeFileSync(join(dir, "plugins", "t", "src", "t.css"), PLUGIN_CSS);
          placeWorkCss(dir);
        },
      });
    }, 120_000);
    afterAll(async () => {
      await project?.close();
    });

    it("テーマとプラグインの CSS より後に効き、url() の素材を読む", async () => {
      for (const { name, browser } of list) {
        const page = await openPlayer(browser, project.url, "a");
        expect(await textColor(page), name).toBe("rgb(3, 3, 3)");
        expect(await page.evaluate(() => getComputedStyle(document.querySelector(".message")!).backgroundColor), name).toBe("rgb(4, 4, 4)");
        // プラグイン CSS のみで指定されたプロパティはプラグイン側の値が維持される
        expect(await page.evaluate(() => getComputedStyle(document.querySelector(".message .name")!).color), name).toBe("rgb(1, 1, 1)");
        expect(await imageWidth(page, ".message", "background-image"), name).toBeGreaterThan(0);
        expect(await imageWidth(page, ".message .name", "border-image-source"), name).toBeGreaterThan(0);
        await page.close();
      }
    });

    it("保存すると読み込み直さずにその場で差し替わり、ui.css に足したファイルもその場で効く", async () => {
      const { browser } = list[0]!;
      const page = await openPlayer(browser, project.url, "a");
      await page.evaluate(() => ((window as unknown as { __kept?: number }).__kept = 1));
      writeFileSync(join(project.dir, "ui", "screens.css"), WORK_CSS("rgb(5, 5, 5)"));
      await expect.poll(() => textColor(page), { timeout: 30_000 }).toBe("rgb(5, 5, 5)");
      // 追加した CSS ファイル（配列の後ろに指定したファイルが優先される）
      writeFileSync(join(project.dir, "ui", "more.css"), ".message .text { color: rgb(6, 6, 6); }\n");
      const file = join(project.dir, "liminalia.json");
      const cfg = JSON.parse(readFileSync(file, "utf8")) as { ui: { css: string[] } };
      cfg.ui.css = ["ui/screens.css", "ui/more.css"];
      const added = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname.endsWith("/ui/more.css") && url.searchParams.has("inline");
      });
      writeFileSync(file, JSON.stringify(cfg));
      const cssUrl = new URL((await added).url());
      await expect.poll(() => textColor(page), { timeout: 30_000 }).toBe("rgb(6, 6, 6)");
      // 設定を残したまま CSS ファイルを削除しても、ページリロードなしで該当ファイルのスタイルのみが解除される
      const cssFile = join(project.dir, "ui", "more.css");
      unlinkSync(cssFile);
      await expect.poll(() => textColor(page), { timeout: 30_000 }).toBe("rgb(5, 5, 5)");
      expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
      // 更新前の仮想モジュールから遅延リクエストが来ても、削除済み CSS を空レスポンス（200）として返せる
      cssUrl.searchParams.set("t", String(Date.now()));
      const stale = await page.request.get(cssUrl.href);
      expect(stale.status()).toBe(200);
      expect(await stale.text()).toContain('export default ""');
      writeFileSync(cssFile, ".message .text { color: rgb(7, 7, 7); }\n");
      await expect.poll(() => textColor(page), { timeout: 30_000 }).toBe("rgb(7, 7, 7)");
      // 設定からファイルを外した場合も元のスタイルに戻る
      cfg.ui.css = ["ui/screens.css"];
      writeFileSync(file, JSON.stringify(cfg));
      await expect.poll(() => textColor(page), { timeout: 30_000 }).toBe("rgb(5, 5, 5)");
      expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
      await page.close();
    });
  });

  describe("書き出したゲーム", () => {
    let root: string;
    let web: string;
    let server: Server;
    let url: string;
    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), "liminalia-work-css-"));
      const dir = join(root, "game");
      cpSync(TEMPLATE, dir, { recursive: true });
      writeFileSync(join(dir, "scenario", "a.lim"), SCENARIO);
      const plugin = join(dir, "plugins", "t");
      mkdirSync(join(plugin, "src"), { recursive: true });
      writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "t", version: "0.0.0", type: "module", exports: { "./web": "./src/web.ts" } }));
      writeFileSync(join(plugin, "src", "web.ts"), PLUGIN);
      writeFileSync(join(plugin, "src", "t.css"), PLUGIN_CSS);
      placeWorkCss(dir);
      const cfg = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
      cfg.entry = "a";
      cfg.plugins = ["./plugins/t"];
      cfg.ui = { system: { preset: "night" }, css: ["ui/screens.css"] };
      writeFileSync(join(dir, "liminalia.json"), JSON.stringify(cfg));
      const log = console.log;
      console.log = () => undefined;
      try {
        expect(await runBuild(dir, { targets: ["browser"], import: false, verify: false })).toBe(true);
      } finally {
        console.log = log;
      }
      const browserDir = join(dir, "dist", "browser");
      web = join(browserDir, readdirSync(browserDir).find((d) => statSync(join(browserDir, d)).isDirectory())!);
      server = createServer((req, res) => {
        const rel = decodeURIComponent((req.url ?? "/").split("?")[0]!);
        const file = join(web, rel === "/" ? "index.html" : rel);
        if (!file.startsWith(web) || !existsSync(file) || statSync(file).isDirectory()) return void res.writeHead(404).end();
        res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
      });
      url = await new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://localhost:${(server.address() as { port: number }).port}/`)));
    }, 300_000);
    afterAll(async () => {
      server?.close();
      if (root) rmSync(root, { recursive: true, force: true });
    });

    it("書き出したゲームでも、テーマとプラグインの CSS より後に効き、url() の素材が入る", async () => {
      for (const { name, browser } of list) {
        const page = await openPlayer(browser, url, "a");
        expect(await textColor(page), name).toBe("rgb(3, 3, 3)");
        expect(await page.evaluate(() => getComputedStyle(document.querySelector(".message")!).backgroundColor), name).toBe("rgb(4, 4, 4)");
        expect(await imageWidth(page, ".message", "background-image"), name).toBeGreaterThan(0);
        expect(await imageWidth(page, ".message .name", "border-image-source"), name).toBeGreaterThan(0);
        await page.close();
      }
      // プロジェクト CSS の内容がビルド出力に含まれる（プロジェクト外の ui/ はコピーせず、参照アセットはバンドルまたは engine/ に出力される）
      const files = readdirSync(join(web, "engine"));
      const text = files.filter((f) => /\.(js|css)$/.test(f)).map((f) => readFileSync(join(web, "engine", f), "utf8")).join("\n");
      expect(text).toContain("work-css-ok");
      expect(existsSync(join(web, "ui"))).toBe(false);
    });
  });
});
