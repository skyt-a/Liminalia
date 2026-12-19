// おまけ（CG、回想、音楽室）を設定する（プロジェクト設定の「おまけ」、@cg-unlock、@replay-unlock、@replay-end）
import type { Locator, Page } from "playwright-core";
import { tr } from "../howto.ts";
import { insertAfter, type Studio } from "../lib.ts";

/** プロジェクト設定「おまけ」の見出し・入力欄に対応する翻訳キー（他の箇所と同名のラベルと区別するため指定）。 */
const KEYS: Record<string, string> = { CG: "project.extraKinds.cg", 名前: "project.fields.id", タイトル: "project.fields.title", 画像: "project.fields.images", 開始位置: "project.fields.target", サムネイル: "project.fields.thumb", 曲: "project.fields.file" };

/** タイトル画面から「はじめから」で始め、最初の選択肢（星の図鑑）を選んで最後まで読み、タイトル画面に戻る。 */
async function playThrough(s: Studio, g: Page): Promise<void> {
  await g.getByText(s.t("はじめから", "web.title.start"), { exact: true }).first().click();
  await g.waitForTimeout(1500);
  for (let i = 0; i < 80; i++) {
    if (await g.locator(".lm-title").isVisible().catch(() => false)) break;
    const choice = g.locator(".choices button").first();
    if (await choice.isVisible().catch(() => false)) await choice.click();
    else await g.mouse.click(640, 560);
    await g.waitForTimeout(700);
  }
  await g.waitForTimeout(2000);
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  // ヘッダーのプロジェクトボタンから「おまけ」を開く
  const projButton = p.locator("header button.proj").first();
  await projButton.click();
  await p.waitForTimeout(1000);
  const extraTab = p.locator(".proj-bar .seg", { hasText: new RegExp(`^${s.t("おまけ")}$`) }).first();
  await extraTab.click();
  await p.waitForTimeout(1000);
  await s.shot("h-extra-gallery-open", { mark: [projButton, extraTab], full: true });

  const section = (name: string) => p.locator(".proj-section", { has: p.locator("h3", { hasText: new RegExp(`^${s.t(name, KEYS[name])}$`) }) }).first();
  const fieldOf = (scope: Locator, label: string) => scope.locator(".proj-field", { has: p.locator(".proj-label", { hasText: new RegExp(`^${s.t(label, KEYS[label])}$`) }) }).first();
  const addLabel = `＋ ${s.t("追加", "project.add")}`;
  const setText = async (scope: () => Locator, label: string, value: string) => {
    const input = fieldOf(scope(), label).locator("input");
    await input.fill(value);
    await input.blur();
    await p.waitForTimeout(700);
  };
  const add = async (name: string) => {
    await section(name).getByRole("button", { name: addLabel }).click();
    await p.waitForTimeout(600);
  };

  // CG: 丘の差分（夕暮れと夜）
  await add("CG");
  const cg = () => section("CG").locator(".proj-item").first();
  const cgTitle = tr(s, "丘の上の天文台", "The Observatory on the Hill");
  await setText(cg, "名前", "cg_hill");
  await setText(cg, "タイトル", cgTitle);
  for (const img of ["hill_dusk.webp", "hill_night.webp"]) {
    await fieldOf(cg(), "画像").locator("select").selectOption(img);
    await p.waitForTimeout(700);
  }
  await p.waitForTimeout(800);
  await section("CG").scrollIntoViewIfNeeded();
  await s.shot("h-extra-gallery-cg", { mark: [section("CG").getByRole("button", { name: addLabel }), fieldOf(cg(), "名前"), fieldOf(cg(), "画像")], clip: section("CG") });

  // 回想: 星の図鑑を借りた場面
  await add("回想");
  const replay = () => section("回想").locator(".proj-item").first();
  await setText(replay, "名前", "stars");
  await setText(replay, "タイトル", tr(s, "星の図鑑", "The Star Atlas"));
  await setText(replay, "開始位置", "start#stars");
  await fieldOf(replay(), "サムネイル").locator("select").selectOption("library.webp");
  await p.waitForTimeout(700);
  // 音楽: タイトルと本編の曲
  await add("音楽");
  const music = () => section("音楽").locator(".proj-item").first();
  await setText(music, "タイトル", tr(s, "静かな夜", "Quiet Night"));
  await p.waitForTimeout(800);
  await section("回想").scrollIntoViewIfNeeded();
  await s.shot("h-extra-gallery-replay", { mark: [fieldOf(replay(), "名前"), fieldOf(replay(), "開始位置")], clip: section("回想") });
  await section("音楽").scrollIntoViewIfNeeded();
  await s.shot("h-extra-gallery-music", { mark: [fieldOf(music(), "曲"), fieldOf(music(), "タイトル")], clip: section("音楽") });

  // シナリオ: 回想の解放と終わり、CG の差分の解放
  await s.rewrite((script) => {
    const unlock = insertAfter(script, tr(s, /book = "星の図鑑"/, /book = "star atlas"/), ["@replay-unlock stars"]);
    const end = insertAfter(unlock, tr(s, /今夜は晴れる/, /clear tonight/), ["@replay-end"]);
    return insertAfter(end, tr(s, /坂をくだった/, /walked down the hill/), ["@cg-unlock hill_night.webp"]);
  });
  // ゲーム: 最後まで読んでから、タイトル画面のおまけを開く
  await s.play("h-extra-gallery-game-music", {
    title: true,
    before: async (g) => {
      await playThrough(s, g);
      await s.shot("h-extra-gallery-title", { page: g });
      await g.getByText(s.t("おまけ", "web.title.extra"), { exact: true }).first().click();
      await g.waitForTimeout(1500);
      await s.shot("h-extra-gallery-game-cg", { page: g });
      // CG を開いて、クリックで差分を送る
      await g.locator(".lm-extra-tile").first().click();
      await g.waitForTimeout(1200);
      console.log("  CG の表示:", await g.locator(".lm-extra-page").first().textContent().catch(() => "（なし）"));
      await g.mouse.click(640, 360);
      await g.waitForTimeout(800);
      await g.mouse.click(640, 360);
      await g.waitForTimeout(800);
      await g.locator(".lm-tab", { hasText: new RegExp(`^${s.t("回想", "web.extra.tabs.replay")}$`) }).first().click();
      await g.waitForTimeout(1200);
      await s.shot("h-extra-gallery-game-replay", { page: g });
      await g.locator(".lm-tab", { hasText: new RegExp(`^${s.t("音楽", "web.extra.tabs.music")}$`) }).first().click();
      await g.waitForTimeout(1200);
    },
  });
  console.log(s.read("liminalia.json"));
  console.log(s.scenario());
}
