// 背景トランジション（@bg の time、method、pattern、カスタムルール画像）のスクリーンショット撮影
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr } from "../howto.ts";

/** 指定テキストを含む行を選択してクリックし、右ペインにパラメータ編集欄を表示させる。 */
async function inspect(s: Studio, text: string | RegExp): Promise<void> {
  await s.select(text);
  await s.pick(s.row(text));
  await s.page.waitForTimeout(600);
}

/** ゲーム画面を次のページへ進め、トランジション演出の途中（ms ミリ秒経過時点）でキャプチャできるよう待機する。 */
const advance = (ms: number) => async (g: Page) => {
  await g.waitForFunction(() => window.__liminalia?.host.waiting === true);
  await g.evaluate(() => window.__liminalia!.host.advance());
  await g.waitForTimeout(ms);
};

export default async function (s: Studio): Promise<void> {
  // 自作のルール画像（左上が黒、右下が白の斜めのグラデーション）
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=1280x720", "-vf", "format=gray,geq=lum='(X+Y)/(W+H)*255'", "-frames:v", "1", join(s.dir, "assets/images/rule_diagonal.png")]);
  s.writeScenario(
    tr(
      s,
      `# start
@bg library.webp
　放課後の図書室は、いつもより静かだった。
@bg hill_dusk.webp
　帰り道、借りた本を胸に抱えて、坂をくだった。
`,
      `# start
@bg library.webp
After school, the library was quieter than usual.
@bg hill_dusk.webp
On the way home, I walked down the hill, holding the book to my chest.
`,
    ),
  );
  await s.open();
  await s.blocks();
  // 時間をかけて切り替える
  await inspect(s, "hill_dusk");
  await s.setText("time", "2000");
  await s.save();
  await s.shot("h-bg-transition-fade", { mark: [s.row("hill_dusk"), s.field("time")], full: true });
  await s.play("h-bg-transition-fade-game", { skip: 1, before: advance(600) });
  // トランジション方式（method）を切り替える
  await s.setSelect("method", "slideInLeft");
  await s.save();
  await s.field("method").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(300);
  await s.shot("h-bg-transition-method", { mark: [s.row("hill_dusk"), s.field("method")] });
  await s.play("h-bg-transition-method-game", { skip: 1, before: advance(600) });
  // 組み込みのトランジションパターン（pattern）で切り替える
  await s.setSelect("method", "");
  await s.setSelect("pattern", "circle-out");
  await s.save();
  await s.field("vague").scrollIntoViewIfNeeded();
  await s.shot("h-bg-transition-pattern", { mark: [s.field("pattern"), s.field("vague")] });
  await s.play("h-bg-transition-pattern-game", { skip: 1, before: advance(600) });
  // 自作のルール画像で切り替える
  await s.setSelect("pattern", "");
  await s.pickAsset("rule", "rule_diagonal.png");
  await s.save();
  await s.field("vague").scrollIntoViewIfNeeded();
  await s.shot("h-bg-transition-rule", { mark: [s.field("rule")] });
  await s.play("h-bg-transition-rule-game", { skip: 1, before: advance(800) });
  console.log(s.scenario());
}
