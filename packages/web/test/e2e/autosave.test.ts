import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/** オートセーブ（@autosave / @autoload、ロード画面のオートセーブタブ、バックグラウンド遷移時の自動保存）を実ブラウザで検証する。 */

const text = (p: Page) => p.evaluate(`document.querySelector(".message .text")?.textContent ?? ""`);
const waitText = (p: Page, s: string) => p.waitForFunction((s) => document.querySelector(".message .text")?.textContent?.includes(s) && window.__liminalia!.host.waiting, s);
const autos = (p: Page) => p.evaluate(`window.__liminalia.system.autoSlots().map((s) => s.empty ? null : s.title)`) as Promise<(string | null)[]>;

describe.skipIf(!e2e)("オートセーブ（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let timed: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    timed = await startProject({
      scenario: {
        c: "@window show\n一。\n二。\n三。\n@choice\n- 甲 -> #a\n@end\n# a\n四。\n@jump d\n",
        d: "五。\n六。\n",
      },
      config: {
        entry: "c",
        chapters: [
          { id: "c1", title: "一章", files: ["c"] },
          { id: "c2", title: "二章", files: ["d"] },
        ],
        ui: { autosave: { on: { pages: 2, chapter: true } }, title: { resume: true } },
      },
    });
    project = await startProject({
      scenario: {
        a: "@window show\nいちページめ。\n@autosave\nにページめ。\nさんページめ。\n@autoload\nここへは来ない。\n",
        b: "@window show\nまつページ。\n@wait 4s\nつぎのページ。\n",
      },
      config: { entry: "a" },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
    await timed?.close();
  });

  it("ui.autosave.on: 選択肢を出したとき、N ページごと、章の頭で書く。ui.title.resume ならタイトルの「つづきから」でいちばん新しいものから再開する", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${timed.url}?autostart=1`);
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      await p.locator(".lm-title-button", { hasText: "はじめから" }).click();
      await waitText(p, "一。");
      expect(await autos(p), name).toEqual([null, null, null]);
      await p.mouse.click(640, 300);
      // 2 ページ読了時点でオートセーブされる
      await waitText(p, "二。");
      expect(await autos(p), name).toEqual(["二。", null, null]);
      await p.mouse.click(640, 300);
      await waitText(p, "三。");
      await p.mouse.click(640, 300);
      // 選択肢表示時（デフォルトでオートセーブ実行）
      await p.waitForSelector(".choices button");
      await p.waitForTimeout(200);
      expect(await autos(p), name).toEqual(["三。", "二。", null]);
      await p.locator(".choices button").first().click();
      await waitText(p, "四。");
      await p.mouse.click(640, 300);
      // チャプター先頭到達時（liminalia.json の chapters が切り替わった時点）
      await waitText(p, "五。");
      expect(await autos(p), name).toEqual(["五。", "三。", "二。"]);
      await p.mouse.click(640, 300);
      await waitText(p, "六。");
      // タイトル画面の「つづきから」はロード画面を経由せず最新のセーブデータから即座に再開する
      await p.evaluate("window.__liminalia.system.showTitle(true)");
      await p.locator(".lm-title-button", { hasText: "つづきから" }).click();
      await waitText(p, "五。");
      expect(await p.evaluate("window.__liminalia.screen().screen"), name).toBeNull();
      await p.close();
    }
  });

  it("@autosave で枠に書き、@autoload でいちばん新しいものから続ける。ロード画面の先頭にオートセーブのページを出す", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      // セーブデータが 1 件もない状態では「つづきから」ボタンが無効化される
      expect(await p.locator(".lm-title-button", { hasText: "つづきから" }).isDisabled(), name).toBe(true);
      await p.locator(".lm-title-button", { hasText: "はじめから" }).click();
      await waitText(p, "いちページめ");
      await p.mouse.click(640, 300);
      await waitText(p, "にページめ");
      expect(await autos(p), name).toEqual(["いちページめ。", null, null]);
      await p.mouse.click(640, 300);
      await waitText(p, "さんページめ");
      await p.mouse.click(640, 300);
      // @autoload 実行時は直前の @autosave の次の行（2 ページ目）から再開する
      await waitText(p, "にページめ");
      expect(await text(p), name).toContain("にページめ");
      // ロード画面ではオートセーブタブ（A）が先頭に並び、最新データがそこに存在する場合は初期選択される
      await p.evaluate("window.__liminalia.system.openSaveLoad('load')");
      const tabs = await p.locator(".lm-saveload .lm-tab").allTextContents();
      expect(tabs.slice(0, 2), name).toEqual(["A", "Q"]);
      expect(await p.locator(".lm-saveload .lm-tab").first().getAttribute("aria-pressed"), name).toBe("true");
      expect(await p.locator(".lm-slot-name").first().textContent(), name).toBe("オートセーブ");
      expect(await p.locator(".lm-slot-text").first().textContent(), name).toBe("いちページめ。");
      // オートセーブスロットにはメモ・保護・コピー・移動操作を出さず、削除のみ提供する
      expect(await p.locator(".lm-slot-wrap").first().locator(".lm-slot-tool").allTextContents(), name).toEqual(["削除"]);
      // セーブ画面にはオートセーブタブを表示しない
      await p.keyboard.press("Escape");
      await p.evaluate("window.__liminalia.system.openSaveLoad('save')");
      expect(await p.locator(".lm-saveload .lm-tab").first().textContent(), name).toBe("1");
      await p.keyboard.press("Escape");
      // 手動セーブがなくてもオートセーブが存在すればタイトルの「つづきから」を選択できる
      await p.evaluate("window.__liminalia.system.showTitle(true)");
      expect(await p.locator(".lm-title-button", { hasText: "つづきから" }).isDisabled(), name).toBe(false);
      await p.close();
    }
  });

  it("裏へ回ったとき・閉じるときにオートセーブする（同じページなら同じ枠に書き直す）", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      await p.locator(".lm-title-button", { hasText: "はじめから" }).click();
      await waitText(p, "いちページめ");
      // タイトル画面表示中は離脱時オートセーブを行わない
      await p.mouse.click(640, 300);
      await waitText(p, "にページめ");
      expect(await autos(p), name).toEqual(["いちページめ。", null, null]);
      // 現在表示中のページ（2 ページ目）から再開する離脱時オートセーブは、直前の @autosave と再開位置が同じため同一スロットを上書きする
      await p.evaluate(`window.dispatchEvent(new Event("pagehide"))`);
      expect(await autos(p), name).toEqual(["にページめ。", null, null]);
      // 連続発火するイベント（visibilitychange と pagehide）や同一ページでの再離脱ではスロットを増やさず同一スロットを更新する
      await p.evaluate(`window.dispatchEvent(new Event("pagehide"))`);
      await p.waitForTimeout(1100);
      await p.evaluate(`window.__liminalia.leave()`);
      expect(await autos(p), name).toEqual(["にページめ。", null, null]);
      // 次のページへ進んだ後にバックグラウンドへ遷移した場合は新しいスロットに保存される
      await p.mouse.click(640, 300);
      await waitText(p, "さんページめ");
      await p.waitForTimeout(1100);
      await p.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
      expect(await autos(p), name).toEqual(["にページめ。", null, null]);
      await p.evaluate(`window.dispatchEvent(new Event("pagehide"))`);
      expect(await autos(p), name).toEqual(["さんページめ。", "にページめ。", null]);
      // オートセーブスロットからロードすると該当ページから再開される
      const slot = await p.evaluate(`window.__liminalia.system.autoSlots()[1].slot`);
      await p.evaluate(`window.__liminalia.system.loadFrom(${JSON.stringify(slot)})`);
      await waitText(p, "にページめ");
      await p.close();
    }
  });

  it("演出の途中なら最後に出したページから再開するように書き、作品の設定（ui.autosave.leave）で外せる", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      await p.evaluate(`window.__liminalia.system.startAt("b")`);
      await waitText(p, "まつページ");
      // 開発用の途中開始（startAt）で起動したプレイでは離脱時オートセーブを行わない
      await p.evaluate(`window.__liminalia.leave()`);
      expect(await autos(p), name).toEqual([null, null, null]);
      await p.evaluate(`window.__liminalia.system.stayOnEnd = false`);
      await p.mouse.click(640, 300);
      // @wait 実行中（クリック待ちではないタイミング）での離脱時保存
      await p.waitForTimeout(300);
      expect(await p.evaluate(`window.__liminalia.host.waiting`), name).toBe(false);
      await p.evaluate(`window.__liminalia.leave()`);
      expect(await autos(p), name).toEqual(["まつページ。", null, null]);
      await p.evaluate(`window.__liminalia.system.loadFrom("auto:0")`);
      await waitText(p, "まつページ");
      // autosave.leave: false に変更すると離脱時オートセーブが無効になる
      await p.waitForTimeout(1100);
      await p.evaluate(`window.__liminalia.system.env.project.ui = { autosave: { leave: false } }`);
      await p.mouse.click(640, 300);
      await p.waitForTimeout(300);
      await p.evaluate(`window.__liminalia.leave()`);
      expect(await p.evaluate(`window.__liminalia.system.autoSlots().filter((s) => !s.empty).length`), name).toBe(1);
      await p.close();
    }
  });
});
