// 暗転、明転、フラッシュ演出（@mask、@mask-off、color 指定による白フラッシュ）
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** ゲーム画面をクリックして次へ進め、演出の途中で待機する。 */
const advance = (ms: number) => async (g: Page) => {
  await g.mouse.click(640, 300);
  await g.waitForTimeout(ms);
};

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
　放課後の図書室は、いつもより静かだった。
　下校のチャイムが鳴った。
@bg hill_dusk.webp
　帰り道、借りた本を胸に抱えて、坂をくだった。
　そのとき、空が白く光った。
`,
      `# start
@bg library.webp
After school, the library was quieter than usual.
The chime rang to send everyone home.
@bg hill_dusk.webp
On the way home, I walked down the hill, holding the book to my chest.
Just then, the sky flashed white.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 暗転
  await s.addPart("暗転", tr(s, "下校のチャイム", "The chime rang"), "common");
  await s.setText("time", "1000");
  await s.save();
  await s.shot("h-mask-mask", { mark: [s.part("暗転", "common"), s.field("time")], full: true });
  // 明転
  await s.addPart("明転", "hill_dusk", "common");
  await s.setText("time", "1000");
  await s.save();
  await s.shot("h-mask-off", { mark: [s.part("明転", "common"), s.field("time")], full: true });
  await s.play("h-mask-game", { skip: 2, before: advance(500) });
  await s.play("h-mask-game2", { skip: 2, before: advance(1600) });
  // フラッシュ: 白で一瞬マスクしてから解除する
  await s.addPart("暗転", tr(s, "坂をくだった", "walked down the hill"), "common");
  await s.setText("color", "#ffffff");
  await s.setText("time", "100");
  await s.save();
  await s.addPart("明転", tr(s, /暗転.*ffffff|#ffffff/, /Fade out.*ffffff|#ffffff/), "common");
  await s.setText("time", "600");
  await s.save();
  await s.edit(/#ffffff/);
  await s.pick(s.row(/#ffffff/));
  await s.page.waitForTimeout(600);
  await s.shot("h-mask-flash", { mark: [s.row(/#ffffff/), s.field("color")], full: true });
  await s.play("h-mask-flash-game", { skip: 3, before: advance(200) });
  console.log(s.scenario());
}
