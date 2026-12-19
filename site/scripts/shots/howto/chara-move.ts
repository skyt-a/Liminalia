// 立ち絵の移動・揺れ演出・退場（@chara-move、@chara-shake、@chara-hide）のスクリーンショット撮影
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

/** 右ペインの指定した入力フィールドを中央へスクロール表示する。 */
async function center(s: Studio, name: string): Promise<void> {
  await s.field(name).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(200);
}

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
アカリ「この丘、夜はだれも来ないんだよ」
@chara ソウ normal at=right
ソウ「……悪かったな、来て」
アカリ「わっ！？　い、いつからそこに」
　気がつくと、ソウの姿はもうなかった。
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
Akari "Nobody comes up this hill at night."
@chara Sou normal at=right
Sou "...Sorry for coming, then."
Akari "Whoa!? H-how long have you been there?"
When I looked again, Sou was already gone.
`,
    ),
  );
  await s.open();
  await s.blocks();

  // 横へ動かす
  await s.searchParts(tr(s, "立ち絵の移動", "Move sprite"));
  await s.addPart("立ち絵の移動", tr(s, "夜はだれも来ない", "Nobody comes up"), "sprite");
  await s.setSelect("who", who(s, "アカリ"));
  await s.setText("left", "100");
  await s.setCheck("anim", true);
  await s.save();
  await center(s, "left");
  await s.shot("h-chara-move-move", { mark: [s.part("立ち絵の移動", "sprite"), s.field("left"), s.field("anim")] });

  // 揺らす
  await s.searchParts(tr(s, "揺らす", "shake"));
  await s.addPart("立ち絵を揺らす", tr(s, "悪かったな", "Sorry for coming"), "sprite");
  await s.setSelect("who", who(s, "アカリ"));
  await s.setText("swing", "10");
  await s.setText("count", "2");
  await s.setText("time", "200");
  await s.save();
  await center(s, "swing");
  await s.shot("h-chara-move-shake", { mark: [s.part("立ち絵を揺らす", "sprite"), s.field("swing"), s.field("count"), s.field("time")] });

  // 退場
  await s.searchParts("");
  await s.addPart("退場", tr(s, "いつからそこに", "how long have you been there"), "common");
  await s.setSelect("who", who(s, "ソウ"));
  await s.setText("time", "500");
  await s.save();
  await center(s, "time");
  await s.shot("h-chara-move-hide", { mark: [s.part("退場", "common"), s.field("who"), s.field("time")] });

  await s.play("h-chara-move-game", { skip: 2 });
  await s.play("h-chara-move-game2", { skip: 4 });
  console.log(s.scenario());

  // 動作確認のみ（撮影なし）: 移動後に同一キャラクターの @chara で表情を切り替えると元の立ち位置へ戻ることを検証する
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal
@chara-move アカリ left=100 anim=true time=100ms
アカリ「動いた」
@chara アカリ smile
アカリ「表情を替えた」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal
@chara-move Akari left=100 anim=true time=100ms
Akari "I moved."
@chara Akari smile
Akari "I changed my expression."
`,
    ),
  );
  const g = await s.browser.newPage({ viewport: { width: 1280, height: 720 } });
  for (const skip of [1, 2]) {
    await g.goto(new URL(`?start=start&autostart=1&skip=${skip}`, s.url).href, { waitUntil: "networkidle" });
    await g.waitForTimeout(2500);
    console.log(`page ${skip} left:`, await g.evaluate((id) => document.querySelector<HTMLElement>(`.sprite[data-who="${id}"]`)?.getBoundingClientRect().left, who(s, "アカリ")));
  }
  await g.close();
}
