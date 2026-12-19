// 画面を揺らす（@quake、@quake-decay）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

const DECAY = "弱まる揺れ";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
　帰り道、借りた本を胸に抱えて、坂をくだった。
　そのとき、足もとが大きく揺れた。
　揺れはすぐに収まり、また静かになった。
`,
      `# start
@bg hill_dusk.webp
On the way home, I walked down the hill, holding the book to my chest.
Just then, the ground shook hard beneath my feet.
The shaking soon died down, and all was quiet again.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 画面の揺れ
  await s.searchParts(tr(s, "揺", "shake"));
  await s.addPart("画面の揺れ", tr(s, "坂をくだった", "walked down the hill"), "screen");
  await s.setText("time", "800");
  await s.setText("count", "6");
  await s.setText("horizontal", "20");
  await s.setText("vertical", "20");
  await s.save();
  await s.shot("h-quake-quake", { mark: [s.part("画面の揺れ", "screen"), s.field("time"), s.field("vertical")], full: true });
  // だんだん弱まる揺れ
  await s.addPart(DECAY, tr(s, "足もとが大きく揺れた", "the ground shook hard"), "screen");
  await s.setText("time", "1500");
  await s.setText("vertical", "60");
  await s.save();
  await s.shot("h-quake-decay", { mark: [s.part(DECAY, "screen"), s.field("time"), s.field("vertical")], full: true });
  console.log(s.scenario());
}
