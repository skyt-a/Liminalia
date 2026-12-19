import type { StageState } from "@liminalia/runtime";
import type { Renderer, RenderContext, Restorer } from "@liminalia/web";
import {
  actKind,
  actOf,
  type CharaActLoop,
  type CharaActLoopType,
  type CharaActPose,
  type CharaActPoseType,
  type CharaActReactionType,
  type CharaActType,
} from "../commands/act.ts";
import { easing, spriteEl } from "./image.ts";
import { elementLook, track } from "./look.ts";

/** アクション種別ごとの既定再生時間（ms）。 */
const DEFAULT_ACT_TIMES: Readonly<Record<CharaActType, number>> = {
  nod: 360,
  "nod-deep": 540,
  "head-shake": 460,
  flinch: 320,
  hop: 380,
  tremble: 480,
  sigh: 820,
  stagger: 620,
  bow: 720,
  tilt: 520,
  "step-in": 300,
  "step-back": 320,
  "slide-left": 280,
  "slide-right": 280,
  crouch: 320,
  shiver: 240,
  breathe: 2800,
};

/**
 * 立ち絵アクション（@chara-act / @chara-act-off）の描画処理。
 *
 * .sprite 直下の子要素（:scope > img / :scope > canvas / :scope > .lim-emote）の DOM 構造は変更せず、
 * CSS の個別変形プロパティ（translate / scale / rotate）と足元中央の基準点（50% 100%）でアニメーションさせる。
 * これにより DomHost の左右反転・立ち位置移動（left / top / width / height）、@anim / @kanim（style.transform）、
 * 立ち絵の待機揺れ（sprite-sway）、漫符（@emote）と干渉せずに重ね合わせられる。
 */

const ACT_ANIM_ID = "lim-act";
const LOOP_ANIM_ID = "lim-act-loop";

export interface ActTransform {
  /** 水平移動量（立ち絵の幅に対する %）。 */
  x: number;
  /** 垂直移動量（立ち絵の高さに対する %）。 */
  y: number;
  sx: number;
  sy: number;
  /** 回転（度）。 */
  rotate: number;
}

interface ActStop extends Partial<ActTransform> {
  /** キーフレーム進行度（0〜1）。 */
  at: number;
  /** このキーフレームから次のキーフレームまでのイージング。 */
  ease?: string;
}

interface ReactionSpec {
  stops: readonly ActStop[];
  /** コンフィグの「画面の揺れ: 控えめ」有効時にアニメーションを完全に省略するか。 */
  shakeOnly?: boolean;
  /** コンフィグの「画面の揺れ: 控えめ」有効時に振幅を減衰させるか。 */
  jolt?: boolean;
  /** 左右反転中の立ち絵で水平移動と回転角を反転させるか。 */
  directional?: boolean;
}

const NEUTRAL: ActTransform = { x: 0, y: 0, sx: 1, sy: 1, rotate: 0 };

const POSE_TARGETS: Readonly<Record<CharaActPoseType, Partial<ActTransform>>> = {
  "step-in": { y: 1.2, sx: 1.07, sy: 1.07 },
  "step-back": { sx: 0.94, sy: 0.94 },
  "slide-left": { x: -4.5 },
  "slide-right": { x: 4.5 },
  crouch: { y: 6.5, sy: 0.97 },
};

