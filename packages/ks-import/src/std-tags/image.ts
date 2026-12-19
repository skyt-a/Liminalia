import type { CommandSpec } from "@liminalia/lang";
import type { TagConversion } from "../convert.ts";
import { ksValue, type TagMapping, type TagMappingContext } from "../mapping.ts";
import type { Params } from "../types.ts";

/**
 * 画像、レイヤー、ブレンド合成、フィルタ系タグのマッピング定義（TyranoScript 組み込みの [image], [freeimage], [layopt], [layermode],
 * [filter], [chara_move]、TyranoBuilder 標準マクロの tb_image_* / tb_chara_shake、フィルタプラグインの tb_filter_* / tb_free_filter）。
 * 標準コマンド（@liminalia/std）およびコアコマンドへ変換する。
 *
 * TyranoScript のレイヤー指定は .lim では以下の名前に変換する:
 *   base … 背景レイヤー（.lim では @bg が管理する背景）
 *   0〜2 … fg0〜fg2（0 は主に立ち絵レイヤー、1 は TyranoBuilder の画像表示レイヤー）
 */

/** TyranoScript のレイヤー番号・名前を .lim のレイヤー名に変換する。未指定または未対応の値は null を返す。 */
export function layerName(raw: string | undefined): string | null {
  if (raw === undefined || raw === "") return null;
  if (raw === "base") return "base";
  if (/^\d+$/.test(raw)) return `fg${raw}`;
  return null;
}

/** コマンド仕様（CommandSpec）から指定された enum パラメータの許容値リストを取得する。 */
export function enumValues(spec: CommandSpec, param: string): readonly string[] {
  const type = spec.params[param]?.type;
  return type?.kind === "enum" ? type.values : [];
}

/** layer 属性を .lim のレイヤー名に差し替えたうえで機械的変換を実行する。 */
export function withLayer(ctx: TagMappingContext, pm: Params, layer: string | null): TagConversion {
  const rest = { ...pm };
  if (layer === null) delete rest.layer;
  else rest.layer = layer;
  return ctx.mechanical(rest);
}

export function addNote(conv: TagConversion, note: string): TagConversion {
  conv.notes = [...(conv.notes ?? []), note];
  return conv;
}

/** [filter] / [free_filter] の対象レイヤー指定を変換する（省略時および "all" は全レイヤー対象）。 */
function filterConvert(pm: Params, ctx: TagMappingContext): TagConversion {
  const raw = pm.layer;
  const layer = raw === undefined || raw === "" || raw === "all" ? null : layerName(raw);
  const conv = withLayer(ctx, pm, layer);
  if (layer === null && raw !== undefined && raw !== "" && raw !== "all") addNote(conv, `layer=${raw} は変換していません`);
  if (pm.name) addNote(conv, `name=${pm.name} は変換していません（レイヤー単位でかけます）`);
  return conv;
}

/** TyranoScript の folder 属性名から Liminalia のアセットサブディレクトリ名への対応表。 */
const TYRANO_FOLDER_MAP: Readonly<Record<string, string>> = {
  bgimage: "backgrounds",
  fgimage: "characters",
  image: "images",
  sound: "se",
};

function mapFolder(pm: Params): Params {
  if (!pm.folder || !(pm.folder in TYRANO_FOLDER_MAP)) return pm;
  return { ...pm, folder: TYRANO_FOLDER_MAP[pm.folder]! };
}

