import { estimateHead } from "@liminalia/lang";
import type { StageState, Value } from "@liminalia/runtime";
import type { Renderer, RenderContext, Restorer } from "@liminalia/web";
import { EMOTE_DEFAULT_AT, emoteFrom, emoteOf, type Emote } from "../commands/emote.ts";
import { spriteEl } from "./image.ts";
import "./emote.css";

/**
 * 立ち絵に追従する漫符（@emote / @emote-off）の描画処理。
 * 立ち絵要素（.sprite）の子として配置するため、立ち絵の移動・揺れ・@anim に自動追従し、表情差分を切り替えても維持される。
 * 表示位置は立ち絵画像のアルファ値から推定した頭部領域（@liminalia/lang の estimateHead、縮小測定して画像 URL ごとにキャッシュ）を基準に決定し、
 * コマンド実行時、立ち絵更新イベント（sprites）発火時、およびロード復元時に DOM と同期する。
 */

const SVG_NS = "http://www.w3.org/2000/svg";

/** 立ち絵画像サイズに対する頭部の正規化座標（0〜1）。 */
interface Head {
  /** 頭部中央の X 座標（割合）。 */
  x: number;
  /** 頭頂と顎の Y 座標（割合）。 */
  top: number;
  chin: number;
  /** 頭部の幅（割合）。 */
  width: number;
}

/** 画像から頭部を計測できなかった場合のフォールバック値（一般的な立ち絵の比率: 上端から 4% が頭頂、頭高 16%）。 */
const FALLBACK: Head = { x: 0.5, top: 0.04, chin: 0.2, width: 0.3 };

const heads = new Map<string, Promise<Head>>();

/** 立ち絵画像を幅 200px 程度に縮小描画して頭部領域を推定する（ピクセル読み取り不可の場合は FALLBACK を返す）。 */
function headOf(img: HTMLImageElement): Promise<Head> {
  const src = img.currentSrc || img.src;
  let p = heads.get(src);
  if (!p) {
    p = (async () => {
      try {
        if (!img.complete) await img.decode();
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        if (!nw || !nh) return FALLBACK;
        const k = Math.min(1, 200 / nw);
        const w = Math.max(1, Math.round(nw * k));
        const h = Math.max(1, Math.round(nh * k));
        const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
        const g = canvas.getContext("2d", { willReadFrequently: true });
        if (!g) return FALLBACK;
        g.drawImage(img, 0, 0, w, h);
        const mark = estimateHead(g.getImageData(0, 0, w, h).data, w, h);
        if (!mark || mark.chinY - mark.top <= 0) return FALLBACK;
        return { x: mark.chinX / w, top: mark.top / h, chin: mark.chinY / h, width: mark.width / w };
      } catch {
        // クロスオリジン等でピクセルを読み取れない画像の場合はフォールバック値を使う
        return FALLBACK;
      }
    })();
    heads.set(src, p);
  }
  return p;
}

/** 漫符種別に応じた SVG アイコン要素を生成する（color 未指定時は種別ごとの既定色）。 */
function glyph(e: Emote, ctx: RenderContext): HTMLElement {
  const box = document.createElement("div");
  box.className = `lim-emote-glyph lim-emote--${e.type}`;
  if (e.type === "image" && e.image) {
    box.style.backgroundImage = `url("${ctx.asset("images", e.image)}")`;
    return box;
  }
  const text = { surprise: "！", question: "？", music: "♪" }[e.type as "surprise" | "question" | "music"];
  if (text) {
    box.textContent = text;
    if (e.color) box.style.color = e.color;
    return box;
  }
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  const path = (d: string, fill: string, stroke = "#1a1a1a", width = 5) => {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", fill);
    p.setAttribute("stroke", stroke);
    p.setAttribute("stroke-width", String(width));
    p.setAttribute("stroke-linejoin", "round");
    p.setAttribute("stroke-linecap", "round");
    svg.append(p);
  };
  switch (e.type) {
    case "sweat":
      path("M50 8 C 64 34, 80 52, 80 68 A 30 30 0 0 1 20 68 C 20 52, 36 34, 50 8 Z", e.color ?? "#9fd3f5");
      path("M38 62 Q 36 74, 46 80", "none", "#ffffff", 6);
      break;
    case "anger": {
      // 4つの角マークが向かい合う怒りマーク（十字血管）
      const c = e.color ?? "#e0302b";
      for (const r of [0, 90, 180, 270]) {
        const g = document.createElementNS(SVG_NS, "g");
        g.setAttribute("transform", `rotate(${r} 50 50)`);
        const p = document.createElementNS(SVG_NS, "path");
        p.setAttribute("d", "M42 10 Q 44 36, 18 40");
        p.setAttribute("fill", "none");
        p.setAttribute("stroke", c);
        p.setAttribute("stroke-width", "11");
        p.setAttribute("stroke-linecap", "round");
        g.append(p);
        svg.append(g);
      }
      break;
    }
    case "heart":
      path("M50 88 C 18 66, 6 46, 14 28 C 22 12, 44 12, 50 30 C 56 12, 78 12, 86 28 C 94 46, 82 66, 50 88 Z", e.color ?? "#f25c8a");
      break;
    case "sparkle":
      path("M50 4 L 58 42 L 96 50 L 58 58 L 50 96 L 42 58 L 4 50 L 42 42 Z", e.color ?? "#ffe066", "#1a1a1a", 3);
      path("M82 8 L 85 18 L 95 21 L 85 24 L 82 34 L 79 24 L 69 21 L 79 18 Z", e.color ?? "#ffe066", "#1a1a1a", 2);
      break;
  }
  box.append(svg);
  return box;
}

