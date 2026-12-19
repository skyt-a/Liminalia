// スタッフロールを流す（@staff-roll 〜 @end）
import type { Page } from "playwright-core";
import { tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

const advance = (ms: number) => async (g: Page) => {
  await g.mouse.click(640, 300);
  await g.waitForTimeout(ms);
};

export default async function (s: Studio): Promise<void> {
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_night.webp
　見上げると、星がいくつも出ていた。
@staff-roll time=30s bg=#000000
# シナリオ
図書室の栞 制作チーム

# イラスト
見本の立ち絵と背景

# 音楽
フリー素材
@end
　おしまい。
`,
      `# start
@bg hill_night.webp
When I looked up, the sky was full of stars.
@staff-roll time=30s bg=#000000
# Story
The Shiori of the Library team

# Art
Sample sprites and backgrounds

# Music
Free assets
@end
The end.
`,
    ),
  );
  await s.open();
  await s.code();
  await s.page.locator(".cm-line", { hasText: "@staff-roll" }).first().click();
  await s.page.waitForTimeout(500);
  await s.shot("h-staff-roll-code", { mark: [s.page.locator(".cm-line", { hasText: "@staff-roll" }).first(), s.page.locator(".cm-line", { hasText: /^@end$/ }).first()] });
  await s.blocks();
  const row = tr(s, /シナリオ|スタッフロール/, /Story|スタッフロール|Staff roll/);
  await s.select(row);
  await s.settle();
  await s.shot("h-staff-roll-blocks", { mark: [s.row(row)] });
  // スクロール途中（見出しが画面中央付近に来たタイミング）を撮影する
  await s.play("h-staff-roll-game", { skip: 1, before: advance(9000) });
  console.log(s.scenario());
}
