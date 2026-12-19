import type { StageState } from "@liminalia/sdk";
import { defineWebPlugin, type RenderContext } from "@liminalia/sdk/web";
import { guideCode } from "./commands.ts";

// 配色は Radix Colors のダークスケール（mauve と violet、ヘッダー行のみ amber）を使用
/**
 * ブラウザの音声自動再生制限を解除するためエンジンの「クリックで開始」ゲートは維持しつつ、
 * フルスクリーン表示時の初期画面を図書室の背景と栞の立ち絵を用いたカスタムデザインに差し替えるスタイル。
 */
const guideStyle = document.createElement("style");
guideStyle.textContent = `
@font-face {
  font-family: "Zen Kaku Spacing";
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: local("Helvetica Neue"), local("Segoe UI"), local("Roboto"), local("Noto Sans"), local("DejaVu Sans"), local("Liberation Sans"), local("Arial");
  unicode-range: U+0060, U+00A8, U+00B4, U+00B8, U+02C6, U+02DA, U+02DC;
}
body .lm-gate, body .layer.start {
  display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 16px;
  position: absolute; inset: 0; padding-left: 96px; color: #b5b2bc; font-size: 20px; letter-spacing: 0.16em; cursor: pointer; overflow: hidden;
  background: linear-gradient(90deg, rgba(18, 17, 19, 0.88) 0%, rgba(18, 17, 19, 0.56) 45%, rgba(18, 17, 19, 0) 70%), url("assets/backgrounds/library.webp") center / cover;
}
body .lm-gate::before, body .layer.start::before { content: "Liminalia のご案内"; font-size: 48px; font-weight: 600; letter-spacing: 0.06em; color: #eeeef0; }
body .lm-gate::after, body .layer.start::after {
  content: ""; position: absolute; right: 60px; bottom: -40px; width: 507px; height: 760px;
  background: url("assets/characters/shiori/smile.webp") center / contain no-repeat; pointer-events: none;
}
body .lm-gate:hover, body .layer.start:hover { color: #eeeef0; }
html:lang(en) body .lm-gate::before, html:lang(en) body .layer.start::before { content: "A tour of Liminalia"; }

.guide-code {
  position: absolute;
  left: 56px;
  top: 32px;
  max-width: 720px;
  padding: 14px 20px 16px;
  border-radius: 12px;
  background: rgba(20, 18, 28, 0.88);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  border: 0.5px solid rgba(186, 167, 255, 0.28);
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.34);
  color: #eeeef0;
  font: 400 20px/1.55 "IBM Plex Mono", "JetBrains Mono", ui-monospace, Menlo, monospace;
  white-space: pre;
  pointer-events: none;
  opacity: 0;
  transition: opacity 220ms ease-out;
}
.guide-code-head {
  font: 500 17px/1.45 "Zen Kaku Spacing", "Zen Kaku Gothic New", sans-serif;
  color: #b5b2bc;
  margin-bottom: 6px;
}
/* 「ウィンドウを消す」でメッセージ枠を隠している間は、コード枠も一緒に隠す */
.stage:has(> .message.bg-hidden) .guide-code {
  opacity: 0 !important;
}
`;
document.head.append(guideStyle);

/**
 * 英語モード（?lang=en または英語ロケール端末）でのプレイ時に「クリックで開始」ゲートの文言を英語へ書き換える監視処理。
 */
const gateWatch = new MutationObserver(() => {
  const gate = document.querySelector<HTMLElement>("body .layer.start");
  if (!gate) return;
  gateWatch.disconnect();
  if (document.documentElement.lang === "en") gate.textContent = "Click to start";
});
if (new URLSearchParams(location.search).get("autostart") !== "1") gateWatch.observe(document.body, { childList: true, subtree: true });

/**
 * コードサンプル辞書（data/code.json、キー → { file, lines }）。言語ごとに初回のみ fetch してキャッシュする。
 * 英語モード時は data/code.en.json を読み込む（document.documentElement.lang から現在のプレイ言語を判定）。
 */
type Book = Record<string, { file: string; lines: string[] }>;
const books = new Map<string, Promise<Book>>();
const read = (ctx: RenderContext): Promise<Book> => {
  const name = document.documentElement.lang === "en" ? "code.en.json" : "code.json";
  let book = books.get(name);
  if (!book) {
    book = ctx.loadData(name) as Promise<Book>;
    books.set(name, book);
  }
  return book;
};

/**
 * コード表示パネルを常駐 HUD レイヤー（ctx.layers.hud）に配置する（メッセージウィンドウより手前、@mask・選択肢・システム画面より奥）。
 */
function panel(ctx: RenderContext): HTMLDivElement {
  let el = ctx.layers.hud.querySelector<HTMLDivElement>(":scope > .guide-code");
  if (!el) {
    el = document.createElement("div");
    el.className = "guide-code";
    ctx.layers.hud.append(el);
  }
  return el;
}

async function show(ctx: RenderContext, name: string | null | undefined): Promise<void> {
  const el = panel(ctx);
  el.style.transitionDuration = `${ctx.time(220)}ms`;
  if (!name) {
    el.style.opacity = "0";
    return;
  }
  const entry = (await read(ctx))[name];
  if (!entry) {
    console.warn(`見本がありません: ${name}`);
    return;
  }
  const head = Object.assign(document.createElement("div"), { className: "guide-code-head", textContent: entry.file });
  const body = document.createElement("div");
  for (const line of entry.lines) {
    const row = document.createElement("div");
    row.textContent = line || " ";
    if (line.startsWith("@")) row.style.color = "#baa7ff";
    else if (line.startsWith("//")) row.style.color = "#8e8c99";
    else if (line.startsWith("#") || line.startsWith("- ")) row.style.color = "#ffca16";
    body.append(row);
  }
  el.replaceChildren(head, body);
  el.style.opacity = "1";
}

export default defineWebPlugin({
  name: "guide",
  extensions: {
    renderers: {
      code: (ctx, a) => show(ctx, String(a.name)),
      "code-off": (ctx) => show(ctx, null),
    },
    restorers: [(ctx: RenderContext, stage: StageState) => show(ctx, guideCode.read(stage.extra))],
  },
});
