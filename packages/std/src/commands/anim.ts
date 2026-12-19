import { EvalError, type Args, type StageState, type Value } from "@liminalia/runtime";
import { t, type CommandDefinition, type ParamDefinition } from "@liminalia/plugin-host";
import { EASING_NAMES, IMAGE_LAYERS, num, readExtra, spriteKey, text, writeExtra, type ImageLayer, type LayerItem } from "./image.ts";

/**
 * 要素アニメーション（TyranoScript 組み込みの [anim] / [stopanim] / [wa] / [keyframe] / [frame] / [endkeyframe] /
 * [kanim] / [stop_kanim] / [xanim] / [stop_xanim] 相当）。
 *
 * 対象指定や @keyframe のフレーム記述の不正は EvalError とし、実行時診断として行番号付きで報告する。
 *
 * 対象は名前（キャスト名、または @image / @layer-text の name）か前景レイヤー（fg0〜fg2 内の全要素。fg0 は立ち絵も含む）で指定する。
 * アニメーション適用後の最終状態（Look）は対象ごとに保持する（前景の画像・テキストは stage.extra の各レイヤー要素 item.look、
 * 立ち絵は "anim.sprites"）。ロード時はアニメーション途中であっても最終状態で復元する（TyranoScript もセーブ直前に [anim] を完了状態へ進める）。
 * ループ再生中の @kanim（loop=true）は状態に保持し、ロード時に先頭から再生し直す。
 */

export type BoxKey = "left" | "top" | "width" | "height";
export const BOX_KEYS: readonly BoxKey[] = ["left", "top", "width", "height"];

/** 位置・サイズの指定値。to は絶対値（null の場合は元の値を基準）、by は相対変化量。 */
export interface BoxValue {
  to: number | null;
  by: number;
}

/** アニメーション適用後の表示状態。 */
export interface Look {
  box?: Partial<Record<BoxKey, BoxValue>>;
  /** CSS プロパティ（opacity、color、および @kanim フレームで指定されたプロパティ）。 */
  style?: Record<string, string>;
  /** 個別の transform 要素（@kanim フレームの x / y / scale / rotate など、記述順を保持）。 */
  transform?: Record<string, string>;
  /** 停止されるまでループ再生中の @kanim 情報。 */
  loop?: KanimLoop;
}

/** @keyframe の 1 フレーム。at は進行率（0〜100%）、easing は次フレームまでのイージング。 */
export interface Frame {
  at: number;
  transform: Record<string, string>;
  style: Record<string, string>;
  easing?: string;
}

export interface KanimOptions {
  time: number;
  easing: string;
  count: number;
  loop: boolean;
  delay: number;
  direction: string;
  keep: boolean;
  reset: boolean;
}

export interface KanimLoop {
  frames: Frame[];
  options: KanimOptions;
}

/**
 * 立ち絵のアニメーション状態。sprite には適用時点の立ち絵識別文字列を保持する。
 * @chara で立ち絵が切り替わると DomHost が位置・サイズを立ち位置へ戻し不透明度を 1 にリセットするため、box と opacity は引き継がない。
 * transform とその他の CSS プロパティは立ち絵が表示されている間維持される（TyranoScript の [chara_mod] は DOM 要素を使い回すため不透明度も残る点が異なる）。
 */
export interface SpriteLook {
  sprite: string;
  look: Look;
}

/** 現在の立ち絵に対応する Look を返す（立ち絵が切り替わっている場合は位置・サイズと opacity を除外する）。 */
export function currentSpriteLook(entry: SpriteLook | undefined, sprite: string): Look {
  if (!entry) return {};
  if (entry.sprite === sprite) return entry.look;
  const { box: _, style, ...rest } = entry.look;
  const { opacity: __, ...others } = style ?? {};
  return Object.keys(others).length > 0 ? { ...rest, style: others } : rest;
}

export const ANIM_KEYS = {
  sprites: "anim.sprites",
  keyframes: "anim.keyframes",
} as const;

export function spriteLooks(extra: Record<string, Value>): Record<string, SpriteLook> {
  return (extra[ANIM_KEYS.sprites] as unknown as Record<string, SpriteLook> | undefined) ?? {};
}

export function keyframes(extra: Record<string, Value>): Record<string, Frame[]> {
  return (extra[ANIM_KEYS.keyframes] as unknown as Record<string, Frame[]> | undefined) ?? {};
}

function writeMap(extra: Record<string, Value>, key: string, map: Record<string, unknown>): void {
  if (Object.keys(map).length === 0) delete extra[key];
  else extra[key] = map as unknown as Value;
}