const REACTIONS: Readonly<Record<CharaActReactionType, ReactionSpec>> = {
  nod: {
    stops: [
      { at: 0, ease: "easeOutQuad" },
      { at: 0.42, y: 1.5, ease: "easeInOutQuad" },
      { at: 1 },
    ],
  },
  "nod-deep": {
    stops: [
      { at: 0, ease: "easeOutCubic" },
      { at: 0.38, y: 2.8, sy: 0.992, ease: "easeInOutSine" },
      { at: 0.58, y: 2.5, sy: 0.994, ease: "easeInOutQuad" },
      { at: 1 },
    ],
  },
  "head-shake": {
    jolt: true,
    stops: [
      { at: 0, ease: "easeOutSine" },
      { at: 0.2, x: -1.1, rotate: -0.6, ease: "easeInOutSine" },
      { at: 0.5, x: 1.1, rotate: 0.6, ease: "easeInOutSine" },
      { at: 0.78, x: -0.6, rotate: -0.3, ease: "easeOutQuad" },
      { at: 1 },
    ],
  },
  flinch: {
    jolt: true,
    directional: true,
    stops: [
      { at: 0, ease: "cubic-bezier(0.05, 0.9, 0.2, 1)" },
      { at: 0.18, x: -0.9, y: -1.1, sx: 0.985, sy: 1.015, ease: "easeOutQuad" },
      { at: 0.46, x: 0.45, y: 0.4, sx: 1.005, sy: 0.992, ease: "easeOutCubic" },
      { at: 1 },
    ],
  },
  hop: {
    stops: [
      { at: 0, ease: "easeOutQuad" },
      { at: 0.14, y: 0.6, sx: 1.01, sy: 0.988, ease: "easeOutQuad" },
      { at: 0.48, y: -2.8, sx: 0.992, sy: 1.018, ease: "easeInQuad" },
      { at: 0.82, y: 0.5, sx: 1.008, sy: 0.99, ease: "easeOutQuad" },
      { at: 1 },
    ],
  },
  tremble: {
    shakeOnly: true,
    stops: [
      { at: 0, ease: "linear" },
      { at: 0.12, x: -0.65, y: 0.2, ease: "linear" },
      { at: 0.26, x: 0.65, y: -0.15, ease: "linear" },
      { at: 0.4, x: -0.55, y: 0.15, ease: "linear" },
      { at: 0.56, x: 0.45, y: -0.1, ease: "linear" },
      { at: 0.72, x: -0.3, y: 0.1, ease: "linear" },
      { at: 0.86, x: 0.18, ease: "easeOutQuad" },
      { at: 1 },
    ],
  },
  sigh: {
    stops: [
      { at: 0, ease: "easeInOutSine" },
      { at: 0.28, y: -0.6, sx: 1.006, sy: 1.008, ease: "easeInOutSine" },
      { at: 0.74, y: 1.4, sx: 0.996, sy: 0.988, ease: "easeOutSine" },
      { at: 1 },
    ],
  },
  stagger: {
    jolt: true,
    directional: true,
    stops: [
      { at: 0, ease: "cubic-bezier(0.12, 0.85, 0.25, 1)" },
      { at: 0.26, x: 2.4, y: 1.4, rotate: 2.2, ease: "easeInOutQuad" },
      { at: 0.58, x: -0.8, y: 0.6, rotate: -0.8, ease: "easeOutCubic" },
      { at: 1 },
    ],
  },
  bow: {
    stops: [
      { at: 0, ease: "easeOutCubic" },
      { at: 0.36, y: 3.4, sy: 0.982, ease: "linear" },
      { at: 0.6, y: 3.4, sy: 0.982, ease: "easeInOutCubic" },
      { at: 1 },
    ],
  },
  tilt: {
    directional: true,
    stops: [
      { at: 0, ease: "easeOutBack" },
      { at: 0.36, x: 0.8, rotate: 2.4, ease: "easeInOutSine" },
      { at: 0.68, x: 0.7, rotate: 2.2, ease: "easeInOutQuad" },
      { at: 1 },
    ],
  },
};

const LOOPS: Readonly<Record<CharaActLoopType, { shakeOnly?: boolean; stops: readonly ActStop[] }>> = {
  shiver: {
    shakeOnly: true,
    stops: [
      { at: 0, x: -0.35, y: 0.1, ease: "linear" },
      { at: 0.25, x: 0.35, y: -0.08, ease: "linear" },
      { at: 0.5, x: -0.28, y: -0.1, ease: "linear" },
      { at: 0.75, x: 0.3, y: 0.08, ease: "linear" },
      { at: 1, x: -0.35, y: 0.1 },
    ],
  },
  breathe: {
    stops: [
      { at: 0, ease: "easeInOutSine" },
      { at: 0.46, y: -0.35, sx: 1.003, sy: 1.007, ease: "easeInOutSine" },
      { at: 1 },
    ],
  },
};

function fmt(n: number): string {
  const rounded = Math.abs(n) < 1e-5 ? 0 : Number(n.toFixed(4));
  return String(rounded);
}

