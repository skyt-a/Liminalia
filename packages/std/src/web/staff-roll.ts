import type { Value } from "@liminalia/runtime";
import type { Renderer, RenderContext } from "@liminalia/web";
import { parseCredits, type CreditLine } from "@liminalia/lang";
import "./staff-roll.css";

/**
 * スタッフロール（@staff-roll）の描画処理。
 * 全画面オーバーレイ内にクレジット行を縦に並べ、画面下端から上端へ time かけてスクロールさせる
 * （Element.animate を使用するためクリック早送りで末尾へスキップでき、skip=false 指定時は無効化される。スキップ再生中は省略）。
 */
async function linesOf(ctx: RenderContext, a: Record<string, Value>): Promise<CreditLine[]> {
  if (Array.isArray(a.lines)) return a.lines as unknown as CreditLine[];
  if (typeof a.file !== "string" || a.file === "") return [];
  try {
    const data = await ctx.loadData(a.file);
    if (Array.isArray(data)) return parseCredits(data.map((v) => (typeof v === "string" ? v : "")));
    console.warn(`スタッフロールの ${a.file} は文字列の配列ではありません`);
  } catch (e) {
    console.warn(`スタッフロールの ${a.file} を読み込めません`, e);
  }
  return [];
}

export async function staffRoll(ctx: RenderContext, a: Record<string, Value>): Promise<void> {
  // leave=mask 指定時はスクロール完了後に暗転マスクを残す（スキップ再生中はスクロールを省略し暗転のみ適用する）
  const leave = a.leave === "mask";
  if (ctx.skipping) {
    if (leave) ctx.mask.cover("#000000");
    return;
  }
  const lines = await linesOf(ctx, a);
  const layer = document.createElement("div");
  layer.className = "lim-staffroll";
  if (typeof a.bg === "string" && a.bg !== "") layer.style.background = a.bg;
  const roll = document.createElement("div");
  roll.className = "lim-staffroll-body";
  for (const line of lines) {
    if (line.kind === "gap") {
      roll.append(Object.assign(document.createElement("div"), { className: "lim-staffroll-gap" }));
    } else if (line.kind === "image") {
      const img = document.createElement("img");
      img.className = "lim-staffroll-image";
      img.src = ctx.asset("images", line.path);
      if (line.height !== undefined) img.style.height = `${line.height}px`;
      roll.append(img);
    } else {
      const el = document.createElement("div");
      el.className = line.kind === "heading" ? "lim-staffroll-heading" : "lim-staffroll-line";
      el.textContent = line.text;
      roll.append(el);
    }
  }
  layer.append(roll);
  ctx.layers.overlay.append(layer);
  // 埋め込み画像のサイズ確定を待ってからスクロール総高を計測する
  await Promise.all(
    [...roll.querySelectorAll("img")].map((img) =>
      img.complete
        ? null
        : new Promise((r) => {
            img.addEventListener("load", r, { once: true });
            img.addEventListener("error", r, { once: true });
          }),
    ),
  );
  const height = ctx.screen.height;
  const total = roll.offsetHeight;
  const fade = ctx.time(typeof a.fade === "number" ? a.fade : 1000);
  const time = ctx.time(typeof a.time === "number" ? a.time : 60_000);
  await ctx.fade(layer, 1, fade);
  await roll.animate([{ transform: `translateY(${height}px)` }, { transform: `translateY(${-total}px)` }], { duration: Math.max(1, time), easing: "linear", fill: "forwards" }).finished.catch(() => undefined);
  if (leave) {
    // 黒へフェードアウトしてから暗転マスクを有効化する（次の @mask-off で解除される）
    const veil = Object.assign(document.createElement("div"), { className: "lim-staffroll-veil" });
    Object.assign(veil.style, { position: "absolute", inset: "0", background: "#000000", opacity: "0" });
    layer.append(veil);
    await ctx.fade(veil, 1, fade);
    ctx.mask.cover("#000000");
  } else await ctx.fade(layer, 0, fade);
  layer.remove();
}

export const renderers: Record<string, Renderer> = {
  "staff-roll": (ctx, a) => staffRoll(ctx, a),
};
