import { EvalError, type Value } from "@liminalia/runtime";
import { t, type CommandDefinition } from "@liminalia/plugin-host";

/**
 * 立ち絵のアクション演出（@chara-act / @chara-act-off）。
 * 単発リアクション（10 種）は再生後に元の姿勢へ戻り状態を変更しない。維持ポーズ（5 種）とループ動作（2 種）は立ち絵の extra（"std.act"）に保持し、
 * @chara による表情変更やセーブ・ロード、巻き戻しでも維持される。立ち絵の非表示または @chara-act-off で解除される。
 */

export const CHARA_ACT_REACTIONS = ["nod", "nod-deep", "head-shake", "flinch", "hop", "tremble", "sigh", "stagger", "bow", "tilt"] as const;
export const CHARA_ACT_POSES = ["step-in", "step-back", "slide-left", "slide-right", "crouch"] as const;
export const CHARA_ACT_LOOPS = ["shiver", "breathe"] as const;
export const CHARA_ACTS = [...CHARA_ACT_REACTIONS, ...CHARA_ACT_POSES, ...CHARA_ACT_LOOPS] as const;

export type CharaActReactionType = (typeof CHARA_ACT_REACTIONS)[number];
export type CharaActPoseType = (typeof CHARA_ACT_POSES)[number];
export type CharaActLoopType = (typeof CHARA_ACT_LOOPS)[number];
export type CharaActType = (typeof CHARA_ACTS)[number];

export const CHARA_ACT_OFF_TARGETS = ["all", "pose", "loop"] as const;
export type CharaActOffTarget = (typeof CHARA_ACT_OFF_TARGETS)[number];

export const ACT_KEY = "std.act";

export interface CharaActPose {
  type: CharaActPoseType;
  strength: number;
}

export interface CharaActLoop {
  type: CharaActLoopType;
  strength: number;
  time?: number;
}

export interface CharaActState {
  pose?: CharaActPose;
  loop?: CharaActLoop;
}

export function actKind(act: CharaActType): "reaction" | "pose" | "loop" {
  if ((CHARA_ACT_POSES as readonly string[]).includes(act)) return "pose";
  if ((CHARA_ACT_LOOPS as readonly string[]).includes(act)) return "loop";
  return "reaction";
}

function writeActState(sprite: { extra?: Record<string, Value> }, state: CharaActState | null): void {
  if (state && (state.pose || state.loop)) {
    sprite.extra = { ...sprite.extra, [ACT_KEY]: state as unknown as Value };
    return;
  }
  if (!sprite.extra?.[ACT_KEY]) return;
  const { [ACT_KEY]: _gone, ...rest } = sprite.extra;
  if (Object.keys(rest).length > 0) sprite.extra = rest;
  else delete sprite.extra;
}

/** 立ち絵に設定されているアクション状態を返す（未設定時は null）。 */
export function actOf(sprite: { extra?: Record<string, Value> } | undefined): CharaActState | null {
  const v = sprite?.extra?.[ACT_KEY];
  return v && typeof v === "object" && !Array.isArray(v) && ("pose" in v || "loop" in v) ? (v as unknown as CharaActState) : null;
}

