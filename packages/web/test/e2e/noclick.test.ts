import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/** 行末の {noclick}（クリック待ちせず次コマンドへ進む指定）を実ブラウザで検証する。問いかけ台詞を表示したまま選択肢を出し、セーブ＆ロード後も両方復元されることを確認する。 */

const SCENARIO = `@window show
前のページ。
アカリ「どっちへ行く？」{noclick}
@choice
- 北へ -> #north
- 南へ -> #south
@end
# north
北へ向かった。
@stop
# south
南へ向かった。
@stop
`;

const text = (p: Page) => p.evaluate(`document.querySelector(".message .text").textContent.replace("▼", "")`) as Promise<string>;
const name = (p: Page) => p.evaluate(`document.querySelector(".message .name").textContent`) as Promise<string>;

describe.skipIf(!e2e)("行の最後の {noclick}（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a" } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("クリックを待たずに、問いかけを出したまま選択肢を出す。選択肢でセーブしてロードしても問いかけが出る", async () => {
    for (const { name: browserName, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      await p.waitForTimeout(300);
      // 1 回ページ送りするだけで問いかけ台詞の表示と選択肢の提示が連続して行われる（台詞後のクリック待ちを挟まない）
      await p.evaluate("window.__liminalia.host.advance()");
      await p.waitForSelector(".choices button");
      await p.waitForTimeout(300);
      expect([await name(p), await text(p)], browserName).toEqual(["アカリ", "「どっちへ行く？」"]);
      expect(await p.evaluate("window.__liminalia.host.waiting"), browserName).toBe(false);
      // 選択肢表示状態でセーブし、ページをリロードしてからロードしても問いかけ台詞と選択肢がともに復元される
      expect(await p.evaluate("window.__liminalia.system.saveTo(1)"), browserName).toBe(true);
      await p.reload();
      await p.waitForFunction(() => !!(window as unknown as { __liminalia?: { system: unknown } }).__liminalia?.system);
      await p.evaluate("window.__liminalia.system.loadFrom(1)");
      await p.waitForSelector(".choices button");
      await p.waitForTimeout(300);
      expect([await name(p), await text(p)], browserName).toEqual(["アカリ", "「どっちへ行く？」"]);
      await p.locator(".choices button").nth(1).click();
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("南へ")`);
      expect(await name(p), browserName).toBe("");
      await p.close();
    }
  });
});
