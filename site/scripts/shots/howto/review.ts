// レビューコメントでシナリオを確認・修正する（コード表示での行コメント追加、返信、解決、コメント一覧画面）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** コメント画面で投稿者名を設定する。 */
async function setAuthor(s: Studio, name: string): Promise<void> {
  await s.view("コメント");
  await s.page.waitForTimeout(1000);
  const input = s.page.locator(".reviews-author");
  await input.fill(name);
  await input.press("Enter");
  await s.page.waitForTimeout(600);
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  const girl = tr(s, "見慣れない女の子が本を抱えている", "a girl I had never seen before");
  const editor = tr(s, "監修", "Editor");
  await setAuthor(s, editor);
  await s.code();
  // コメントを付ける行にカーソルを置き、吹き出しのボタンを押す
  const line = p.locator(".cm-line", { hasText: girl }).first();
  await line.click();
  await p.waitForTimeout(800);
  await p.locator(".review-open").click();
  await p.waitForTimeout(600);
  await p.locator(".review-new textarea").fill(tr(s, "女の子の見た目を、ここで一言足したいです。", "I'd like a few words here about what the girl looks like."));
  await p.waitForTimeout(300);
  await s.shot("h-review-add", { mark: [p.locator(".review-open"), p.locator(".review-new")], full: true });
  await p.locator(".review-new button.primary").click();
  await p.waitForTimeout(1200);
  // コメント投稿後も同じ行にカーソルがあると新規入力欄が残るため、一度別の行をクリックしてから戻る
  console.log(`保存した後の書く欄: ${await p.locator(".review-new").count()}`);
  await p.locator(".cm-line", { hasText: tr(s, "放課後の図書室", "After school, the library") }).first().click();
  await p.waitForTimeout(600);
  await line.click();
  await p.waitForTimeout(800);
  await s.shot("h-review-mark", { mark: [p.locator(".cm-review").first(), p.locator(".review-thread").first()] });

  // 別の人が返信する
  await setAuthor(s, tr(s, "シナリオ", "Writer"));
  await s.view("編集");
  await p.locator(".cm-line", { hasText: girl }).first().click();
  await p.waitForTimeout(800);
  const reply = p.locator(".review-thread textarea").first();
  await reply.fill(tr(s, "「黒髪の」を足しました。", 'Added "dark-haired."'));
  await p.waitForTimeout(300);
  await s.shot("h-review-reply", { mark: [p.locator(".review-thread").first()] });
  await p.locator(".review-thread .review-compose button.primary").first().click();
  await p.waitForTimeout(1200);
  // 対象行を修正して保存し、スレッドを解決済みにする
  // 英語テキストは折り返し途中の行をクリックすると Home キーが表示行の先頭までしか移動しないため、要素の左端をクリックする
  await p.locator(".cm-line", { hasText: girl }).first().click(s.lang === "en" ? { position: { x: 2, y: 5 } } : {});
  await p.keyboard.press("Home");
  // 「女の子」（英語は girl）の直前までカーソルを進めて修飾語を追記する
  for (let i = 0; i < tr(s, 13, 29); i++) await p.keyboard.press("ArrowRight");
  await p.keyboard.type(tr(s, "黒髪の", "dark-haired "));
  await s.save();
  await p.waitForTimeout(1500);
  await p.locator(".review-thread .review-resolve").first().click();
  await p.waitForTimeout(1200);
  await s.shot("h-review-resolved", { mark: [p.locator(".review-thread").first(), p.locator(".cm-review").first()] });

  // もう一つ、未解決のコメントを付けておく
  await setAuthor(s, editor);
  await s.view("編集");
  await p.locator(".cm-line", { hasText: tr(s, "下校のチャイム", "The chime rang") }).first().click();
  await p.waitForTimeout(800);
  await p.keyboard.press("Meta+Alt+m");
  await p.waitForTimeout(600);
  await p.locator(".review-new textarea").fill(tr(s, "チャイムの効果音を、鈴とは別の音にしたいです。", "I'd like the chime to be a different sound from the door bell."));
  await p.keyboard.press("Meta+Enter");
  await p.waitForTimeout(1200);

  // コメントの画面
  await s.view("コメント");
  await p.waitForTimeout(1200);
  await p.locator(".reviews-bar .seg", { hasText: s.t("すべて") }).click();
  await p.waitForTimeout(800);
  await s.shot("h-review-list", { mark: [p.locator(".reviews-bar .segmented")], full: true });
  console.log(await p.locator(".reviews-bar").textContent());
  console.log(s.scenario().split("\n")[7]);
  // 動作確認（撮影なし）: コメントの位置リンクをクリックするとシナリオの該当行へジャンプする
  await p.locator(".review-where").nth(1).click();
  await p.waitForTimeout(1200);
  console.log(`場所を押した先: ${await p.locator(".ed-title").first().textContent()}`);
}
