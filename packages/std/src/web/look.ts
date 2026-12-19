import { BOX_KEYS, planKanim, transformCss, type Frame, type KanimOptions, type Look } from "../commands/anim.ts";
import type { RenderContext } from "@liminalia/web";
import { easing } from "./image.ts";

/**
 * @anim / @kanim 適用後の見た目（Look）を DOM 要素へ反映・追跡する共通ヘルパー（アニメーション実行時とロード復元時の双方で使用）。
 * 要素の現在状態を data-look 属性（JSON）として保持し、後続の @kanim が「現在の見た目」を起点に補間を開始できるようにする。
 */

/** @wait-anim の完了待機対象となる実行中アニメーション集合（非ループの @anim / @kanim および @quake-decay）。 */
const running = new Set<Animation>();

/** アニメーションを @wait-anim の待機対象に登録し、完了またはキャンセル時に自動で除外する。 */
export function track(animation: Animation): Promise<void> {
  running.add(animation);
  return animation.finished.then(
    () => void running.delete(animation),
    () => void running.delete(animation),
  );
}

/** 待機対象のアニメーションがすべて完了するまで待つ（スキップ再生中はすべて即座に最終状態へ進める）。 */
export async function waitRunning(ctx: RenderContext): Promise<void> {
  if (ctx.skipping) for (const a of [...running]) a.finish();
  await Promise.all([...running].map((a) => a.finished.then(() => undefined, () => undefined)));
}

/** ロード復元時に旧要素の実行中アニメーションをすべてキャンセルしてクリアする。 */
export function clearRunning(): void {
  for (const a of [...running]) a.cancel();
  running.clear();
}

export function elementLook(el: HTMLElement): Look {
  try {
    return el.dataset.look ? (JSON.parse(el.dataset.look) as Look) : {};
  } catch {
    return {};
  }
}

export function setElementLook(el: HTMLElement, look: Look): void {
  const { loop: _, ...rest } = look;
  if (Object.keys(rest).length === 0) delete el.dataset.look;
  else el.dataset.look = JSON.stringify(rest);
}

/** 左右反転指定の前景画像（.lim-img--flip）では transform の末尾に scaleX(-1) を維持して合成する。 */
export function composeTransform(el: HTMLElement, parts: Record<string, string> | undefined): string {
  const flip = el.classList.contains("lim-img--flip") ? "scaleX(-1)" : "";
  return [transformCss(parts), flip].filter(Boolean).join(" ");
}

/** CSS プロパティ名（ケバブケース）を Web Animations API のキーフレームプロパティ名（キャメルケース）に変換する。 */
export function camel(prop: string): string {
  return prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

export function styleProps(style: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(style ?? {})) out[camel(k)] = v;
  return out;
}

/** アニメーションなしで Look の最終状態を要素へ即時反映する（相対指定の座標・サイズは現在値を基準に加算する）。 */
export function applyLook(ctx: RenderContext, el: HTMLElement, look: Look): void {
  const cs = getComputedStyle(el);
  for (const k of BOX_KEYS) {
    const v = look.box?.[k];
    if (!v) continue;
    el.style[k] = `${(v.to ?? (parseFloat(cs[k]) || 0)) + v.by}px`;
  }
  Object.assign(el.style, styleProps(look.style));
  if (look.transform) el.style.transform = composeTransform(el, look.transform);
  setElementLook(el, look);
  // ループアニメーションの場合は完了を待たずに開始のみ行う
  if (look.loop) void startKanim(ctx, el, look.loop.frames, look.loop.options);
}

/**
 * @kanim のキーフレームアニメーションを開始する。非ループの場合は @wait-anim の待機対象に登録して完了 Promise を返す。
 * keep 指定時は最終フレームの状態を先にインラインスタイルへ書き込んでおき、アニメーションを fill: "backwards" で再生して終了後に最終状態が残るようにする。
 */
export function startKanim(ctx: RenderContext, el: HTMLElement, frames: Frame[], o: KanimOptions): Promise<void> {
  for (const old of el.getAnimations()) if (old.id === "lim-kanim") old.cancel();
  const look = elementLook(el);
  const plan = planKanim(look, frames, o);
  const ease = easing(o.easing);
  const keyframes: Keyframe[] = plan.frames.map((f) => ({
    offset: f.at / 100,
    transform: composeTransform(el, f.transform) || "none",
    ...styleProps(f.style),
    // CSS アニメーション仕様と同様に、easing は各キーフレームから次フレームへの区間に適用される（フレーム個別の ease= があれば優先）
    easing: f.easing ? easing(f.easing, ease) : ease,
  }));
  if (!o.loop && o.keep) {
    el.style.transform = composeTransform(el, plan.final.transform);
    Object.assign(el.style, styleProps(plan.final.style));
    setElementLook(el, plan.final);
  }
  // ループアニメーションは進行待機を伴う単発演出ではないため、スキップ再生中も通常速度で再生する
  const time = o.loop ? o.time : ctx.time(o.time);
  const animation = el.animate(keyframes, {
    duration: time,
    delay: o.loop ? o.delay : ctx.time(o.delay),
    iterations: o.loop ? Infinity : o.count,
    direction: o.direction as PlaybackDirection,
    fill: "backwards",
  });
  animation.id = "lim-kanim";
  if (o.loop) return Promise.resolve();
  return track(animation);
}
