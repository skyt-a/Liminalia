import type { TagConversion } from "../convert.ts";
import type { TagMapping, TagMappingContext } from "../mapping.ts";
import type { Params } from "../types.ts";
import { addNote, layerName } from "./image.ts";

/**
 * アニメーション系タグのマッピング定義（TyranoScript 組み込みの [anim], [stopanim], [wa], [keyframe], [frame], [endkeyframe],
 * [kanim], [stop_kanim], [xanim], [stop_xanim]）。標準コマンド（@liminalia/std）へ変換する。
 */

const BOX_KEYS = ["left", "top", "width", "height"] as const;

/** [anim] などのターゲット指定（name / layer 属性）を .lim のパラメータ形式に変換する。 */
function targetConvert(pm: Params, ctx: TagMappingContext): TagConversion {
  const rest = { ...pm };
  const notes: string[] = [];
  if (rest.name) {
    // name と layer が両方指定された場合は name を優先する（TyranoScript 本体の挙動に準拠）
    delete rest.layer;
  } else if (rest.layer !== undefined && rest.layer !== "") {
    const layer = layerName(rest.layer);
    if (layer === null || layer === "base") {
      notes.push(`layer=${rest.layer} は変換していません（前景レイヤー 0〜2 だけを動かせます）`);
      delete rest.layer;
    } else {
      rest.layer = layer;
    }
  }
  const conv = ctx.mechanical(rest);
  for (const n of notes) addNote(conv, n);
  return conv;
}

/** [anim] の相対移動指定（"+=N" / "-=N"）や "px" 付き数値を left-by などの .lim パラメータに変換する。 */
function animConvert(pm: Params, ctx: TagMappingContext): TagConversion {
  const rest = { ...pm };
  const notes: string[] = [];
  for (const k of [...BOX_KEYS, "opacity"]) {
    const m = /^([+-])=\s*(-?[\d.]+)/.exec(rest[k] ?? "");
    if (!m) continue;
    delete rest[k];
    if (k === "opacity") notes.push(`opacity=${pm[k]} は変換していません（不透明度は値で書いてください）`);
    else rest[`${k}_by`] = String((m[1] === "-" ? -1 : 1) * Number(m[2]));
  }
  for (const k of BOX_KEYS) {
    // "100px" のような px 単位付きの数値は単位を除去する（jQuery.animate がそのまま受け付ける記法）
    const m = /^(-?[\d.]+)px$/.exec(rest[k] ?? "");
    if (m) rest[k] = m[1]!;
  }
  const conv = targetConvert(rest, ctx);
  for (const n of notes) addNote(conv, n);
  return conv;
}

/** [frame] のトランスフォーム属性名（TyranoScript / jquery.a3d）から @keyframe のプロパティ名への対応表。 */
const KS_TRANSFORM: Record<string, string> = {
  x: "x",
  y: "y",
  scale: "scale",
  scaleX: "scale-x",
  scaleY: "scale-y",
  rotate: "rotate",
  rotateX: "rotate-x",
  rotateY: "rotate-y",
  rotateZ: "rotate-z",
  skew: "skew",
  skewX: "skew-x",
  skewY: "skew-y",
  perspective: "perspective",
};

/** 現在読み取り中の [keyframe]〜[endkeyframe] ブロック状態（[endkeyframe] 到達時に単一の @keyframe 行へまとめる）。ファイルをまたぐ定義は無効とする。 */
let pendingKeyframe: { file: string; name: string; frames: string[]; notes: string[] } | null = null;

