import { parseCredits } from "@liminalia/lang";
import { t, type CommandDefinition } from "@liminalia/plugin-host";
import { leaveParam, presentLeaving } from "./chapter.ts";

/**
 * スタッフロール（エンドロール）コマンドの定義。
 * @staff-roll〜@end ブロック内に本文を直接記述するか、file= で data/ 配下の JSON（文字列配列）を指定する。
 * 行の書式は @liminalia/lang の credits.ts に従う（"# 見出し"、空行、"{img パス}"、それ以外はテキスト行）。
 * 下から上へ time かけてスクロールし、完了するまで待機する。クリックで末尾へスキップでき（skip=false で無効）、スキップ再生中は表示しない。
 * セーブ状態には残さない（再生途中にセーブした場合は直後のコマンドから再開する）。
 */
const staffRollCommand: CommandDefinition = {
  name: "staff-roll",
  summary: "スタッフロール（下から上へ流れる文字）を出し、流し終えるまで待つ。@staff-roll の行と @end の行のあいだに中身を書くか、file= で data の JSON を指す",
  positional: [],
  params: {
    file: t.string("中身の JSON（data フォルダからのパス。拡張子を省くと .json。文字列の配列で、@end までの中身と同じ書き方）。書けば @end は要らない"),
    time: t.duration("流し終えるまでの時間", "60s"),
    bg: t.color("後ろに敷く色（#000000cc などで透かせる。省くと敷かない）"),
    fade: t.duration("出し始めと流し終えたあとのフェードにかける時間", "1s"),
    leave: leaveParam("none"),
    skip: t.skip(),
  },
  example: "@staff-roll time=90s bg=#000000\n# シナリオ\nユイ\n\n# 音楽\nレン\n@end",
  waits: true,
  async run(args, ctx) {
    // ブロック本文がある場合はパース済みの行配列を描画側へ渡す（file= 指定時は描画側が data/ から読み込む）
    const lines = ctx.body !== undefined ? parseCredits(ctx.body.split("\n")) : null;
    await presentLeaving({ ...args, ...(lines ? { lines: lines as unknown as never } : {}) }, ctx, true);
  },
};

export const COMMANDS: CommandDefinition[] = [staffRollCommand];
