import type { StageState, Value } from "@liminalia/runtime";
import { uiSpace } from "@liminalia/lang";
import type { Renderer, RenderContext, Restorer } from "@liminalia/web";
import { readParticles, type Particles } from "../commands/particles.ts";
import { backingScale } from "./pixels.ts";

/**
 * パーティクル演出（@particles / @particles-off）の描画処理。
 * エミッタ名ごとにキャンバスを1枚配置し、単一の requestAnimationFrame ループで一括更新する。
 * 開始時およびロード復元時は、降り始めを待たずに画面全体へ初期散布した状態から描画する。
 */

/** パーティクル座標系の基準サイズ（1920×1080 等のプロジェクトでも 1280×720 基準で描画して拡大することで画面に対する粒の相対サイズを揃える）。 */
let W = 1280;
let H = 720;

interface Look {
  count: number;
  /** 落下速度（px/秒）の最小・最大範囲（負値なら上昇）。 */
  fall: [number, number];
  wind: number;
  /** 粒子サイズ（px）の最小・最大範囲。 */
  size: [number, number];
  color: string;
  /** 水平方向の揺れ幅（px）。 */
  sway: number;
  /** 粒子を回転させるか。 */
  spin: boolean;
  /** 粒子を明滅させるか。 */
  twinkle: boolean;
  draw: "streak" | "dot" | "petal" | "glow";
}

const LOOKS: Record<Particles["preset"], Look> = {
  rain: { count: 220, fall: [900, 1300], wind: -120, size: [16, 30], color: "rgba(200, 212, 232, 0.55)", sway: 0, spin: false, twinkle: false, draw: "streak" },
  snow: { count: 150, fall: [40, 110], wind: 12, size: [1.5, 4.5], color: "rgba(255, 255, 255, 0.9)", sway: 26, spin: false, twinkle: false, draw: "dot" },
  sakura: { count: 55, fall: [50, 105], wind: 40, size: [7, 12], color: "rgba(250, 196, 214, 0.92)", sway: 40, spin: true, twinkle: false, draw: "petal" },
  sparkle: { count: 60, fall: [-30, -8], wind: 0, size: [1.5, 3.5], color: "rgba(255, 244, 210, 1)", sway: 14, spin: false, twinkle: true, draw: "glow" },
  dust: { count: 90, fall: [-6, 10], wind: 6, size: [0.8, 2.2], color: "rgba(255, 250, 235, 0.55)", sway: 18, spin: false, twinkle: true, draw: "dot" },
};

interface Grain {
  x: number;
  y: number;
  vy: number;
  size: number;
  phase: number;
  rot: number;
  spin: number;
}

interface Emitter {
  name: string;
  config: Particles;
  look: Look;
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  grains: Grain[];
  image: HTMLImageElement | null;
  /** フェードアウト停止中の場合、消去完了予定のタイムスタンプ。 */
  dying: number | null;
  /** キャンバスのバッキング解像度倍率（pixels.ts）と、次回再計測までの残りフレーム数。 */
  scale: number;
  recheck: number;
}

const emitters = new Map<string, Emitter>();
let frame = 0;
let last = 0;

const rand = (a: number, b: number) => a + Math.random() * (b - a);

function layerOf(ctx: RenderContext, layer: Particles["layer"]): HTMLElement {
  if (layer === "back") {
    let el = ctx.camera.querySelector<HTMLDivElement>(":scope > .lim-particles-back");
    if (!el) {
      el = document.createElement("div");
      el.className = "lim-particles-back";
      Object.assign(el.style, { position: "absolute", inset: "0", pointerEvents: "none" });
      ctx.layers.background.after(el);
    }
    return el;
  }
  return layer === "front" ? ctx.layers.images : ctx.layers.fx;
}

function grain(look: Look, cfg: Particles, anywhere: boolean): Grain {
  const size = rand(look.size[0], look.size[1]) * cfg.size;
  const vy = rand(look.fall[0], look.fall[1]) * cfg.speed;
  return {
    x: rand(-40, W + 40),
    y: anywhere ? rand(-20, H + 20) : vy >= 0 ? rand(-60, -10) : rand(H + 10, H + 60),
    vy,
    size,
    phase: rand(0, Math.PI * 2),
    rot: rand(0, Math.PI * 2),
    spin: look.spin ? rand(-2.5, 2.5) : 0,
  };
}

