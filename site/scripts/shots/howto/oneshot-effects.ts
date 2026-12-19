// 一瞬の演出を挟む（@flash、@blink、@cutin、@flipbook、@effect time=）
import { makePhoto } from "./image.ts";
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** ゲーム画面をクリックして次へ進め、演出の途中で待機する。 */
const advance = (ms: number) => async (g: Page) => {
  await g.mouse.click(640, 300);
  await g.waitForTimeout(ms);
};

async function center(s: Studio, name: string): Promise<void> {
  await s.field(name).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(200);
}

export default async function (s: Studio): Promise<void> {
  makePhoto(s.dir);
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
@chara 栞 normal
栞「この本、最後のページに何か挟まってます」
　本を開いた瞬間、目の前が真っ白になった。
……気がつくと、栞がこちらをのぞきこんでいた。
栞「大丈夫ですか？　これ、落ちましたよ」
　朝の丘を写した、古い写真だった。
　写真の中の景色が、一瞬ゆがんだ気がした。
`,
      `# start
@bg library.webp
@chara Shiori normal
Shiori "There's something tucked into the last page of this book."
The moment I opened the book, everything went white.
　...When I came to, Shiori was peering down at me.
Shiori "Are you all right? You dropped this."
It was an old photo of the hill in the morning.
For a moment, the scenery in the photo seemed to warp.
`,
    ),
  );
  await s.open();
  await s.blocks();

  await s.searchParts(tr(s, "フラッシュ", "flash"));
  await s.addPart("フラッシュ", tr(s, "何か挟まってます", "tucked into the last page"));
  await s.setSelect("type", "invert");
  await s.setText("count", "2");
  await s.save();
  await s.shot("h-oneshot-effects-flash", { mark: [s.part("フラッシュ"), s.field("type"), s.field("count")], full: true });

  await s.searchParts(tr(s, "瞬き", "blink"));
  await s.addPart("瞬き", tr(s, "真っ白になった", "everything went white"));
  await s.setText("count", "2");

  await s.searchParts(tr(s, "カットイン", "cut-in"));
  await s.addPart("カットイン", tr(s, "これ、落ちましたよ", "You dropped this"));
  await s.pickAsset("image", "photo.png");
  await s.setSelect("from", "left");
  await s.setText("rotate", "-3");
  await s.setText("time", "1500");
  await s.save();
  await center(s, "from");
  await s.shot("h-oneshot-effects-cutin", { mark: [s.part("カットイン"), s.field("image"), s.field("from"), s.field("rotate")] });

  await s.searchParts(tr(s, "画面効果", "Screen effect"));
  await s.addPart("画面効果", tr(s, "古い写真だった", "an old photo of the hill"));
  await s.setSelect("type", "glitch");
  await s.setText("time", "800");
  await s.save();
  await center(s, "time");
  await s.shot("h-oneshot-effects-effect", { mark: [s.part("画面効果"), s.field("type"), s.field("time")] });
  await s.searchParts("");

  // 各演出の再生途中のゲーム画面を撮影する
  // 既定の 60ms フラッシュは一瞬で消えてキャプチャできないため、ゲーム画面のスクリーンショット撮影時のみ 800ms に延長する
  const scenario = s.scenario();
  s.writeScenario(scenario.replace(/^@flash .*$/m, "@flash invert time=800ms"));
  await s.page.waitForTimeout(1000);
  await s.play("h-oneshot-effects-flash-game", { skip: 1, before: advance(100) });
  s.writeScenario(scenario);
  await s.page.waitForTimeout(1000);
  await s.play("h-oneshot-effects-blink-game", { skip: 2, before: advance(120) });
  await s.play("h-oneshot-effects-cutin-game", { skip: 4, before: advance(900) });
  console.log(s.scenario());
}
