import type { Value } from "@liminalia/runtime";
import { systemText, type Renderer, type RenderContext } from "@liminalia/web";
import { LEAVE_COLOR } from "../commands/chapter.ts";
import "./chapter.css";

/**
 * 章扉・章末カード（@chapter-card / @chapter-end）の描画処理。
 * メッセージウィンドウより前面の overlay レイヤーに全画面カードを表示し、フェードイン・待機・フェードアウトを行う。
 * 配色とフォントはテーマの CSS 変数を参照するため、UI テーマに連動して見た目が変わる。
 * leave=mask 指定時は黒へフェードした後に暗転マスク（ctx.mask.cover）を引き継いでからカード要素を破棄する（スキップ中は表示を省略し暗転のみ適用）。
 * 表示中はメッセージウィンドウを隠してトースト通知等を保留し（host.coverUi）、タイトル文字列をスクリーンリーダー・読み上げへ通知する（system.announce）。
 */

type Args = Record<string, Value>;
const str = (v: Value | undefined): string => (typeof v === "string" ? v : "");
const num = (v: Value | undefined, d: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : d);


function line(parent: HTMLElement, cls: string, text: string): HTMLElement | null {
  if (text === "") return null;
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}

function build(ctx: RenderContext, kind: "card" | "end", a: Args): { root: HTMLDivElement; parts: HTMLElement[]; veil: HTMLDivElement; label: string } {
  const root = document.createElement("div");
  root.className = `lim-chapter lim-chapter--${kind}`;
  root.setAttribute("role", "img");
  const image = str(a.image);
  if (image) {
    const img = document.createElement("img");
    img.className = "lim-chapter-image";
    img.src = ctx.asset("backgrounds", image);
    img.alt = "";
    img.draggable = false;
    root.append(img);
  }
  const body = document.createElement("div");
  body.className = "lim-chapter-body";
  root.append(body);
  const number = str(a.number);
  const title = str(a.title);
  const subtitle = str(a.subtitle);
  const parts: (HTMLElement | null)[] = [line(body, "lim-chapter-number", number), line(body, "lim-chapter-title", title)];
  if (kind === "card") {
    if (subtitle) {
      const rule = document.createElement("div");
      rule.className = "lim-chapter-rule";
      body.append(rule);
      parts.push(rule);
    }
    parts.push(line(body, "lim-chapter-subtitle", subtitle));
  } else {
    const end = str(a.text) || systemText().chapter.end;
    parts.push(line(body, "lim-chapter-end", end));
  }
  const label = [number, title, kind === "card" ? subtitle : str(a.text) || systemText().chapter.end].filter(Boolean).join(" ");
  root.setAttribute("aria-label", label);
  const veil = document.createElement("div");
  veil.className = "lim-chapter-veil";
  root.append(veil);
  return { root, parts: parts.filter((p): p is HTMLElement => p !== null), veil, label };
}

async function show(ctx: RenderContext, kind: "card" | "end", a: Args, wait: boolean): Promise<void> {
  const leave = wait && a.leave === "mask";
  // スキップ再生中はカード演出を省略する（leave=mask 指定時のみ暗転状態を適用する）
  if (ctx.skipping) {
    if (leave) ctx.mask.cover(LEAVE_COLOR);
    return;
  }
  const scope = ctx.scope();
  scope.defer(ctx.host.coverUi());
  const releaseWindow = ctx.window.hide();
  const { root, parts, veil, label } = build(ctx, kind, a);
  scope.add(root);
  ctx.layers.overlay.append(root);
  // スクリーンリーダーおよび音声読み上げ向けに章タイトルテキストを通知する
  ctx.system?.announce(label);
  const fade = num(a.fade, kind === "card" ? 800 : 1000);
  const time = num(a.time, kind === "card" ? 2500 : 3000);
  const ease = { easing: "ease", fill: "both" as const };
  const done = (anim: Animation) => anim.finished.then(() => undefined).catch(() => undefined);
  // 背景をフェードインさせつつ、各テキスト行を順番に浮かび上がらせる
  const jobs = [done(root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ctx.time(fade), ...ease }))];
  parts.forEach((el, i) => {
    const from = { opacity: 0, transform: "translateY(0.4em)" };
    const to = { opacity: 1, transform: "none" };
    jobs.push(done(el.animate([from, to], { duration: ctx.time(fade), delay: ctx.time(fade * 0.4 + i * Math.min(240, fade * 0.3)), ...ease })));
  });
  await Promise.all(jobs);
  if (!scope.disposed) await scope.sleep(time);
  if (scope.disposed) return releaseWindow();
  if (leave) {
    // 黒へフェードアウトしてから暗転マスクを有効化し、カード要素を除去する（暗転は次の @mask-off で解除される）
    await done(veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ctx.time(fade), ...ease }));
    if (!scope.disposed) ctx.mask.cover(LEAVE_COLOR);
    // 暗転維持中に直前のメッセージウィンドウが見えないよう非表示を保ち、次ページの描画開始時に解除する
    const off = ctx.on("page", () => {
      off();
      releaseWindow();
    });
  } else {
    await done(root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ctx.time(fade), ...ease }));
    releaseWindow();
  }
  scope.dispose();
}

const run =
  (kind: "card" | "end"): Renderer =>
  (ctx, a, wait) => {
    const job = show(ctx, kind, a, wait).catch((e: unknown) => console.warn(e));
    return wait ? job : undefined;
  };

export const renderers: Record<string, Renderer> = {
  "chapter-card": run("card"),
  "chapter-end": run("end"),
};
