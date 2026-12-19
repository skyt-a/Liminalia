import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * 開発サーバー実行時に描画要素へ付与されるシナリオ位置属性（`data-lim-source`）の E2E テスト。
 * メッセージ枠・背景・立ち絵・選択肢に生成元のファイル名と行番号が付与され、Studio のプレビュー要素ピックから該当行を逆引きできることを確認する。
 */
describe.skipIf(!e2e)("台本の行の印（ブラウザ）", () => {
  let project: TestProject;
  let list: Awaited<ReturnType<typeof browsers>>;
  beforeAll(async () => {
    project = await startProject({
      scenario: { a: "@bg hill_dusk.webp time=0ms\n@chara アカリ normal time=0ms\n一行目。\nアカリ「二行目」\n@choice\n- 右 -> #r\n- 左 -> #l\n# r\n右。\n@stop\n# l\n左。\n@stop" },
      config: { entry: "a" },
    });
    list = await browsers();
  }, 120_000);
  afterAll(async () => {
    for (const { browser } of list ?? []) await browser.close();
    await project?.close();
  });

  it("描いた要素に、その行が付く", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      await p.waitForFunction(() => document.querySelector(".text")?.textContent?.includes("一行目"), null, { timeout: 10_000 });
      const marks = await p.evaluate(() => ({
        message: document.querySelector<HTMLElement>(".message")?.dataset.limSource,
        bg: document.querySelector<HTMLElement>(".background [data-lim-source]")?.dataset.limSource,
        sprite: document.querySelector<HTMLElement>('.sprite[data-who="アカリ"]')?.dataset.limSource,
      }));
      expect(marks, name).toEqual({ message: "a:3", bg: "a:1", sprite: "a:2" });
      const advance = async () => {
        await p.evaluate("window.__liminalia.host.advance()");
        await p.waitForTimeout(100);
        await p.evaluate("window.__liminalia.host.advance()");
      };
      await advance();
      await p.waitForFunction(() => document.querySelector<HTMLElement>(".message")?.dataset.limSource === "a:4");
      await advance();
      await p.waitForSelector(".choices button");
      expect(await p.evaluate(() => document.querySelector<HTMLElement>(".choices")?.dataset.limSource), name).toBe("a:5");
      await p.close();
    }
  });
});
