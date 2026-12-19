// 2 人の立ち絵を並べた会話（at による立ち位置指定、@chara-config による非話者の減光）のスクリーンショット撮影
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal at=left
@chara ソウ normal at=right
@chara-config focus=dim
アカリ「こんばんは。ここ、入ってもいいですか？」
ソウ「どうぞ。ここはもう、だれの物でもないから」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal at=left
@chara Sou normal at=right
@chara-config focus=dim
Akari "Good evening. Is it all right if I come in?"
Sou "Go ahead. This place doesn't belong to anyone anymore."
`,
    ),
  );
  await s.play("h-chara-two-game", { skip: 1 });
  await s.play("h-chara-two-game2", { skip: 2 });
  console.log(s.scenario());
}
