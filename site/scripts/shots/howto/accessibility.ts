// アクセシビリティ設定（コンフィグ画面の「画面」タブ、初期文字サイズ 200%）のスクリーンショット撮影
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";

/** ゲーム内メニューバーからコンフィグ画面を開き、指定したタブ（日本語名と翻訳キー）に切り替える。 */
const openConfig = (s: Studio, tab: string, key: string) => async (g: Page) => {
  await g.locator(".lm-menubar-button", { hasText: new RegExp(`^${s.t("コンフィグ", "web.menu.config")}$`) }).first().click();
  await g.waitForTimeout(1500);
  await g.locator(".lm-tab", { hasText: new RegExp(`^${s.t(tab, key)}$`) }).first().click();
  await g.waitForTimeout(800);
};

export default async function (s: Studio): Promise<void> {
  await s.play("h-accessibility-config", { skip: 4, before: openConfig(s, "画面", "web.config.tabs.screen") });
  // 初回起動時の既定文字サイズを 200% に設定した状態を撮影する
  const json = JSON.parse(s.read("liminalia.json"));
  json.ui = { ...(json.ui ?? {}), defaults: { ...(json.ui?.defaults ?? {}), textScale: 200 } };
  s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
  await s.page.waitForTimeout(1500);
  await s.play("h-accessibility-large", { skip: 4 });
}
