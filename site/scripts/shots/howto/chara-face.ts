// 顔ウィンドウを出す（キャラクターの画面の「顔の位置」で範囲を決め、ゲームの設定の「顔ウィンドウ」、@face で表情を決める）
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

type CastFile = { cast: Record<string, { appearances: Record<string, { face?: unknown }> }> };

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_night.webp
　坂の下から、聞き慣れた声がした。
アカリ「ソウくーん、まだそこにいる？」
ソウ「ああ。上がってこいよ」
アカリ「うん、いま行く！」
`,
      `# start
@bg hill_night.webp
A familiar voice came from the bottom of the hill.
Akari "Sou! Are you still up there?"
Sou "Yeah. Come on up."
Akari "Okay, I'm coming!"
`,
    ),
  );
  await s.open();

  // 顔の範囲: キャラクターの画面の「顔の位置」で決め、「ゲームの顔ウィンドウにも使う」を入れる
  await s.view("キャラクター");
  for (const ja of ["アカリ", "ソウ"]) {
    await s.page.locator(".chars-item", { hasText: who(s, ja) }).first().click();
    await s.page.waitForTimeout(1200);
    const check = s.page.locator(".chars-face-game input[type=checkbox]").first();
    await check.scrollIntoViewIfNeeded();
    await check.check();
    await s.page.waitForTimeout(1500);
    if (ja === "アカリ") await s.shot("h-chara-face-range", { mark: [s.page.locator(".chars-face-edit").first(), s.page.locator(".chars-face-game").first()] });
  }
  const cast = JSON.parse(s.read("cast.json")) as CastFile;
  console.log("face:", JSON.stringify(cast.cast[who(s, "アカリ")]!.appearances["default"]!.face), JSON.stringify(cast.cast[who(s, "ソウ")]!.appearances["default"]!.face));

  // ゲームの設定の「顔ウィンドウ」
  await s.view("ゲームの設定");
  const section = s.page.locator('.game-section[data-section="face"]').first();
  await section.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await section.locator('[data-field="face.show"] select').selectOption("offstage");
  await s.page.waitForTimeout(600);
  await section.locator('[data-field="face.side"] select').selectOption("left");
  await s.page.waitForTimeout(1200);
  await s.shot("h-chara-face-settings", { mark: [section.locator('[data-field="face.show"]'), section.locator('[data-field="face.side"]')] });
  console.log("liminalia.json ui.face:", JSON.stringify((JSON.parse(s.read("liminalia.json")) as { ui?: { face?: unknown } }).ui?.face));

  // 表情を決める
  await s.blocks();
  await s.searchParts(s.t("顔ウィンドウ"));
  await s.addPart("顔ウィンドウ", tr(s, "上がってこいよ", "Come on up"), "system");
  await s.setSelect("who", who(s, "アカリ"));
  await s.setSelect("variant", "smile");
  await s.save();
  await s.shot("h-chara-face-part", { mark: [s.part("顔ウィンドウ", "system"), s.field("who"), s.field("variant")] });
  console.log(s.scenario());

  await s.play("h-chara-face-game", { skip: 2 });
  await s.play("h-chara-face-game2", { skip: 4 });
}
