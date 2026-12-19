// クイックメニューとシステム操作を設定する（表示位置、配置ボタン、キー割り当て、@menu-button）
import { insertAfter, type Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  // ゲームの設定 → クイックメニュー
  await s.view("ゲームの設定");
  const bar = s.page.locator('[data-section="menuBar"]');
  await bar.scrollIntoViewIfNeeded();
  const position = bar.locator(".game-field", { hasText: s.t("位置") }).first();
  await position.locator("select").selectOption("bottom-left");
  await s.page.waitForTimeout(600);
  const item = (name: string) => bar.locator(".game-menu-item", { has: s.page.locator(`input[aria-label="${name}"]`) }).first();
  const back = s.t("戻る", "game.menuItems.rollback");
  const qload = s.t("Qロード");
  await item(back).locator("input[type=checkbox]").check();
  await s.page.waitForTimeout(600);
  await item(qload).locator("input[type=checkbox]").uncheck();
  await s.page.waitForTimeout(600);
  // 追加した「戻る」ボタンを「オート」の前へ並べ替える
  for (let i = 0; i < 6; i++) {
    const names = await bar.locator(".game-menu-item:not(.is-off) span:not(.spacer)").allTextContents();
    if (names.indexOf(back) < names.indexOf(s.t("オート"))) break;
    await item(back).getByRole("button", { name: s.t("上へ移動") }).click();
    await s.page.waitForTimeout(400);
  }
  await bar.scrollIntoViewIfNeeded();
  await s.page.waitForTimeout(2500);
  await s.shot("h-quick-menu-settings", { mark: [position, item(back), item(qload)], full: true });

  // キー割り当て: スクリーンショット（既定のキーが無い操作）に P キー
  const keys = await s.gameSection("keys");
  const shotRow = keys.locator(".game-field", { has: s.page.locator(".game-label", { hasText: new RegExp(`^${s.t("スクリーンショット")}$`) }) }).first();
  await shotRow.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shotRow.getByRole("button", { name: s.t("キーを追加") }).click();
  await s.page.waitForTimeout(300);
  await s.page.keyboard.press("p");
  await s.page.waitForTimeout(1200);
  await s.shot("h-quick-menu-keys", { mark: [shotRow], full: true });

  // シナリオの途中でクイックメニューを隠す（帰り道の場面）
  await s.rewrite((text) => insertAfter(text, /^@scene-change hill_dusk/, ["@menu-button hide"]));
  await s.shot("h-quick-menu-hide", { mark: [await s.cmLine("@menu-button hide")] });

  // 栞の台詞のページと、隠したあとの帰り道のページ（星の図鑑のルート）
  await s.play("h-quick-menu-game", { skip: 5 });
  await s.play("h-quick-menu-hidden", { start: "start#stars", skip: 4 });
  console.log(s.read("liminalia.json"));
  console.log(s.scenario());
}
