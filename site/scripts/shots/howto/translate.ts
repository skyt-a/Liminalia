// 多言語対応・翻訳設定（プロジェクト設定の「翻訳」: 言語の追加、話者名・本文の翻訳、ゲーム内の言語切り替え）
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

/** タイトルロゴ画像（透過 PNG）をブラウザ上で描画して一時フォルダに出力する（素材への登録は Studio UI から行う）。 */
async function makeLogo(s: Studio, title: string, sub: string, size: number): Promise<string> {
  const file = join(mkdtempSync(join(tmpdir(), "liminalia-logo-")), "title_logo.png");
  const p = await s.browser.newPage({ viewport: { width: 1200, height: 400 }, deviceScaleFactor: 1 });
  await p.setContent(`<!doctype html><html><body style="margin:0;background:transparent">
<div id="logo" style="display:inline-block;padding:24px 48px;text-align:center;color:#fff;font-family:'Hiragino Mincho ProN','Yu Mincho',serif;text-shadow:0 2px 14px rgba(0,0,0,.65)">
  <div style="font-size:${size}px;letter-spacing:.12em;line-height:1.2">${title}</div>
  <div style="margin:14px auto 0;width:70%;border-top:2px solid rgba(255,255,255,.8)"></div>
  <div style="margin-top:12px;font-size:30px;letter-spacing:.4em">${sub}</div>
</div></body></html>`);
  await p.locator("#logo").screenshot({ path: file, omitBackground: true });
  await p.close();
  return file;
}

/** 原文の一部 → 英語の訳。 */
const EN: [string, string][] = [
  ["放課後の図書室", "The library after school was quieter than usual."],
  ["返却の棚の前で", "By the return shelf, a girl I didn't recognize was holding a stack of books."],
  ["扉の鈴が", "The bell on the door gave a small ring, and the girl looked up."],
  ["こんにちは。", "“Hello. Is this your first time in this library?”"],
  ["わたしは栞。", "“I'm Shiori. I help keep the books in order here.”"],
  ["よかったら、", "“If you like, why not borrow a book?”"],
  ["星の図鑑を借りる", "Borrow the star atlas"],
  ["古い童話集を借りる", "Borrow the old book of fairy tales"],
  ["星の図鑑ですか", "“The star atlas? They say the sky will be clear tonight.”"],
  ["童話集……。", "“Fairy tales… I read them a lot when I was little, too.”"],
  ["下校のチャイム", "The school bell rang for the end of the day."],
  ["返しに来たときに", "“When you bring it back, tell me what you thought.”"],
  ["帰り道、", "On the way home, I walked down the hill, holding the book close."],
];

/**
 * 英語版ドキュメント撮影用の翻訳ペア（英語の原文断片 → 日本語訳）。日本語版と同様に翻訳言語を1つ追加して訳文を入力する。
 * 変数 game.book の値は英語のまま残るため、日本語訳側では展開しない。
 */
