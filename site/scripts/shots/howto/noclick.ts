// クリックを待たずに次へ進む（行の最後の {noclick}）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  await s.blocks();
  const borrow = tr(s, "一冊借りていきませんか", "borrow a book before you go");
  // 選択肢の直前の台詞に {noclick} を書き足す
  await s.select(borrow);
  // 選択中の行の本文を再クリックしてインライン編集に入り、行末に追記して ⌘Enter で確定する
  // （英語テキストは折り返し途中の行をクリックすると End キーが表示行末までしか移動しないため、要素の右下端をクリックする）
  const body = s.row(borrow).getByText(borrow).first();
  const box = s.lang === "en" ? await body.boundingBox() : null;
  await body.click(box ? { position: { x: box.width - 4, y: box.height - 4 } } : {});
  await s.page.waitForTimeout(400);
  await s.page.keyboard.press("End");
  await s.page.keyboard.insertText("{noclick}");
  await s.page.waitForTimeout(300);
  await s.shot("h-noclick-type", { mark: [s.row(borrow)] });
  await s.page.keyboard.press("Meta+Enter");
  await s.page.waitForTimeout(500);
  await s.save();
  await s.select(borrow);
  await s.settle();
  await s.shot("h-noclick-row", { mark: [s.row(borrow)] });
  // 台詞を表示したままクリック待ちせずに選択肢が表示されることを確認する
  await s.play("h-noclick-game", { skip: 6 });
  console.log(s.scenario());
}
