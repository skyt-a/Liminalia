// 実績機能（プロジェクト設定の実績登録、@achieve、Steam 実績 API 名連携）のスクリーンショット撮影
import type { Locator, Page } from "playwright-core";
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";
import { story } from "../story.ts";

/** タイトル画面の「はじめから」で開始し、選択肢で choice 番目（0 始まり）を選んでエンディング後のタイトル画面復帰まで進める。 */
async function playThrough(s: Studio, g: Page, choice: number): Promise<void> {
  const title = g.locator(".lm-title");
  await g.getByText(s.t("はじめから", "web.title.start"), { exact: true }).first().click();
  await title.waitFor({ state: "hidden", timeout: 60000 });
  for (let i = 0; i < 80; i++) {
    if (await title.isVisible().catch(() => false)) break;
    const option = g.locator(".choices button").nth(choice);
    if (await option.isVisible().catch(() => false)) await option.click();
    else await g.mouse.click(640, 560);
    await g.waitForTimeout(700);
  }
  await title.waitFor({ timeout: 30000 });
}

/** プロジェクト設定「書き出し」タブ下部の折りたたみ詳細設定（ストア配信、コード署名、モバイル、Steam 等）を展開する。 */
async function openBuildAdvanced(p: Page): Promise<void> {
  const details = p.locator("details.proj-advanced").first();
  if (await details.evaluate((el) => (el as HTMLDetailsElement).open)) return;
  await details.locator("summary").first().click();
  await p.waitForTimeout(600);
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  const firstTitle = tr(s, "はじめての図書室", "First Visit to the Library");
  // 撮影途中に設定が再読み込みされないよう、実績とシナリオを最初に用意する。
  const config = JSON.parse(s.read("liminalia.json"));
  config.extra = {
    ...config.extra,
    achievements: [
      { id: "first_visit", title: firstTitle, description: tr(s, "栞と出会った", "Met Shiori") },
      { id: "star_reader", title: tr(s, "星を読む人", "Star Reader"), description: tr(s, "星の図鑑を借りた", "Borrowed the star atlas"), hidden: true },
      { id: "borrow_three", title: tr(s, "本の虫", "Bookworm"), description: tr(s, "本を三冊借りた", "Borrowed three books"), goal: 3 },
    ],
  };
  config.build = { ...config.build, steam: { appId: 480, achievements: { first_visit: "ACH_FIRST_VISIT" } } };
  s.write("liminalia.json", `${JSON.stringify(config, null, 2)}\n`);
  const prose = story(s.lang);
  const commands = new Map([
    [prose.intro, "@achieve first_visit"],
    [`@set game.book = "${prose.bookStars}"`, "@achieve star_reader"],
    [prose.chime, "@achieve-progress borrow_three"],
  ]);
  const scenario = s.scenario().split("\n").flatMap((line) => {
    const anchor = [...commands.keys()].find((text) => line.includes(text));
    if (!anchor) return [line];
    const command = commands.get(anchor)!;
    commands.delete(anchor);
    return [line, command];
  });
  if (commands.size) throw new Error(`実績を追加する行がありません: ${[...commands.keys()].join(", ")}`);
  s.writeScenario(scenario.join("\n"));
  await s.open();
  await s.view("プロジェクト");
  const tab = (name: string) => p.locator(".proj-bar .seg", { hasText: new RegExp(`^${s.t(name)}$`) }).first();
  await tab("おまけ").click();
  await p.waitForTimeout(1000);

  const section = p.locator(".proj-section", { has: p.locator("h3", { hasText: new RegExp(`^${s.t("実績", "project.extraKinds.achievements")}$`) }) }).first();
  const item = (i: number) => section.locator(".proj-item").nth(i);
  const fieldOf = (scope: Locator, label: string) => scope.locator(".proj-field", { has: p.locator(".proj-label", { hasText: new RegExp(`^${s.t(label)}$`) }) }).first();
  const addLabel = `＋ ${s.t("追加", "project.add")}`;
  await fieldOf(item(1), "解放するまで隠す").locator("input[type=checkbox]:checked").waitFor();
  await section.scrollIntoViewIfNeeded();
  await s.shot("h-achievements-list", { mark: [section.getByRole("button", { name: addLabel }), fieldOf(item(0), "名前"), fieldOf(item(1), "解放するまで隠す")], clip: section });

  // Steam 実績の API 名設定（「書き出し」タブ → 詳細設定 → Steam 連携）
  await tab("書き出し").click();
  await p.waitForTimeout(1000);
  await openBuildAdvanced(p);
  const names = p.locator('[data-path="build.steam.achievements"]');
  const steam = p.locator(".proj-section", { has: p.locator("h3", { hasText: new RegExp(`^${s.t("Steam 連携")}$`) }) }).first();
  await steam.scrollIntoViewIfNeeded();
  await s.shot("h-achievements-steam", { mark: [p.locator('[data-path="build.steam.appId"]'), names], clip: steam });

  // ゲーム画面: 実績解除トーストと、おまけ画面の実績一覧（童話集ルートのみ読了したため「星を読む人」は未解放のまま伏せ表示になる）
  await s.play("h-achievements-toast", {
    skip: 6,
    wait: 0,
    before: async (g) => {
      await g.locator(".lm-toast", { hasText: firstTitle }).waitFor();
    },
  });
  await s.play("h-achievements-extra", {
    title: true,
    before: async (g) => {
      await playThrough(s, g, 1);
      await g.getByText(s.t("おまけ", "web.title.extra"), { exact: true }).first().click();
      await g.waitForTimeout(1500);
    },
  });
  console.log(s.read("liminalia.json"));
  console.log(s.scenario());
}
