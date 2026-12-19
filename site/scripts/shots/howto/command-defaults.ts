// コマンドの既定値をプロジェクト単位で設定する（liminalia.json の commandDefaults / ゲームの設定の「コマンドの既定値」）
import type { Studio } from "../lib.ts";
import { who } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  await s.view("ゲームの設定");
  const sec = await s.gameSection("commandDefaults");
  await sec.scrollIntoViewIfNeeded();
  const add = async (command: string, param: string, value: string) => {
    const field = sec.locator(".game-field", { hasText: `@${command} ${param}` }).locator("input, select").first();
    // 直前の保存に伴う再描画と重なるとコマンド選択がリセットされて追加できないことがあるため、入力欄が表示されるまでリトライする
    for (let i = 0; i < 4 && (await field.count()) === 0; i++) {
      await sec.locator(`select[aria-label="${s.t("コマンド", "game.cdCommand")}"]`).selectOption(command);
      await sec.locator(`select[aria-label="${s.t("パラメータ", "game.cdParam")}"]`).selectOption(param);
      await sec.getByRole("button", { name: s.t("追加", "game.cdAdd"), exact: true }).click();
      await field.waitFor({ state: "attached", timeout: 3000 }).catch(() => {});
    }
    await s.page.waitForTimeout(400);
    if ((await field.evaluate((el) => el.tagName)) === "SELECT") await field.selectOption(value);
    else {
      await field.fill(value);
      await field.dispatchEvent("change");
    }
    await s.page.waitForTimeout(800);
  };
  await add("chara", "time", "400ms");
  await add("scene-change", "time", "1500ms");
  await sec.scrollIntoViewIfNeeded();
  await s.shot("h-command-defaults-settings", { mark: [sec.locator(".game-field", { hasText: "@chara time" }), sec.locator(".game-field", { hasText: "@scene-change time" })] });
  console.log(JSON.stringify(JSON.parse(s.read("liminalia.json")).commandDefaults));

  // 立ち絵パーツの入力欄に既定値が反映されることを確認する（コマンド定義を再読み込みするため画面を開き直す）
  await s.open();
  await s.blocks();
  const shiori = new RegExp(`${who(s, "栞")} normal`);
  await s.edit(shiori);
  await s.field("time").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(400);
  await s.shot("h-command-defaults-field", { mark: [s.row(shiori), s.field("time")] });
}
