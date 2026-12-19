// フラグで結末を分岐する（@set で変数を更新し、@if / @elif / @else で出し分ける）
import { insertAfter, type Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  // チュートリアルの末尾に「約束するかどうか」の選択肢を追加した状態から始める
  const thanks = tr(s, "栞「{= game.book}、返しに来たときに感想を聞かせてくださいね」", `Shiori "When you bring back the {= game.book}, tell me what you thought."`);
  const promise = tr(s, "「必ず来ます」と約束する", "Promise to come back");
  const leave = tr(s, "会釈して図書室を出る", "Nod and leave the library");
  s.writeScenario(
    s.scenario().replace(
      `${thanks}
@scene-change hill_dusk.webp`,
      `${thanks}
@choice
- ${promise} -> #promise
- ${leave} -> #leave
@end

# promise
${tr(s, "栞「はい。待っています」", `Shiori "Okay. I'll be waiting."`)}

# leave
@scene-change hill_dusk.webp`,
    ),
  );
  await s.open();

  // 1. 約束したことを変数に記録する（# promise ラベルの直下に @set 行を挿入）
  await s.rewrite((text) => insertAfter(text, "# promise", ["@set game.promise = true"]));

  // 2. 最後の地の文の直下に @if〜@end ブロックを追加し、条件を満たすときの地の文を入れる
  const home = tr(s, "　帰り道、借りた{= game.book}を胸に抱えて、坂をくだった。", "On the way home, I walked down the hill, holding the {= game.book} to my chest.");
  const night = tr(s, "　その夜、約束を思い出しながら、窓から星を探した。", "That night, remembering my promise, I looked for stars from the window.");
  await s.rewrite((text) => insertAfter(text, home, [`@if game.promise && game.book == "${tr(s, "星の図鑑", "star atlas")}"`, night, "@end"]));

  // 3. @elif と @else の分岐を追記する
  await s.rewrite((text) =>
    insertAfter(text, night, [
      "@elif game.promise",
      tr(s, "　次の放課後が、少し待ち遠しかった。", "I found myself looking forward to the next day after school."),
      "@else",
      tr(s, "　図書室の鈴の音が、まだ耳に残っていた。", "The ring of the library door bell still lingered in my ears."),
    ]),
  );
  // 書き換え直後はカーソルが末尾の @end 付近にあり補完ポップアップが開くため、最後の地の文の行を選択してポップアップを閉じる
  await s.select(tr(s, "図書室の鈴の音", "library door bell"));
  await s.page.locator(".cm-line", { hasText: /^@if game\.promise/ }).first().scrollIntoViewIfNeeded();
  await s.page.waitForTimeout(500);
  await s.shot("h-ending-flags-code", {
    mark: [s.page.locator(".cm-line", { hasText: /^@elif/ }).first(), s.page.locator(".cm-line", { hasText: /^@else/ }).first()],
  });

  // 4. 「変数」画面で初期値を設定する
  await s.view("変数");
  const row = s.page.locator(".vars-row", { hasText: "promise" }).first();
  const initial = row.locator("input.vars-initial");
  await initial.fill("false");
  await initial.press("Enter");
  await s.page.waitForTimeout(800);
  await s.page.locator(".vars-row", { hasText: "promise" }).first().locator(".vars-path").click();
  await s.page.waitForTimeout(600);
  await s.shot("h-ending-flags-vars", { mark: [s.page.locator(".vars-row", { hasText: "promise" }).first()], full: true });

  // 各ルートの結末を再生して撮影する（星の図鑑＋約束あり／童話集＋約束なし）
  await s.play("h-ending-flags-game", { skip: 12, choose: [tr(s, "星の図鑑を借りる", "Borrow the star atlas"), promise] });
  await s.play("h-ending-flags-game2", { skip: 11, choose: [tr(s, "古い童話集を借りる", "Borrow the old book of fairy tales"), leave] });
  console.log(s.scenario());
  console.log(s.read("liminalia.json"));
}
