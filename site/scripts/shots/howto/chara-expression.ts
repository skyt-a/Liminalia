// 表情を増やして切り替える（キャラクターの画面で差分を追加、標準の差分、@chara 名前 差分 で表情だけ替える）
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ENGINE, type Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

const SURPRISED = join(ENGINE, "templates/default/assets/characters/akari/surprised.webp");

export default async function (s: Studio): Promise<void> {
  const akari = who(s, "アカリ");
  // Studio 上での差分追加手順を撮影するため、あらかじめ cast.json からアカリの surprised 差分を除外しておく
  const cast = JSON.parse(s.read("cast.json")) as { cast: Record<string, { appearances: Record<string, { variants: Record<string, unknown> }> }> };
  delete cast.cast[akari]!.appearances["default"]!.variants["surprised"];
  s.write("cast.json", `${JSON.stringify(cast, null, 2)}\n`);
  rmSync(join(s.dir, "assets/characters/akari/surprised.webp"));
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「ねえ、あの建物、まだ使われてるのかな」
アカリ「あっ、いま窓が光った！」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "Hey, do you think anyone still uses that building?"
Akari "Oh! A window just lit up!"
`,
    ),
  );
  await s.open();

  // キャラクターの画面で差分を追加
  await s.view("キャラクター");
  await s.page.locator(".chars-item", { hasText: akari }).first().click();
  await s.page.waitForTimeout(800);
  const addVariant = s.page.locator(".chars-variant-add").first();
  await addVariant.scrollIntoViewIfNeeded();
  await s.shot("h-chara-expression-add", { mark: [s.page.locator(".chars-item", { hasText: akari }).first(), addVariant], full: true });
  await s.page.locator("input[type=file][multiple][accept*='.psd']").first().setInputFiles(SURPRISED);
  await s.page.waitForTimeout(2000);
  const added = s.page.locator(".chars-variant", { hasText: "surprised" }).first();
  await added.scrollIntoViewIfNeeded();
  await s.shot("h-chara-expression-added", { mark: [added], full: true });
  const after = JSON.parse(s.read("cast.json")) as typeof cast;
  console.log("cast:", JSON.stringify(after.cast[akari]!.appearances["default"]!.variants["surprised"]));

  // 標準の差分
  const base = s.page.locator(".chars-base").first();
  await base.scrollIntoViewIfNeeded();
  await s.shot("h-chara-expression-base", { mark: [base] });

  // 表情だけ替える
  await s.blocks();
  await s.addPart("立ち絵", tr(s, "あの建物", "that building"), "common");
  await s.setSelect("who", akari);
  await s.setSelect("variant", "surprised");
  await s.setText("time", "300");
  await s.save();
  await s.field("variant").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.shot("h-chara-expression-change", { mark: [s.field("who"), s.field("variant"), s.field("time")] });
  await s.play("h-chara-expression-game", { skip: 1 });
  await s.play("h-chara-expression-game2", { skip: 2 });
  console.log(s.scenario());
}
