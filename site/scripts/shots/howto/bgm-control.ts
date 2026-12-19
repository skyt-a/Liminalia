// BGM 制御（@bgm のクロスフェードとループ区間、@bgm-volume、@stop-bgm のフェードアウト時間）のスクリーンショット撮影
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  // クロスフェード切り替え先のサンプル音源（和音の短い WAV を ffmpeg で生成）
  execFileSync("ffmpeg", [
    "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "sine=frequency=220:duration=24",
    "-f", "lavfi", "-i", "sine=frequency=277.18:duration=24",
    "-f", "lavfi", "-i", "sine=frequency=329.63:duration=24",
    "-filter_complex", "amix=inputs=3,volume=0.5,afade=t=in:d=2,afade=t=out:st=22:d=2",
    "-ar", "44100", join(s.dir, "assets/bgm/hill_wind.wav"),
  ]);
  s.writeScenario(
    tr(
      s,
      `# start
@bgm quiet_night.wav
@bg library.webp
　放課後の図書室は、いつもより静かだった。
　本を返して、廊下に出た。
@bg hill_dusk.webp
　坂の上に出ると、風が強くなった。
　しばらく、町の明かりを眺めていた。
　気がつくと、あたりはすっかり暗くなっていた。
`,
      `# start
@bgm quiet_night.wav
@bg library.webp
After school, the library was quieter than usual.
I returned my book and stepped out into the hallway.
@bg hill_dusk.webp
When I reached the top of the hill, the wind picked up.
For a while, I gazed at the lights of the town.
Before I knew it, it had gotten completely dark.
`,
    ),
  );
  await s.open();
  await s.blocks();
  const facts = s.page.locator(".facts-stage");

  // 曲を重ねて切り替える
  await s.addPart("BGM", tr(s, "廊下に出た", "into the hallway"), "common");
  await s.pickAsset("file", "hill_wind.wav");
  await s.setText("crossfade", "2000");
  await s.save();
  await s.select(tr(s, "坂の上に出る", "top of the hill"));
  await s.settle();
  await s.edit(/@bgm hill_wind/);
  await s.page.waitForTimeout(800);
  await s.shot("h-bgm-control-switch", { mark: [s.part("BGM", "common"), s.field("file"), s.field("crossfade")], full: true });
  await s.field("loop-end").scrollIntoViewIfNeeded();
  await s.page.waitForTimeout(400);
  await s.shot("h-bgm-control-loop", { mark: [s.field("loop-start"), s.field("loop-end")] });

  // BGM の音量
  await s.searchParts(tr(s, "音量", "volume"));
  await s.addPart("BGM の音量", tr(s, "町の明かり", "lights of the town"), "sound");
  await s.setText("volume", "40");
  await s.setText("time", "1000");
  await s.save();
  await s.searchParts("");
  await s.select(tr(s, "気がつくと", "Before I knew it"));
  await s.settle();
  await s.shot("h-bgm-control-volume", { mark: [s.row(tr(s, /音量|bgm-volume/, /BGM volume|bgm-volume/)), facts], full: true });

  // 止める
  await s.searchParts(tr(s, "止め", "stop"));
  await s.addPart("BGM 停止", tr(s, "気がつくと", "Before I knew it"), "sound");
  await s.setText("time", "3000");
  await s.save();
  await s.shot("h-bgm-control-stop", { mark: [s.part("BGM 停止", "sound"), s.field("time")] });
  console.log(s.scenario());
}
