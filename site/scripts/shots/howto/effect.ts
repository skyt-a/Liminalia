// 画面効果（@effect、@effect-off、被写界深度 @dof）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** プレビューが見えるように右ペインを先頭までスクロールする。 */
async function scrollRightTop(s: Studio): Promise<void> {
  await s.fields.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && p.scrollTop > 0) p.scrollTop = 0;
  });
  await s.page.waitForTimeout(300);
}

const EFFECT = "画面効果";
const OFF = "効果を止める";
const DOF = "ぼかし";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「こんばんは。ここ、入ってもいいですか？」
　一瞬、視界がゆがんだ気がした。
　まばたきをすると、元の夕焼けに戻っていた。
アカリ「どうかしましたか？」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "Good evening. Is it all right if I come in?"
For a moment, my vision seemed to warp.
When I blinked, the sunset was back to normal.
Akari "Is something wrong?"
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 画面効果
  await s.searchParts(tr(s, "画面効果", "Screen effect"));
  await s.addPart(EFFECT, tr(s, "こんばんは", "Good evening"), "system");
  await s.setSelect("type", "glitch");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-effect-glitch", { mark: [s.part(EFFECT, "system"), s.field("type"), s.field("strength")], full: true });
  await s.play("h-effect-glitch-game", { skip: 2 });
  // エフェクトの種類と強さを変更する
  await s.setSelect("type", "mosaic");
  await s.setText("strength", "24");
  await s.save();
  await s.shot("h-effect-strength", { mark: [s.field("type"), s.field("strength")] });
  await s.play("h-effect-mosaic-game", { skip: 2 });
  // 画面効果を解除する
  await s.searchParts("effect-off");
  await s.addPart(OFF, tr(s, "視界がゆがんだ", "vision seemed to warp"), "system");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-effect-off", { mark: [s.part(OFF, "system"), s.field("name")], full: true });
  // 被写界深度
  await s.searchParts(tr(s, "ぼかし", "blur"));
  await s.addPart(DOF, tr(s, "元の夕焼けに戻っていた", "back to normal"), "system");
  await s.setSelect("on", "sprites");
  await s.setText("blur", "8");
  await s.setText("time", "600");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-effect-dof", { mark: [s.part(DOF, "system"), s.field("on"), s.field("blur")], full: true });
  await s.play("h-effect-dof-game", { skip: 4 });
  console.log(s.scenario());
}
