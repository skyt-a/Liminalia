// 条件付き選択肢（選択肢行の if= による表示切り替えと locked= による選択不可表示）のスクリーンショット撮影
import { replaceLine, type Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bgm quiet_night.wav volume=40
@bg library.webp
　放課後の図書室は、いつもより静かだった。
@chara 栞 smile
栞「本を借りるには、貸出カードが要ります。作っていきますか」
@choice
- カードを作る -> #card
- 今日はやめておく -> #shelf
@end

# card
@set game.card = true
　名前を書いて渡すと、栞は小さな判子を押してくれた。

# shelf
栞「どの棚を見ていきますか」
@choice
- 星の図鑑の棚 -> #stars
- 童話の棚 -> #tales
- 書庫の奥の棚 -> #archive
- 新しく入った本の棚 -> #new
@end

# stars
栞「星の図鑑なら、窓ぎわの棚です」
@jump #ending

# tales
栞「童話は、いちばん下の段にまとめてあります」
@jump #ending

# archive
栞「書庫の鍵、開けてきますね」
@jump #ending

# new
栞「今週入ったばかりの本です。まだだれも読んでいません」

# ending
@se chime.wav
　下校のチャイムが鳴った。
`,
      `# start
@bgm quiet_night.wav volume=40
@bg library.webp
After school, the library was quieter than usual.
@chara Shiori smile
Shiori "To borrow books, you need a library card. Would you like to make one?"
@choice
- Make a card -> #card
- Not today -> #shelf
@end

# card
@set game.card = true
I wrote my name on it and handed it over, and Shiori stamped it with a little seal.

# shelf
Shiori "Which shelf would you like to look at?"
@choice
- The star atlas shelf -> #stars
- The fairy tale shelf -> #tales
- The back room shelf -> #archive
- The new arrivals shelf -> #new
@end

# stars
Shiori "The star atlases are on the shelf by the window."
@jump #ending

# tales
Shiori "The fairy tales are all on the bottom shelf."
@jump #ending

# archive
Shiori "I'll go unlock the back room."
@jump #ending

# new
Shiori "These just came in this week. No one has read them yet."

# ending
@se chime.wav
The chime rang to send everyone home.
`,
    ),
  );
  await s.open();
  // 選択肢行の末尾に条件を追記する（書庫の棚: カード未所持なら選択不可、新着棚: カード所持時のみ表示）
  const archive = tr(s, "書庫の奥の棚", "The back room shelf");
  const fresh = tr(s, "新しく入った本の棚", "The new arrivals shelf");
  await s.rewrite((text) =>
    replaceLine(
      replaceLine(text, (line) => line === `- ${archive} -> #archive`, [`- ${archive} -> #archive locked=(!game.card)`]),
      (line) => line === `- ${fresh} -> #new`,
      [`- ${fresh} -> #new if=(game.card)`],
    ),
  );
  await s.shot("h-choice-condition-code", { mark: [s.page.locator(".cm-line", { hasText: archive }), s.page.locator(".cm-line", { hasText: fresh })] });
  await s.play("h-choice-condition-game", { choose: [tr(s, "今日はやめておく", "Not today")], skip: 4 });
  await s.play("h-choice-condition-game2", { choose: [tr(s, "カードを作る", "Make a card")], skip: 5 });
  console.log(s.scenario());
}