/** 空の Look を undefined に正規化し、セーブデータサイズを抑える。 */
function compact(look: Look): Look | undefined {
  const out: Look = {};
  if (look.box && Object.keys(look.box).length > 0) out.box = look.box;
  if (look.style && Object.keys(look.style).length > 0) out.style = look.style;
  if (look.transform && Object.keys(look.transform).length > 0) out.transform = look.transform;
  if (look.loop) out.loop = look.loop;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 指定対象（name または layer）の Look を一括更新する。対象の選択条件は Web 描画側（@liminalia/std/web の anim）と共通。
 * 立ち絵は name がキャスト名に一致するか layer が fg0 の場合に対象となり、前景要素は name 一致または指定レイヤー内の全要素が対象となる。
 */
export function updateLooks(stage: StageState, args: Args, update: (look: Look) => Look): void {
  const name = text(args.name);
  const layer = text(args.layer);
  const extra = stage.extra;
  const sprites = { ...spriteLooks(extra) };
  // 非表示になった立ち絵の Look は破棄する
  for (const who of Object.keys(sprites)) if (!stage.sprites[who]) delete sprites[who];
  for (const who of Object.keys(stage.sprites)) {
    if (name !== "" ? who !== name : layer !== "fg0") continue;
    const key = spriteKey(stage.sprites[who]);
    const prev = currentSpriteLook(sprites[who], key);
    const look = compact(update(structuredClone(prev)));
    if (look) sprites[who] = { sprite: key, look };
    else delete sprites[who];
  }
  writeMap(extra, ANIM_KEYS.sprites, sprites);

  const images = { ...(readExtra(extra, "images") ?? {}) };
  for (const l of IMAGE_LAYERS) {
    const list = images[l];
    if (!list) continue;
    images[l] = list.map((item) => {
      if (name !== "" ? item.name !== name : layer !== l) return item;
      const look = compact(update(structuredClone((item.look as Look | undefined) ?? {})));
      const next: LayerItem = { ...item };
      if (look) next.look = look;
      else delete next.look;
      return next;
    });
  }
  writeExtra(extra, "images", images);
}

/** 対象指定のバリデーション（name と layer のいずれか一方のみ必須）。 */
function requireTarget(command: string, args: Args): void {
  const hasName = text(args.name) !== "";
  const hasLayer = text(args.layer) !== "";
  if (hasName === hasLayer) throw new EvalError(`@${command} は対象を名前（名前なしのパラメータ）か layer= のどちらか一方で書きます`);
}

// ---- @anim ----

/** @anim のパラメータを現在の Look に反映する。 */
export function applyAnim(look: Look, args: Args): Look {
  const box = { ...(look.box ?? {}) };
  for (const k of BOX_KEYS) {
    const to = num(args[k]);
    const by = num(args[`${k}-by`]);
    if (to !== null) box[k] = { to, by: 0 };
    if (by !== null) box[k] = { to: box[k]?.to ?? null, by: (box[k]?.by ?? 0) + by };
  }
  const style = { ...(look.style ?? {}) };
  const opacity = num(args.opacity);
  if (opacity !== null) style.opacity = String(Math.max(0, Math.min(1, opacity / 255)));
  if (typeof args.color === "string" && args.color !== "") style.color = args.color;
  return { ...look, box, style };
}

const targetParams = (what: string): Record<string, ParamDefinition> => ({
  name: t.string(`${what}対象の名前（キャラクター ID、@image や @layer-text の name）。layer とどちらか一方だけ書く`),
  layer: t.enum([...IMAGE_LAYERS], `${what}レイヤー（中のものすべて。fg0 は立ち絵も含む）。name とどちらか一方だけ書く`),
});

const animCommand: CommandDefinition = {
  name: "anim",
  summary: "名前かレイヤーで選んだものの位置、大きさ、不透明度、文字色をアニメーションさせる。終わりは @wait-anim で待てる",
  positional: ["name"],
  params: {
    ...targetParams("動かす"),
    left: t.number("左端（px）"),
    top: t.number("上端（px）"),
    width: t.number("幅（px）"),
    height: t.number("高さ（px）"),
    "left-by": t.number("左端を今の値から増減する（px）"),
    "top-by": t.number("上端を今の値から増減する（px）"),
    "width-by": t.number("幅を今の値から増減する（px）"),
    "height-by": t.number("高さを今の値から増減する（px）"),
    opacity: t.int("不透明度（0〜255）"),
    color: t.color("文字の色（@layer-text の文字）"),
    time: t.duration("動かすのにかける時間", "2s"),
    ease: t.string("イージング（jQuery の easing 名）", "swing", EASING_NAMES),
    wait: t.bool("動き終わるまで次に進まない", false),
    skip: t.skip(),
  },
  example: "@anim ユイカ left-by=200 opacity=128 time=800ms ease=easeOutQuad",
  async run(args, ctx) {
    requireTarget("anim", args);
    updateLooks(ctx.state.stage, args, (look) => applyAnim(look, args));
    await ctx.present(args, args.wait === true);
  },
};

/** @stop-anim 実行時に描画側が返す停止時点の座標・サイズ・不透明度（キーは "sprite:キャスト名" または "fg1:インデックス"）。 */
export type StoppedBoxes = Record<string, Partial<Record<BoxKey | "opacity", number>>>;

const stopAnimCommand: CommandDefinition = {
  name: "stop-anim",
  summary: "@anim のアニメーションをその場で止める（止めた位置のまま残る）",
  positional: ["name"],
  params: {
    name: t.required(t.string("止める対象の名前")),
  },
  example: "@stop-anim ユイカ",
  waits: true,
  async run(args, ctx) {
    const stopped = (await ctx.present(args, true)) as unknown as StoppedBoxes | undefined;
    if (!stopped) return;
    const stage = ctx.state.stage;
    const name = text(args.name);
    // 描画側から返された停止位置で最終状態を固定する（ヘッドレス実行では返却値がないためアニメーション完了状態のままとする）
    const sprites = { ...spriteLooks(stage.extra) };
    const pin = (look: Look, s: Partial<Record<BoxKey | "opacity", number>>): Look => {
      const box = { ...(look.box ?? {}) };
      for (const k of BOX_KEYS) if (typeof s[k] === "number") box[k] = { to: s[k]!, by: 0 };
      const style = { ...(look.style ?? {}) };
      if (typeof s.opacity === "number") style.opacity = String(s.opacity);
      return { ...look, box, style };
    };
    for (const [key, s] of Object.entries(stopped)) {
      const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
      if (kind === "sprite") {
        const sprite = stage.sprites[id];
        if (!sprite) continue;
        const k = spriteKey(sprite);
        const prev = currentSpriteLook(sprites[id], k);
        sprites[id] = { sprite: k, look: compact(pin(prev, s)) ?? {} };
      } else {
        const images = { ...(readExtra(stage.extra, "images") ?? {}) };
        const list = [...(images[kind as ImageLayer] ?? [])];
        const item = list[Number(id)];
        if (!item || item.name !== name) continue;
        list[Number(id)] = { ...item, look: compact(pin((item.look as Look | undefined) ?? {}, s)) ?? {} };
        images[kind as ImageLayer] = list;
        writeExtra(stage.extra, "images", images);
      }
    }
    writeMap(stage.extra, ANIM_KEYS.sprites, sprites);
  },
};

const waitAnimCommand: CommandDefinition = {
  name: "wait-anim",
  summary: "@anim、@kanim（ループを除く）、@quake-decay のアニメーションがすべて終わるまで待つ",
  params: {},
  example: "@wait-anim",
  waits: true,
};

// ---- @keyframe ----

/** キーフレームの変形指定キーと CSS transform 関数名の対応表（x / y は translate に統合する）。 */
export const TRANSFORM_KEYS: Record<string, string> = {
  x: "translate-x",
  y: "translate-y",
  scale: "scale",
  "scale-x": "scaleX",
  "scale-y": "scaleY",
  rotate: "rotate",
  "rotate-x": "rotateX",
  "rotate-y": "rotateY",
  "rotate-z": "rotateZ",
  skew: "skew",
  "skew-x": "skewX",
  "skew-y": "skewY",
  perspective: "perspective",
};

const ANGLE_KEYS = new Set(["rotate", "rotateX", "rotateY", "rotateZ", "skew", "skewX", "skewY"]);

/**
 * @keyframe のフレーム定義文字列をパースする（例: `"0% x=0; 50% x=40 rotate=15deg opacity=0.5; 100% x=0"`）。
 * 1 フレームは「割合% キー=値 …」の形式で、フレーム間は `;` で区切る。単位省略時は x / y を px、rotate / skew 系を deg として補完する。
 * transform 系以外のキーは CSS プロパティとしてそのまま保持する（値に空白は含められない）。
 */
export function parseFrames(source: string): Frame[] {
  const frames: Frame[] = [];
  for (const part of source.split(";")) {
    const chunk = part.trim();
    if (chunk === "") continue;
    const m = /^(\d+(?:\.\d+)?)%(?:\s+(.*))?$/s.exec(chunk);
    if (!m) throw new EvalError(`@keyframe のキーフレーム「${chunk}」は「割合% 項目=値 …」の形で書きます（例: 50% x=40 opacity=0.5）`);
    const at = Number(m[1]);
    if (at > 100) throw new EvalError(`@keyframe のキーフレームの割合 ${m[1]}% は 0〜100 で書きます`);
    if (frames.some((f) => f.at === at)) throw new EvalError(`@keyframe のキーフレーム ${m[1]}% が重複しています`);
    const frame: Frame = { at, transform: {}, style: {} };
    for (const kv of (m[2] ?? "").split(/\s+/).filter(Boolean)) {
      const p = /^([a-z][a-z-]*)=(\S+)$/.exec(kv);
      if (!p) throw new EvalError(`@keyframe の「${kv}」は「項目=値」の形で書きます`);
      const [, key, value] = p as unknown as [string, string, string];
      const fn = TRANSFORM_KEYS[key];
      if (key === "ease" || key === "easing") {
        frame.easing = value;
      } else if (fn === undefined) {
        frame.style[key] = value;
      } else if (fn === "translate-x" || fn === "translate-y") {
        if (!/^-?\d+(\.\d+)?$/.test(value)) throw new EvalError(`@keyframe の ${key}=${value} は px の数値で書きます`);
        frame.transform[fn] = `${Number(value)}px`;
      } else {
        frame.transform[fn] = ANGLE_KEYS.has(fn) && /^-?\d+(\.\d+)?$/.test(value) ? `${value}deg` : value;
      }
    }
    frames.push(frame);
  }
  if (frames.length === 0) throw new EvalError("@keyframe にキーフレームがありません");
  return frames.sort((a, b) => a.at - b.at);
}

/** transform マップを CSS の transform 文字列に変換する。translate は末尾に配置する（TyranoScript の a3d と同順）。 */
export function transformCss(parts: Record<string, string> | undefined): string {
  if (!parts) return "";
  const out: string[] = [];
  for (const [fn, value] of Object.entries(parts)) if (fn !== "translate-x" && fn !== "translate-y") out.push(`${fn}(${value})`);
  if (parts["translate-x"] !== undefined || parts["translate-y"] !== undefined) out.push(`translate(${parts["translate-x"] ?? "0px"}, ${parts["translate-y"] ?? "0px"})`);
  return out.join(" ");
}

const keyframeCommand: CommandDefinition = {
  name: "keyframe",
  summary: "@kanim で使うアニメーションに名前を付けて定義する。キーフレームは「割合% 項目=値 …」を ; で区切って一行に並べる",
  positional: ["name"],
  params: {
    name: t.required(t.string("アニメーションの名前")),
    frames: t.required(
      t.string(
        "キーフレーム（例: \"0% x=0 ease=easeOutQuad; 50% x=40 rotate=15deg opacity=0.5; 100% x=0\"）。変形は x、y（px）、scale、scale-x、scale-y、rotate、rotate-x、rotate-y、rotate-z、skew、skew-x、skew-y、perspective、区間ごとのイージングは ease（または easing）、ほかは CSS のプロパティ",
      ),
    ),
  },
  example: '@keyframe sway frames="0% rotate=0; 50% rotate=8 x=12; 100% rotate=0"',
  apply(args, extra) {
    const frames = parseFrames(text(args.frames));
    extra[ANIM_KEYS.keyframes] = { ...keyframes(extra), [text(args.name)]: frames } as unknown as Value;
  },
};

// ---- @kanim ----

/** 再生方向と反復回数から、アニメーション終了時に表示されているフレームのインデックスを求める。 */
function endFrameIndex(frames: Frame[], o: KanimOptions): number {
  const last = frames.length - 1;
  const odd = o.count % 2 === 1;
  switch (o.direction) {
    case "reverse":
      return 0;
    case "alternate":
      return odd ? last : 0;
    case "alternate-reverse":
      return odd ? 0 : last;
    default:
      return last;
  }
}

export interface KanimPlan {
  /** 各フレームの累積状態（前フレームのプロパティを引き継ぐ。TyranoScript a3d の maintain 相当。easing は区間指定のため引き継がない）。 */
  frames: { at: number; transform: Record<string, string>; style: Record<string, string>; easing?: string }[];
  /** アニメーション終了後の Look（keep=false または無限ループ時は元の Look を維持）。 */
  final: Look;
}

/**
 * @kanim の再生プランを構築する。0% フレームがなく reset 指定もなければ現在の Look を起点とし、0% フレームがあれば初期状態から開始する。
 * 状態更新（@kanim の run）と Web 描画（@liminalia/std/web の anim）の双方で共通利用する。
 */
export function planKanim(look: Look, frames: Frame[], o: KanimOptions): KanimPlan {
  const fresh = o.reset || frames[0]!.at === 0;
  let transform = fresh ? {} : { ...(look.transform ?? {}) };
  let style = fresh ? {} : { ...(look.style ?? {}) };
  const planned: KanimPlan["frames"] = [];
  if (frames[0]!.at !== 0) planned.push({ at: 0, transform: { ...transform }, style: { ...style } });
  for (const f of frames) {
    transform = { ...transform, ...f.transform };
    style = { ...style, ...f.style };
    const entry: KanimPlan["frames"][number] = { at: f.at, transform: { ...transform }, style: { ...style } };
    if (f.easing !== undefined) entry.easing = f.easing;
    planned.push(entry);
  }
  if (planned.at(-1)!.at !== 100) {
    const last = planned.at(-1)!;
    planned.push({ at: 100, transform: last.transform, style: last.style });
  }
  if (o.loop || !o.keep) return { frames: planned, final: look };
  const end = planned[endFrameIndex(planned, o)]!;
  return { frames: planned, final: { ...look, transform: end.transform, style: { ...(look.style ?? {}), ...end.style } } };
}

export function kanimOptions(args: Args): KanimOptions {
  return {
    time: num(args.time) ?? 1000,
    easing: text(args.easing, "ease"),
    count: Math.max(1, num(args.count) ?? 1),
    loop: args.loop === true,
    delay: num(args.delay) ?? 0,
    direction: text(args.direction, "normal"),
    keep: args.keep !== false,
    reset: args.reset === true,
  };
}

const kanimCommand: CommandDefinition = {
  name: "kanim",
  summary: "@keyframe で定義したアニメーションで、名前かレイヤーで選んだものを動かす（変形や CSS のプロパティ）",
  positional: ["name"],
  params: {
    ...targetParams("動かす"),
    keyframe: t.required(t.string("@keyframe の名前")),
    time: t.duration("1 回のアニメーションにかける時間", "1s"),
    easing: t.string("キーフレームの間のイージング（CSS の timing-function か jQuery の easing 名）", "ease"),
    count: t.int("繰り返す回数", "1"),
    loop: t.bool("止めるまで繰り返す（count は使わない。@stop-kanim で止める）", false),
    delay: t.duration("動き始めるまでの時間", "0ms"),
    direction: t.enum(["normal", "reverse", "alternate", "alternate-reverse"], "向き（CSS の animation-direction）", "normal"),
    keep: t.bool("動き終わったあと最後の状態のままにする（false なら元の状態に戻る）", true),
    reset: t.bool("前の @kanim の変形を消してから動かす（false なら前の状態から続ける）", false),
    wait: t.bool("動き終わるまで次に進まない（loop=true では待たない）", false),
    skip: t.skip(),
  },
  example: "@kanim ユイカ keyframe=sway time=600ms count=2",
  async run(args, ctx) {
    requireTarget("kanim", args);
    const stage = ctx.state.stage;
    const name = text(args.keyframe);
    const frames = keyframes(stage.extra)[name];
    if (!frames) throw new EvalError(`@keyframe ${name} がまだ定義されていません`);
    const o = kanimOptions(args);
    updateLooks(stage, args, (look) => {
      const { loop: _, ...rest } = look;
      const next = planKanim(rest, frames, o).final;
      return o.loop ? { ...next, loop: { frames, options: o } } : next;
    });
    await ctx.present(args, args.wait === true && !o.loop);
  },
};

const stopKanimCommand: CommandDefinition = {
  name: "stop-kanim",
  summary: "@kanim のアニメーションを止める。途中なら最後の状態にする",
  positional: ["name"],
  params: {
    ...targetParams("止める"),
    reset: t.bool("@kanim で変えた変形も消して元の状態に戻す", true),
  },
  example: "@stop-kanim ユイカ",
  async run(args, ctx) {
    requireTarget("stop-kanim", args);
    updateLooks(ctx.state.stage, args, (look) => {
      const { loop: _, ...rest } = look;
      if (args.reset !== false) delete rest.transform;
      return rest;
    });
    await ctx.present(args, false);
  },
};

export const COMMANDS: CommandDefinition[] = [animCommand, stopAnimCommand, waitAnimCommand, keyframeCommand, kanimCommand, stopKanimCommand];
