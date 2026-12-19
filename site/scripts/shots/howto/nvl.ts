// 全画面テキスト表示（NVL）、本文クリア、縦書き切り替え（@nvl、@clear、@vertical）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  // 英語版でも、縦書きとルビの組版を示す2段落は日本語のまま残す
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
　夕暮れの丘には、だれもいなかった。
　風が草を揺らし、遠くで鳥が鳴いた。
　わたしは、借りた本を胸に抱えて坂をのぼった。
　丘の上の天文台は、今日も扉を閉ざしている。
　扉の前に、一枚の{r 栞|しおり}が落ちていた。
アカリ「……これ、だれの？」
`,
      `# start
@bg hill_dusk.webp
There was no one on the hill at dusk.
The wind stirred the grass, and a bird called in the distance.
I climbed the slope, holding the book I had borrowed to my chest.
　丘の上の天文台は、今日も扉を閉ざしている。
　扉の前に、一枚の{r 栞|しおり}が落ちていた。
Akari "...Whose is this?"
`,
    ),
  );
  await s.open();
  await s.blocks();
  // NVL にする
  await s.searchParts("NVL");
  await s.addPart("全画面テキスト", "hill_dusk", "screen");
  await s.setSelect("mode", "on");
  await s.save();
  await s.shot("h-nvl-on", { mark: [s.part("全画面テキスト", "screen"), s.field("mode")] });
  // 三つ目の段落のあとで本文を消す
  const clear = /@clear\b/;
  await s.searchParts(s.t("本文を消す"));
  await s.addPart("本文を消す", tr(s, "坂をのぼった", "climbed the slope"), "screen");
  await s.save();
  await s.shot("h-nvl-clear", { mark: [s.part("本文を消す", "screen"), s.row(clear)] });
  // 縦書きに切り替える
  // 英語 UI では短縮ラベル（Vertical）で検索すると説明文に vertical を含む別パーツまでヒットするため、正式名称（Vertical text）で検索する
  await s.searchParts(s.t("縦書き", "blocks.names.vertical"));
  await s.addPart("縦書き", clear, "screen");
  await s.setSelect("mode", "on");
  await s.save();
  await s.shot("h-nvl-vertical", { mark: [s.part("縦書き", "screen"), s.field("mode")] });
  // 台詞の前で横書きとメッセージウィンドウに戻す
  await s.addPart("縦書き", "落ちていた", "screen");
  await s.setSelect("mode", "off");
  await s.save();
  await s.searchParts("NVL");
  await s.addPart("全画面テキスト", /@vertical (?:mode=)?off\b/, "screen");
  await s.setSelect("mode", "off");
  await s.save();
  await s.searchParts("");
  await s.select(tr(s, "これ、だれの", "Whose is this"));
  await s.settle();
  await s.shot("h-nvl-blocks", { mark: [s.page.locator(".blk-list")], full: true });

  await s.play("h-nvl-game", { skip: 3 });
  await s.play("h-nvl-game2", { skip: 5 });
  await s.play("h-nvl-game3", { skip: 6 });
  console.log(s.scenario());
}
