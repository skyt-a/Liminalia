import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * 用語集（extra.glossary）およびチャプター選択（extra.chapters）を実ブラウザで検証する。
 * 本文中に出現した用語をアンロックしてハイライトし、クリックでページ送りせず解説ポップアップを表示すること、およびチャプター開始地点到達でチャプターが解放され再開できることを確認する。
 */

const SCENARIO = `@window show
はじまりの空に星が流れた。🌠もう一つ流れ星。
@set game.count = 1
# second
第二章の始まり。ほうき星が見える。
最後。
`;

const text = (p: Page) => p.evaluate(`document.querySelector(".message .text").textContent.replace("▼", "")`) as Promise<string>;
const advance = async (p: Page) => {
  await p.evaluate("window.__liminalia.host.advance()");
  await p.waitForTimeout(80);
  await p.evaluate("window.__liminalia.host.advance()");
  await p.waitForTimeout(300);
};

describe.skipIf(!e2e)("用語集と章選択（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({
      scenario: { a: SCENARIO, terms: "@window show\nか\u3099👩‍💻葛\u{E0100}{r 流れ星|ながれぼし}。\n……\n……\n終わり。" },
      config: {
        entry: "a",
        extra: {
          glossary: [
            { id: "meteor", term: "流れ星", aliases: ["星が流れ"], description: "空を横切る光。" },
            { id: "comet", term: "ほうき星", description: "尾を引く星。", link: false },
          ],
          chapters: [{ id: "c2", title: "第二章", target: "a#second", synopsis: "ほうき星の夜。" }],
        },
      },
    });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("結合文字とルビをまとめ、キーボードで用語を開閉して同じ台詞も再通知する", async () => {
    for (const { browser } of list) {
      const p = await openPlayer(browser, project.url, "terms");
      await p.waitForFunction(() => window.__liminalia?.host.waiting);
      expect(await p.locator(".message .text .ch").allTextContents()).toEqual(["か\u3099", "👩‍💻", "葛\u{E0100}", "流れ星ながれぼし", "。"]);
      const button = p.getByRole("button", { name: "流れ星", exact: true });
      await button.focus();
      await p.keyboard.press("Enter");
      await p.waitForSelector(".lm-term-pop", { timeout: 3000 });
      expect(await p.evaluate("window.__liminalia.system.systemVariables.glossary_unlocked")).toEqual({ meteor: true });
      await p.keyboard.press("Escape");
      expect(await p.locator(".lm-term-pop").count()).toBe(0);
      await p.evaluate("window.__liminalia.host.advance()");
      await p.waitForFunction(() => document.querySelector(".lm-sr-only")?.textContent === "……");
      const first = await p.locator(".lm-sr-only span").elementHandle();
      expect(await first!.textContent()).toBe("……");
      await p.evaluate("window.__liminalia.host.advance()");
      await p.waitForFunction((el) => !el.isConnected, first!);
      expect(await p.locator(".lm-sr-only").textContent()).toBe("……");
      await p.close();
    }
  });

  it("ゲームパッドの十字キーと決定で用語の説明を表示する", async () => {
    for (const { browser } of list) {
      const p = await browser.newPage();
      await p.addInitScript(() => {
        const w = window as unknown as { pad: boolean[] };
        w.pad = Array(16).fill(false);
        navigator.getGamepads = () => [{ buttons: w.pad.map((pressed) => ({ pressed, value: Number(pressed) })), axes: [0, 0] } as unknown as Gamepad];
      });
      await p.goto(`${project.url}?autostart=1&start=terms`);
      await p.waitForFunction(() => window.__liminalia?.host.waiting);
      for (const key of [13, 0]) {
        await p.evaluate(`window.pad[${key}] = true`);
        await p.waitForFunction((key) => key === 13 ? document.activeElement?.matches(".lm-term") : !!document.querySelector(".lm-term-pop"), key, { timeout: 4000 });
        await p.evaluate(`window.pad[${key}] = false`);
        await p.waitForTimeout(100);
      }
      expect(await p.locator(".lm-term-pop").textContent()).toContain("空を横切る光。");
      await p.close();
    }
  });

  it("用語の印と説明、解放、章の解放と読み直し", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      await p.waitForFunction(() => window.__liminalia?.host.waiting);
      // 表記揺れエイリアス（「星が流れ」）にも用語リンクのハイライトが付く
      expect(await p.evaluate(`[...document.querySelectorAll(".lm-term")].map((e) => e.textContent).join("")`), name).toBe("星が流れ流れ星");
      await p.locator(".lm-term").first().click();
      await p.waitForSelector(".lm-term-pop");
      expect(await p.evaluate(`document.querySelector(".lm-term-pop").textContent`), name).toBe("流れ星空を横切る光。");
      // 用語クリックでは本文は進行せず、画面の任意箇所をクリックするとポップアップのみ閉じる
      expect(await text(p), name).toBe("はじまりの空に星が流れた。🌠もう一つ流れ星。");
      await p.mouse.click(640, 300);
      await p.waitForTimeout(200);
      expect([await p.evaluate(`!!document.querySelector(".lm-term-pop")`), await text(p)], name).toEqual([false, "はじまりの空に星が流れた。🌠もう一つ流れ星。"]);
      await advance(p);
      expect(await text(p), name).toBe("第二章の始まり。ほうき星が見える。");
      // link: false 指定の用語は本文中にリンク表示せず用語集のアンロックのみ行う
      expect(await p.evaluate(`document.querySelectorAll(".lm-term").length`), name).toBe(0);
      expect(await p.evaluate("window.__liminalia.system.systemVariables.glossary_unlocked"), name).toEqual({ meteor: true, comet: true });
      expect(await p.evaluate("window.__liminalia.system.systemVariables.chapters_unlocked"), name).toEqual({ c2: true });
      // タイトル画面のおまけ内チャプター選択タブから解放済みチャプターを開始する
      await advance(p);
      await p.evaluate("window.__liminalia.system.showTitle(true)");
      await p.waitForTimeout(500);
      await p.locator(".lm-title-button", { hasText: "おまけ" }).click();
      await p.locator(".lm-tab", { hasText: "章" }).click();
      expect(await p.evaluate(`document.querySelector(".lm-extra-chapter").textContent`), name).toBe("01第二章ほうき星の夜。");
      await p.locator(".lm-extra-chapter").click();
      await p.click(".lm-dialog .lm-primary");
      await p.waitForTimeout(800);
      expect([await text(p), await p.evaluate("window.__liminalia.system.runtime.state.game.count")], name).toEqual(["第二章の始まり。ほうき星が見える。", 1]);
      await p.close();
    }
  });
});