function isNeutral(t: ActTransform): boolean {
  return Math.abs(t.x) < 1e-4 && Math.abs(t.y) < 1e-4 && Math.abs(t.sx - 1) < 1e-4 && Math.abs(t.sy - 1) < 1e-4 && Math.abs(t.rotate) < 1e-4;
}

function scaleDelta(stop: Partial<ActTransform>, strength: number, dir = 1): ActTransform {
  return {
    x: (stop.x ?? 0) * strength * dir,
    y: (stop.y ?? 0) * strength,
    sx: Math.max(0.2, 1 + ((stop.sx ?? 1) - 1) * strength),
    sy: Math.max(0.2, 1 + ((stop.sy ?? 1) - 1) * strength),
    rotate: (stop.rotate ?? 0) * strength * dir,
  };
}

function compose(base: ActTransform, delta: ActTransform): ActTransform {
  return {
    x: base.x + delta.x,
    y: base.y + delta.y,
    sx: base.sx * delta.sx,
    sy: base.sy * delta.sy,
    rotate: base.rotate + delta.rotate,
  };
}

function poseTransformOf(pose: CharaActPose | undefined): ActTransform {
  if (!pose) return NEUTRAL;
  return scaleDelta(POSE_TARGETS[pose.type], pose.strength);
}

function stylePropsOf(t: ActTransform): { translate: string; scale: string; rotate: string } {
  return {
    translate: `${fmt(t.x)}% ${fmt(t.y)}%`,
    scale: `${fmt(t.sx)} ${fmt(t.sy)}`,
    rotate: `${fmt(t.rotate)}deg`,
  };
}

function ensureOrigin(el: HTMLElement): void {
  const look = elementLook(el);
  if (!look.style?.["transform-origin"]) el.style.transformOrigin = "50% 100%";
}

function readStoredPose(el: HTMLElement): ActTransform {
  const raw = el.dataset.actPose;
  if (!raw) return NEUTRAL;
  try {
    const parsed = JSON.parse(raw) as Partial<ActTransform>;
    return {
      x: typeof parsed.x === "number" ? parsed.x : 0,
      y: typeof parsed.y === "number" ? parsed.y : 0,
      sx: typeof parsed.sx === "number" ? parsed.sx : 1,
      sy: typeof parsed.sy === "number" ? parsed.sy : 1,
      rotate: typeof parsed.rotate === "number" ? parsed.rotate : 0,
    };
  } catch {
    // data-act-pose の JSON が不正な場合はニュートラル姿勢にフォールバックする
    return NEUTRAL;
  }
}

function writeStoredPose(el: HTMLElement, pose: ActTransform): void {
  if (isNeutral(pose)) delete el.dataset.actPose;
  else el.dataset.actPose = JSON.stringify(pose);
}

function cancelAnim(el: HTMLElement, id: string): void {
  if (typeof el.getAnimations !== "function") return;
  for (const a of el.getAnimations()) if (a.id === id) a.cancel();
}

function hasAnim(el: HTMLElement, id: string): boolean {
  if (typeof el.getAnimations !== "function") return false;
  return el.getAnimations().some((a) => a.id === id && a.playState === "running");
}

/** ポーズ・ループ・単発リアクションのいずれも動作していなければ、付与したインライン変形スタイルを除去する。 */
function cleanupIfIdle(el: HTMLElement): void {
  if (el.dataset.actPose || el.dataset.actLoop || hasAnim(el, ACT_ANIM_ID) || hasAnim(el, LOOP_ANIM_ID)) return;
  el.style.removeProperty("translate");
  el.style.removeProperty("scale");
  el.style.removeProperty("rotate");
  const look = elementLook(el);
  if (!look.style?.["transform-origin"]) el.style.removeProperty("transform-origin");
}

function applyPoseStyle(el: HTMLElement, pose: ActTransform): void {
  writeStoredPose(el, pose);
  if (isNeutral(pose)) {
    cleanupIfIdle(el);
    return;
  }
  ensureOrigin(el);
  const props = stylePropsOf(pose);
  el.style.translate = props.translate;
  el.style.scale = props.scale;
  el.style.rotate = props.rotate;
}

