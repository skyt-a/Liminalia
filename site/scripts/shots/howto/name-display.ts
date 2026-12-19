// 名前欄の表示名を変更する（話者{name 表示名}、@name、@name-off）
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_night.webp
@chara ソウ normal
ソウ「……こんな時間に、だれだ」
アカリ「そっちこそ、だれ？」
ソウ「名乗るほどの者じゃない」
アカリ「……あやしい」
ソウ「ソウだ。この丘には、ときどき来る」
`,
      `# start
@bg hill_night.webp
@chara Sou normal
Sou "...Who's there at this hour?"
Akari "I could ask you the same thing."
Sou "No one worth naming."
Akari "...Suspicious."
Sou "It's Sou. I come up this hill sometimes."
`,
    ),
  );
  const sou = who(s, "ソウ");
  const unknown = tr(s, "？？？", "???");
  await s.open();
  // 1行だけの表示名変更は、コード表示で話者名の直後に {name ...} を記述する
  await s.code();
  const line = s.page.locator(".cm-line", { hasText: tr(s, "こんな時間に", "at this hour") }).first();
  await line.click();
  await s.page.keyboard.press("Home");
  for (let i = 0; i < sou.length; i++) await s.page.keyboard.press("ArrowRight");
  await s.page.keyboard.type(`{name ${unknown}}`, { delay: 30 });
  await s.page.keyboard.press("Escape");
  await s.save();
  await s.page.waitForTimeout(800);
  await s.shot("h-name-display-inline", { mark: [s.page.locator(".cm-line", { hasText: `{name ${unknown}}` }).first()] });

  // 複数行続けて表示名を変える場合は「表示名」パーツを使う
  await s.blocks();
  await s.searchParts(s.t("表示名", "blocks.names.name"));
  await s.addPart("表示名", tr(s, "そっちこそ", "same thing"));
  await s.setText("who", sou);
  await s.setText("as", unknown);
  await s.save();
  await s.shot("h-name-display-name", { mark: [s.part("表示名"), s.field("who"), s.field("as")], full: true });
  await s.searchParts(s.t("表示名を元に戻す", "blocks.names.name-off"));
  await s.addPart("表示名を元に戻す", tr(s, "あやしい", "Suspicious"));
  await s.setText("who", sou);
  await s.save();
  await s.shot("h-name-display-off", { mark: [s.part("表示名を元に戻す"), s.field("who")], full: true });
  await s.searchParts("");

  await s.play("h-name-display-game", { skip: 1 });
  console.log(s.scenario());
}
