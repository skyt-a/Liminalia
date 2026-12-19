import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 素材選択モーダル（BGM）の試聴連動と Studio ネイティブ UI の E2E テスト。
 * ブラウザ標準の <audio controls> ではなく Studio 独自のカード UI（.asset-picker-audio-card）で描画され、
 * カード右下の再生ボタンと右ペインの再生、シーク、ミュート操作が単一の非表示 <audio> 要素を共有して双方向に連動することを確認する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("素材選択モーダルの音声試聴連動（ブラウザ）", { timeout: 120_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "asset-picker-e2e",
      before: (root) => {
        copyFileSync(
          join(root, "assets", "bgm", "quiet_night.wav"),
          join(root, "assets", "bgm", "second_track.wav"),
        );
      },
    });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("Studio デザインの再生カードとタイル側の再生ボタンが 1 つのプレーヤーとして双方向に連動する", async () => {
    const { page, errors } = await run.open();
    try {
      // 初期カーソルの移動とインスペクターの切り替えを区別する。背景にも同名のボタンがある。
      await page.waitForFunction(() => (window as unknown as { __liminaliaStudioApp?: { debug: { stageShown(): { file: string } | null } } }).__liminaliaStudioApp?.debug.stageShown()?.file === "start");
      await page.locator(".cm-line", { hasText: "@bgm quiet_night.wav" }).click();
      await page.getByRole("button", { name: "素材から選ぶ" }).and(page.getByTitle("BGMの一覧を開いて選択", { exact: true })).click();

      const dialog = page.locator("dialog.asset-picker-dialog");
      await dialog.waitFor();
      expect(await dialog.getAttribute("aria-label")).toBe("BGMを選択");

      const tile1 = dialog.locator(".asset-tile", { hasText: "quiet_night.wav" });
      const tile2 = dialog.locator(".asset-tile", { hasText: "second_track.wav" });
      await tile1.waitFor();
      await tile2.waitFor();

      const btn1 = tile1.locator(".asset-picker-play");
      const btn2 = tile2.locator(".asset-picker-play");
      const audio = dialog.locator(".asset-picker-preview audio");
      const card = dialog.locator(".asset-picker-audio-card");
      const previewBtn = card.locator(".asset-picker-audio-btn");
      const muteBtn = card.locator(".asset-picker-audio-mute");

      await expect.poll(() => dialog.locator("audio").count()).toBe(1);
      // ブラウザ標準の <audio controls> と黒い .assets-preview は表示せず、Studio の音声カードを出す
      expect(await audio.isVisible()).toBe(false);
      expect(await dialog.locator(".asset-picker-preview .assets-preview").isVisible()).toBe(false);
      expect(await card.isVisible()).toBe(true);

      // 1. カード 2 の再生ボタンを押すと、カード 2 と右ペインの再生ボタンが両方とも再生中（on）になる
      await btn2.click();
      await expect.poll(() => btn2.evaluate((el) => el.classList.contains("on"))).toBe(true);
      await expect.poll(() => previewBtn.evaluate((el) => el.classList.contains("on"))).toBe(true);
      await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => ({ paused: el.paused, src: el.src }))).toMatchObject({
        paused: false,
        src: expect.stringContaining("second_track.wav"),
      });

      // 2. 右ペインの再生（一時停止）ボタンを押すと、カード 2 のボタンも停止状態に戻る
      await previewBtn.click();
      await expect.poll(() => btn2.evaluate((el) => el.classList.contains("on"))).toBe(false);
      expect(await previewBtn.evaluate((el) => el.classList.contains("on"))).toBe(false);
      expect(await audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);

      // 3. 右ペインの再生ボタンから再開すると、カード 2 のボタンも再生中（on）になる
      await previewBtn.click();
      await expect.poll(() => btn2.evaluate((el) => el.classList.contains("on"))).toBe(true);
      expect(await previewBtn.evaluate((el) => el.classList.contains("on"))).toBe(true);

      // 4. ミュート切り替えが動作する
      await muteBtn.click();
      expect(await muteBtn.getAttribute("aria-pressed")).toBe("true");
      expect(await audio.evaluate((el: HTMLAudioElement) => el.muted)).toBe(true);

      // 5. カード 1 の再生ボタンを押すと、カード 2 が止まり、右ペインとカード 1 が quiet_night.wav の再生中に切り替わる
      await btn1.click();
      await expect.poll(() => btn1.evaluate((el) => el.classList.contains("on"))).toBe(true);
      expect(await btn2.evaluate((el) => el.classList.contains("on"))).toBe(false);
      expect(await previewBtn.evaluate((el) => el.classList.contains("on"))).toBe(true);
      await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => ({ paused: el.paused, src: el.src }))).toMatchObject({
        paused: false,
        src: expect.stringContaining("quiet_night.wav"),
      });

      // 6. 別のカード本体をクリックして選択だけ変えると、再生は止まる
      await tile2.click();
      await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
      expect(await btn1.evaluate((el) => el.classList.contains("on"))).toBe(false);
      expect(await previewBtn.evaluate((el) => el.classList.contains("on"))).toBe(false);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
