import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 画面スクリプト（ui/screens/<画面>/<画面>.js）からの `api.perform` 呼び出し（開いている画面内からシステム操作を実行する機能）を実ブラウザで検証する。
 * セーブ画面内に配置した「タイトルへ」ナビゲーションボタンからタイトル遷移を実行して確認する。
 */

const entry = `@window show
本文のページ。
`;

const saveloadScript = `export default function (el, api) {
  const b = document.createElement("button");
  b.id = "to-title";
  b.textContent = "タイトルへ";
  b.addEventListener("click", () => api.perform("title"));
  el.append(b);
}
`;

describe.skipIf(!e2e)("画面の JS の api.perform（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: entry },
      config: { entry: "a" },
      before(dir) {
        mkdirSync(join(dir, "ui", "screens", "saveload"), { recursive: true });
        writeFileSync(join(dir, "ui", "screens", "saveload", "saveload.js"), saveloadScript);
      },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("セーブ画面の中のボタンからタイトルへ戻れる", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForSelector(".lm-title");
      await p.locator('.lm-title-button[data-role="start"]').click();
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("本文")`);
      // クイックメニューのセーブボタンからセーブ画面を開き、追加した「タイトルへ」ボタンを押す
      await p.locator('.lm-menubar-button[data-action="save"]').click();
      await p.waitForSelector("#to-title");
      await p.locator("#to-title").click();
      // 「タイトルへ戻りますか」の確認ダイアログで「はい」を選択する
      await p.locator('.lm-dialog [data-role="ok"]').click();
      await p.waitForSelector(".lm-title");
      // 開いていたセーブ画面も閉じられ、タイトル画面へ遷移している
      expect(await p.locator(".lm-screen").count(), name).toBe(0);
      await p.close();
    }
  });
});
