// ビルドしたゲームを最後まで自動実行して検証する（lim playtest）
import { lim, terminal } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  const out = lim(s, ["playtest", ".", "--rebuild", "--runs", "2"]);
  // ビルド経過ログは長いため、実行結果の行（「1 通り目:」／英語は「Run 1:」以降）だけを抜き出して表示する
  const lines = out.split("\n");
  const from = lines.findIndex((l) => /^(\d+ 通り目|Run \d+):/.test(l));
  await terminal(s, "h-playtest-ok", "lim playtest --rebuild --runs 2", (from >= 0 ? lines.slice(from) : lines).join("\n"));
  console.log(out);
}
