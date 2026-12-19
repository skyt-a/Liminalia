import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * フローチャートの段間ギャップ（46px）および手動配置座標のスケール換算（docs/design/ai-mode.md 第4.7章）の E2E テスト。
 * 保存座標（.liminalia/shared.json の mapPositions）は旧カード寸法（184×150）基準の論理 px のまま保持し、描画座標との間を比率換算する。
 * 旧版で保存された座標が現行レイアウトでも同じ相対位置（1 列右、1 段下など）に表示されること、閲覧のみではファイルを書き換えないこと、ドラッグ保存値も旧版と同じ単位系になることを検証する。
 */

// 旧レイアウト（カード 184×150、列ピッチ 220、段ピッチ 210）でテンプレートシナリオを自動配置した際の保存座標
const BEFORE = { "start#wish": { x: 488, y: 1124 }, "start#watch": { x: 708, y: 1124 }, "start#radio": { x: 268, y: 1124 }, "epilogue#dawn": { x: 488, y: 1556 } };
// 旧レイアウト基準で手動移動した保存座標データ
const MOVED = {
  // 1 列右へ移動
  "start#watch": { x: BEFORE["start#watch"].x + 220, y: BEFORE["start#watch"].y },
  // 1 段下へ移動
  "start#radio": { x: BEFORE["start#radio"].x, y: BEFORE["start#radio"].y + 210 },
  // 2 つ目のファイルのカードを 1 列左へ移動
  "epilogue#dawn": { x: BEFORE["epilogue#dawn"].x - 220, y: BEFORE["epilogue#dawn"].y },
};

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("フローチャートの段の間と、動かした位置の換算（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  const shared = () => JSON.parse(readFileSync(join(run.root, ".liminalia", "shared.json"), "utf8")) as { mapPositions?: Record<string, { x: number; y: number }> };
  beforeAll(async () => {
    run = await startStudio({
      tag: "map-gap-e2e",
      before: (root) => {
        mkdirSync(join(root, ".liminalia"), { recursive: true });
        writeFileSync(join(root, ".liminalia", "shared.json"), JSON.stringify({ mapPositions: MOVED }, null, 2));
      },
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("前の版が保存した位置を、いまの並びの同じ所に出す。開いただけでは書き換えず、動かして保存する値は前の版と同じ単位", async () => {
    const { page, errors } = await run.open({ width: 1600, height: 1040 });
    try {
      await page.locator('.rail button[aria-label^="フローチャート"]').click();
      await page.waitForSelector(".map-card");
      await page.locator(".map-fit").click();
      await page.locator('.map-card[data-id="epilogue#dawn"]').waitFor();
      const cards = () =>
        page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>(".map-card")].map((c) => [c.dataset.id!, { x: parseFloat(c.style.left), y: parseFloat(c.style.top), w: c.offsetWidth, h: c.offsetHeight, moved: c.classList.contains("is-moved") }])));
      const at = await cards();
      // 現行カード寸法は 168×88、段間ギャップは 46px、列間ギャップは 28px
      expect(at["start#start"]).toMatchObject({ w: 168, h: 88 });
      expect(at["start#night"]!.y - at["start#start"]!.y).toBe(88 + 46);
      expect(at["start#outside"]!.x - at["start#radio_on"]!.x).toBe(168 + 28);
      // 旧版で 1 列右、1 段下、1 列左へ移動したカードが、現行レイアウトでも同じ列や段のオフセットで配置される
      expect(at["start#watch"]).toMatchObject({ x: at["start#wish"]!.x + 196 * 2, y: at["start#wish"]!.y, moved: true });
      expect(at["start#radio"]).toMatchObject({ x: at["start#radio_on"]!.x, y: at["start#ending"]!.y, moved: true });
      expect(at["epilogue#dawn"]!.x).toBe(at["start#ending"]!.x - 196);
      // 2 つ目のファイルの先頭段はファイル枠ヘッダの直下（自動配置と同じ Y 座標）に揃う
      const frame = await page.locator(".map-file", { hasText: "epilogue.lim" }).evaluate((el: HTMLElement) => ({ top: parseFloat(el.style.top), header: parseFloat(el.style.getPropertyValue("--map-header")) }));
      expect(at["epilogue#dawn"]!.y).toBe(frame.top + frame.header);
      // フローチャートを表示しただけでは shared.json を書き換えない
      expect(shared().mapPositions).toEqual(MOVED);

      // 画面上で 1 列右かつ 1 段下（+196px, +134px）へドラッグすると、保存座標は論理単位（+220, +210）で記録される
      for (let i = 0; i < 8 && (await page.locator(".map-zoom-value").textContent()) !== "100%"; i++) await page.locator(".map-zoom button").last().click();
      const card = page.locator('.map-card[data-id="start#wish"]');
      await card.scrollIntoViewIfNeeded();
      await page.locator(".map-scroll").evaluate((el, y) => (el.scrollTop = y), at["start#wish"]!.y - 300);
      const box = (await card.boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + 60 + 196, box.y + 40 + 134, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => shared().mapPositions?.["start#wish"]).toEqual({ x: BEFORE["start#wish"].x + 220, y: BEFORE["start#wish"].y + 210 });
      // 移動していない他カードの保存座標はそのまま保持される
      expect(shared().mapPositions).toMatchObject(MOVED);
      const dropped = (await cards())["start#wish"]!;
      expect(dropped).toMatchObject({ x: at["start#wish"]!.x + 196, y: at["start#wish"]!.y + 134, moved: true });
      // 別タブを経由してフローチャートを開き直しても同じ描画位置に復元される
      await page.locator('.rail button[aria-label^="シナリオ"]').click();
      await page.locator('.rail button[aria-label^="フローチャート"]').click();
      await card.waitFor();
      expect((await cards())["start#wish"]).toEqual(dropped);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("カードの上の操作の下になる線の札は隠し、選択を外すと戻す", async () => {
    const { page, errors } = await run.open({ width: 1600, height: 1040 });
    try {
      await page.locator('.rail button[aria-label^="フローチャート"]').click();
      await page.waitForSelector(".map-card");
      await page.locator(".map-scroll").evaluate((el) => (el.scrollTop = 0));
      const chip = (text: string) => page.locator(".map-choice", { hasText: text });
      await chip("望遠鏡をのぞく").waitFor();
      // エッジ上の選択肢ラベルチップが上段のシーンカードと重ならないことを確認する
      const clear = await page.evaluate(() => {
        const up = document.querySelector<HTMLElement>('.map-card[data-id="start#menu"]')!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(".map-choice")].map((c) => c.getBoundingClientRect()).filter((r) => r.top < up.bottom && r.bottom > up.top && r.left < up.right && r.right > up.left).length;
      });
      expect(clear).toBe(0);
      // 選択肢の遷移先シーンを選択して操作バーが出た際、操作バーと重なる流入エッジの選択肢チップは非表示になる
      await page.locator('.map-card[data-id="start#telescope"]').click();
      await page.locator(".map-selbar").waitFor();
      await expect.poll(() => chip("望遠鏡をのぞく").evaluate((el) => getComputedStyle(el).visibility)).toBe("hidden");
      // 操作バーと重ならない選択肢チップは表示されたままで、中途半端に欠けるチップが生じないことを確認する
      const state = await page.evaluate(() => {
        const bar = document.querySelector(".map-selbar")!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(".map-choice")].map((c) => {
          const r = c.getBoundingClientRect();
          return { under: r.left < bar.right && bar.left < r.right && r.top < bar.bottom && bar.top < r.bottom, hidden: getComputedStyle(c).visibility === "hidden" };
        });
      });
      expect(state.length).toBeGreaterThan(1);
      expect(state.every((s) => s.under === s.hidden)).toBe(true);
      expect(state.some((s) => !s.hidden)).toBe(true);
      // Esc で選択を解除すると非表示になっていた選択肢チップが再表示される
      await page.keyboard.press("Escape");
      await page.locator(".map-selbar").waitFor({ state: "detached" });
      await expect.poll(() => chip("望遠鏡をのぞく").evaluate((el) => getComputedStyle(el).visibility)).toBe("visible");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
