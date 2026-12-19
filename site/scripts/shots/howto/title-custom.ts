// タイトル画面を作り込む（背景、BGM、タイトルロゴ、クリア後に替わるタイトル）
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

/**
 * サンプル用のタイトルロゴ画像（透過 PNG）をブラウザ上で描画して一時フォルダに出力する（素材への登録は Studio UI から行う）。
 * 英語版はタイトル文字列が長いため、フォントサイズと字間を詰めて描画する（translate.ts の英語ロゴと同サイズ）。
 */
async function makeLogo(s: Studio): Promise<string> {
  const file = join(mkdtempSync(join(tmpdir(), "liminalia-logo-")), "title_logo.png");
  const p = await s.browser.newPage({ viewport: { width: tr(s, 1000, 1200), height: 400 }, deviceScaleFactor: 1 });
  const [title, size, spacing] = tr(s, ["図書室の栞", 104, ".18em"], ["Shiori of the Library", 76, ".12em"]);
  const [sub, subSpacing] = tr(s, ["としょしつのしおり", ".6em"], ["a short story", ".4em"]);
  await p.setContent(`<!doctype html><html><body style="margin:0;background:transparent">
<div id="logo" style="display:inline-block;padding:24px 48px;text-align:center;color:#fff;font-family:'Hiragino Mincho ProN','Yu Mincho',serif;text-shadow:0 2px 14px rgba(0,0,0,.65)">
  <div style="font-size:${size}px;letter-spacing:${spacing};line-height:1.2">${title}</div>
  <div style="margin:14px auto 0;width:70%;border-top:2px solid rgba(255,255,255,.8)"></div>
  <div style="margin-top:12px;font-size:30px;letter-spacing:${subSpacing}">${sub}</div>
</div></body></html>`);
  await p.locator("#logo").screenshot({ path: file, omitBackground: true });
  await p.close();
  return file;
}

/** タイトル画面から「はじめから」で始め、最後まで読み進めてタイトル画面に戻る。 */
async function playThrough(s: Studio, g: Page): Promise<void> {
  await g.getByText(s.t("はじめから", "web.title.start"), { exact: true }).first().click();
  await g.waitForTimeout(1500);
  for (let i = 0; i < 80; i++) {
    if (await g.locator(".lm-title").isVisible().catch(() => false)) break;
    const choice = g.locator(".choices button").first();
    if (await choice.isVisible().catch(() => false)) await choice.click();
    else await g.mouse.click(640, 560);
    await g.waitForTimeout(700);
  }
  await g.waitForTimeout(2500);
}

export default async function (s: Studio): Promise<void> {
  const logo = await makeLogo(s);

  // 素材の画面の「画像」に、ロゴを「ファイルを追加」で入れる
  await s.view("素材");
  const kind = s.page.locator(".assets-kind", { hasText: new RegExp(`^${s.t("画像", "assets.kinds.image")}`) }).first();
  await kind.click();
  await s.page.waitForTimeout(800);
  const addFile = s.page.getByRole("button", { name: s.t("ファイルを追加", "assets.add") }).first();
  const chooser = s.page.waitForEvent("filechooser");
  await addFile.click();
  await (await chooser).setFiles(logo);
  await s.page.waitForTimeout(2000);
  await s.shot("h-title-custom-asset", { mark: [kind, addFile], full: true });

  // ゲームの設定 → タイトル画面
  await s.view("ゲームの設定");
  await s.page.getByRole("button", { name: s.t("タイトル"), exact: true }).first().click();
  await s.page.waitForTimeout(1500);
  const field = (path: string) => s.page.locator(`[data-field="${path}"]`);
  await field("title.background").locator("select").scrollIntoViewIfNeeded();
  await field("title.background").locator("select").selectOption("hill_dusk.webp");
  await field("title.bgm").locator("select").selectOption("quiet_night.wav");
  await field("title.logo").locator("select").selectOption("title_logo.png");
  await s.page.waitForTimeout(2500);
  await s.shot("h-title-custom-settings", { mark: [field("title.background"), field("title.bgm"), field("title.logo")], full: true });

  // クリア後に替わるタイトル（「タイトルを追加」で行を足し、条件と背景を入れる）
  const variantsField = field("title.variants");
  await variantsField.scrollIntoViewIfNeeded();
  await variantsField.getByRole("button", { name: s.t("タイトルを追加") }).click();
  await s.page.waitForTimeout(400);
  const vrow = variantsField.locator(".game-list-row").last();
  const cond = vrow.locator(`[aria-label="${s.t("条件")}"]`).first();
  await cond.fill("(system.cleared)");
  await cond.dispatchEvent("change");
  await s.page.waitForTimeout(400);
  const bg = vrow.locator(`[aria-label="${s.t("背景", "game.fields.titleBackground")}"]`).first();
  if ((await bg.evaluate((el) => el.tagName)) === "SELECT") await bg.selectOption("hill_morning.webp");
  else {
    await bg.fill("hill_morning.webp");
    await bg.dispatchEvent("change");
  }
  await s.page.waitForTimeout(800);
  // Tab 移動で次のセクション（カーソル設定）にフォーカスが移るとプレビューが「本文」に切り替わるため、「タイトル」プレビューに戻す
  await s.page.getByRole("button", { name: s.t("タイトル"), exact: true }).first().click();
  await s.page.waitForTimeout(2000);
  await s.shot("h-title-custom-variants", { mark: [field("title.variants")], full: true });

  // シナリオの終わりで、クリアしたことを全セーブ共通の変数に入れる
  await s.blocks();
  await s.addPart("変数", tr(s, /坂をくだった/, /walked down the hill/), "flow");
  await s.typeLine("@set system.cleared = true");
  await s.save();
  await s.shot("h-title-custom-set", { mark: [s.part("変数", "flow"), s.row(/system\.cleared/)] });

  await s.play("h-title-custom-game", { title: true });
  await s.play("h-title-custom-cleared", { title: true, before: (g) => playThrough(s, g) });
  // 動作確認（撮影なし）: 「タイトルの文字を表示する」をオフにし、ロゴ画像も未設定のときにタイトル文字が非表示になることを確認する
  await s.view("ゲームの設定");
  await s.page.getByRole("button", { name: s.t("タイトル"), exact: true }).first().click();
  await s.page.waitForTimeout(1500);
  const title = s.page.frameLocator(".game-frame").locator(".lm-title-name");
  await field("title.logo").locator("select").selectOption("");
  await s.page.waitForTimeout(2000);
  console.log("  ロゴなしの題名:", await title.count());
  await field("title.showName").locator("input").uncheck();
  await s.page.waitForTimeout(2000);
  console.log("  タイトルの文字を外したあとの題名:", await title.count());
  console.log(s.read("liminalia.json"));
  console.log(s.scenario());
}
