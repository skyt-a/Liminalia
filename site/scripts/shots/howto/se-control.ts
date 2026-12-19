// 効果音を重ねる、ループさせる（@se の channel と loop、@stop-se）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_night.webp
　夜の丘は、しんと静まりかえっていた。
　ポケットのラジオをつけた。
　雑音の向こうで、だれかが天気の話をしている。
　ふいに、強い風が吹いた。
　ラジオを切ると、また静かになった。
`,
      `# start
@bg hill_night.webp
The hill at night was perfectly still.
I switched on the radio in my pocket.
Through the static, someone was talking about the weather.
Suddenly, a strong wind blew.
When I turned off the radio, it was quiet again.
`,
    ),
  );
  await s.open();
  await s.blocks();
  const facts = s.page.locator(".facts-stage");

  // ループする効果音を、チャンネル 1 で鳴らす
  await s.addPart("効果音", tr(s, "ラジオをつけた", "switched on the radio"), "common");
  await s.pickAsset("file", "radio.wav");
  await s.setText("channel", "1");
  await s.setCheck("loop", true);
  await s.save();
  await s.shot("h-se-control-loop", { mark: [s.part("効果音", "common"), s.field("channel"), s.field("loop")] });

  // 別のチャンネルで重ねて鳴らす
  await s.addPart("効果音", tr(s, "雑音の向こう", "Through the static"), "common");
  await s.pickAsset("file", "gust.wav");
  await s.save();
  await s.page.locator(".pane.inspector header button").click();
  await s.select(tr(s, "ふいに、強い風", "Suddenly, a strong wind"));
  await s.settle();
  await s.shot("h-se-control-overlap", { mark: [s.row(/gust/), facts], full: true });

  // チャンネル 1 の効果音を止める
  await s.searchParts(tr(s, "止め", "stop"));
  await s.addPart("効果音停止", tr(s, "ふいに、強い風", "Suddenly, a strong wind"), "sound");
  await s.setText("channel", "1");
  await s.setText("time", "1000");
  await s.save();
  await s.shot("h-se-control-stop", { mark: [s.part("効果音停止", "sound"), s.field("channel"), s.field("time")] });
  await s.searchParts("");
  await s.page.locator(".pane.inspector header button").click();
  await s.select(tr(s, "ラジオを切る", "turned off the radio"));
  await s.settle();
  await s.shot("h-se-control-after", { mark: [s.row(tr(s, /効果音 停止|stop-se/, /Stop sound|stop-se/)), facts], full: true });
  console.log(s.scenario());
}