const charaActCommand: CommandDefinition = {
  name: "chara-act",
  summary:
    "立ち絵に芝居の所作をさせる（うなずく、首を振る、びくっとする、跳ねる、ため息、一礼などの反応、一歩踏み込む・引く・かがむなどの残る姿勢、震え・息づかいの繰り返し）。台詞の途中（{@chara-act …}）でも使える",
  positional: ["who", "act"],
  params: {
    who: { type: { kind: "cast", shown: true }, required: true, doc: "キャラクター ID（出ている立ち絵を動かす）" },
    act: t.required(
      t.enum(
        [...CHARA_ACTS],
        "所作の種類。反応: nod（うなずく）、nod-deep（深くうなずく）、head-shake（首を振る）、flinch（びくっとする）、hop（跳ねる）、tremble（震える）、sigh（ため息）、stagger（よろめく）、bow（一礼）、tilt（かしげる）。残る姿勢: step-in（踏み込む）、step-back（引く）、slide-left（左へ寄る）、slide-right（右へ寄る）、crouch（かがむ）。繰り返し: shiver（震え続ける）、breathe（息づかい）",
      ),
    ),
    strength: t.number("動きの大きさの倍率（1 が標準、0.5 で控えめ、1.5 で大きめ）", "1"),
    time: t.duration("1 回の動きにかける時間（省くと所作ごとの標準の時間）"),
    count: t.int("反応を繰り返す回数（nod や hop を 2 回続けるときなど。姿勢と繰り返しでは使わない）", "1"),
    wait: t.bool("動き終わるまで次に進まない（shiver・breathe では待たない）", false),
    skip: t.skip(),
  },
  example: "@chara-act ユイ nod",
  exampleEn: "@chara-act Akari nod",
  waits: false,
  async run(args, ctx) {
    const who = String(args.who ?? "");
    const act = String(args.act ?? "") as CharaActType;
    const strength = typeof args.strength === "number" ? args.strength : 1;
    if (!Number.isFinite(strength) || strength <= 0) throw new EvalError("@chara-act の strength は 0 より大きい数値で書きます");
    const count = typeof args.count === "number" ? args.count : 1;
    if (!Number.isInteger(count) || count < 1) throw new EvalError("@chara-act の count は 1 以上の整数で書きます");
    const sprite = ctx.state.stage.sprites[who];
    if (!sprite) {
      ctx.runtime.report("warning", "chara-act-hidden", `@chara-act ${who}: ${who} の立ち絵が出ていないので、所作を行いません`);
      return;
    }
    const kind = actKind(act);
    if (kind === "pose") {
      const prev = actOf(sprite);
      writeActState(sprite, { ...(prev?.loop ? { loop: prev.loop } : {}), pose: { type: act as CharaActPoseType, strength } });
    } else if (kind === "loop") {
      const prev = actOf(sprite);
      const loop: CharaActLoop = { type: act as CharaActLoopType, strength };
      if (typeof args.time === "number") loop.time = Math.max(16, args.time);
      writeActState(sprite, { ...(prev?.pose ? { pose: prev.pose } : {}), loop });
    }
    await ctx.present(args, kind !== "loop" && args.wait === true);
  },
};

const charaActOffCommand: CommandDefinition = {
  name: "chara-act-off",
  summary: "@chara-act で付けた姿勢や繰り返す所作を元に戻す（人物を省くとすべての立ち絵）",
  positional: ["who"],
  params: {
    who: { type: { kind: "cast", shown: true }, doc: "キャラクター ID（省くとすべての立ち絵）" },
    only: t.enum([...CHARA_ACT_OFF_TARGETS], "戻す対象（pose は姿勢だけ、loop は繰り返す所作だけ、all はすべて）", "all"),
    time: t.duration("姿勢を元に戻す時間", "260ms"),
    wait: t.bool("姿勢が戻り終わるまで次に進まない", false),
    skip: t.skip(),
  },
  example: "@chara-act-off ユイ",
  exampleEn: "@chara-act-off Akari",
  waits: false,
  async run(args, ctx) {
    const only = args.only === "pose" || args.only === "loop" ? args.only : "all";
    for (const [who, sprite] of Object.entries(ctx.state.stage.sprites)) {
      if (args.who !== undefined && who !== args.who) continue;
      const prev = actOf(sprite);
      if (!prev) continue;
      if (only === "pose") writeActState(sprite, prev.loop ? { loop: prev.loop } : null);
      else if (only === "loop") writeActState(sprite, prev.pose ? { pose: prev.pose } : null);
      else writeActState(sprite, null);
    }
    await ctx.present(args, args.wait === true);
  },
};

export const COMMANDS: CommandDefinition[] = [charaActCommand, charaActOffCommand];
