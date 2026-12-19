// シナリオを複数のファイルに分ける（新しいファイル、シーンを追加、別のファイルへの @jump、名前を変更）
import { insertAfter, type Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  await s.code();
  await s.toc(true);
  const toc = s.page.locator(".toc");

  // 1. 新しいファイル
  await s.settle(3000);
  await askName(s, () => toc.locator(".toc-add").click(), "day2");
  await s.shot("h-files-new", { mark: [toc.locator("input.toc-name")] });
  await toc.locator("input.toc-name").press("Enter");
  await s.page.waitForTimeout(1500);

  // 新規作成したファイルにはファイル名と同名のシーンラベルが1つ入っているため、その下に背景と地の文を追加する
  await s.rewrite((text) => insertAfter(text, /^#\s*day2$/, [
    "@bg hill_morning.webp",
    tr(s, "　翌朝、借りた本を鞄に入れて、また坂をのぼった。", "The next morning, I put the borrowed book in my bag and climbed the hill again."),
  ]));

  // 2. シーンを追加（ファイルの行の ＋）
  const head = toc.locator('.toc-file[data-file="day2"]');
  await s.settle(1500);
  await askName(s, async () => {
    await head.hover();
    await head.locator(".toc-file-add").click();
  }, "night");
  await s.shot("h-files-scene", { mark: [head.locator(".toc-file-add"), toc.locator("input.toc-name")] });
  await toc.locator("input.toc-name").press("Enter");
  await s.page.waitForTimeout(1500);
  await s.rewrite((text) => insertAfter(text, /^#\s*night$/, [
    tr(s, "　夜になって、借りた本の最初のページをめくった。", "That night, I turned the first page of the borrowed book."),
  ]));
  await s.settle(1500);
  await s.shot("h-files-day2", { mark: [head.locator("xpath=..")], full: true });

  // 3. start.lim の最後から day2 へジャンプする
  await toc.locator(".toc-file-name", { hasText: "start.lim" }).click();
  await s.page.waitForTimeout(1500);
  await s.rewrite((text) => insertAfter(text, tr(s, /^　帰り道、借りた/, /^On the way home/), ["@jump day2"]));
  await s.shot("h-files-jump", { mark: [await s.cmLine("@jump day2")] });
  await s.play("h-files-game", { start: "day2", skip: 1 });

  // 4. ファイル名を変更する（コンテキストメニュー）
  await s.settle(1500);
  await askName(s, async () => {
    await toc.locator('.toc-file[data-file="day2"] .toc-file-name').click({ button: "right" });
    await s.page.waitForTimeout(400);
    const rename = s.page.locator(".ctx-item", { hasText: s.t("名前を変更", "files.rename") });
    await s.shot("h-files-menu", { mark: [rename] });
    await rename.click();
  }, "chapter2");
  await toc.locator("input.toc-name").press("Enter");
  await s.page.waitForTimeout(1500);
  // 開いていた start.lim のエディタ表示を更新するため、別ファイルへ一度切り替えてから開き直す
  await toc.locator(".toc-file-name", { hasText: "chapter2.lim" }).click();
  await s.page.waitForTimeout(1200);
  await toc.locator(".toc-file-name", { hasText: "start.lim" }).click();
  await s.page.waitForTimeout(1500);
  await s.shot("h-files-renamed", { mark: [toc.locator('.toc-file[data-file="chapter2"]'), await s.cmLine("@jump chapter2")], full: true });

  console.log(s.scenario());
  console.log("---- chapter2.lim");
  console.log(s.scenario("chapter2"));
}

/** シーン一覧の名前入力欄を開いて入力する（再描画と重なって入力欄が閉じることがあるため、開くまでリトライする）。 */
async function askName(s: Studio, open: () => Promise<void>, name: string): Promise<void> {
  const input = s.page.locator(".toc input.toc-name");
  for (let i = 0; i < 4; i++) {
    await open();
    if (await input.waitFor({ timeout: 2000 }).then(() => true, () => false)) break;
  }
  await input.fill(name);
  await s.page.waitForTimeout(300);
}
