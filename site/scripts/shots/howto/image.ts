// 画像を重ねて表示する（@image、@free-image）と、一枚絵のイベント CG
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** プレビューが見えるように右ペインを先頭までスクロールする。 */
async function scrollRightTop(s: Studio): Promise<void> {
  await s.fields.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && p.scrollTop > 0) p.scrollTop = 0;
  });
  await s.page.waitForTimeout(300);
}

/** 写真の表示とカットインに共通の白枠付き素材。 */
export function makePhoto(dir: string): void {
  const a = join(dir, "assets");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(a, "backgrounds/hill_morning.webp"), "-vf", "scale=448:252,pad=472:276:12:12:white", join(a, "images/photo.png")]);
}

function makeAssets(dir: string): void {
  const a = join(dir, "assets");
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  makePhoto(dir);
  mkdirSync(join(a, "backgrounds/stills"), { recursive: true });
  ff(
    "-i", join(a, "backgrounds/hill_morning.webp"),
    "-i", join(a, "characters/akari/smile.webp"),
    "-filter_complex", "[0]scale=1280:720[b];[1]scale=934:1400,crop=934:720:0:0[c];[b][c]overlay=420:40",
    "-frames:v", "1", join(a, "backgrounds/stills/morning_akari.png"),
  );
}

export default async function (s: Studio): Promise<void> {
  makeAssets(s.dir);
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
　放課後の図書室は、いつもより静かだった。
　本の間から、一枚の写真がすべり落ちた。
　朝の丘を写した、古い写真だった。
　写真を本に戻して、目を閉じた。
　あの朝、丘の上で、アカリが笑っていた。
`,
      `# start
@bg library.webp
After school, the library was quieter than usual.
A photo slipped out from between the pages of a book.
It was an old photo of the hill in the morning.
I put the photo back in the book and closed my eyes.
That morning, on top of the hill, Akari had been smiling.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 画像を重ねる
  await s.searchParts(tr(s, "画像", "image"));
  await s.addPart("画像", tr(s, "すべり落ちた", "slipped out"), "screen");
  await s.setSelect("folder", "images");
  await s.pickAsset("file", "photo.png");
  await s.setText("name", "photo");
  await s.setText("x", "404");
  await s.setText("y", "120");
  await s.setText("time", "500");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-image-show", { mark: [s.part("画像", "screen"), s.field("file"), s.field("name")], full: true });
  await s.field("time").scrollIntoViewIfNeeded();
  await s.shot("h-image-place", { mark: [s.field("folder"), s.field("x"), s.field("y")] });
  await s.play("h-image-show-game", { skip: 3 });
  // 表示した画像を消去する
  await s.searchParts("free-image");
  await s.addPart("画像を消す", tr(s, "古い写真だった", "an old photo of the hill"), "screen");
  await s.setSelect("layer", "fg1");
  await s.setText("name", "photo");
  await s.setText("time", "500");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-image-free", { mark: [s.part("画像を消す", "screen"), s.field("layer"), s.field("name")], full: true });
  await s.play("h-image-free-game", { skip: 4 });
  // 一枚絵のイベント CG
  await s.searchParts("");
  await s.addPart("背景", tr(s, "目を閉じた", "closed my eyes"), "common");
  await s.pickAsset("image", "stills/morning_akari.png");
  await s.setText("time", "1000");
  await s.save();
  await scrollRightTop(s);
  await s.shot("h-image-cg", { mark: [s.part("背景", "common"), s.field("image")], full: true });
  await s.play("h-image-cg-game", { skip: 5 });
  console.log(s.scenario());
}
