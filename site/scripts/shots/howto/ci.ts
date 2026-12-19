// CI でのシナリオ静的チェック（`lim check --github --strict`）のスクリーンショット撮影
import { lim, terminal, tr } from "../howto.ts";
import type { Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  // 警告が 1 件発生するシナリオを用意する（存在しない選択肢文言を chosen() で参照）
  s.writeScenario(
    s.scenario().replace(
      "# ending\n",
      tr(s, '# ending\n@if chosen("星の地図を借りる")\n　星の地図は、まだ借りていない。\n@end\n', '# ending\n@if chosen("Borrow the star map")\nI haven\'t borrowed the star map yet.\n@end\n'),
    ),
  );
  // 英語版撮影時は CLI 出力も英語（--lang en）に切り替えてキャプチャする
  const en = tr(s, [], ["--lang", "en"]);
  await terminal(s, "h-ci-check", ["lim check --github --strict", ...en].join(" "), lim(s, ["check", ".", "--github", "--strict", ...en]));
}
