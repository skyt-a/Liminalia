// 画像ボタン選択肢（選択肢行の image / hover / x / y 指定）のスクリーンショット撮影
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceLine, type Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** 本の表紙を模したボタン画像（通常状態と枠を明るくしたホバー状態、テキストなし）を ffmpeg で生成する。 */
function makeButtons(): string[] {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-buttons-"));
  const stars = "drawbox=x=58:y=86:w=10:h=10:color=0xf5d76e:t=fill,drawbox=x=128:y=64:w=8:h=8:color=0xf5d76e:t=fill,drawbox=x=150:y=140:w=12:h=12:color=0xf5d76e:t=fill,drawbox=x=84:y=170:w=8:h=8:color=0xf5d76e:t=fill,drawbox=x=120:y=210:w=10:h=10:color=0xf5d76e:t=fill";
  const band = "drawbox=x=14:y=120:w=192:h=40:color=0xd9b45a:t=fill";
  const books = [
    { name: "book_stars", bg: "0x1d2a52", extra: stars },
    { name: "book_tales", bg: "0x6b2430", extra: band },
  ];
  const out: string[] = [];
  for (const b of books) {
    for (const [suffix, border, t] of [["", "0xd9b45a", 6], ["_on", "0xfff3c4", 12]] as const) {
      const file = join(dir, `${b.name}${suffix}.png`);
      const vf = `drawbox=x=14:y=14:w=192:h=272:color=${border}:t=${t},${b.extra}`;
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${b.bg}:s=220x300`, "-vf", vf, "-frames:v", "1", file]);
      out.push(file);
    }
  }
  return out;
}

export default async function (s: Studio): Promise<void> {
  // 1. 生成したボタン画像を「素材」画面の「画像」カテゴリへ追加する
  await s.view("素材");
  await s.page.locator(".assets-kinds").getByText(s.t("画像", "assets.kinds.image"), { exact: true }).first().click();
  await s.page.waitForTimeout(600);
  const chooser = s.page.waitForEvent("filechooser");
  await s.page.locator(".assets-bar").getByRole("button", { name: s.t("ファイルを追加", "assets.add") }).click();
  await (await chooser).setFiles(makeButtons());
  await s.page.waitForTimeout(2500);
  await s.shot("h-choice-image-assets", { mark: [s.page.locator(".assets-bar").getByRole("button", { name: s.t("ファイルを追加", "assets.add") }), s.page.locator(".assets-grid")], full: true });

  // 2. 選択肢行の末尾に image、hover、座標（x, y）を追記する
  const stars = tr(s, "星の図鑑を借りる", "Borrow the star atlas");
  const tales = tr(s, "古い童話集を借りる", "Borrow the old book of fairy tales");
  await s.rewrite((text) =>
    replaceLine(
      replaceLine(text, (l) => l === `- ${stars} -> #stars`, [`- ${stars} -> #stars image=book_stars.png hover=book_stars_on.png x=380 y=150`]),
      (l) => l === `- ${tales} -> #tales`,
      [`- ${tales} -> #tales image=book_tales.png hover=book_tales_on.png x=680 y=150`],
    ),
  );
  const line = s.page.locator(".cm-line", { hasText: "book_tales.png" }).first();
  await line.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(500);
  await s.shot("h-choice-image-code", { mark: [s.page.locator(".cm-line", { hasText: "book_stars.png" }).first(), line] });

  // 3. ゲーム画面での表示（通常状態と、1 つ目のボタンにホバーした状態）を撮影する
  await s.play("h-choice-image-game", { skip: 7 });
  await s.play("h-choice-image-hover", {
    skip: 7,
    before: async (g) => {
      await g.locator("button.choice-image").first().hover();
      await g.waitForTimeout(500);
    },
  });
  await s.play("h-choice-image-after", { skip: 7, before: async (g) => {
    await g.locator("button.choice-image").nth(1).click();
    await g.waitForTimeout(3000);
  } });
  console.log(s.scenario());
}
