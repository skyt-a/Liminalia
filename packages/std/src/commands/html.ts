import { fillHtml, scanHtml } from "@liminalia/lang";
import { display, EvalError, type Args, type PluginContext, type PluginContract } from "@liminalia/runtime";
import { nativeInteraction, t, type CommandDefinition } from "@liminalia/plugin-host";
import { IMAGE_LAYERS, num, readExtra, text, writeExtra, type ImageLayer, type LayerItem } from "./image.ts";

/**
 * JavaScript を含まない静的 HTML を前景レイヤーに配置・消去するコマンド（@html … @end / @html-hide）。
 *
 * ブロック内の `{= 式}` は表示時に評価し、展開後の HTML を前景レイヤー要素（kind: "html"）として stage.extra のレイヤー一覧に保持する。
 * これによりロード時にも同じ表示を復元でき、@free-image でも一括消去できる。事前検証が不可能でセーブ状態と乖離した DOM 変更を起こすため、
 * JavaScript は記述できない（許可されるタグ・属性は @liminalia/lang の html.ts で定義）。
 *
 * ジャンプ用要素（data-jump="#ラベル"）は wait=true のときのみクリック可能となり、クリックされるまで待機して指定先へジャンプする
 * （選択肢と同様の扱い。data-jump 要素がない場合はフェードイン完了のみ待機）。待機中にセーブした場合はこの @html から再開し、
 * ヘッドレス実行（ルート探索・網羅チェック・lim trace）では data-jump 要素を選択肢として扱う。wait=false 時は表示のみで data-jump は機能しない（静的チェックで警告）。
 */

/** レイヤーに配置された HTML 要素。html には `{= 式}` 展開済みの文字列を保持する。 */
export interface HtmlItem {
  kind: "html";
  name: string;
  html: string;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
}

export function htmlItem(args: Args, html: string): HtmlItem {
  return { kind: "html", name: text(args.name), html, x: num(args.x) ?? 0, y: num(args.y) ?? 0, width: num(args.width), height: num(args.height) };
}

/** 指定した name の HTML 要素を全前景レイヤーから除去する（name が空文字列の場合はすべての HTML 要素を除去）。 */
function removeHtml(images: Partial<Record<ImageLayer, LayerItem[]>>, name: string): void {
  for (const l of IMAGE_LAYERS) {
    const list = images[l];
    if (!list) continue;
    const left = list.filter((i) => i.kind !== "html" || (name !== "" && i.name !== name));
    if (left.length > 0) images[l] = left;
    else delete images[l];
  }
}

const PLUGIN_ID = "std.html";

function htmlOptions({ args }: PluginContext) {
  const routes = args.routes as unknown as { id: string; label: string; target: string }[];
  return routes;
}

const htmlContract: PluginContract = Object.freeze<PluginContract>({
  id: PLUGIN_ID,
  version: 1,
  schema: { type: "null" },
  initial: () => ({ screen: PLUGIN_ID, value: null }),
  validate(state) {
    if (!state || (state.screen !== PLUGIN_ID && state.screen !== null) || state.value !== null) throw new EvalError("Invalid HTML screen");
  },
  render: (context) => ({ options: htmlOptions(context), presentation: { ...context.args } }),
  enumerateEvents: (context) => htmlOptions(context).map(({ id }) => id),
  reduce(context, event) {
    const choice = htmlOptions(context).find(({ id }) => id === event);
    if (!choice) throw new EvalError("Unavailable HTML event");
    return {
      nextState: { screen: null, value: null },
      effects: [{ type: "plugin-result", pluginId: PLUGIN_ID, value: choice.target }],
      gamePatches: [],
    };
  },
});

const htmlCommand = nativeInteraction({
  name: "html",
  summary: "JS なしの HTML（カード・表・押して飛ぶボタンなど）を前景レイヤーに置く。@html の行と @end の行のあいだに HTML を書く。@html-hide で消すまで残る",
  positional: ["name"],
  params: {
    name: t.string("名前（@html-hide で消すときや、@anim で動かすときに使う。同じ名前の @html は置き換える）"),
    x: t.number("左端（px）", "0"),
    y: t.number("上端（px）", "0"),
    width: t.number("幅（px）。省略時は中身の幅"),
    height: t.number("高さ（px）。省略時は中身の高さ"),
    layer: t.enum([...IMAGE_LAYERS], "置くレイヤー（fg0〜fg2）", "fg2"),
    time: t.duration("表示にかける時間", "0ms"),
    wait: t.bool("押して飛ぶ要素（data-jump）が押されるまで次に進まず、押されたらそこへ飛ぶ（選択肢と同じ）", false),
    skip: t.skip(),
  },
  example: '@html notice x=100 y=80 width=600 time=300ms wait=true\n<div class="card">今日は {= game.day} 日目</div>\n<button data-jump="#market">市場へ</button>\n@end',
  async run(args, ctx) {
    if (ctx.state.interaction?.pluginId === PLUGIN_ID) {
      const target = await ctx.interact({});
      if (typeof target === "string") await ctx.runtime.jump(target);
      return;
    }
    const body = ctx.body ?? "";
    const scan = scanHtml(body);
    const html = fillHtml(body, scan.values, (v) => display(ctx.runtime.eval(v.expr)));
    const extra = ctx.state.stage.extra;
    const images = { ...(readExtra(extra, "images") ?? {}) };
    const item = htmlItem(args, html);
    // 同名の HTML 要素があれば置換する（待機中のセーブから再開した際の重複追加も防ぐ）
    if (item.name !== "") removeHtml(images, item.name);
    const layer = text(args.layer, "fg2") as ImageLayer;
    images[layer] = [...(images[layer] ?? []), item as unknown as LayerItem];
    writeExtra(extra, "images", images);
    const presented = { ...args, html };
    // data-jump 要素がない場合、wait=true は表示アニメーション完了のみを待機する（静的チェックで警告対象）
    if (args.wait !== true || scan.jumps.length === 0) {
      await ctx.present(presented, args.wait === true);
      return;
    }
    const file = ctx.state.position.unit.split("::")[0]!;
    const routes = scan.jumps.map((j) => ({ label: j.label, target: j.target.startsWith("#") ? `${file}${j.target}` : j.target, id: j.target }));
    const target = await ctx.interact({ ...presented, routes });
    if (typeof target === "string") await ctx.runtime.jump(target);
  },
  // ジャンプ先はパラメータではなくブロック内の data-jump 属性に記述されるため、ストーリーマップの矢印は @liminalia/lang の story-map 側で抽出する
}, { id: PLUGIN_ID, load: async () => htmlContract });

const htmlHideCommand: CommandDefinition = {
  name: "html-hide",
  summary: "@html で置いた HTML を消す（名前を省くと @html で置いたものをすべて）",
  positional: ["name"],
  params: {
    name: t.string("消す @html の名前。省くとすべて"),
    time: t.duration("消すのにかける時間", "0ms"),
    wait: t.bool("消し終わるまで次に進まない", true),
    skip: t.skip(),
  },
  example: "@html-hide notice time=300ms",
  apply(args, extra) {
    const images = { ...(readExtra(extra, "images") ?? {}) };
    removeHtml(images, text(args.name));
    writeExtra(extra, "images", images);
  },
};

export const COMMANDS: CommandDefinition[] = [htmlCommand, htmlHideCommand];