function syncLoop(ctx: RenderContext, el: HTMLElement, base: ActTransform, loop: CharaActLoop | undefined): void {
  const spec = loop ? LOOPS[loop.type] : undefined;
  const active = Boolean(loop && spec && !(spec.shakeOnly && ctx.reduceShake));
  const sig = active && loop ? JSON.stringify({ base, loop }) : "";
  if (!active || !loop || !spec) {
    delete el.dataset.actLoop;
    cancelAnim(el, LOOP_ANIM_ID);
    cleanupIfIdle(el);
    return;
  }
  if (el.dataset.actLoop === sig && hasAnim(el, LOOP_ANIM_ID)) return;
  cancelAnim(el, LOOP_ANIM_ID);
  el.dataset.actLoop = sig;
  ensureOrigin(el);
  const keyframes: Keyframe[] = spec.stops.map((s) => {
    const t = compose(base, scaleDelta(s, loop.strength));
    const props = stylePropsOf(t);
    const kf: Keyframe = {
      offset: s.at,
      translate: props.translate,
      scale: props.scale,
      rotate: props.rotate,
    };
    if (s.ease) kf.easing = easing(s.ease);
    return kf;
  });
  const anim = el.animate(keyframes, {
    duration: Math.max(16, loop.time ?? DEFAULT_ACT_TIMES[loop.type]),
    iterations: Infinity,
  });
  anim.id = LOOP_ANIM_ID;
}

function hasEntranceTransformAnim(el: HTMLElement): boolean {
  if (typeof el.getAnimations !== "function") return false;
  return el.getAnimations().some((a) => {
    if (a.id || a.playState !== "running") return false;
    const frames = (a.effect as KeyframeEffect | null)?.getKeyframes?.() ?? [];
    return frames.some((f) => f.translate !== undefined || f.scale !== undefined);
  });
}

async function resolveSpriteEl(ctx: RenderContext, who: string): Promise<HTMLElement | null> {
  const immediate = spriteEl(ctx, who);
  if (immediate && !hasEntranceTransformAnim(immediate)) return immediate;
  await ctx.spriteReady(who);
  return spriteEl(ctx, who);
}

/** 指定キャラクターの立ち絵を現在の状態（pose / loop）に同期する。transitionMs > 0 の場合は直前の姿勢から滑らかに補間する。 */
async function syncSprite(ctx: RenderContext, who: string, stage: StageState, transitionMs: number): Promise<void> {
  const sprite = stage.sprites[who];
  if (!sprite) return;
  const el = await resolveSpriteEl(ctx, who);
  if (!el) return;
  const state = actOf(sprite);
  const prevPose = readStoredPose(el);
  const nextPose = poseTransformOf(state?.pose);
  const changed = JSON.stringify(prevPose) !== JSON.stringify(nextPose);
  const ms = changed ? ctx.time(transitionMs) : 0;

  if (!changed || ms <= 0 || typeof el.animate !== "function") {
    if (changed) cancelAnim(el, ACT_ANIM_ID);
    applyPoseStyle(el, nextPose);
    syncLoop(ctx, el, nextPose, state?.loop);
    return;
  }

  cancelAnim(el, ACT_ANIM_ID);
  ensureOrigin(el);
  // 終了時の1フレーム跳ね返りを防ぐため、先に最終姿勢をインラインスタイルへ反映してから Web Animations で直前の姿勢から補間する
  writeStoredPose(el, nextPose);
  if (isNeutral(nextPose)) {
    el.style.removeProperty("translate");
    el.style.removeProperty("scale");
    el.style.removeProperty("rotate");
  } else {
    const target = stylePropsOf(nextPose);
    el.style.translate = target.translate;
    el.style.scale = target.scale;
    el.style.rotate = target.rotate;
  }
  syncLoop(ctx, el, nextPose, state?.loop);

  const from = stylePropsOf(prevPose);
  const to = stylePropsOf(nextPose);
  const anim = el.animate(
    [
      { offset: 0, ...from, easing: easing("easeOutCubic") },
      { offset: 1, ...to },
    ],
    { duration: ms, fill: "backwards" },
  );
  anim.id = ACT_ANIM_ID;
  await track(anim);
  cleanupIfIdle(el);
}