function start(ctx: RenderContext, name: string, cfg: Particles, fadeMs: number): void {
  stopNow(name);
  const look = LOOKS[cfg.preset] ?? LOOKS.snow;
  ({ width: W, height: H } = uiSpace(ctx.screen));
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  canvas.className = "lim-particles";
  canvas.dataset.name = name;
  Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", opacity: String(cfg.opacity / 100) });
  layerOf(ctx, cfg.layer).append(canvas);
  const count = cfg.count > 0 ? cfg.count : look.count;
  const e: Emitter = { name, config: cfg, look, canvas, g: canvas.getContext("2d")!, grains: Array.from({ length: count }, () => grain(look, cfg, true)), image: null, dying: null, scale: 1, recheck: 0 };
  if (cfg.image) {
    const img = new Image();
    img.src = ctx.asset("images", cfg.image);
    img.onload = () => (e.image = img);
  }
  emitters.set(name, e);
  if (fadeMs > 0) canvas.animate([{ opacity: 0 }, { opacity: cfg.opacity / 100 }], { duration: fadeMs, easing: "ease-out" });
  if (!frame) {
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
}

function stop(name: string, fadeMs: number): void {
  const e = emitters.get(name);
  if (!e) return;
  if (fadeMs <= 0) return stopNow(name);
  e.dying = performance.now() + fadeMs;
  e.canvas.animate([{ opacity: e.config.opacity / 100 }, { opacity: 0 }], { duration: fadeMs, easing: "ease-in", fill: "forwards" });
}

function stopNow(name: string): void {
  const e = emitters.get(name);
  if (!e) return;
  e.canvas.remove();
  emitters.delete(name);
}

function tick(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  for (const e of [...emitters.values()]) {
    if (e.dying !== null && now >= e.dying) {
      stopNow(e.name);
      continue;
    }
    // ロード等でステージ DOM から切り離されたキャンバスは管理対象から外す
    if (!e.canvas.isConnected) {
      emitters.delete(e.name);
      continue;
    }
    step(e, dt, now / 1000);
  }
  frame = emitters.size > 0 ? requestAnimationFrame(tick) : 0;
}

function step(e: Emitter, dt: number, t: number): void {
  const { g, look, config: cfg } = e;
  // 高 DPI 環境でぼやけないよう定期的に実表示サイズからバッキング解像度を見直す
  if (--e.recheck <= 0) {
    e.recheck = 60;
    const k = backingScale(e.canvas, W);
    if (k !== e.scale || e.canvas.width !== Math.round(W * k)) {
      e.scale = k;
      e.canvas.width = Math.round(W * k);
      e.canvas.height = Math.round(H * k);
    }
    g.setTransform(k, 0, 0, k, 0, 0);
  }
  const wind = (cfg.wind ?? look.wind) * cfg.speed;
  g.clearRect(0, 0, W, H);
  g.fillStyle = g.strokeStyle = cfg.color || look.color;
  for (const p of e.grains) {
    p.y += p.vy * dt;
    p.x += wind * dt + (look.sway ? Math.sin(t * 1.3 + p.phase) * look.sway * dt : 0);
    p.rot += p.spin * dt;
    // 画面外へ出た粒子は反対側の端から再投入する
    if ((p.vy >= 0 && p.y > H + 40) || (p.vy < 0 && p.y < -40) || p.x < -80 || p.x > W + 80) {
      const fresh = grain(look, cfg, false);
      if (p.x < -80) fresh.x = W + 40;
      else if (p.x > W + 80) fresh.x = -40;
      Object.assign(p, fresh);
    }
    g.globalAlpha = look.twinkle ? 0.35 + 0.65 * Math.abs(Math.sin(t * 1.7 + p.phase)) : 1;
    if (e.image) {
      const s = p.size * 3;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.rot);
      g.drawImage(e.image, -s / 2, -s / 2, s, s);
      g.restore();
      continue;
    }
    switch (look.draw) {
      case "streak": {
        const len = p.size;
        const dx = (wind / Math.max(1, p.vy)) * len;
        g.lineWidth = 1.2 * cfg.size;
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x - dx, p.y - len);
        g.stroke();
        break;
      }
      case "dot":
        g.beginPath();
        g.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        g.fill();
        break;
      case "petal":
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.scale(1, 0.55 + 0.45 * Math.abs(Math.sin(t * 2 + p.phase)));
        g.beginPath();
        g.ellipse(0, 0, p.size, p.size * 0.6, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
        break;
      case "glow": {
        const r = p.size * 4;
        const grad = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
        grad.addColorStop(0, cfg.color || look.color);
        grad.addColorStop(1, "rgba(255, 255, 255, 0)");
        g.fillStyle = grad;
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = cfg.color || look.color;
        break;
      }
    }
  }
  g.globalAlpha = 1;
}

const num = (v: Value | undefined, d: number) => (typeof v === "number" ? v : d);

export const renderers: Record<string, Renderer> = {
  particles: (ctx, a, _wait, stage) => {
    const name = typeof a.name === "string" ? a.name : String(a.preset ?? "snow");
    const cfg = readParticles(stage.extra)[name];
    if (cfg) start(ctx, name, cfg, ctx.time(num(a.time, 500)));
  },
  "particles-off": (ctx, a) => {
    const fade = ctx.time(num(a.time, 500));
    for (const name of typeof a.name === "string" ? [a.name] : [...emitters.keys()]) stop(name, fade);
  },
};

/** セーブデータのロード時は既存エミッタをクリアし、ステージ状態に残っているパーティクルのみ初期散布状態で再開する。 */
export const restorers: Restorer[] = [
  (ctx: RenderContext, stage: StageState) => {
    for (const name of [...emitters.keys()]) stopNow(name);
    for (const [name, cfg] of Object.entries(readParticles(stage.extra))) start(ctx, name, cfg, 0);
  },
];