function keyframeConvert(pm: Params, tag: string, ctx: TagMappingContext): TagConversion {
  const drop = (notes: string[] = []): TagConversion => ({ name: "", positional: [], named: [], drop: true, ...(notes.length > 0 ? { notes } : {}) });
  if (pendingKeyframe && pendingKeyframe.file !== ctx.file) pendingKeyframe = null; // 前のファイルで未閉じのまま残った定義は破棄する
  if (tag === "keyframe") {
    pendingKeyframe = { file: ctx.file, name: pm.name ?? "", frames: [], notes: [] };
    return drop();
  }
  if (tag === "frame") {
    if (!pendingKeyframe) return drop(["[keyframe] の外の [frame] は変換していません"]);
    const p = (pm.p ?? "").trim();
    const parts: string[] = [];
    for (const [key, raw] of Object.entries(pm)) {
      if (key === "p" || key === "cond" || key.startsWith("_")) continue;
      const value = raw.replace(/\s+/g, "");
      if (/^[&%]/.test(value)) {
        pendingKeyframe.notes.push(`[frame p=${p}] の ${key}=${raw} は変換していません（式やマクロの引数はフレームに書けません）`);
        continue;
      }
      const k = KS_TRANSFORM[key];
      if (k === "x" || k === "y") {
        const m = /^(-?[\d.]+)(px)?$/.exec(value);
        if (!m) {
          pendingKeyframe.notes.push(`[frame p=${p}] の ${key}=${raw} は変換していません（相対・画面基準の位置は書けません）`);
          continue;
        }
        parts.push(`${k}=${Number(m[1])}`);
      } else if (k !== undefined) {
        parts.push(`${k}=${value}`);
      } else if (/^[a-z][a-z-]*$/.test(key)) {
        parts.push(`${key}=${value}`);
      } else {
        pendingKeyframe.notes.push(`[frame p=${p}] の ${key} は変換していません`);
      }
    }
    pendingKeyframe.frames.push([p, ...parts].join(" "));
    return drop();
  }
  // [endkeyframe]
  const k = pendingKeyframe;
  pendingKeyframe = null;
  if (!k) return drop(["[keyframe] のない [endkeyframe] は変換していません"]);
  const conv: TagConversion = { name: "keyframe", positional: [k.name], named: [["frames", JSON.stringify(k.frames.join("; ")), null]] };
  if (k.notes.length > 0) conv.notes = k.notes;
  return conv;
}

function kanimConvert(pm: Params, tag: string, ctx: TagMappingContext): TagConversion {
  const rest: Params = {};
  const notes: string[] = [];
  const known = new Set(["name", "layer", "keyframe", "time", "easing", "count", "delay", "direction", "mode", "reset", "wait", "next", "svg", "svg_x", "svg_y", "svg_rotate", "cond"]);
  for (const [k, v] of Object.entries(pm)) {
    if (known.has(k)) rest[k] = v;
    else if (!k.startsWith("_")) notes.push(`${k}=${v} は変換していません（値を直接書く [xanim] は、@keyframe に書いて keyframe= で指定してください）`);
  }
  if (rest.count === "infinite") {
    rest.loop = "true";
    delete rest.count;
  }
  if (rest.mode !== undefined) {
    // CSS の animation-fill-mode に対応。forwards / both は最終フレームの状態を維持し、none / backwards は終了後に元の状態へ戻す
    rest.keep = rest.mode === "none" || rest.mode === "backwards" ? "false" : "true";
    delete rest.mode;
  }
  if (tag === "kanim") {
    // [kanim] の time 省略時デフォルトは jquery.a3d 準拠の 4000ms、[xanim] は .lim のデフォルトと同じ 1000ms
    rest.time ??= "4000";
    // [kanim] は完了待機（wait）を持たず、開始前の変形リセット（reset）も行わない（直前の変形状態を引き継ぐ）
    delete rest.wait;
    delete rest.reset;
  } else {
    // [xanim] の reset 省略時デフォルトは true（直前のアニメーション変形をリセットしてから開始する）
    rest.reset ??= "true";
    if (rest.svg) notes.push(`svg=${rest.svg} は変換していません（SVG の線に沿った動きは扱いません）`);
  }
  for (const k of ["svg", "svg_x", "svg_y", "svg_rotate", "next"]) delete rest[k];
  if (rest.easing) rest.easing = rest.easing.replace(/\s+/g, "");
  const conv = targetConvert(rest, ctx);
  for (const n of notes) addNote(conv, n);
  return conv;
}

export const MAPPINGS: TagMapping[] = [
  { command: "anim", tags: ["anim"], params: { ease: "effect" }, convert: (pm, _tag, ctx) => animConvert(pm, ctx) },
  { command: "stop-anim", tags: ["stopanim"] },
  { command: "wait-anim", tags: ["wa"] },
  { command: "keyframe", tags: ["keyframe", "frame", "endkeyframe"], convert: keyframeConvert },
  { command: "kanim", tags: ["kanim", "xanim"], ignore: ["next"], convert: (pm, tag, ctx) => kanimConvert(pm, tag, ctx) },
  {
    command: "stop-kanim",
    tags: ["stop_kanim", "stop_xanim"],
    ignore: ["complete"],
    convert(pm, tag, ctx) {
      const conv = targetConvert({ ...pm, ...(tag === "stop_xanim" ? { reset: "false" } : {}) }, ctx);
      if (tag === "stop_xanim" && pm.complete !== "true") addNote(conv, "complete=false でも最後の姿で止めます（ロードしたときと同じ画面にするため）");
      return conv;
    },
  },
];
