// シナリオを以前の内容に復元する（シナリオヘッダー「…」メニューの「変更履歴」）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** ブロック表示で、指定テキストを含む本文行をインライン編集して保存する。 */
async function rewrite(s: Studio, find: string, text: string): Promise<void> {
  const p = s.page;
  await s.select(find);
  // 選択中の行の本文をもう一度クリックしてインライン編集に入る（地の文先頭の字下げは Studio が付与、⌘Enter で確定）
  await s.row(find).getByText(find).first().click();
  await p.waitForTimeout(400);
  // ⌘A ではエディタ全体が選択されるため、対象行の本文テキストのみを Range で選択する
  await s.row(find).getByText(find).first().evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await p.waitForTimeout(200);
  // 選択範囲に先頭の全角空白が含まれている場合は、置換テキストにも全角空白を残す
  const selected = await p.evaluate(() => getSelection()?.toString() ?? "");
  await p.keyboard.insertText(selected.startsWith("　") ? text : text.replace(/^　/u, ""));
  await p.keyboard.press("Meta+Enter");
  await p.waitForTimeout(500);
  await s.save();
  await p.waitForTimeout(1500);
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  await s.blocks();
  // 冒頭の二行を書き換えて、二回保存する
  const quiet = tr(s, "放課後の図書室は", "After school, the library");
  const girl = tr(s, "返却の棚の前で", "By the returns shelf");
  const empty = tr(s, "だれもいなかった", "there was no one");
  const then = tr(s, "と思ったら", "Or so I thought");
  await rewrite(s, quiet, tr(s, "　放課後の図書室には、だれもいなかった。", "After school, there was no one in the library."));
  await rewrite(s, girl, tr(s, "　と思ったら、返却の棚の前に女の子がいた。", "Or so I thought, until I saw a girl by the returns shelf."));
  await p.locator(".ed-title").first().click();
  await p.waitForTimeout(400);
  const open = p.locator(".ctx-menu .ctx-item", { hasText: s.t("変更履歴") }).first();
  await s.shot("h-history-open", { mark: [open, s.row(empty), s.row(then)], full: true });

  // 変更履歴ダイアログを開き、最古のスナップショット（編集前の状態）を選択する
  await open.click();
  await p.waitForTimeout(1500);
  const items = p.locator(".history-item");
  console.log(`変更履歴の数: ${await items.count()}`);
  await items.last().click();
  await p.waitForTimeout(1500);
  const dialog = p.locator(".dialog.history");
  const restore = dialog.getByRole("button", { name: s.t("この内容に戻す") });
  await s.shot("h-history-diff", { clip: dialog, mark: [items.last(), restore] });

  // 選択した履歴の内容に復元する（復元前の状態も履歴一覧の先頭に残る）
  await restore.click();
  await p.waitForTimeout(2000);
  await s.shot("h-history-restored", { clip: dialog, mark: [p.locator(".history-notice"), items.first()] });
  console.log(`戻した後の変更履歴の数: ${await items.count()}`);
  await dialog.getByRole("button", { name: s.t("閉じる", "history.close") }).click();
  await p.waitForTimeout(1200);
  await s.shot("h-history-done", { mark: [s.row(quiet), s.row(girl)], full: true });
  console.log(s.scenario().split("\n").slice(6, 8).join("\n"));
}
