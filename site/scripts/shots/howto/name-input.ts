// プレイヤーに名前を入力してもらう（@text-input で変数に格納し、本文で {= ...} で展開する）
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
@chara 栞 smile
栞「貸し出しカードに、お名前を書いてもらえますか？」
`,
      `# start
@bg library.webp
@chara Shiori smile
Shiori "Could you write your name on the library card?"
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 名前入力パーツを追加し、入力値を game.name に格納する
  await s.searchParts(tr(s, "入力", "input"));
  await s.addPart("名前の入力", tr(s, "お名前を書いて", "write your name"), "system");
  await s.setText("variable", "game.name");
  await s.setText("prompt", tr(s, "お名前を入力してください", "Please enter your name."));
  await s.setText("placeholder", tr(s, "名前", "Name"));
  await s.setText("max", "8");
  await s.setCheck("required", true);
  await s.save();
  await s.shot("h-name-input-part", { mark: [s.part("名前の入力", "system"), s.field("variable"), s.field("prompt"), s.field("required")] });
  // 入力された名前を台詞の中で展開する
  await s.searchParts("");
  await s.addPart("台詞", undefined, "common");
  await s.typeLine(tr(s, "栞「{= game.name}さんですね。返却の日も、カードに書いておきます」", `Shiori "So you're {= game.name}. I'll write the return date on the card, too."`));
  await s.save();
  const date = tr(s, "返却の日", "return date");
  await shotEditing(s, date, "h-name-input-say");
  await s.select(date);
  await s.settle();
  await s.shot("h-name-input-blocks", { mark: [s.row(date)], full: true });

  const ask = async (g: Page) => {
    await g.mouse.click(640, 360);
    await g.waitForTimeout(1500);
  };
  await s.play("h-name-input-game", { skip: 1, before: ask });
  await s.play("h-name-input-game2", {
    skip: 1,
    before: async (g) => {
      await ask(g);
      await g.locator("input").first().fill(tr(s, "ハルカ", "Haruka"));
      await g.locator("input").first().press("Enter");
      await g.waitForTimeout(3000);
    },
  });
  console.log(s.scenario());
}

/** 確定済みの行の本文を再クリックしてインライン編集状態にし、撮影後に編集を終了する。 */
async function shotEditing(s: Studio, text: string, name: string): Promise<void> {
  await s.select(text);
  await s.row(text).getByText(text).first().click();
  await s.page.waitForTimeout(600);
  await s.shot(name, { mark: [s.row(text)] });
  await s.page.keyboard.press("Escape");
  await s.page.waitForTimeout(300);
}
