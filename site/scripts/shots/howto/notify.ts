// 画面端に通知を表示する（@notify）
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
@chara 栞 smile
栞「星の図鑑ですね。貸出カードに名前を書いておきます」
栞「返却は二週間後です」
`,
      `# start
@bg library.webp
@chara Shiori smile
Shiori "The star atlas, then. I'll write your name on the checkout card."
Shiori "Please bring it back in two weeks."
`,
    ),
  );
  await s.open();
  await s.blocks();
  await s.searchParts(s.t("通知", "blocks.tile.notify"));
  await s.addPart("通知", tr(s, "貸出カードに名前を", "checkout card"));
  await s.setText("text", tr(s, "星の図鑑を借りた", "Borrowed the star atlas"));
  await s.setText("kind", "success");
  await s.save();
  await s.shot("h-notify-part", { mark: [s.part("通知"), s.field("text"), s.field("kind")], full: true });
  await s.addPart("通知", tr(s, /星の図鑑を借りた/, /Borrowed the star atlas/));
  await s.setText("text", tr(s, "貸出カードに名前が書き足された", "Your name was added to the checkout card"));
  await s.setText("title", tr(s, "記録", "Record"));
  await s.save();
  await s.searchParts("");
  await s.play("h-notify-game", {
    skip: 1,
    before: async (g) => {
      await g.mouse.click(640, 300);
      await g.waitForTimeout(700);
    },
  });
  console.log(s.scenario());
}
