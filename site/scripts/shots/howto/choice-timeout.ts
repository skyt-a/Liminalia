// 時間制限付き選択肢（@choice 行の timeout= と default= 指定）のスクリーンショット撮影
import { replaceLine, type Studio } from "../lib.ts";
import { tr } from "../howto.ts";

export default async function (s: Studio): Promise<void> {
  // チュートリアルの選択肢に制限時間（10 秒）とタイムアウト時の既定選択（2 番目）を設定する
  const timed = "@choice timeout=10s default=2";
  await s.rewrite((text) => replaceLine(text, (line) => line.trim() === "@choice", [timed]));
  await s.select(timed);
  await s.shot("h-choice-timeout-code", { mark: [s.row(timed)] });
  // 残り時間ゲージの表示中（3 秒経過時点）と、タイムアウトで 2 番目の選択肢へ自動遷移した画面を撮影する
  await s.play("h-choice-timeout-game", {
    skip: 7, wait: 3000, before: (page) => page.locator(".choice-timer").waitFor({ state: "visible", timeout: 5000 }),
  });
  await s.play("h-choice-timeout-after", {
    skip: 7, wait: 11000,
    before: (page) => page.getByText(tr(s, "童話集……。", "Fairy tales..."), { exact: false }).first().waitFor({ state: "visible", timeout: 7000 }),
  });
  console.log(s.scenario());
}
