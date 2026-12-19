// 文字を飾る（ルビ、傍点、太字、色、文字サイズ、マーカー、文字の動き）
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  s.writeScenario(`# start
@bg library.webp
${tr(s, "　放課後の図書室は、いつもより静かだった。", "After school, the library was quieter than usual.")}
　{r 栞|しおり}をはさんだページには、{dot 大事な}ことが書いてあった。
${tr(s, "　{b 太字}、{c #e5484d 色}、{size 36 大きな文字}、{mark #3e63dd マーカー}。", "　{b Bold}, {c #e5484d color}, {size 36 big text}, and {mark #3e63dd a marker}.")}
${tr(s, "　{fx shake 震える文字}と、{fx glow 光る文字}。", "　{fx shake Shaking text} and {fx glow glowing text}.")}
`);
  await s.open();

  // 傍点の形とルビのサイズは、ゲームの設定の「文字」で決める
  await s.view("ゲームの設定");
  await s.page.locator('[data-field="text.emphasis"] select').selectOption("filled circle");
  await s.page.waitForTimeout(1500);
  await s.shot("h-text-decor-settings", { mark: [s.page.locator('[data-field="text.rubySize"]'), s.page.locator('[data-field="text.emphasis"]')] });
  await s.page.locator('[data-field="text.emphasis"] select').selectOption("");
  await s.page.waitForTimeout(1000);

  await s.play("h-text-decor-game", { skip: 2 });
  await s.play("h-text-decor-game2", { skip: 3 });
  console.log(s.scenario());

  // 補完候補表示用の未確定テキストがゲーム再生に影響しないよう、入力補完のスクリーンショットは最後に撮影する
  await s.open();
  await s.toEnd();
  await s.page.keyboard.press("Enter");
  await s.page.keyboard.type("　{");
  await s.page.locator(".cm-tooltip-autocomplete").waitFor();
  await s.shot("h-text-decor-complete", { mark: [s.page.locator(".cm-tooltip-autocomplete")] });
}
