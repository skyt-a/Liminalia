/**
 * やりたいこと別の演出を実際のプレイヤーで録画する（無音、日英共通）。
 * pnpm exec tsx site/scripts/howto-clips.ts [bg-transition-fade ...]
 * 記事には [![説明](/video/howto/名前.webp)](/video/howto/名前.mp4) と書く。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { FrameFeeder, VIDEO_FPS } from "../../packages/cli/src/video-timeline.ts";
import { makePhoto } from "./shots/howto/image.ts";
import { makeVideos } from "./shots/howto/movie.ts";
import { baseProject } from "./shots/howto.ts";
import { SITE, Studio } from "./shots/lib.ts";

const output = join(SITE, "public/video/howto");
const library = "@bg library.webp";
const dusk = "@bg hill_dusk.webp";
const akari = `${dusk}\n@chara アカリ normal`;
const pair = `${dusk}\n@chara アカリ normal at=left\n@chara ソウ normal at=right`;
const night = "@bg hill_night.webp\n@chara ソウ normal";
const snow = "@particles snow wind=30 layer=front";
const shiori = `${library}\n@chara 栞 normal`;
const photo = "@image photo.png folder=images name=photo x=404 y=120 time=500ms";

// 開始状態、記事と同じ演出、演出開始からポスターに使うコマまでの時間（ms）。
const clips: Record<string, [string, string, number]> = {
  "bg-transition-fade": [library, `${dusk} time=2s`, 900],
  "bg-transition-method": [library, `${dusk} time=2s method=slideInLeft`, 900],
  "bg-transition-pattern": [library, `${dusk} time=2s pattern=circle-out`, 900],
  "bg-transition-rule": [library, `${dusk} time=2s rule=rule_diagonal.png`, 900],
  "camera-zoom": [akari, "@camera zoom=1.5 y=-100 time=1500ms", 1600],
  "camera-layer": [akari, "@layer-camera base zoom=1.3 x=150 time=2000ms", 2100],
  "mask": [library, "@mask time=1s\n@bg hill_dusk.webp\n@mask-off time=1s", 450],
  "mask-flash": [dusk, "@mask color=#ffffff time=100ms\n@mask-off time=600ms", 350],
  "scene-change": [`${library}\n@chara 栞 smile`, "@scene-change hill_night.webp time=1500ms", 500],
  "particles-snow": [night, `${snow}\n@wait 3s`, 2200],
  "particles-rain": [night, "@particles rain wind=30 layer=front\n@wait 3s", 2200],
  "particles-off": [`${night}\n${snow}\n@wait 1s`, "@particles-off time=2s\n@wait 2s", 600],
  "chara-enter": [dusk, "@chara アカリ normal enter=right time=1200ms\n@wait 1200ms", 650],
  "chara-move": [akari, "@chara-move アカリ left=100 anim=true\n@chara ソウ normal at=right", 1100],
  "chara-hide": [pair, "@chara-hide ソウ time=500ms\n@wait 500ms", 300],
  "chara-shake": [pair, "@chara-shake アカリ swing=10 count=2 time=200ms\n@wait 500ms", 100],
  "chara-emote": [pair, "@emote アカリ sweat\n@wait 1500ms", 900],
  "blink": [shiori, "@blink count=2", 120],
  "cutin": [shiori, "@cutin photo.png from=left time=1.5s rotate=-3", 1000],
  "glitch": [akari, "@effect glitch\n@wait 2s", 800],
  "dof": [akari, "@dof sprites blur=8 time=600ms\n@wait 600ms", 850],
  "image-show": [library, photo, 800],
  "image-free": [`${library}\n${photo}`, "@free-image fg1 name=photo time=500ms", 220],
  "movie": [library, "@movie opening.mp4 skip=true", 2000],
  "movie-bg": [shiori, "@bg-movie night_sky.mp4 mute=true\n@wait 3500ms", 1800],
  "movie-stop": [`${library}\n@bg-movie night_sky.mp4 mute=true`, "@stop-bg-movie time=1s", 500],
  "flash": [shiori, "@flash invert count=2 time=50ms", 40],
  "quake": [dusk, "@quake time=800ms count=6 horizontal=20 vertical=20", 300],
  "quake-decay": [dusk, "@quake-decay time=1500ms vertical=60", 250],
};

async function record(studio: Studio, name: string, poster: number) {
  const page = await studio.newPage(960, 540, 1);
  const url = new URL(studio.url);
  url.searchParams.set("start", `start#${name}`);
  url.searchParams.set("autostart", "1");
  page.on("pageerror", console.error);
  await page.goto(url.href, { waitUntil: "networkidle" });
  const ready = () => page.waitForFunction(() => window.__liminalia?.host.waiting === true, null, { timeout: 10000 });
  await ready();
  const cdp = await page.context().newCDPSession(page);
  const feeder = new FrameFeeder();
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    feeder.push(metadata.timestamp ? metadata.timestamp * 1000 : Date.now(), Buffer.from(data, "base64"));
    // 最後のフレームの応答より先にタブが閉じることがある。
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch((error) => {
      if (!page.isClosed()) console.warn(error);
    });
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95 });
  await page.waitForTimeout(650);
  const start = Date.now();
  await page.evaluate(() => window.__liminalia!.host.advance());
  await ready();
  await page.waitForTimeout(950);
  await cdp.send("Page.stopScreencast");
  const frames = feeder.take(start - 600, 0, Date.now());
  await page.close();
  const file = join(output, name);
  if (new Set(frames).size < 4) throw new Error(`${name}: 動きがありません`);
  const input = Buffer.concat(frames);
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "image2pipe", "-framerate", String(VIDEO_FPS), "-i", "-",
    "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "25", "-movflags", "+faststart", file + ".mp4",
  ], { input });
  await sharp(frames[Math.round((poster + 600) * VIDEO_FPS / 1000)]!).webp({ quality: 82 }).toFile(file + ".webp");
  console.log(name, frames.length, "frames");
}

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(clips);
const scenario = names.map((name) => {
  const [before, effect] = clips[name]!;
  return `# ${name}\n@window hide\n${before}\n@wait-click\n${effect}\n@wait-click\n@stop\n`;
}).join("\n");
const dir = baseProject();
try {
  mkdirSync(output, { recursive: true });
  if (names.some((name) => name.startsWith("movie"))) makeVideos(dir);
  const assets = join(dir, "assets");
  if (names.some((name) => name.startsWith("image-") || name === "cutin")) makePhoto(dir);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=1280x720", "-vf", "format=gray,geq=lum='(X+Y)/(W+H)*255'", "-frames:v", "1", join(assets, "images/rule_diagonal.png")]);
  writeFileSync(join(dir, "scenario/start.lim"), scenario);
  const studio = await Studio.launch(dir, 5980);
  try {
    for (const name of names) await record(studio, name, clips[name]![2]);
  } finally {
    await studio.close();
  }
} finally {
  rmSync(dirname(dir), { recursive: true, force: true });
}
