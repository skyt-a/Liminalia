import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/** セーブスロットのメモ編集・保護ロック・コピー・移動操作を実ブラウザで検証する。 */

const slot = (p: Page, n: number) => p.locator(".lm-slot-wrap").nth(n);
const memoOf = (p: Page, n: number) => slot(p, n).locator(".lm-slot-memo").textContent();
const textOf = (p: Page, n: number) => slot(p, n).locator(".lm-slot-text").textContent();

describe.skipIf(!e2e)("セーブのメモ・保護・コピー・移動（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({ scenario: { a: "@window show\nいちページめ。\nにページめ。\n" }, config: { entry: "a" } });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("メモを書き、保護したスロットは上書き・削除できず、コピーと移動で写せる", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("いちページめ")`);
      await p.evaluate("window.__liminalia.system.saveTo(0)");
      await p.waitForTimeout(200);
      await p.mouse.click(640, 300);
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("にページめ")`);
      await p.evaluate("window.__liminalia.system.saveTo(1)");
      await p.evaluate("window.__liminalia.system.openSaveLoad('save')");
      // スロットメモの入力と保存
      await slot(p, 0).locator(".lm-slot-tool", { hasText: "メモ" }).click();
      await p.keyboard.type("森の手前");
      await p.keyboard.press("Enter");
      // 一覧は IndexedDB の確定後に切り替わる。前の描画と次の描画をまたいで比較しない。
      await expect.poll(() => memoOf(p, 0), { message: name }).toBe("森の手前");
      // スロット保護: 有効化すると削除ボタンが無効化され、上書き保存もブロックされる
      await slot(p, 0).locator(".lm-slot-tool", { hasText: "保護" }).click();
      expect(await slot(p, 0).locator(".lm-slot-lock").textContent()).toBe("保護中");
      expect(await slot(p, 0).locator(".lm-slot-tool", { hasText: "削除" }).isDisabled()).toBe(true);
      await slot(p, 0).locator(".lm-slot").click();
      expect(await p.locator(".lm-toast").textContent(), name).toBe("保護されているスロットです");
      expect(await textOf(p, 0)).toContain("いちページめ");
      // スロットコピー: セーブ内容とメモは複製されるが、保護状態はコピー先に引き継がない
      await slot(p, 0).locator(".lm-slot-tool", { hasText: "コピー" }).click();
      expect(await p.locator(".lm-slot-banner").textContent()).toContain("No.01 のコピー先を選んでください");
      await slot(p, 2).locator(".lm-slot").click();
      await expect.poll(() => textOf(p, 2), { message: name }).toBe("いちページめ。");
      expect([await memoOf(p, 2), await slot(p, 2).locator(".lm-slot-lock").count()], name).toEqual(["森の手前", 0]);
      // スロット移動: 保護中スロットは移動先に選択できず、空きスロットへ移動すると元のスロットは空になる
      await slot(p, 1).locator(".lm-slot-tool", { hasText: "移動" }).click();
      expect(await slot(p, 0).locator(".lm-slot").isDisabled(), name).toBe(true);
      await slot(p, 3).locator(".lm-slot").click();
      await expect.poll(() => textOf(p, 1), { message: name }).toBe("空き");
      expect(await textOf(p, 3), name).toBe("にページめ。");
      await p.reload();
      await p.waitForFunction("window.__liminalia?.system?.slot(3)?.empty === false");
      expect(await p.evaluate("window.__liminalia.system.slot(1).empty"), name).toBe(true);
      await p.close();
    }
  });
});
