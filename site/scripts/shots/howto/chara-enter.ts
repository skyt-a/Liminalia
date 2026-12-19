// 立ち絵の登場・退場演出と重なり順（@chara の enter / slide / z / solo、@chara-hide の exit）のスクリーンショット撮影
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

const advance = (ms: number) => async (g: Page) => {
  await g.mouse.click(640, 300);
  await g.waitForTimeout(ms);
};

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
　丘の上は、風が強かった。
@chara アカリ normal
アカリ「おまたせ。待った？」
@chara ソウ normal at=right
ソウ「いや、いま来たところだ」
@chara アカリ smile at=left
アカリ「ほら、あっちの空。もう一番星が出てる」
`,
      `# start
@bg hill_dusk.webp
The wind was strong at the top of the hill.
@chara Akari normal
Akari "Sorry I'm late. Did you wait long?"
@chara Sou normal at=right
Sou "No, I just got here."
@chara Akari smile at=left
Akari "Look, over there. The first star is already out."
`,
    ),
  );
  await s.open();
  await s.blocks();
  const normal = new RegExp(`${who(s, "アカリ")} normal`);
  // 右ペインのフォーム単体や立ち位置スライド移動の画像は記事内で未使用のため撮影しない

  // 画面端からスライドイン登場させる（コマンド行をクリックして右ペインの編集フォームから設定）
  await s.edit(normal);
  await s.setSelect("enter", "right");
  await s.setText("time", "1200");
  await s.save();
  await s.play("h-chara-enter-game", { skip: 1, before: advance(40) });

  // 立ち絵の重なり順（z パラメータで後から登場したソウよりアカリを手前に表示）
  await s.edit(normal);
  await s.setText("z", "1");
  await s.save();
  await s.play("h-chara-enter-z", { skip: 3 });
  console.log(s.scenario());
}
