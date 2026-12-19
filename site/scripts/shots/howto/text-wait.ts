// クリック待ち、改行、テキスト速度（{click}、{br}、{speed}、@text-speed、@wait-click）
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(`# start
@bg library.webp
${tr(s, "　放課後の図書室は、いつもより静かだった。", "After school, the library was quieter than usual.")}
${tr(s, "　奥の棚で、ページをめくる音がした。{click}だれもいないはずなのに。", "From the back shelf came the sound of a page turning. {click}But no one was supposed to be here.")}
${tr(s, "　棚の札には、こう書いてあった。{br}「返却は、ここへ」", 'The sign on the shelf said:{br}"Returns go here."')}
${tr(s, "アカリ「{speed 300ms ……}だれか、いるの？」", `${who(s, "アカリ")} "{speed 300ms ...}Is someone there?"`)}
@text-speed 80ms
${tr(s, "　返事はない。風が窓を鳴らしただけだった。", "No answer. Only the wind rattling the window.")}
@text-speed-reset
@bg hill_dusk.webp
@wait-click
`);

  // シナリオ更新通知バナーは開発サーバー専用の表示なので、ゲーム画面のスクリーンショットでは非表示にする。
  const hideDevNotice = async (page: Page) => {
    await page.addStyleTag({ content: ".lm-play-dev-banner { display: none; }" });
  };
  await s.play("h-text-wait-game", { skip: 2, before: hideDevNotice });
  await s.play("h-text-wait-game2", { skip: 2, before: async (g) => {
    await hideDevNotice(g);
    await g.mouse.click(640, 360);
    await g.waitForTimeout(2500);
  } });
  await s.play("h-text-wait-game3", { skip: 3, before: hideDevNotice });
  console.log(s.scenario());
}
