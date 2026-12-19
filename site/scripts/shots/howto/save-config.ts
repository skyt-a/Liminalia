// セーブとコンフィグの初期値を決める（セーブスロットの数、バックログ、コンフィグの初期値）
import { commitValue } from "../actions.ts";
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

/** 「ゲームの設定」のプレビュー切り替えボタンと、ゲーム内メニューボタンの翻訳キー。 */
const PREVIEW_KEYS: Record<string, string> = { セーブ: "game.previews.save", コンフィグ: "game.previews.config" };
const MENU_KEYS: Record<string, string> = { セーブ: "web.menu.save", ロード: "web.menu.load", コンフィグ: "web.menu.config" };

export default async function (s: Studio): Promise<void> {
  await s.view("ゲームの設定");
  const field = (path: string) => s.page.locator(`[data-field="${path}"]`);
  const setNumber = async (path: string, value: number) => {
    const input = field(path).locator("input");
    await input.scrollIntoViewIfNeeded();
    await commitValue(input, String(value), () => input.dispatchEvent("change"));
  };
  const preview = (name: string) => s.page.locator(".game-bar").getByRole("button", { name: s.t(name, PREVIEW_KEYS[name]), exact: true }).first().click();

  // セーブとバックログ
  await setNumber("saveSlots", 24);
  await setNumber("backlog", 100);
  await preview("セーブ");
  await s.page.waitForTimeout(2500);
  // セーブスロット数の入力欄が固定検索バーの裏に隠れてハイライト枠が見切れないよう、下方向へ余白付きでスクロールする
  await field("saveSlots").evaluate((el: HTMLElement) => {
    el.style.scrollMarginTop = "80px";
    el.scrollIntoView({ block: "start" });
    el.style.scrollMarginTop = "";
  });
  await s.page.waitForTimeout(300);
  await s.shot("h-save-config-save-settings", { mark: [field("saveSlots"), field("backlog")], full: true });

  // コンフィグの初期値
  await setNumber("defaults.textSpeed", 20);
  await setNumber("defaults.autoWait", 2000);
  await setNumber("defaults.bgm", 60);
  await setNumber("defaults.windowOpacity", 70);
  await field("defaults.textSpeed").scrollIntoViewIfNeeded();
  await preview("コンフィグ");
  await s.page.waitForTimeout(2500);
  await s.shot("h-save-config-defaults", { mark: [field("defaults.textSpeed"), field("defaults.autoWait"), field("defaults.bgm"), field("defaults.windowOpacity")], full: true });

  // ゲームで開いたセーブとコンフィグ
  const open = (name: string) => async (g: import("playwright-core").Page) => {
    await g.locator(".lm-menubar-button", { hasText: new RegExp(`^${s.t(name, MENU_KEYS[name])}$`) }).first().click();
    await g.waitForTimeout(1500);
  };
  await s.play("h-save-config-save", { skip: 5, before: open("セーブ") });

  // 章の名前（セーブスロットに出す）と、セーブしたスロット
  await s.view("ゲームの設定");
  await preview("セーブ");
  const chapter = field("chapterNames").locator("textarea, input").first();
  await chapter.scrollIntoViewIfNeeded();
  await commitValue(chapter, tr(s, "start -> 第一章 図書室の栞", "start -> Chapter 1: Shiori of the Library"), () => chapter.dispatchEvent("change"));
  await s.page.waitForTimeout(1500);
  await s.shot("h-save-config-chapter", { mark: [field("chapterNames")], full: true });
  await s.play("h-save-config-slot", {
    skip: 5,
    before: async (g) => {
      await open("セーブ")(g);
      await g.locator(".lm-slot").first().click();
      await g.waitForTimeout(1200);
      const yes = g.getByRole("button", { name: tr(s, /はい|OK/, /Yes|OK/) }).first();
      if (await yes.isVisible().catch(() => false)) await yes.click();
      await g.waitForTimeout(1200);
    },
  });

  // オートセーブ（冒頭付近に @autosave を挿入し、ロード画面の「A」タブを表示する）
  const bell = tr(s, "　扉の鈴が小さく鳴って", "The bell on the door gave a small ring");
  s.writeScenario(s.scenario().replace(bell, `@autosave\n${bell}`));
  await s.page.waitForTimeout(1200);
  await s.play("h-save-config-auto", {
    skip: 5,
    before: async (g) => {
      await open("ロード")(g);
      await g.locator(".lm-tab", { hasText: /^A$/ }).first().click();
      await g.waitForTimeout(800);
    },
  });
  await s.play("h-save-config-config", { skip: 5, before: open("コンフィグ") });
  await s.play("h-save-config-screen", {
    skip: 5,
    before: async (g) => {
      await open("コンフィグ")(g);
      await g.locator(".lm-tab", { hasText: new RegExp(`^${s.t("画面", "web.config.tabs.screen")}$`) }).first().click();
      await g.waitForTimeout(800);
    },
  });
  // 動作確認（撮影なし）: コンフィグの「初期設定に戻す」で設定した初期値へリセットされることを確認する
  const g = await s.newPage(1280, 720, 1);
  await g.goto(new URL(`?start=start&autostart=1&skip=5${tr(s, "", "&lang=en")}`, s.url).href, { waitUntil: "networkidle" });
  await g.waitForTimeout(3000);
  await open("コンフィグ")(g);
  const speed = () => g.locator(".lm-config-row", { hasText: s.t("テキスト速度", "web.config.textSpeed") }).locator(".lm-config-value").first().textContent();
  console.log("  開いたときのテキスト速度:", await speed());
  await g.getByRole("button", { name: s.t("初期設定に戻す", "web.config.reset") }).click();
  await g.waitForTimeout(600);
  console.log("  初期設定に戻したあとのテキスト速度:", await speed());
  await g.close();
  console.log(s.read("liminalia.json"));
}
