// 到達回数や選択履歴で分岐する（組み込み関数 visits / read / chosen）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
　だれもいない図書室を、少し見て回ることにした。

# room
@choice
- 本棚を調べる -> #shelf
- 帰る -> #end
@end

# shelf
@if visits("#shelf") == 1
　奥の本棚には、星の図鑑がならんでいる。
@else
　さっき見た本棚だ。
@end
@jump #room

# end
　図書室をあとにした。
`,
      `# start
@bg library.webp
I decided to take a look around the empty library.

# room
@choice
- Look at the bookshelf -> #shelf
- Go home -> #end
@end

# shelf
@if visits("#shelf") == 1
The shelf at the back was lined with star atlases.
@else
It was the shelf I had just looked at.
@end
@jump #room

# end
I left the library.
`,
    ),
  );
  await s.open();
  await s.blocks();
  await s.select(/visits/);
  await s.settle();
  await s.shot("h-functions-blocks", { mark: [s.row(/visits/), s.row(tr(s, "さっき見た本棚だ", "shelf I had just looked at"))] });
  const look = tr(s, "本棚を調べる", "Look at the bookshelf");
  await s.play("h-functions-game", { skip: 2, choose: [look] });
  await s.play("h-functions-game2", { skip: 3, choose: [look, look] });
  console.log(s.scenario());
}
