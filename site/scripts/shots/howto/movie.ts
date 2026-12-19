// 動画を流す（@movie、@bg-movie、@stop-bg-movie）
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** プレビューが見えるように右ペインを先頭までスクロールする。 */
async function scrollRightTop(s: Studio): Promise<void> {
  await s.fields.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && p.scrollTop > 0) p.scrollTop = 0;
  });
  await s.page.waitForTimeout(300);
}

/** サンプル用の動画素材を生成する（夕暮れの丘へズームする 4 秒動画と、夜の丘を左右にパンする 4 秒動画）。 */
export function makeVideos(dir: string): void {
  const a = join(dir, "assets");
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff(
    "-loop", "1", "-i", join(a, "backgrounds/hill_dusk.webp"),
    "-vf", "scale=2560:1440,zoompan=z='1+0.15*on/96':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=96:s=1280x720:fps=24,fade=in:0:12,fade=out:84:12,format=yuv420p",
    "-frames:v", "96", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", join(a, "video/opening.mp4"),
  );
  ff(
    "-loop", "1", "-i", join(a, "backgrounds/hill_night.webp"),
    "-vf", "scale=1400:788,crop=1280:720:x='60+60*sin(2*PI*t/4)':y=34,format=yuv420p",
    "-t", "4", "-r", "24", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", join(a, "video/night_sky.mp4"),
  );
}

/** ゲーム画面をクリックして次へ進め、指定時間待機する。 */
const advance = (ms: number) => async (g: Page) => {
  await g.mouse.click(640, 300);
  await g.waitForTimeout(ms);
};

const STOP = "背景動画を消す";

export default async function (s: Studio): Promise<void> {
  makeVideos(s.dir);
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
　放課後の図書室は、いつもより静かだった。
　ふと、あの丘の夕焼けを思い出した。
　気がつくと、夜の丘に立っていた。
　星が、ゆっくりと流れていく。
　目を開けると、そこは図書室だった。
`,
      `# start
@bg library.webp
After school, the library was quieter than usual.
All at once, I remembered the sunset on that hill.
Before I knew it, I was standing on the hill at night.
The stars drifted slowly across the sky.
When I opened my eyes, I was back in the library.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 動画を流す
  await s.searchParts(tr(s, "動画", "movie"));
  await s.addPart("動画", tr(s, "思い出した", "remembered the sunset"), "screen");
  await s.pickAsset("file", "opening.mp4");
  await s.setCheck("skip", true);
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-movie-movie", { mark: [s.part("動画", "screen"), s.field("file"), s.field("skip")], full: true });
  await s.play("h-movie-movie-game", { skip: 2, before: advance(2000) });
  // 背景動画を再生する
  await s.searchParts(s.t("背景動画", "blocks.names.bg-movie"));
  await s.addPart("背景動画", /opening\.mp4/, "screen");
  await s.pickAsset("file", "night_sky.mp4");
  await s.setCheck("mute", true);
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-movie-bg", { mark: [s.part("背景動画", "screen"), s.field("file"), s.field("loop"), s.field("mute")], full: true });
  await s.play("h-movie-bg-game", { skip: 3, wait: 6000 });
  // 背景動画を停止する
  await s.searchParts(s.t(STOP, "blocks.names.stop-bg-movie"));
  await s.addPart(STOP, tr(s, "ゆっくりと流れていく", "drifted slowly"), "screen");
  await s.setText("time", "1000");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-movie-stop", { mark: [s.part(STOP, "screen"), s.field("time")], full: true });
  await s.play("h-movie-stop-game", { skip: 5 });
  console.log(s.scenario());
}
