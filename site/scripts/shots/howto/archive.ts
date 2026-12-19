// 用語集・図鑑機能（data/archive.json、プラグインタブのデータ編集フォーム、@archive、@archive-unlock）のスクリーンショット撮影
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

/** 開発サーバー起動後に新規追加した data/*.json をプレイヤー側へ認識させるため、liminalia.json を更新してプロジェクト情報を再読み込みさせる。 */
function refreshProject(s: Studio): void {
  const json = JSON.parse(s.read("liminalia.json"));
  json.ui = { ...(json.ui ?? {}), backlogChoices: true };
  s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
}

/** 図鑑サンプルデータ（日本語版）。 */
function archiveJa(): string {
  return `${JSON.stringify(
    {
      title: "図書室の記録",
      categories: [
        { id: "people", label: "人物" },
        { id: "books", label: "本", sort: "reading" },
      ],
      entries: [
        {
          id: "shiori",
          category: "people",
          title: "栞",
          reading: "しおり",
          image: "",
          sections: [
            { text: "放課後の図書室で、本の整理を手伝っている。いつも返却の棚の前にいる。" },
            { id: "tales", title: "好きな本", text: "小さいころ、童話集をよく読んでいたらしい。", if: 'game.book == "童話集"' },
          ],
        },
        { id: "stars", category: "books", title: "星の図鑑", reading: "ほしのずかん", if: 'game.book == "星の図鑑"', sections: [{ text: "四季の星座と、その見つけ方が載っている。" }] },
        { id: "tales", category: "books", title: "古い童話集", reading: "ふるいどうわしゅう", if: 'game.book == "童話集"', sections: [{ text: "表紙のすり切れた童話集。" }] },
      ],
    },
    null,
    2,
  ).replace(/\n\s*"image": "",/, "")}\n`;
}

/** 図鑑サンプルデータ（英語版。英語名はアルファベット順ソートのため読み仮名 yomi は省略）。 */
function archiveEn(): string {
  return `${JSON.stringify(
    {
      title: "Library Records",
      categories: [
        { id: "people", label: "People" },
        { id: "books", label: "Books", sort: "reading" },
      ],
      entries: [
        {
          id: "shiori",
          category: "people",
          title: "Shiori",
          sections: [
            { text: "Helps sort the books in the library after school. She is always by the returns shelf." },
            { id: "tales", title: "Favorite book", text: "She seems to have read fairy tales a lot when she was little.", if: 'game.book == "book of fairy tales"' },
          ],
        },
        { id: "stars", category: "books", title: "Star Atlas", if: 'game.book == "star atlas"', sections: [{ text: "Shows the constellations of each season and how to find them." }] },
        { id: "tales", category: "books", title: "Old Book of Fairy Tales", if: 'game.book == "book of fairy tales"', sections: [{ text: "A book of fairy tales with a worn cover." }] },
      ],
    },
    null,
    2,
  )}\n`;
}

export default async function (s: Studio): Promise<void> {
  // データファイル未作成の状態からフォーム上で「作成」する手順を撮影する
  await s.view("プラグイン");
  const form = s.page.locator(`:text-is('${tr(s, "図鑑", "Archive")}'):visible`).first();
  await form.click();
  await s.page.waitForTimeout(1000);
  await s.shot("h-archive-create", { mark: [form, s.page.getByRole("button", { name: s.t("作成"), exact: true }).first()], full: true });

  // 図鑑データを JSON に書き込んだうえで Studio のフォーム表示を撮影する
  s.write("data/archive.json", tr(s, archiveJa(), archiveEn()));
  refreshProject(s);
  await s.open();
  await s.view("プラグイン");
  await form.click();
  await s.page.waitForTimeout(1200);
  // 項目の見出しは「名前（id）」。英語の表示の括弧は半角（「Shiori (shiori)」）
  await s.page.getByText(tr<string | RegExp>(s, "栞（shiori）", /^Shiori\s?[（(]shiori[）)]$/)).first().click();
  await s.page.waitForTimeout(800);
  await s.shot("h-archive-form", { full: true });

  // 本を借りるルートで図鑑項目を解放して開くコマンドを挿入する
  const thanks = tr(s, "栞「{= game.book}、返しに来たときに感想を聞かせてくださいね」", `Shiori "When you bring back the {= game.book}, tell me what you thought."`);
  s.writeScenario(s.scenario().replace("# tales", "# tales\n@archive-unlock shiori").replace(thanks, `${thanks}\n@archive shiori`));
  // 童話集を借りた時点のゲームで図鑑を開き、栞の項目を表示する。
  await s.play("h-archive-game", {
    start: "start#tales",
    skip: 3,
    wait: 500,
    before: async (g) => {
      await g.evaluate(() => {
        const system = window.__liminalia!.system as unknown as { openScreenByName(name: string): Promise<boolean> };
        void system.openScreenByName("archive");
      });
      await g.locator(".lm-archive-item").filter({ hasText: tr(s, "栞", "Shiori") }).first().click();
    },
  });
  console.log(s.scenario());
}