/** 立ち絵要素内に漫符を配置・更新する（e が null なら除去）。flip は立ち絵が左右反転中かどうか。 */
async function place(ctx: RenderContext, who: string, e: Emote | null, flip: boolean, oneShot = false): Promise<HTMLElement | null> {
  await ctx.spriteReady(who);
  const sprite = spriteEl(ctx, who);
  if (!sprite) return null;
  if (!oneShot) {
    const sig = e ? JSON.stringify(e) : "";
    const current = sprite.querySelector<HTMLElement>(":scope > .lim-emote:not([data-once])");
    if (current?.dataset.sig === sig && current.dataset.flip === String(flip)) return current;
    current?.remove();
    if (!e) return null;
  }
  if (!e) return null;
  const img = sprite.querySelector<HTMLImageElement>(":scope > img");
  const head = img ? await headOf(img) : FALLBACK;
  const el = document.createElement("div");
  el.className = "lim-emote";
  el.dataset.who = who;
  if (oneShot) el.dataset.once = "";
  else el.dataset.sig = JSON.stringify(e);
  el.dataset.flip = String(flip);
  // 配置座標（割合）を算出する。左右指定は画面上の向き基準のため、立ち絵が左右反転している場合は反転軸
  // （cast.json の frame.flipAxis から transform-origin に出力された X 位置、未指定時は中央 0.5）を基準に頭部 X 座標を鏡像反転する
  const hx = flip ? 2 * flipAxisOf(img) - head.x : head.x;
  const hh = head.chin - head.top;
  const at = e.at === "auto" ? EMOTE_DEFAULT_AT[e.type] : e.at;
  const spot = {
    head: { x: hx, y: head.top - hh * 0.15 },
    "head-left": { x: hx - head.width * 0.8, y: head.top + hh * 0.3 },
    "head-right": { x: hx + head.width * 0.8, y: head.top + hh * 0.3 },
    face: { x: hx, y: head.top + hh * 0.55 },
  }[at];
  const height = sprite.offsetHeight || 1;
  const size = e.size ?? Math.max(28, Math.min(160, hh * height * 0.45));
  // ベース座標は立ち絵コンテナに対する % で指定し（@chara-move や @anim のサイズ変化に追従）、微調整オフセットのみ px で加算する
  Object.assign(el.style, { left: `calc(${(spot.x * 100).toFixed(2)}% + ${e.x ?? 0}px)`, top: `calc(${(spot.y * 100).toFixed(2)}% + ${e.y ?? 0}px)`, width: `${size}px`, height: `${size}px` });
  el.append(glyph(e, ctx));
  sprite.append(el);
  return el;
}

/** 左右反転時の基準 X 軸位置を立ち絵幅に対する割合で返す（img の transform-origin 先頭値、未設定時は 0.5）。 */
function flipAxisOf(img: HTMLImageElement | null): number {
  const x = (img?.style.transformOrigin ?? "").trim().split(/\s+/)[0] ?? "";
  const n = Number.parseFloat(x);
  return x.endsWith("%") && Number.isFinite(n) ? n / 100 : 0.5;
}

/** ステージ状態に合わせて、現在表示中のすべての立ち絵の漫符を同期する。 */
async function sync(ctx: RenderContext, stage: StageState): Promise<void> {
  // 退場した立ち絵の漫符は親の .sprite ごと除去されるため、現在ステージ上に存在する立ち絵のみ処理する
  await Promise.all(Object.entries(stage.sprites).map(([who, s]) => place(ctx, who, emoteOf(s), s.flip === true)));
}

/** time= 指定の単発漫符を表示して指定時間後に除去する（セーブ状態には残さない）。 */
async function once(ctx: RenderContext, a: Record<string, Value>, stage: StageState): Promise<void> {
  if (ctx.skipping) return;
  const who = String(a.who ?? "");
  const scope = ctx.scope();
  const el = await place(ctx, who, emoteFrom(a), stage.sprites[who]?.flip === true, true);
  if (!el) return scope.dispose();
  scope.add(el);
  await scope.sleep(typeof a.time === "number" ? a.time : 0);
  if (!scope.disposed) await el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ctx.time(200), fill: "forwards" }).finished.catch(() => undefined);
  scope.dispose();
}

/** 立ち絵の差し替え・反転変更時に漫符を再配置するリスナーを登録する（ステージ要素ごとに1回のみ）。 */
const watching = new WeakSet<HTMLElement>();
function watch(ctx: RenderContext): void {
  if (watching.has(ctx.stage)) return;
  watching.add(ctx.stage);
  ctx.on("sprites", (e) => void sync(ctx, e.stage));
}

export const renderers: Record<string, Renderer> = {
  emote: (ctx, a, wait, stage) => {
    watch(ctx);
    if (typeof a.time !== "number") return sync(ctx, stage);
    const job = once(ctx, a, stage).catch((e: unknown) => console.warn(e));
    return wait ? job : undefined;
  },
  "emote-off": (ctx, _a, _wait, stage) => {
    watch(ctx);
    return sync(ctx, stage);
  },
};

/** セーブデータロード時の漫符復元（立ち絵 DOM 自体は DomHost が先に復元済み）。 */
export const restorers: Restorer[] = [
  (ctx: RenderContext, stage: StageState) => {
    watch(ctx);
    return sync(ctx, stage);
  },
];
