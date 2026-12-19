import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { StudioWorkspace } from "../../../studio/src/server/workspace.ts";
import { createPlugin } from "../../../studio/src/server/manage.ts";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * Studio の「プラグイン」タブの「新しく作る」（createPlugin）で生成されるプラグインテンプレートがそのまま動作するか検証する。
 * - ゲーム画面: サンプルコマンド `@<名前>-hello` がステージ上にテキストを表示する
 * - Studio 画面: 「プラグイン」タブの左ペインに作成したプラグイン名と設定画面が表示され、開くことができる
 */
describe.skipIf(!e2e)("新しく作ったプラグイン（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    // プラグインは開発サーバー起動時に読み込まれるため、before フック内でテンプレートを生成する
    project = await startProject({
      scenario: { a: "@window show\nはじめ。\n@my-fx-hello テストの文\n終わり。\n" },
      before: async (dir) => {
        const ws = await StudioWorkspace.open(loadProject(dir));
        createPlugin(ws, "my-fx", ["web", "studio"]);
      },
    });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("例の命令が画面に文を出し、制作画面のプラグインのタブに画面が並ぶ", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      // 1 ページ目を送ってサンプルコマンドを実行する（表示テキストは約 1.6 秒で自動消去される）
      await p.mouse.click(640, 360);
      await p.waitForTimeout(200);
      await p.mouse.click(640, 360);
      await p.waitForFunction(`[...document.querySelectorAll("div")].some((d) => d.textContent === "テストの文")`, undefined, { timeout: 10_000 });
      await p.close();

      const s = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      // 初回起動から 600ms 後に表示されるオンボーディングツアーが画面を覆わないよう完了フラグを設定しておく
      await s.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1")`);
      await s.goto(`${project.studioUrl}__liminalia/studio`);
      const tab = s.locator('.rail').getByRole('button', { name: /プラグイン|Plugins/ });
      await tab.waitFor();
      expect(await tab.getAttribute("aria-label"), name).toMatch(/プラグイン|Plugins/);
      await tab.click();
      await s.waitForSelector(".plg-side .plg-group");
      // 標準プラグインのデータ編集項目（図鑑・調査スポット）も左ペインに並ぶため、作成したプラグインのグループを名前で特定する
      expect(await s.evaluate(`[...document.querySelectorAll(".plg-group-name")].map((x) => x.textContent)`), name).toContain("my-fx");
      await s.locator(".plg-group", { has: s.locator(".plg-group-name", { hasText: /^my-fx$/ }) }).locator(".plg-nav").first().click();
      await s.waitForFunction(`[...document.querySelectorAll(".plg-main p")].some((x) => /ファイル/.test(x.textContent))`, undefined, { timeout: 10_000 });
      // プラグイン管理一覧に戻ると作成したプラグインが表示されている
      await s.locator(".plg-manage").click();
      await s.waitForSelector(".plg-page .proj-item");
      expect(await s.evaluate(`document.querySelector(".plg-page .proj-plugin-head b").textContent`), name).toBe("my-fx");
      await s.close();
    }
  });
});
