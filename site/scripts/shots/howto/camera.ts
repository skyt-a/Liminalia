// カメラで寄る、引く（@camera、@reset-camera、@layer-camera）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** 右ペインのプレビューが画面内に収まるようスクロール位置を先頭へ戻す。 */
async function scrollRightTop(s: Studio): Promise<void> {
  await s.fields.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && p.scrollTop > 0) p.scrollTop = 0;
  });
  await s.page.waitForTimeout(300);
}

const LAYER = "レイヤーカメラ";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「こんばんは。ここ、入ってもいいですか？」
アカリ「この丘から見る夕焼けが、好きなんです」
　風が吹いて、遠くの街の灯りがにじんだ。
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "Good evening. Is it all right if I come in?"
Akari "I love watching the sunset from this hill."
The wind blew, and the distant lights of the town blurred.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 寄る
  await s.searchParts(tr(s, "カメラ", "camera"));
  await s.addPart("カメラ", tr(s, "こんばんは", "Good evening"), "screen");
  await s.setText("zoom", "1.5");
  await s.setText("y", "-100");
  await s.setText("time", "1500");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-camera-zoom", { mark: [s.part("カメラ", "screen"), s.field("zoom"), s.field("y")], full: true });
  await s.play("h-camera-zoom-game", { skip: 2 });
  // 元に戻す
  await s.addPart("カメラを元に戻す", tr(s, "夕焼けが", "watching the sunset"), "screen");
  await s.setText("time", "800");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-camera-reset", { mark: [s.part("カメラを元に戻す", "screen"), s.field("time")], full: true });
  // 背景だけを動かす
  await s.searchParts(tr(s, "カメラ", "camera"));
  await s.addPart(LAYER, tr(s, /カメラを元に戻す|reset-camera/, /Reset camera|reset-camera/), "screen");
  await s.setSelect("layer", "base");
  await s.setText("zoom", "1.3");
  await s.setText("x", "150");
  await s.setText("time", "2000");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-camera-layer", { mark: [s.part(LAYER, "screen"), s.field("layer"), s.field("zoom")], full: true });
  await s.play("h-camera-layer-game", { skip: 3 });
  console.log(s.scenario());
}
