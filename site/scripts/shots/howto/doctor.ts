// ビルド・書き出しに必要な外部ツールを確認する（lim doctor）
import { lim, terminal } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  await terminal(s, "h-doctor-all", "lim doctor", lim(s, ["doctor", "."]));
  await terminal(s, "h-doctor-target", "lim doctor --target android,ios", lim(s, ["doctor", ".", "--target", "android,ios"]));
}
