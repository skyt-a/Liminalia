import type { Args, CommandContext } from "@liminalia/runtime";
import { t, type CommandDefinition, } from "@liminalia/plugin-host";

/**
 * 章扉および章末の演出コマンド（@chapter-card / @chapter-end）。章番号・タイトル・サブタイトルを省略した場合は現在の章設定（liminalia.json の chapters）から補完する。
 * 外観はテーマの配色・フォント変数（--lm-title-bg、--lm-fg、--lm-accent、--lm-text-font）に従い、プロジェクト側の CSS で .lim-chapter を上書きできる。
 * 単発演出のため状態には残さないが、leave=mask 指定時は演出終了後に暗転状態（stage.mask）を維持し、次の @mask-off で解除する。
 */

/** 演出終了時に暗転を維持するかの共通パラメータ定義（実体はプラグイン SDK @liminalia/sdk/std で定義）。 */
export { leaveParam } from "@liminalia/sdk/std";
import { leaveParam } from "@liminalia/sdk/std";

/** leave=mask で維持する暗転マスクの背景色。 */
export const LEAVE_COLOR = "#000000";

/**
 * leave=mask 対応コマンドの共通表示処理: 演出完了を待機し、wait=true かつ leave="mask" の場合は暗転状態を stage.mask に残す（ロード時も維持）。
 * @mask と同様、暗転までのページ本文はクリアして次の本文を新しいページから開始する。wait=false の場合は暗転を残さない。
 */
export async function presentLeaving(args: Args, ctx: CommandContext, wait: boolean): Promise<void> {
  await ctx.present(args, wait);
  if (wait && args.leave === "mask") {
    ctx.state.stage.mask = LEAVE_COLOR;
    delete ctx.state.stage.nvlPages;
    delete ctx.state.stage.noclickPage;
  }
}

/** 省略された number / title / subtitle を現在の章メタデータから補完する。 */
function withChapter(args: Args, ctx: CommandContext): Args {
  const chapter = ctx.runtime.chapter;
  if (!chapter) return args;
  const out: Args = { ...args };
  const fill = (key: string, value: unknown) => {
    if ((out[key] === undefined || out[key] === "") && typeof value === "string" && value !== "") out[key] = value;
  };
  fill("number", chapter.number);
  fill("title", chapter.title);
  fill("subtitle", chapter.subtitle);
  return out;
}

const shared = {
  number: t.text("章の番号の表記（第一章、EPISODE 01 など）。省くと今の章の number"),
  title: t.text("題。省くと今の章の title"),
  subtitle: t.text("副題や英題。省くと今の章の subtitle"),
  image: t.asset("backgrounds", "後ろに敷く絵（省くとテーマの地の色。CG なら解放する）", { cg: true }),
};

const chapterCardCommand: CommandDefinition = {
  name: "chapter-card",
  summary: "章の扉として、番号、題、副題を画面いっぱいに出し、しばらく置いて消す。省いたものは今の章（liminalia.json の chapters）から出す。leave=mask なら暗転を残す",
  params: {
    ...shared,
    time: t.duration("出しておく時間（出し終えてから消し始めるまで）", "2500ms"),
    fade: t.duration("出す時間と消す時間", "800ms"),
    leave: leaveParam("none"),
    wait: t.bool("消し終わるまで次に進まない（false なら待たず、暗転も残さない）", true),
    skip: t.skip(),
  },
  example: "@chapter-card leave=mask",
  waits: true,
  run: (args, ctx) => presentLeaving(withChapter(args, ctx), ctx, args.wait !== false),
};

const chapterEndCommand: CommandDefinition = {
  name: "chapter-end",
  summary: "章末の演出として、章の番号と題に終わりの表記を添えて出し、暗転して終える。省いたものは今の章から出す。既定で暗転を残し、次の @mask-off で開く",
  params: {
    ...shared,
    text: t.text("終わりの表記（省くと「完」。英語で遊んでいれば End）"),
    time: t.duration("出しておく時間", "3s"),
    fade: t.duration("出す時間と消す時間", "1s"),
    leave: leaveParam("mask"),
    wait: t.bool("終わるまで次に進まない（false なら待たず、暗転も残さない）", true),
    skip: t.skip(),
  },
  example: "@chapter-end",
  waits: true,
  run: (args, ctx) => presentLeaving(withChapter(args, ctx), ctx, args.wait !== false),
};

export const COMMANDS: CommandDefinition[] = [chapterCardCommand, chapterEndCommand];
