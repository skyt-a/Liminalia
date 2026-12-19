// マクロでループ処理、ブロック内容のラップ、戻り値の返却を行う（@while、@with と @content、@return (式)）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  const macro = `@define flashback(time: duration = 1s)
@tone sepia time=(time)
@content
@tone none time=(time)
@end
`;
  s.writeScenario(
    macro +
      tr(
        s,
        `
# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「ねえ、覚えてる？」
@with flashback time=600ms
アカリ「……あの日も、こんな空だった」
@end
アカリ「なんてね」
`,
        `
# start
@bg hill_dusk.webp
@chara Akari normal
Akari "Hey, do you remember?"
@with flashback time=600ms
Akari "...The sky looked just like this that day, too."
@end
Akari "Just kidding."
`,
      ),
  );
  await s.open();
  await s.code();
  await s.page.locator(".cm-line", { hasText: "@with flashback" }).first().click();
  await s.page.waitForTimeout(500);
  await s.shot("h-macro-control-with", {
    mark: [s.page.locator(".cm-line", { hasText: /^@content$/ }).first(), s.page.locator(".cm-line", { hasText: "@with flashback" }).first()],
    full: true,
  });
  await s.play("h-macro-control-game", { skip: 2 });
  console.log(s.scenario());
}
