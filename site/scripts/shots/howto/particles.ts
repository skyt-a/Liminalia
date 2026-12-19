// 雪や雨を降らせる（@particles、@particles-off）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** プレビューが見えるように右ペインを先頭までスクロールする。 */
async function scrollRightTop(s: Studio): Promise<void> {
  await s.fields.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && p.scrollTop > 0) p.scrollTop = 0;
  });
  await s.page.waitForTimeout(300);
}

const PARTICLES = "雨、雪、桜";
const OFF = "雨や雪を止める";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_night.webp
@chara ソウ normal
　夜になって、丘はすっかり冷えこんでいた。
ソウ「……雪だ」
　雪はしばらく降り続き、やがて止んだ。
`,
      `# start
@bg hill_night.webp
@chara Sou normal
Night had fallen, and the hill had grown bitterly cold.
Sou "...It's snowing."
The snow kept falling for a while, then finally stopped.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // パーティクル（雪）を表示する
  await s.searchParts(tr(s, "パーティクル", "particles"));
  await s.addPart(PARTICLES, tr(s, "冷えこんでいた", "bitterly cold"), "screen");
  await s.setSelect("preset", "snow");
  await s.setText("wind", "30");
  await s.setSelect("layer", "front");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-particles-snow", { mark: [s.part(PARTICLES, "screen"), s.field("preset")], full: true });
  await s.field("layer").scrollIntoViewIfNeeded();
  await s.shot("h-particles-layer", { mark: [s.field("wind"), s.field("layer")] });
  await s.play("h-particles-snow-game", { skip: 2 });
  // プリセットを雨に切り替えて撮影する
  await s.setSelect("preset", "rain");
  await s.save();
  await s.play("h-particles-rain-game", { skip: 2 });
  await s.setSelect("preset", "snow");
  await s.save();
  // パーティクルを停止する
  await s.addPart(OFF, tr(s, "雪だ", "It's snowing"), "screen");
  await s.setText("time", "2000");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-particles-off", { mark: [s.part(OFF, "screen"), s.field("time")], full: true });
  await s.play("h-particles-off-game", { skip: 3 });
  console.log(s.scenario());
}
