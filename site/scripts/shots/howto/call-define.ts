// 同じ場面や演出を使い回す（@call / @return、マクロ @define、お気に入り）
import { insertAfter, type Studio } from "../lib.ts";
import { tr } from "../howto.ts";

const COMMON = `// どのファイルからも使うシーンとマクロ

@define bell(volume: int = 100, time: duration = 600ms)
@se chime.wav volume=(volume)
@wait (time)
@end

# rules
@chara 栞 normal
栞「貸し出しは二週間です。延ばしたいときは、声をかけてください」
@return`;

const COMMON_EN = `// Scenes and macros used from every file

@define bell(volume: int = 100, time: duration = 600ms)
@se chime.wav volume=(volume)
@wait (time)
@end

# rules
@chara Shiori normal
Shiori "You can borrow books for two weeks. If you need longer, just let me know."
@return`;

export default async function (s: Studio): Promise<void> {
  await s.code();
  await s.toc(true);
  const toc = s.page.locator(".toc");

  // 1. 共通サブルーチンとマクロをまとめる common.lim を新規作成し、コード表示モードで記述する
  await s.settle(3000);
  await askName(s, () => toc.locator(".toc-add").click(), "common");
  await toc.locator("input.toc-name").press("Enter");
  await s.page.waitForTimeout(1500);
  await s.code();
  await s.page.locator(".cm-content").click();
  await s.page.keyboard.press("Meta+a");
  await s.page.keyboard.insertText(tr(s, COMMON, COMMON_EN));
  await s.page.keyboard.press("Escape");
  await s.save();
  await s.page.waitForTimeout(800);
  await s.shot("h-call-define-common", { mark: [s.page.locator(".cm-line", { hasText: "# rules" }).first(), s.page.locator(".cm-line", { hasText: "@return" }).first()] });

  // 2. start.lim で、二つのルートから同じシーンを呼び出す
  await toc.locator(".toc-file-name", { hasText: "start.lim" }).click();
  await s.page.waitForTimeout(1500);
  const call = "@call common#rules";
  const stars = tr(s, /星の図鑑ですか/, /The star atlas\?/);
  const tales = tr(s, /童話集……/, /Fairy tales/);
  await s.rewrite((text) => insertAfter(insertAfter(text, stars, [call]), tales, [call]));
  await s.shot("h-call-define-call", { mark: [await s.cmLine(call)] });

  // 3. マクロを使う: @use common を先頭に書き、結末の鈴の音をマクロの一行にする（コード表示）
  await s.rewrite((text) => text.replace("# start", "@use common\n\n# start").replace("# ending\n@se chime.wav", "# ending\n@bell volume=60"));
  await s.shot("h-call-define-macro", { mark: [await s.cmLine(/@bell volume=60/)], full: true });

  await s.play("h-call-define-game", { skip: 8, choose: [tr(s, "星の図鑑を借りる", "Borrow the star atlas")] });
  await s.play("h-call-define-game2", { skip: 11, choose: [tr(s, "星の図鑑を借りる", "Borrow the star atlas")] });
  console.log(s.scenario());
  console.log("---- common.lim");
  console.log(s.scenario("common"));
}

/** シーン一覧の新規ファイル名入力欄を開いて名前を入力する（他コンポーネントの再描画で閉じた場合は最大 4 回リトライする）。 */
async function askName(s: Studio, open: () => Promise<void>, name: string): Promise<void> {
  const input = s.page.locator(".toc input.toc-name");
  for (let i = 0; i < 4; i++) {
    await open();
    if (await input.waitFor({ timeout: 2000 }).then(() => true, () => false)) break;
  }
  await input.fill(name);
  await s.page.waitForTimeout(300);
}
