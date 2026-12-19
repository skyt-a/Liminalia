// ビルド成果物のサイズ内訳と未使用素材を確認する（lim size、lim unused）
import { lim, terminal } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  // Web 版をビルドしてからサイズ内訳を表示する
  console.log(lim(s, ["build", ".", "browser"]).split("\n").slice(-4).join("\n"));
  await terminal(s, "h-size-unused-size", "lim size", lim(s, ["size", "."]));
  // 撮影用プロジェクトに追加されている丘の背景、アカリとソウの立ち絵、風・無線の効果音が未使用素材として検出される
  await terminal(s, "h-size-unused-unused", "lim unused", lim(s, ["unused", "."]));
}