export const MAPPINGS: TagMapping[] = [
  {
    command: "image",
    tags: ["image", "tb_image_show"],
    params: { file: "storage", time: "time", flip: "reflect" },
    ignore: ["page", "visible", "_clickable_img", "animimg", "left", "top", "pos"],
    convert(pm, tag, ctx) {
      // layer 省略時または layer=base の [image] は背景レイヤーへの描画になるため @bg コマンドに変換する
      if (tag === "image" && (pm.layer === undefined || pm.layer === "" || pm.layer === "base")) {
        const conv: TagConversion = { name: "bg", positional: [ksValue({ kind: "string" }, pm.storage ?? "")], named: [] };
        if (pm.folder && pm.folder !== "bgimage") addNote(conv, `folder=${pm.folder} は変換していません（背景は backgrounds から読みます）`);
        return conv;
      }
      const merged = mapFolder(pm);
      // left / top と x / y は同義の座標指定（両方ある場合は TyranoScript 本体に合わせ x / y を優先する）
      if (!merged.x) merged.x = merged.left ?? "";
      if (!merged.y) merged.y = merged.top ?? "";
      const layer = tag === "tb_image_show" ? null : layerName(pm.layer);
      // page=back 指定も表レイヤーへの配置として変換する（[backlay]〜[trans] が @freeze〜@transition に変換されるため視覚結果は一致する）
      const conv = withLayer(ctx, merged, layer);
      if (pm.pos) addNote(conv, `pos=${pm.pos} は変換していません（x で書いてください）`);
      return conv;
    },
  },
  {
    command: "free-image",
    tags: ["freeimage", "freelayer", "tb_image_hide", "tb_clear_images", "tb_ptext_hide"],
    params: { time: "time" },
    ignore: ["page"],
    convert(pm, tag, ctx) {
      if (tag === "tb_image_hide") return withLayer(ctx, pm, "fg1");
      // TyranoBuilder のテキスト表示マクロ（tb_ptext_show）は layer=2（fg2）を使用する
      if (tag === "tb_ptext_hide") return withLayer(ctx, pm, "fg2");
      if (tag === "tb_clear_images") {
        return addNote(withLayer(ctx, {}, "fg1"), "tb_clear_images の [cm] と [clearfix] は変換していません（文字も消すなら @clear を足す）");
      }
      const layer = layerName(pm.layer);
      const conv = withLayer(ctx, pm, layer);
      if (layer !== null && !enumValues(ctx.spec, "layer").includes(layer)) addNote(conv, `layer=${pm.layer} は対応していません`);
      return conv;
    },
  },
  {
    command: "layer",
    tags: ["layopt"],
    ignore: ["page", "autohide", "index"],
    convert(pm, _tag, ctx) {
      // メッセージウィンドウ（message0 / message）の表示切り替えはコアコマンドの @window に変換する（TyranoBuilder の tb_show/hide_message_window と同様）
      if (pm.layer === "message0" || pm.layer === "message") {
        if (pm.visible !== "true" && pm.visible !== "false") return null;
        const conv: TagConversion = { name: "window", positional: [pm.visible === "true" ? "show" : "hide"], named: [] };
        for (const key of ["left", "top", "opacity"]) if (pm[key]) addNote(conv, `${key}=${pm[key]} は変換していません`);
        return conv;
      }
      if (pm.layer === "message1") return withLayer(ctx, pm, "message1");
      const layer = layerName(pm.layer);
      if (layer === null || layer === "base") return null;
      return withLayer(ctx, pm, layer);
    },
  },
  { command: "blend", tags: ["layermode"], params: { time: "time" }, convert: (pm, _tag, ctx) => ctx.mechanical(mapFolder(pm)) },
  { command: "blend-off", tags: ["free_layermode"], params: { time: "time" } },
  {
    command: "filter",
    tags: ["filter", "tb_filter_grayscale", "tb_filter_sepia", "tb_filter_invert", "tb_filter_opacity", "tb_filter_blur"],
    ignore: ["page", "name"],
    convert: (pm, _tag, ctx) => filterConvert(pm, ctx),
  },
  {
    command: "filter-off",
    tags: ["free_filter", "tb_free_filter"],
    ignore: ["page", "name"],
    convert: (pm, _tag, ctx) => filterConvert(pm, ctx),
  },
  { command: "chara-move", tags: ["chara_move"], params: { who: "name", ease: "effect" } },
  { command: "chara-shake", tags: ["tb_chara_shake"], params: { who: "name" } },
];
