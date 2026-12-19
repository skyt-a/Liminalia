import type { TagConversion } from "../convert.ts";
import type { TagMapping, TagMappingContext } from "../mapping.ts";
import type { Params } from "../types.ts";
import { addNote, enumValues, layerName } from "./image.ts";

/**
 * レイヤーテキスト系タグのマッピング定義（TyranoScript 組み込みの [ptext], [mtext] および TyranoBuilder 標準マクロの tb_ptext_show）。
 * 標準コマンド（@liminalia/std）へ変換する（tb_ptext_hide は image.ts で @free-image fg2 に変換）。
 */

/** [ptext] / [mtext] の属性値を .lim のパラメータ形式に正規化する（レイヤー名、太字フラグ、縁取り色、px 単位付きサイズ）。 */
function textConvert(pm: Params, ctx: TagMappingContext, notes: string[]): TagConversion | null {
  const rest = { ...pm };
  const layer = layerName(rest.layer ?? "0");
  if (layer === null || layer === "base") {
    notes.push(`layer=${rest.layer} には置けないので変換していません（前景レイヤー 0〜2 だけ）`);
    return null;
  }
  rest.layer = layer;
  if (rest.bold === "bold") rest.bold = "true";
  if (rest.size) rest.size = rest.size.replace(/px$/, "");
  const edge = (rest.edge ?? "").trim();
  if (edge !== "") {
    // "4px 0xff0000" のような太さ付き指定やカンマ区切りの複数指定では、先頭の縁取り色のみを取り出す
    const first = edge.split(/,(?![^(]*\))/)[0]!.trim();
    const m = /^([\d.]+)px\s+(.+)$/.exec(first);
    rest.edge = m ? m[2]! : first;
    if (m) rest.edge_width = m[1]!;
    if (first !== edge) notes.push(`edge=${edge} は最初の縁取りだけ変換しました`);
  }
  if (pm.page === "back") notes.push("page=back は表に置きます");
  return ctx.mechanical(rest);
}

function withNotes(conv: TagConversion | null, notes: string[]): TagConversion {
  const out = conv ?? { name: "", positional: [], named: [], drop: true };
  for (const n of notes) addNote(out, n);
  return out;
}

/** TyranoBuilder のテキスト表示マクロ（tb_ptext_show）を変換する。anim=true なら [mtext]、それ以外は [ptext] を layer=2（fg2）に配置する。 */
function tbTextConvert(pm: Params, ctx: TagMappingContext): TagConversion {
  const { anim, ...rest } = pm;
  const ks: Params = { ...rest, layer: "2" };
  if (anim === "true") return ctx.convertAs("motion-text", ks, "mtext");
  // [ptext] への変換時は [mtext] 専用のアニメーション属性を除外する
  for (const k of ["fadeout", "wait", "in_effect", "out_effect"]) delete ks[k];
  return ctx.convertAs("layer-text", ks, "ptext");
}

export const MAPPINGS: TagMapping[] = [
  {
    command: "layer-text",
    tags: ["ptext", "tb_ptext_show"],
    params: { time: "time" },
    ignore: ["page", "zindex", "gradient", "edge_method"],
    convert(pm, tag, ctx) {
      if (tag === "tb_ptext_show") return tbTextConvert(pm, ctx);
      const notes: string[] = [];
      if (pm.gradient) notes.push(`gradient=${pm.gradient} は変換していません`);
      return withNotes(textConvert(pm, ctx, notes), notes);
    },
  },
  {
    command: "motion-text",
    tags: ["mtext"],
    params: { in: "in_effect", "in-scale": "in_delay_scale", out: "out_effect" },
    ignore: ["page", "zindex", "out_scale_delay", "out_delay_scale"],
    convert(pm, _tag, ctx) {
      const rest = { ...pm };
      const notes: string[] = [];
      if (rest.fadeout !== undefined) {
        rest.stay = rest.fadeout === "false" ? "true" : "false";
        delete rest.fadeout;
      }
      if (rest.in_effect && !enumValues(ctx.spec, "in").includes(rest.in_effect)) {
        notes.push(`in_effect=${rest.in_effect} は変換していません（fadeIn で出します）`);
        delete rest.in_effect;
      }
      if (rest.out_effect && !enumValues(ctx.spec, "out").includes(rest.out_effect)) {
        notes.push(`out_effect=${rest.out_effect} は変換していません（fadeOut で消します）`);
        delete rest.out_effect;
      }
      return withNotes(textConvert(rest, ctx, notes), notes);
    },
  },
];
