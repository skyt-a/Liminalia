// メッセージウィンドウの見た目を変える（ゲームの設定: メッセージウィンドウ、名前欄、クリック待ちアイコン、ウィンドウの不透明度）
import type { Locator } from "playwright-core";
import { commitValue } from "../actions.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  await s.view("ゲームの設定");
  await s.page.waitForTimeout(1500);
  const f = (key: string): Locator => s.page.locator(`[data-field="${key}"]`);
  const color = async (key: string, value: string) => {
    const input = f(key).locator("input.game-color-text");
    await commitValue(input, value, () => input.press("Tab"));
  };
  const number = async (key: string, value: string) => {
    const input = f(key).locator("input[type=number]");
    await commitValue(input, value, () => input.press("Tab"));
  };
  const show = async (key: string, ms = 2500) => {
    await f(key).scrollIntoViewIfNeeded();
    // Tab 移動で次の入力欄に当たったフォーカス枠がスクリーンショットに映らないよう外す
    await s.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await s.page.waitForTimeout(ms);
  };

  // メッセージウィンドウ: 背景色（不透明度つき）、枠線の色、角の丸み
  await color("message.background", "#1b2a4acc");
  await color("message.borderColor", "#c9b27c");
  await number("message.radius", "12");
  await show("message.background");
  await s.shot("h-message-window-box", { mark: [f("message.background"), f("message.borderColor"), f("message.radius")] });

  // 名前欄
  await color("name.color", "#1b2a4a");
  await color("name.background", "#c9b27c");
  await show("name.color");
  await s.shot("h-message-window-name", { mark: [f("name.color"), f("name.background")] });

  // クリック待ちアイコン
  const glyph = f("glyph.text").locator("input");
  await commitValue(glyph, "◆", () => glyph.press("Tab"));
  await color("glyph.color", "#c9b27c");
  await f("glyph.motion").locator("select").selectOption("none");
  // アイコン文字の変更を反映するためプレビューを再読み込みする
  await s.page.locator(".game-bar").getByRole("button", { name: s.t("本文"), exact: true }).click();
  await show("glyph.text", 3000);
  await s.shot("h-message-window-glyph", { mark: [f("glyph.text"), f("glyph.color"), f("glyph.motion")] });

  // 初回起動時のメッセージウィンドウ不透明度（デフォルト値）
  await number("defaults.windowOpacity", "85");
  await show("defaults.windowOpacity");
  await s.shot("h-message-window-opacity", { mark: [f("defaults.windowOpacity")] });

  await s.page.waitForTimeout(1000);
  console.log(s.read("liminalia.json"));
  await s.play("h-message-window-game", { skip: 4 });
}
