// 暗転して場面を替える（@scene-change と、暗転のあいだの BGM）
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** 下校のチャイムのページを表示し終えてから場面転換を始める。 */
async function advance(g: Page): Promise<void> {
  await g.waitForFunction(() => window.__liminalia?.host.waiting === true);
  await g.evaluate(() => window.__liminalia!.host.advance());
}

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bgm quiet_night.wav volume=40
@bg library.webp
@chara 栞 smile
栞「返しに来たときに、感想を聞かせてくださいね」
@se chime.wav
　下校のチャイムが鳴った。
　夜の丘には、だれもいなかった。
　見上げると、星がいくつも出ていた。
`,
      `# start
@bgm quiet_night.wav volume=40
@bg library.webp
@chara Shiori smile
Shiori "When you bring it back, tell me what you thought."
@se chime.wav
The chime rang to send everyone home.
There was no one on the hill at night.
When I looked up, the sky was full of stars.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 「下校のチャイムが鳴った。」の後ろに @scene-change hill_night.webp time=1500ms を入れる
  // （パーツ一覧・行・BGM 停止フォームのスクリーンショットはどのドキュメントページでも未使用のため撮影しない）
  await s.addPart("場面転換", tr(s, "下校のチャイムが鳴った", "The chime rang"), "common");
  await s.pickAsset("image", "hill_night.webp");
  await s.setText("time", "1500");
  await s.save();

  // 暗転の途中と、明転したあと（「下校のチャイム」のページから進める）
  await s.play("h-scene-change-game", {
    skip: 2,
    before: async (g) => {
      await advance(g);
      await g.waitForFunction(() => {
        const fade = document.querySelector(".layer.mask")?.getAnimations()[0];
        if (!fade?.effect) return false;
        fade.pause();
        fade.currentTime = Number(fade.effect.getComputedTiming().duration) * 0.45;
        return true;
      });
    },
  });
  await s.play("h-scene-change-game2", {
    skip: 2,
    before: async (g) => {
      await advance(g);
      await g.getByText(tr(s, "夜の丘には、だれもいなかった。", "There was no one on the hill at night."), { exact: true }).first().waitFor();
    },
  });
  console.log(s.scenario());
}