const JA: [string, string][] = [
  ["After school, the library", "　放課後の図書室は、いつもより静かだった。"],
  ["By the returns shelf", "　返却の棚の前で、見慣れない女の子が本を抱えている。"],
  ["The bell on the door", "　扉の鈴が小さく鳴って、女の子が顔を上げた。"],
  ["Hello.", "「こんにちは。この図書室ははじめてですか？」"],
  ["I'm Shiori.", "「わたしは栞。ここで本の整理を手伝っています」"],
  ["Would you like to borrow", "「よかったら、一冊借りていきませんか」"],
  ["Borrow the star atlas", "星の図鑑を借りる"],
  ["Borrow the old book of fairy tales", "古い童話集を借りる"],
  ["The star atlas?", "「星の図鑑ですか。今夜は晴れるそうですよ」"],
  ["Fairy tales...", "「童話集……。わたしも小さいころ、よく読みました」"],
  ["The chime rang", "　下校のチャイムが鳴った。"],
  ["When you bring back", "「返しに来たときに、感想を聞かせてくださいね」"],
  ["On the way home", "　帰り道、借りた本を胸に抱えて、坂をくだった。"],
];

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  // 追加する翻訳先言語（日本語版撮影時は英語、英語版撮影時は日本語）
  const target = tr(s, "en", "ja");
  if (s.lang === "en") {
    // 英語版撮影時は原文言語を英語に設定しておく（liminalia.json に languages が未指定だと Studio は原文を日本語とみなす）
    const json = JSON.parse(s.read("liminalia.json"));
    json.languages = ["en"];
    s.write("liminalia.json", `${JSON.stringify(json, null, 2)}\n`);
    await p.waitForTimeout(1500);
  }
  await p.locator("header button.proj").first().click();
  await p.waitForTimeout(1000);
  const i18nTab = p.locator(".proj-bar .seg", { hasText: new RegExp(`^${s.t("翻訳", "project.sections.i18n")}$`) }).first();
  await i18nTab.click();
  await p.waitForTimeout(1200);
  const addSelect = p.locator(".proj-langs select").first();
  await s.shot("h-translate-open", { mark: [i18nTab, addSelect], full: true });

  // 英語（英語の撮影では日本語）を追加する
  await addSelect.selectOption(target);
  const targetLanguage = p.locator(".proj-lang button", { hasText: tr(s, /^English/, /^日本語/) }).first();
  await targetLanguage.click();

  // 話者名
  const speaker = p.locator(".proj-speakers .proj-field", { has: p.locator(".proj-label", { hasText: new RegExp(`^${tr(s, "栞", "Shiori")}$`) }) }).first();
  await speaker.locator("input").fill(tr(s, "Shiori", "栞"));
  await p.waitForTimeout(300);
  // 本文と選択肢
  const areas = p.locator("textarea.proj-translation");
  const n = await areas.count();
  const missing: string[] = [];
  for (let i = 0; i < n; i++) {
    const area = areas.nth(i);
    const source = (await area.getAttribute("placeholder")) ?? "";
    const hit = tr(s, EN, JA).find(([key]) => source.includes(key));
    if (!hit) {
      missing.push(source);
      continue;
    }
    await area.fill(hit[1]);
  }
  if (missing.length) console.log("  訳の無い行:", missing);
  await p.waitForTimeout(1500);

  // タブを切り替えて再読み込みし、翻訳済み件数を確認する（翻訳済みの行は「未翻訳」フィルタから外れるため「すべて」に切り替える）
  await p.locator(".proj-bar .seg", { hasText: new RegExp(`^${s.t("基本")}$`) }).first().click();
  await p.waitForTimeout(800);
  await i18nTab.click();
  await p.waitForTimeout(1500);
  console.log("  訳した数:", await p.locator(".proj-lang.on .proj-soft").first().textContent());
  const all = p.locator(".proj-section .seg", { hasText: new RegExp(`^${s.t("すべて")}$`) }).first();
  await all.click();
  await p.waitForTimeout(800);
  await s.shot("h-translate-lines", { mark: [p.locator(".proj-lang.on").first(), speaker, all, p.locator(".proj-line").nth(3)], full: true });

  // 動作確認（撮影なし）: CSV エクスポート後に1行書き換えて再インポートできることを確認する
  await p.getByRole("button", { name: s.t("CSV で書き出す") }).click();
  await p.waitForTimeout(1500);
  const csvDir = join(s.dir, "exports/translation");
  const csvName = readdirSync(csvDir).find((f) => f.endsWith(".csv"))!;
  const csv = readFileSync(join(csvDir, csvName), "utf8");
  console.log("  書き出した CSV:", csvName, csv.split("\n").slice(0, 3));
  const edited = join(mkdtempSync(join(tmpdir(), "liminalia-csv-")), `${target}.csv`);
  writeFileSync(edited, tr(s, csv.replace("The library after school was quieter than usual.", "The school library was quieter than usual."), csv.replace("いつもより静かだった", "いつにもまして静かだった")));
  const csvChooser = p.waitForEvent("filechooser");
  await p.getByRole("button", { name: s.t("翻訳を読み込む") }).click();
  await (await csvChooser).setFiles(edited);
  await p.waitForTimeout(2000);
  const lines = (JSON.parse(s.read(`lang/${target}.json`)) as { lines: Record<string, { source?: string; text: string }> }).lines;
  console.log("  読み込んだあとの訳:", tr(s, lines["start:lb9b82326"], Object.values(lines).find((l) => l.source?.includes("After school")))?.text);

  // 言語別タイトルロゴの設定: 素材の「画像」直下に原文言語のロゴを置き、サブフォルダ @en（英語版撮影時は @ja）に同名の翻訳先ロゴを配置する
  const ja = await makeLogo(s, "図書室の栞", "としょしつのしおり", 104);
  const en = await makeLogo(s, tr(s, "Shiori in the Library", "Shiori of the Library"), "a short story", 76);
  const [base, other] = tr(s, [ja, en], [en, ja]);
  await s.view("素材");
  await p.locator(".assets-kind", { hasText: new RegExp(`^${s.t("画像", "assets.kinds.image")}`) }).first().click();
  await p.waitForTimeout(800);
  const upload = async (file: string) => {
    const chooser = p.waitForEvent("filechooser");
    await p.getByRole("button", { name: s.t("ファイルを追加", "assets.add") }).first().click();
    await (await chooser).setFiles(file);
    await p.waitForTimeout(2000);
  };
  await upload(base);
  await p.getByRole("button", { name: s.t("新しいフォルダ") }).first().click();
  await p.waitForTimeout(300);
  await p.locator("input.assets-rename").fill(`@${target}`);
  await p.locator("input.assets-rename").press("Enter");
  await p.waitForTimeout(1500);
  await upload(other);
  await s.shot("h-translate-logo", { mark: [p.getByRole("button", { name: s.t("新しいフォルダ") }).first(), p.locator(".asset-tile", { hasText: "title_logo.png" }).first()], full: true });
  // 「ゲームの設定」のタイトルロゴにはベース画像（image/title_logo.png）を選択する
  await s.view("ゲームの設定");
  const logoSelect = p.locator('[data-field="title.logo"] select');
  await logoSelect.scrollIntoViewIfNeeded();
  await logoSelect.selectOption("title_logo.png");
  await p.waitForTimeout(1500);
  console.log("  素材の画像:", await p.locator('[data-field="title.logo"] option').allTextContents());

  // ゲーム: タイトル画面のコンフィグで English（英語の撮影では日本語）を選ぶ。選んだあとは、ゲームの文言がその言語になる
  await s.play("h-translate-game", {
    title: true,
    before: async (g) => {
      await g.locator(".lm-title-button", { hasText: new RegExp(`^${s.t("コンフィグ", "web.title.config")}$`) }).first().click();
      await g.waitForTimeout(1200);
      await g.locator(".lm-config-row", { hasText: s.t("言語", "web.config.language") }).getByRole("button", { name: tr(s, "English", "日本語") }).click();
      await g.waitForTimeout(1200);
      // 言語切り替え行はテキストタブの下部にあるため、表示領域の中央へスクロールしてから撮影する
      const langRow = g.locator(".lm-config-row", { hasText: tr(s, "Language", "言語") }).first();
      await langRow.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await g.waitForTimeout(400);
      await s.shot("h-translate-config", { page: g, mark: [langRow] });
      await g.getByRole("button", { name: tr(s, "Close", "閉じる") }).first().click();
      await g.waitForTimeout(1200);
      await s.shot("h-translate-title", { page: g });
      await g.locator(".lm-title-button").first().click();
      await g.waitForTimeout(2500);
      for (let i = 0; i < 4; i++) {
        await g.mouse.click(640, 560);
        await g.waitForTimeout(2200);
      }
      // 開発サーバー専用の導線（「立ち絵の位置調整」ボタン）はスクリーンショットに映らないよう非表示にする
      await g.mouse.move(1279, 0);
      await g.evaluate(() => {
        for (const a of document.querySelectorAll<HTMLElement>("a, button")) if (a.textContent?.includes("立ち絵の位置調整")) a.style.visibility = "hidden";
      });
    },
  });
  console.log(s.read("liminalia.json"));
  console.log(s.read(`lang/${target}.json`));
}
