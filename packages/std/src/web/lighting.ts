import type { Renderer, Restorer } from "@liminalia/web";
import { readLighting, type LightingItem } from "../commands/lighting.ts";

function spot(g: CanvasRenderingContext2D, item: LightingItem, color: string, alpha: number): void {
  const r = Math.min(5000, item.width / 2);
  g.save();
  g.translate(item.x, item.y);
  g.scale(1, Math.min(5000, item.height / 2) / r);
  g.globalAlpha = alpha;
  const gradient = g.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, "transparent");
  g.fillStyle = gradient;
  g.fillRect(-r, -r, r * 2, r * 2);
  g.restore();
}

const show: Restorer = (ctx, stage) => {
  const selector = ":scope > .lm-lighting";
  ctx.layers.fx.querySelector(selector)?.remove();
  const state = readLighting(stage.extra);
  if (!state) return;
  const { width, height } = ctx.screen;
  const canvas = document.createElement("canvas");
  canvas.className = "lm-lighting";
  Object.assign(canvas.style, { position: "absolute", top: "0", left: "0", width: `${width}px`, height: `${height}px`, pointerEvents: "none" });
  const scale = Math.min(1, 960 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const g = canvas.getContext("2d");
  if (!g) return;
  const shade = document.createElement("canvas");
  shade.width = canvas.width;
  shade.height = canvas.height;
  const dark = shade.getContext("2d");
  if (!dark) return;
  const items = Object.values(state.items).slice(0, 32);
  const lights = items.filter((item) => item.kind === "light");
  const reflections = items.filter((item) => item.kind === "reflection");
  dark.scale(scale, scale);
  dark.fillStyle = `rgba(0, 0, 0, ${state.darkness / 100})`;
  dark.fillRect(0, 0, width, height);
  dark.globalCompositeOperation = "destination-out";
  for (const light of lights) spot(dark, light, "#000", light.opacity / 100);
  dark.globalCompositeOperation = "source-over";
  for (const light of lights) {
    if (light.color && CSS.supports("color", light.color)) spot(dark, light, light.color, light.opacity / 220);
  }
  for (const item of items) if (item.kind === "shadow") spot(dark, item, "#000", item.opacity / 100);
  ctx.layers.fx.append(canvas);
  g.scale(scale, scale);

  const draw = () => {
    if (!canvas.isConnected) return;
    g.clearRect(0, 0, width, height);
    if (reflections.length) {
      const box = canvas.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        const sx = width / box.width;
        const sy = height / box.height;
        const sprites = [...ctx.layers.sprites.querySelectorAll<HTMLImageElement>("img")].filter((img) => img.complete && img.naturalWidth > 0);
        for (const item of reflections) {
          g.save();
          g.beginPath();
          g.rect(item.x, item.y, item.width, item.height);
          g.clip();
          if (item.axis === "vertical") {
            g.translate(item.x * 2, 0);
            g.scale(-1, 1);
          } else {
            g.translate(0, item.y * 2);
            g.scale(1, -1);
          }
          for (const img of sprites) {
            const rect = img.getBoundingClientRect();
            const owner = img.closest(".sprite") ?? img;
            const style = getComputedStyle(owner);
            if (style.visibility !== "visible" || !rect.width || !rect.height) continue;
            g.globalAlpha = item.opacity / 100 * Number(style.opacity);
            g.drawImage(img, (rect.left - box.left) * sx, (rect.top - box.top) * sy, rect.width * sx, rect.height * sy);
          }
          g.restore();
        }
      }
      requestAnimationFrame(draw);
    }
    g.drawImage(shade, 0, 0, width, height);
  };
  draw();
};

const update: Renderer = (ctx, _args, _wait, stage) => show(ctx, stage);
export const renderers: Record<string, Renderer> = {
  lighting: update,
  light: update,
  shadow: update,
  reflection: update,
  "lighting-off": update,
};
export const restorers = [show];
