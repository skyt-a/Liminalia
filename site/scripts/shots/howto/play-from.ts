// シナリオの途中から動作確認する（プレビュー進行、カーソル連動、一時停止、フィルムストリップ、ここからテストプレイ、別ウィンドウ表示）
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** プレビュー中央をクリックしてゲームを1ステップ進める。 */
async function clickPreview(p: Page): Promise<void> {
  const box = await p.locator(".stage-frame").boundingBox();
  if (!box) throw new Error("プレビューが見つかりません");
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await p.waitForTimeout(2500);
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  // コード表示に切り替える（左のパーツ一覧は閉じる）
  await s.code();
  const intro = tr(s, "わたしは栞", "I'm Shiori");
  // 行を選択するとその時点の画面がプレビューに表示され、プレビューをクリックするとそこから進行する
  await s.select(intro);
  await s.settle(3000);
  await s.shot("h-play-from-select", { mark: [s.row(intro), p.locator(".stage-frame")], full: true });

  // カーソル連動を有効にしてから、プレビューをクリックして次の行へ進める
  await p.locator(".stage-follow").click();
  await p.waitForTimeout(300);
  await clickPreview(p);
  // プレビューの進行に合わせてエディタのアクティブ行が移動した状態を撮影する
  await s.shot("h-play-from-follow", { mark: [p.locator(".stage-follow"), p.locator(".cm-content .cm-activeLine")], full: true });

  // 一時停止
  await p.locator(".stage-pause").click();
  // ボタン上にホバーしたままだとツールチップが表示されるため、カーソルを退避する
  await p.mouse.move(700, 880);
  await p.waitForTimeout(800);
  await s.shot("h-play-from-pause", { mark: [p.locator(".stage-pause"), p.locator(".stage-paused")] });
  await p.locator(".stage-pause").click();
  await p.waitForTimeout(1500);
  await p.locator(".stage-follow").click();
  await p.waitForTimeout(300);

  // サムネイル一覧（フィルムストリップ、初期状態は非表示）を開いて任意のフレームへ移動する
  await s.filmstrip(true);
  const frame = p.locator(".film-frame").last();
  await frame.scrollIntoViewIfNeeded();
  await frame.click();
  await s.settle(3000);
  await s.shot("h-play-from-film", { mark: [frame], full: true });

  // コンテキストメニューの「ここからテストプレイ」を表示する（コード表示では行番号ガターを右クリックする）
  await s.select(intro);
  await s.lineMenu(intro);
  await s.shot("h-play-from-menu", { mark: [p.locator(".ctx-menu .ctx-item", { hasText: s.t("ここからテストプレイ") }).first()] });
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);

  // プレビューを別ウィンドウで開く
  const [popup] = await Promise.all([p.context().waitForEvent("page"), p.locator(".stage-popout").click()]);
  await popup.waitForLoadState("networkidle").catch(() => {});
  await p.waitForTimeout(3000);
  await s.shot("h-play-from-popout", { mark: [p.locator(".stage-away"), p.locator(".stage-popout")] });
  await popup.close();
}
