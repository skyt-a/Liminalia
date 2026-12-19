// 原稿テキストをまとめてインポートする（シナリオヘッダー「…」の「テキストをインポート」と Ren'Py スクリプト変換）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

const TEXT = `坂の下で、アカリとソウが待っていた。
アカリ「おかえり。遅かったね」
【ソウ】図書室に寄ってたんだろ。何を借りたんだ？
ミナト「おーい、ぼくを置いていかないでよ」
三人の声が、夕方の坂に響いた。`;

const RENPY = `define a = Character("アカリ")

label start:
    scene hill_dusk
    a "おかえり。遅かったね"
    "坂の上で、アカリが手を振っていた。"
    menu:
        "図書室に寄ってた":
            jump library
        "なんでもない":
            jump home

label library:
    a "また本？　何を借りたの"
    return

label home:
    a "ふうん、そっか"
    return`;

/** 英語版のサンプル原稿（【名前】形式の代わりに「名前: 」形式を使用。story.ts の importText と同じ内容）。 */
const TEXT_EN = `Akari and Sou were waiting at the bottom of the hill.
Akari "Welcome back. You're late."
Sou: You stopped by the library, didn't you? What did you borrow?
Minato "Hey, don't leave me behind!"
The three voices echoed down the hill in the evening.`;

const RENPY_EN = `define a = Character("Akari")

label start:
    scene hill_dusk
    a "Welcome back. You're late."
    "At the top of the hill, Akari was waving."
    menu:
        "I stopped by the library":
            jump library
        "Nothing":
            jump home

label library:
    a "Another book? What did you borrow?"
    return

label home:
    a "Hmm, okay."
    return`;

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  await s.blocks();
  const more = p.locator(".ed-title").first();
  const openImport = async () => {
    await more.click();
    await p.waitForTimeout(400);
    await p.locator(".ctx-menu .ctx-item", { hasText: s.t("テキストをインポート") }).first().click();
    await p.waitForTimeout(700);
  };
  // 挿入位置（末尾の行）を選択し、ヘッダーの「…」メニューから「テキストをインポート」ダイアログを開く
  const home = tr(s, "帰り道", "On the way home");
  await s.select(home);
  await more.click();
  await p.waitForTimeout(400);
  await s.shot("h-import-text-open", { mark: [s.row(home), p.locator(".ctx-menu .ctx-item", { hasText: s.t("テキストをインポート") }).first()], full: true });
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);
  await openImport();
  await p.locator(".import-input").fill(tr(s, TEXT, TEXT_EN));
  await p.waitForTimeout(800);
  const dialog = p.locator(".import-dialog");
  const insert = dialog.getByRole("button", { name: s.t("カーソルの行の後ろに挿入") });
  await s.shot("h-import-text-dialog", { clip: dialog, mark: [p.locator(".import-speakers"), insert] });
  await insert.click();
  await p.waitForTimeout(1200);
  await s.save();
  await s.select(tr(s, "おかえり。遅かったね", "Welcome back. You're late."));
  await s.settle(3000);
  await s.shot("h-import-text-done");
  console.log(s.scenario());

  // Ren'Py 形式のスクリプトを変換してインポートする
  await s.select(tr(s, "三人の声が", "The three voices"));
  await openImport();
  await dialog.locator("select").first().selectOption({ label: "Ren'Py" });
  await p.locator(".import-input").fill(tr(s, RENPY, RENPY_EN));
  await p.waitForTimeout(1200);
  await s.shot("h-import-text-renpy", { clip: dialog, mark: [dialog.locator("select").first()] });
  await p.keyboard.press("Escape");
}
