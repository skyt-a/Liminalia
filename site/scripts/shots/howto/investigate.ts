// クリック調査シーンを作る（data/investigation.json、プラグインタブのデータフォーム、@investigate）
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

/** 開発サーバー起動後に追加した data/ 配下のファイルはプレイヤー側に自動通知されないため、liminalia.json の ui 設定を更新してプロジェクト情報を再構築させる。 */
function refreshProject(s: Studio): void {
  const json = JSON.parse(s.read("liminalia.json"));
  json.ui = { ...(json.ui ?? {}), backlogChoices: true };
  s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
}

export default async function (s: Studio): Promise<void> {
  s.write(
    "data/investigation.json",
    `${JSON.stringify(
      {
        places: {
          library: {
            title: tr(s, "図書室を調べる", "Look around the library"),
            file: "start",
            done: "#done",
            views: [
              {
                id: "room",
                label: tr(s, "図書室", "Library"),
                background: "library.webp",
                spots: [
                  { id: "shelf", label: tr(s, "本棚を調べる", "Look at the bookshelf"), tip: tr(s, "奥の本棚", "The shelf at the back"), rect: { x: 760, y: 90, width: 380, height: 420 }, target: "#shelf" },
                  { id: "window", label: tr(s, "窓を調べる", "Look out the window"), tip: tr(s, "夕日の差す窓", "A window lit by the setting sun"), rect: { x: 150, y: 80, width: 360, height: 300 }, target: "#window" },
                ],
              },
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  refreshProject(s);
  await s.page.waitForTimeout(1500);
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
　だれもいない図書室を、少し調べてみることにした。
@investigate library

# shelf
　奥の本棚には、星の図鑑がならんでいる。

# window
　窓の外で、夕日が丘のむこうへ沈んでいく。

# done
　ひととおり見て回った。そろそろ帰ろう。
`,
      `# start
@bg library.webp
The library was empty, so I decided to look around a little.
@investigate library

# shelf
The shelf at the back was lined with star atlases.

# window
Outside the window, the evening sun was sinking behind the hill.

# done
I had looked at everything. Time to head home.
`,
    ),
  );
  await s.open();
  // @investigate 行単体のスクリーンショットはどのドキュメントページでも未使用のため撮影しない

  // プラグインタブの「調べる場所」フォームを開く（背景画像上に調査領域の矩形が表示される）
  await s.view("プラグイン");
  await s.page.locator(`:text-is('${tr(s, "調べる場所", "Investigation")}'):visible`).first().click();
  await s.page.waitForTimeout(1500);
  // 折りたたまれている各項目（シーン・視点・調査スポット）を展開し、背景プレビューボードを表示する
  for (let i = 0; i < 3; i++) {
    await s.page.evaluate(() => {
      for (const d of document.querySelectorAll<HTMLDetailsElement>(".surfaces details.dform-item, .surfaces details.dform-group")) d.open = true;
    });
    await s.page.waitForTimeout(500);
  }
  // 背景画像の読み込み完了を待ってから、プレビューボードを画面中央へスクロールして撮影する
  const board = s.page.locator(".surfaces .dform-board").filter({ visible: true }).first();
  await board.waitFor({ timeout: 10000 });
  await board.locator(".dform-board-bg").evaluate((img: HTMLImageElement) => img.complete || new Promise((done) => img.addEventListener("load", done, { once: true })));
  await board.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(1000);
  await s.shot("h-investigate-form", { full: true });

  // ゲーム上の調査画面（調査スポットにカーソルを合わせた状態）を撮影する
  await s.play("h-investigate-game", {
    // skip 指定で途中から開始すると調査スポットまで自動選択して通過してしまうため、タイトル画面から開始する
    title: true,
    wait: 500,
    before: async (g) => {
      await g.getByText(s.t("はじめから", "web.title.start"), { exact: true }).first().click();
      await g.waitForTimeout(2500);
      await g.mouse.click(640, 650);
      await g.waitForTimeout(2000);
      await g.mouse.move(330, 230);
      await g.waitForTimeout(800);
    },
  });
  console.log(s.scenario());
}