/** 単発リアクションを現在のベース姿勢に合成して再生する。 */
async function playReaction(
  ctx: RenderContext,
  who: string,
  act: CharaActReactionType,
  strength: number,
  time: number,
  count: number,
  stage: StageState,
): Promise<void> {
  if (ctx.skipping) return;
  const spec = REACTIONS[act];
  if (spec.shakeOnly && ctx.reduceShake) return;
  const ms = ctx.time(time);
  if (ms <= 0) return;
  const el = await resolveSpriteEl(ctx, who);
  if (!el || typeof el.animate !== "function") return;

  const sprite = stage.sprites[who];
  const state = actOf(sprite);
  const base = poseTransformOf(state?.pose);
  const effStrength = spec.jolt && ctx.reduceShake ? strength * 0.35 : strength;
  const dir = spec.directional && sprite?.flip === true ? -1 : 1;

  cancelAnim(el, ACT_ANIM_ID);
  ensureOrigin(el);
  const keyframes: Keyframe[] = spec.stops.map((s) => {
    const t = compose(base, scaleDelta(s, effStrength, dir));
    const props = stylePropsOf(t);
    const kf: Keyframe = {
      offset: s.at,
      translate: props.translate,
      scale: props.scale,
      rotate: props.rotate,
    };
    if (s.ease) kf.easing = easing(s.ease);
    return kf;
  });

  const anim = el.animate(keyframes, {
    duration: ms,
    iterations: Math.max(1, count),
  });
  anim.id = ACT_ANIM_ID;
  await track(anim);
  cleanupIfIdle(el);
}

async function syncAll(ctx: RenderContext, stage: StageState, transitionMs = 0): Promise<void> {
  await Promise.all(Object.keys(stage.sprites).map((who) => syncSprite(ctx, who, stage, transitionMs)));
}

const watching = new WeakSet<HTMLElement>();
const latestStage = new WeakMap<HTMLElement, StageState>();

function watch(ctx: RenderContext, stage: StageState): void {
  latestStage.set(ctx.stage, stage);
  if (watching.has(ctx.stage)) return;
  watching.add(ctx.stage);
  ctx.on("sprites", (e) => {
    latestStage.set(ctx.stage, e.stage);
    void syncAll(ctx, e.stage, 0);
  });
  if (typeof MutationObserver !== "undefined") {
    const obs = new MutationObserver(() => {
      const s = latestStage.get(ctx.stage);
      if (s) void syncAll(ctx, s, 0);
    });
    obs.observe(ctx.stage, { attributes: true, attributeFilter: ["class"] });
  }
}

export const renderers: Record<string, Renderer> = {
  "chara-act": (ctx, a, wait, stage) => {
    watch(ctx, stage);
    const who = String(a.who ?? "");
    const act = String(a.act ?? "") as CharaActType;
    if (!stage.sprites[who]) return;
    const kind = actKind(act);
    const strength = typeof a.strength === "number" && a.strength > 0 ? a.strength : 1;
    const time = typeof a.time === "number" ? a.time : DEFAULT_ACT_TIMES[act];
    const count = typeof a.count === "number" && a.count >= 1 ? Math.floor(a.count) : 1;
    if (kind === "reaction") {
      const job = playReaction(ctx, who, act as CharaActReactionType, strength, time, count, stage);
      return wait ? job : undefined;
    }
    const job = syncSprite(ctx, who, stage, kind === "pose" ? time : 0);
    return wait && kind === "pose" ? job : undefined;
  },
  "chara-act-off": (ctx, a, wait, stage) => {
    watch(ctx, stage);
    const time = typeof a.time === "number" ? a.time : 260;
    const targets = a.who !== undefined ? [String(a.who)] : Object.keys(stage.sprites);
    const job = Promise.all(targets.map((who) => syncSprite(ctx, who, stage, time))).then(() => undefined);
    return wait ? job : undefined;
  },
};

export const restorers: Restorer[] = [
  (ctx: RenderContext, stage: StageState) => {
    watch(ctx, stage);
    return syncAll(ctx, stage, 0);
  },
];
