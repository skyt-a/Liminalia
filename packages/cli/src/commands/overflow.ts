import { join, relative } from "node:path";
import { chromium, type Page } from "playwright-core";
import type { Diagnostic } from "@liminalia/lang";
import { loadProject, projectFlow } from "@liminalia/project";
import { findChromium } from "../chromium.ts";
import { countEn } from "../english.ts";
import { writeProgress } from "../english-output.ts";
import { FAST_SOURCE } from "../playtest-watch.ts";
import { startPlayerServer } from "../web.ts";
import { githubAnnotation } from "./check.ts";

export interface LayoutBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MeasuredRuby {
  base: string;
  ruby: string;
  baseBox: LayoutBox;
  rtBox: LayoutBox;
}

export interface MeasuredChoiceButton {
  text: string;
  box: LayoutBox;
  innerBox: LayoutBox;
  contentBox: LayoutBox;
  textBounds: LayoutBox | null;
  scrollOverflowX: number;
  scrollOverflowY: number;
}

export interface PageLayoutSnapshot {
  stage: { width: number; height: number };
  at: { file: string; line: number } | null;
  choosing: boolean;
  ended: boolean;
  mode: string;
  pages: number;
  sig: string;
  message: {
    box: LayoutBox;
    innerBox: LayoutBox;
    contentBox: LayoutBox;
    textBox: LayoutBox | null;
    glyphBounds: LayoutBox | null;
    lastNvlPageBox: LayoutBox | null;
    scrollOverflowX: number;
    scrollOverflowY: number;
    scroll: boolean;
    nvl: boolean;
    vertical: boolean;
    balloon: boolean;
    excerpt: string;
  } | null;
  name: {
    text: string;
    box: LayoutBox;
    innerBox: LayoutBox;
    textBounds: LayoutBox | null;
    scrollOverflowX: number;
    scrollOverflowY: number;
  } | null;
  rubies: MeasuredRuby[];
  choices: {
    inline: boolean;
    buttons: MeasuredChoiceButton[];
  } | null;
}

export type OverflowIssueKind =
  | "message-overflow"
  | "name-overflow"
  | "choice-overflow"
  | "choice-overlap"
  | "ruby-overlap"
  | "ruby-overflow";

export interface OverflowIssue {
  kind: OverflowIssueKind;
  language: string;
  scene: string;
  file: string;
  line: number;
  px: number;
  excerpt: string;
  message: string;
}

export interface OverflowOptions {
  /** チェック対象のゲーム言語（liminalia.json の languages の要素。省略時は設定されている全言語）。 */
  languages?: readonly string[];
  /** シーンごとに進める最大ページ数（省略時は次のシーンまたは選択肢に到達するまで）。 */
  pages?: number;
  /** シーン ID にこの部分文字列を含むシーンのみチェックする。 */
  only?: string;
  json?: boolean;
  github?: boolean;
  /** CLI 出力の言語（--lang）。 */
  lang?: "ja" | "en";
}

/** --language en,zh のようなカンマ区切り指定を言語コードの配列に分割する。 */
export function parseOverflowLanguages(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) throw new Error("--language には言語を指定してください");
  return [...new Set(list)];
}

/** プロジェクトに設定された languages と引数で指定された言語を照合し、対象言語リストを解決する。 */
export function resolveOverflowLanguages(
  configured: readonly string[] | undefined,
  requested: readonly string[] | undefined,
  lang: "ja" | "en" = "ja",
): { languages: string[]; passQuery: boolean } {
  const en = lang === "en";
  const hasConfigured = Boolean(configured && configured.length > 0);
  const list = hasConfigured ? [...configured!] : ["ja"];
  if (requested && requested.length > 0) {
    for (const item of requested) {
      if (!list.includes(item)) {
        const joined = list.join(en ? ", " : "、");
        throw new Error(
          en
            ? `${item} is not a language of this project (languages in liminalia.json: ${joined})`
            : `${item} はこのプロジェクトの言語ではありません（liminalia.json の languages: ${joined}）`,
        );
      }
    }
    return { languages: [...new Set(requested)], passQuery: hasConfigured };
  }
  return { languages: list, passQuery: hasConfigured };
}

const STAGE_TOL = 1.5;
const CONTENT_TOL = 4;
const BORDER_TOL = 1.5;
const SCROLL_TOL = 2;
const OVERLAP_TOL = 1.5;

const round1 = (n: number): number => Math.round(n * 10) / 10;
const exceed = (value: number, tol: number): number => (value > tol ? value : 0);

function stageSpill(box: LayoutBox, stage: { width: number; height: number }): number {
  return Math.max(0, -box.left, -box.top, box.right - stage.width, box.bottom - stage.height);
}

function boxSpill(inner: LayoutBox, outer: LayoutBox): number {
  return Math.max(0, outer.left - inner.left, outer.top - inner.top, inner.right - outer.right, inner.bottom - outer.bottom);
}

function horizontalSpill(inner: LayoutBox, outer: LayoutBox): number {
  return Math.max(0, outer.left - inner.left, inner.right - outer.right);
}

function verticalSpill(inner: LayoutBox, outer: LayoutBox): number {
  return Math.max(0, outer.top - inner.top, inner.bottom - outer.bottom);
}

function overlapAxis(a: LayoutBox, b: LayoutBox): { x: number; y: number } {
  return {
    x: Math.min(a.right, b.right) - Math.max(a.left, b.left),
    y: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
  };
}

function shortText(s: string, limit = 36): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

/** 計測した 1 ページ（または選択肢表示状態）の矩形からはみ出しと重なりを検出する。 */
export function detectLayoutIssues(
  snapshot: PageLayoutSnapshot,
  meta: { language: string; scene: string; lang?: "ja" | "en" },
): OverflowIssue[] {
  const en = meta.lang === "en";
  const file = snapshot.at?.file ?? "";
  const line = snapshot.at?.line ?? 1;
  const issues: OverflowIssue[] = [];
  const quote = (text: string) => (text ? (en ? ` ("${shortText(text)}")` : `（「${shortText(text)}」）`) : "");

  const m = snapshot.message;
  const nm = snapshot.name;
  const checkDialogue = !snapshot.choosing || Boolean(snapshot.choices?.inline);
  if (m && checkDialogue) {
    let spill = exceed(stageSpill(m.box, snapshot.stage), STAGE_TOL);
    if (m.nvl) {
      spill = Math.max(spill, exceed(m.scrollOverflowX, SCROLL_TOL));
      if (m.glyphBounds) {
        spill = Math.max(
          spill,
          exceed(m.vertical ? verticalSpill(m.glyphBounds, m.contentBox) : horizontalSpill(m.glyphBounds, m.contentBox), CONTENT_TOL),
        );
      }
      if (m.lastNvlPageBox) {
        const pageSpan = m.vertical ? m.lastNvlPageBox.right - m.lastNvlPageBox.left : m.lastNvlPageBox.bottom - m.lastNvlPageBox.top;
        const boxSpan = m.vertical ? m.contentBox.right - m.contentBox.left : m.contentBox.bottom - m.contentBox.top;
        spill = Math.max(spill, exceed(pageSpan - boxSpan, CONTENT_TOL));
      }
    } else if (m.scroll) {
      if (m.vertical) {
        spill = Math.max(spill, exceed(m.scrollOverflowY, SCROLL_TOL));
        if (m.glyphBounds) spill = Math.max(spill, exceed(verticalSpill(m.glyphBounds, m.contentBox), CONTENT_TOL));
      } else {
        spill = Math.max(spill, exceed(m.scrollOverflowX, SCROLL_TOL));
        if (m.glyphBounds) spill = Math.max(spill, exceed(horizontalSpill(m.glyphBounds, m.contentBox), CONTENT_TOL));
      }
    } else {
      spill = Math.max(spill, exceed(m.scrollOverflowX, SCROLL_TOL), exceed(m.scrollOverflowY, SCROLL_TOL));
      if (m.textBox) spill = Math.max(spill, exceed(boxSpill(m.textBox, m.contentBox), CONTENT_TOL));
      if (m.glyphBounds) {
        spill = Math.max(
          spill,
          exceed(boxSpill(m.glyphBounds, m.contentBox), CONTENT_TOL),
          exceed(boxSpill(m.glyphBounds, m.innerBox), BORDER_TOL),
        );
      }
    }
    if (spill > 0) {
      const px = round1(spill);
      const excerpt = shortText(m.excerpt);
      issues.push({
        kind: "message-overflow",
        language: meta.language,
        scene: meta.scene,
        file,
        line,
        px,
        excerpt,
        message: en ? `Text overflows the message window by ${px}px${quote(excerpt)}` : `メッセージウィンドウからテキストが ${px}px はみ出しています${quote(excerpt)}`,
      });
    }
  }

  if (nm && checkDialogue) {
    let spill = Math.max(
      exceed(stageSpill(nm.box, snapshot.stage), STAGE_TOL),
      exceed(nm.scrollOverflowX, SCROLL_TOL),
      exceed(nm.scrollOverflowY, SCROLL_TOL),
      nm.textBounds ? exceed(boxSpill(nm.textBounds, nm.innerBox), BORDER_TOL + 1) : 0,
    );
    if (m && !m.balloon && !m.nvl) {
      spill = Math.max(spill, exceed(horizontalSpill(nm.box, m.box), STAGE_TOL));
    }
    if (spill > 0) {
      const px = round1(spill);
      const excerpt = shortText(nm.text);
      issues.push({
        kind: "name-overflow",
        language: meta.language,
        scene: meta.scene,
        file,
        line,
        px,
        excerpt,
        message: en ? `Speaker name overflows the name box by ${px}px${quote(excerpt)}` : `名前欄から表示名が ${px}px はみ出しています${quote(excerpt)}`,
      });
    }
  }

  for (let i = 0; checkDialogue && i < snapshot.rubies.length; i++) {
    const a = snapshot.rubies[i]!;
    for (let j = i + 1; j < snapshot.rubies.length; j++) {
      const b = snapshot.rubies[j]!;
      const ov = overlapAxis(a.rtBox, b.rtBox);
      if (ov.x > OVERLAP_TOL && ov.y > OVERLAP_TOL) {
        const px = round1(m?.vertical ? ov.y : ov.x);
        const excerpt = `${a.ruby} / ${b.ruby}`;
        issues.push({
          kind: "ruby-overlap",
          language: meta.language,
          scene: meta.scene,
          file,
          line,
          px,
          excerpt,
          message: en
            ? `Ruby annotations overlap by ${px}px ("${shortText(a.ruby)}" and "${shortText(b.ruby)}")`
            : `ルビ同士が ${px}px 重なっています（「${shortText(a.ruby)}」と「${shortText(b.ruby)}」）`,
        });
      }
    }
    let rubySpill = exceed(stageSpill(a.rtBox, snapshot.stage), STAGE_TOL);
    if (m && !m.scroll) rubySpill = Math.max(rubySpill, exceed(boxSpill(a.rtBox, m.innerBox), BORDER_TOL));
    if (nm && (!m || !m.nvl)) {
      const ov = overlapAxis(a.rtBox, nm.box);
      if (ov.x > OVERLAP_TOL && ov.y > OVERLAP_TOL) rubySpill = Math.max(rubySpill, Math.min(ov.x, ov.y));
    }
    if (rubySpill > 0) {
      const px = round1(rubySpill);
      const excerpt = a.base ? `${a.base}（${a.ruby}）` : a.ruby;
      issues.push({
        kind: "ruby-overflow",
        language: meta.language,
        scene: meta.scene,
        file,
        line,
        px,
        excerpt,
        message: en
          ? `Ruby annotation overflows the message window or overlaps the name box by ${px}px ("${shortText(a.ruby)}")`
          : `ルビがメッセージウィンドウからはみ出すか名前欄と ${px}px 重なっています（「${shortText(a.ruby)}」）`,
      });
    }
  }

  if (snapshot.choices) {
    const { inline, buttons } = snapshot.choices;
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i]!;
      const spill = Math.max(
        exceed(stageSpill(btn.box, snapshot.stage), STAGE_TOL),
        exceed(btn.scrollOverflowX, SCROLL_TOL),
        exceed(btn.scrollOverflowY, SCROLL_TOL),
        btn.textBounds ? exceed(boxSpill(btn.textBounds, btn.innerBox), BORDER_TOL + 1) : 0,
      );
      if (spill > 0) {
        const px = round1(spill);
        const excerpt = shortText(btn.text);
        issues.push({
          kind: "choice-overflow",
          language: meta.language,
          scene: meta.scene,
          file,
          line,
          px,
          excerpt,
          message: en ? `Choice text overflows the button by ${px}px${quote(excerpt)}` : `選択肢からテキストが ${px}px はみ出しています${quote(excerpt)}`,
        });
      }
      let overlap = 0;
      for (let j = i + 1; j < buttons.length; j++) {
        const ov = overlapAxis(btn.box, buttons[j]!.box);
        if (ov.x > OVERLAP_TOL && ov.y > OVERLAP_TOL) overlap = Math.max(overlap, Math.min(ov.x, ov.y));
      }
      if (!inline) {
        if (m && !m.nvl) {
          const ov = overlapAxis(btn.box, m.box);
          if (ov.x > 2 && ov.y > 2) overlap = Math.max(overlap, Math.min(ov.x, ov.y));
        }
        if (nm) {
          const ov = overlapAxis(btn.box, nm.box);
          if (ov.x > 2 && ov.y > 2) overlap = Math.max(overlap, Math.min(ov.x, ov.y));
        }
      }
      if (overlap > 0) {
        const px = round1(overlap);
        const excerpt = shortText(btn.text);
        issues.push({
          kind: "choice-overlap",
          language: meta.language,
          scene: meta.scene,
          file,
          line,
          px,
          excerpt,
          message: en
            ? `Choice button overlaps the message window or another choice by ${px}px${quote(excerpt)}`
            : `選択肢がメッセージウィンドウまたは他の選択肢と ${px}px 重なっています${quote(excerpt)}`,
        });
      }
    }
  }

  return issues;
}

/** ブラウザ内で各 UI 要素の矩形をステージ座標系（px）に変換して取得する評価式（tsx の __name ヘルパー注入を避けるため文字列で渡す）。 */
export const PROBE_LAYOUT_SOURCE = `(() => {
  const l = window.__liminalia;
  const stage = document.querySelector(".stage");
  if (!l || !(stage instanceof HTMLElement)) return null;
  const sr = stage.getBoundingClientRect();
  const sw = stage.offsetWidth || sr.width || 1280;
  const sh = stage.offsetHeight || sr.height || 720;
  const scaleX = (sr.width / sw) || 1;
  const scaleY = (sr.height / sh) || 1;
  const px = (v) => parseFloat(v) || 0;
  const toBox = (r) => ({
    left: (r.left - sr.left) / scaleX,
    top: (r.top - sr.top) / scaleY,
    right: (r.right - sr.left) / scaleX,
    bottom: (r.bottom - sr.top) / scaleY,
  });
  const union = (rects) => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const r of rects) {
      if (r.width <= 0 && r.height <= 0) continue;
      const b = toBox(r);
      if (b.left < left) left = b.left;
      if (b.top < top) top = b.top;
      if (b.right > right) right = b.right;
      if (b.bottom > bottom) bottom = b.bottom;
    }
    return left === Infinity ? null : { left, top, right, bottom };
  };
  const isVisible = (el) => {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hidden || el.closest("[hidden], [inert]")) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || px(cs.opacity) <= 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const boxMetrics = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const box = toBox(r);
    const zx = el.offsetWidth > 0 ? ((r.width / scaleX) / el.offsetWidth) || 1 : 1;
    const zy = el.offsetHeight > 0 ? ((r.height / scaleY) / el.offsetHeight) || 1 : 1;
    const innerBox = {
      left: box.left + px(cs.borderLeftWidth) * zx,
      top: box.top + px(cs.borderTopWidth) * zy,
      right: box.right - px(cs.borderRightWidth) * zx,
      bottom: box.bottom - px(cs.borderBottomWidth) * zy,
    };
    const contentBox = {
      left: innerBox.left + px(cs.paddingLeft) * zx,
      top: innerBox.top + px(cs.paddingTop) * zy,
      right: innerBox.right - px(cs.paddingRight) * zx,
      bottom: innerBox.bottom - px(cs.paddingBottom) * zy,
    };
    return { box, innerBox, contentBox, cs, zx, zy };
  };
  const rangeBox = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return union([...range.getClientRects()]);
  };
  const plainText = (el) => {
    if (!el) return "";
    const copy = el.cloneNode(true);
    for (const x of copy.querySelectorAll("rt, .rt, .glyph")) x.remove();
    return (copy.textContent || "").replace(/\\s+/g, " ").trim();
  };

  const choosing = Boolean(l.system && l.system.status && l.system.status.choosing);
  const rt = l.runtime && l.runtime();
  const rtAt = rt && rt.at ? { file: rt.at.file, line: rt.at.line } : null;
  const log = l.system && l.system.backlog;
  const last = log && log.length > 0 ? log[log.length - 1] : null;
  let at = choosing && rtAt ? rtAt : (last && !last.choice && last.at ? { file: last.at.file, line: last.at.line } : null);
  if (!at) {
    const st = ((document.querySelector(".status") && document.querySelector(".status").textContent) || "").split("\\n")[0] || "";
    const m = /^(.+):(\\d+)$/.exec(st.trim());
    at = m ? { file: m[1], line: Number(m[2]) } : rtAt;
  }

  let message = null;
  let name = null;
  const rubies = [];
  const msgEl = stage.querySelector(".message");
  if (msgEl instanceof HTMLElement && isVisible(msgEl) && !msgEl.classList.contains("bg-hidden") && !msgEl.classList.contains("lm-window-held")) {
    const mm = boxMetrics(msgEl);
    const nvl = msgEl.classList.contains("nvl");
    const scroll = msgEl.classList.contains("scroll");
    const vertical = msgEl.classList.contains("vertical") && !msgEl.classList.contains("balloon");
    const balloon = msgEl.classList.contains("balloon");
    const textEl = msgEl.querySelector(".text");
    let textBox = null;
    let glyphBounds = null;
    let lastNvlPageBox = null;
    let scrollOverflowX = 0;
    let scrollOverflowY = 0;
    if (textEl instanceof HTMLElement && isVisible(textEl)) {
      const tr = textEl.getBoundingClientRect();
      const tcs = getComputedStyle(textEl);
      const tzx = textEl.offsetWidth > 0 ? ((tr.width / scaleX) / textEl.offsetWidth) || 1 : mm.zx;
      const tzy = textEl.offsetHeight > 0 ? ((tr.height / scaleY) / textEl.offsetHeight) || 1 : mm.zy;
      textBox = toBox(tr);
      if (tcs.overflowX !== "visible" && textEl.clientWidth > 0) scrollOverflowX = Math.max(0, (textEl.scrollWidth - textEl.clientWidth) * tzx);
      if (tcs.overflowY !== "visible" && textEl.clientHeight > 0) scrollOverflowY = Math.max(0, (textEl.scrollHeight - textEl.clientHeight) * tzy);
      const nvlPages = [...textEl.querySelectorAll(".nvl-page")].filter(isVisible);
      const activeScope = nvl && nvlPages.length > 0 ? nvlPages[nvlPages.length - 1] : textEl;
      if (nvl && nvlPages.length > 0) lastNvlPageBox = toBox(nvlPages[nvlPages.length - 1].getBoundingClientRect());
      const glyphEls = [...activeScope.querySelectorAll(".ch, .ruby, .nvl-name, img")].filter((e) => isVisible(e) && !e.classList.contains("rt"));
      glyphBounds = glyphEls.length > 0 ? union(glyphEls.map((e) => e.getBoundingClientRect())) : rangeBox(activeScope);
      for (const rb of activeScope.querySelectorAll(".ruby")) {
        if (!isVisible(rb)) continue;
        const rtEl = rb.querySelector(":scope > .rt") || rb.querySelector(".rt");
        if (!(rtEl instanceof HTMLElement) || !isVisible(rtEl)) continue;
        const rubyText = (rtEl.textContent || "").trim();
        if (!rubyText) continue;
        rubies.push({
          base: plainText(rb),
          ruby: rubyText,
          baseBox: toBox(rb.getBoundingClientRect()),
          rtBox: toBox(rtEl.getBoundingClientRect()),
        });
      }
    }
    message = {
      box: mm.box,
      innerBox: mm.innerBox,
      contentBox: mm.contentBox,
      textBox,
      glyphBounds,
      lastNvlPageBox,
      scrollOverflowX,
      scrollOverflowY,
      scroll,
      nvl,
      vertical,
      balloon,
      excerpt: plainText(nvl && textEl ? textEl.querySelector(".nvl-page:last-of-type") || textEl : textEl),
    };
    const nameEl = msgEl.querySelector(".name");
    if (nameEl instanceof HTMLElement && !nameEl.classList.contains("is-empty") && isVisible(nameEl)) {
      const nmText = plainText(nameEl);
      if (nmText) {
        const nm = boxMetrics(nameEl);
        name = {
          text: nmText,
          box: nm.box,
          innerBox: nm.innerBox,
          textBounds: rangeBox(nameEl),
          scrollOverflowX: nm.cs.overflowX !== "visible" && nameEl.clientWidth > 0 ? Math.max(0, (nameEl.scrollWidth - nameEl.clientWidth) * nm.zx) : 0,
          scrollOverflowY: nm.cs.overflowY !== "visible" && nameEl.clientHeight > 0 ? Math.max(0, (nameEl.scrollHeight - nameEl.clientHeight) * nm.zy) : 0,
        };
      }
    }
  }

  let choices = null;
  const choicesEl = stage.querySelector(".choices");
  if (choicesEl instanceof HTMLElement) {
    const btns = [...choicesEl.querySelectorAll("button")].filter((b) => isVisible(b) && !b.classList.contains("is-done"));
    if (btns.length > 0) {
      choices = {
        inline: choicesEl.classList.contains("choice-inline"),
        buttons: btns.map((btn) => {
          const bm = boxMetrics(btn);
          const label = (plainText(btn) || btn.getAttribute("aria-label") || (btn.querySelector("img") && btn.querySelector("img").alt) || "").trim();
          return {
            text: label,
            box: bm.box,
            innerBox: bm.innerBox,
            contentBox: bm.contentBox,
            textBounds: rangeBox(btn),
            scrollOverflowX: btn.clientWidth > 0 ? Math.max(0, (btn.scrollWidth - btn.clientWidth) * bm.zx) : 0,
            scrollOverflowY: btn.clientHeight > 0 ? Math.max(0, (btn.scrollHeight - btn.clientHeight) * bm.zy) : 0,
          };
        }),
      };
    }
  }

  const rawTextLen = ((stage.querySelector(".message .text") && stage.querySelector(".message .text").textContent) || "").length;
  const mode = l.screen ? l.screen().mode : "game";
  const sig = [l.pages(), at ? at.file + ":" + at.line : "", choosing ? "c" : "p", rawTextLen, mode].join(":");
  return {
    stage: { width: sw, height: sh },
    at,
    choosing,
    ended: Boolean(l.ended),
    mode,
    pages: l.pages(),
    sig,
    message,
    name,
    rubies,
    choices,
  };
})()`;

export interface OverflowReport {
  scope: { start: "scene-defaults"; followsChoices: false; pageLimit: number | null; filter: string | null };
  stoppedAtChoices: { language: string; scene: string; at: PageLayoutSnapshot["at"] }[];
  ok: boolean;
  languages: string[];
  scenes: number;
  pages: number;
  issues: OverflowIssue[];
  failed?: { language: string; scene: string; error: string }[];
}

const SETTLE_SOURCE = `(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  for (const a of document.getAnimations()) {
    try {
      a.finish();
    } catch {
      // 無限に繰り返すアニメーションは一時停止にする
      a.pause();
    }
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
})()`;

async function settleLayout(page: Page): Promise<void> {
  await page
    .waitForFunction(() => window.__liminalia?.shotReady?.() !== false, null, { timeout: 15_000 })
    .catch(() => {
      // shotReady 待機がタイムアウトした場合も現在の描画状態でレイアウト計測を続行する
    });
  await page.evaluate(SETTLE_SOURCE);
}

/**
 * lim overflow [プロジェクト] [--language 言語,…] [--pages N] [--only 文字] [--json] [--github] [--lang en]
 * フローチャートの全シーンを指定した言語（省くと liminalia.json のすべての言語）で描画し、メッセージウィンドウ、名前欄、選択肢のはみ出しと、
 * ルビの重なりを検出する。問題があれば終了コード 1。
 */
export async function runOverflow(dirArg: string, o: OverflowOptions = {}): Promise<boolean> {
  const en = o.lang === "en";
  const project = loadProject(dirArg);
  const { languages, passQuery } = resolveOverflowLanguages(project.config.languages, o.languages, en ? "en" : "ja");
  const flow = await projectFlow(project);
  const scenes = flow.scenes.filter((s) => s.anchor && (!o.only || s.id.includes(o.only)));
  const sceneAnchors = new Set(flow.scenes.flatMap((s) => (s.anchor ? [`${s.anchor.file}:${s.anchor.line}`] : [])));

  const { server, gameUrl: url } = await startPlayerServer(project, 0, true);
  const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  const issues: OverflowIssue[] = [];
  const issueKeys = new Set<string>();
  const failed: { language: string; scene: string; error: string }[] = [];
  const stoppedAtChoices: OverflowReport["stoppedAtChoices"] = [];
  let checkedPages = 0;

  try {
    const page = await browser.newPage({ viewport: { width: project.screen.width, height: project.screen.height } });
    await page.addInitScript(FAST_SOURCE);

    for (const language of languages) {
      const seenSigs = new Set<string>();
      const langParam = passQuery ? `&lang=${encodeURIComponent(language)}` : "";
      for (const [i, scene] of scenes.entries()) {
        if (!o.json) {
          writeProgress(
            en
              ? `Checking [${language}] ${i + 1} / ${scenes.length} ${scene.id.slice(0, 40).padEnd(40)}`
              : `確認中 [${language}] ${i + 1} / ${scenes.length} ${scene.id.slice(0, 40).padEnd(40)}`,
          );
        }
        const maxSteps = o.pages !== undefined ? Math.max(1, o.pages * 3) : Math.max(12, scene.pages * 4 + 4);
        const startAnchor = scene.anchor ? `${scene.anchor.file}:${scene.anchor.line}` : "";
        try {
          await page.goto(`${url}?start=${encodeURIComponent(scene.id)}&autostart=1&autoplay=1${langParam}`);
          await page.waitForFunction(() => !!window.__liminalia?.system, null, { timeout: 30_000 });
          await page.evaluate(() => window.__liminalia!.system.updateSettings?.({ reduceShake: true, reduceFlash: true, textSpeed: 0 }));

          let prevSig = "";
          for (let step = 1; step <= maxSteps; step++) {
            if (step > 1) {
              const done = await page.evaluate(() => {
                const l = window.__liminalia!;
                return l.ended || l.screen().mode === "title" || l.system.status?.choosing === true;
              });
              if (done) break;
              await page.evaluate(() => window.__liminalia!.host.advance());
            }
            await page.waitForFunction(
              (prev) => {
                const l = window.__liminalia;
                if (!l) return false;
                if (l.ended || l.screen().mode === "title" || l.system.status?.choosing === true) return true;
                if (!l.host.waiting) return false;
                const rt = l.runtime();
                const at = rt && rt.at ? `${rt.at.file}:${rt.at.line}` : "";
                const len = (document.querySelector(".message .text")?.textContent ?? "").length;
                const mode = l.screen().mode;
                return `${l.pages()}:${at}:p:${len}:${mode}` !== prev;
              },
              prevSig,
              { timeout: 15_000 },
            );

            await settleLayout(page);
            const snap = (await page.evaluate(PROBE_LAYOUT_SOURCE)) as PageLayoutSnapshot | null;
            if (!snap) break;
            prevSig = snap.sig;
            if (o.pages !== undefined && snap.pages > o.pages && !snap.choosing) break;
            if ((snap.ended || snap.mode === "title") && !snap.choosing && step > 1) break;

            const loc = snap.at ? `${snap.at.file}:${snap.at.line}` : "";
            // 次のシーンの開始行へ到達した場合は、そのシーン側のチェックに任せて打ち切る
            if (step > 1 && o.pages === undefined && !snap.choosing && loc && loc !== startAnchor && sceneAnchors.has(loc)) {
              break;
            }

            const stateKey = `${loc}:${snap.choosing ? "c" : "p"}:${snap.message?.excerpt ?? ""}`;
            if (!seenSigs.has(stateKey)) {
              seenSigs.add(stateKey);
              checkedPages++;
              for (const issue of detectLayoutIssues(snap, { language, scene: scene.id, ...(en ? { lang: "en" as const } : {}) })) {
                const dedup = `${issue.language}\u0000${issue.kind}\u0000${issue.file}:${issue.line}\u0000${issue.excerpt}`;
                if (issueKeys.has(dedup)) continue;
                issueKeys.add(dedup);
                issues.push(issue);
              }
            }
            if (snap.choosing) stoppedAtChoices.push({ language, scene: scene.id, at: snap.at });
            if (snap.choosing || snap.ended || snap.mode === "title") break;
          }
        } catch (e) {
          failed.push({ language, scene: scene.id, error: e instanceof Error ? (e.message.split("\n")[0] ?? e.message) : String(e) });
        }
      }
    }
    if (!o.json && scenes.length > 0) process.stdout.write("\n");
  } finally {
    await browser.close();
    await server.close();
  }

  const ok = issues.length === 0 && failed.length === 0;
  if (o.json) {
    const report: OverflowReport = {
      scope: { start: "scene-defaults", followsChoices: false, pageLimit: o.pages ?? null, filter: o.only ?? null },
      stoppedAtChoices,
      ok,
      languages,
      scenes: scenes.length,
      pages: checkedPages,
      issues,
      ...(failed.length > 0 ? { failed } : {}),
    };
    console.log(JSON.stringify(report, null, 2));
    return ok;
  }

  console.log(en
    ? "Each scene starts with default variables. Other branches and pages after a choice may be unchecked."
    : "各シーンを初期値で検査しました。別の条件分岐や選択肢の先には未検査のページがあり得ます。");
  for (const { language, scene, at } of stoppedAtChoices) {
    const where = at ? `${at.file}.lim:${at.line}` : scene;
    console.log(en ? `[${language}] ${where} Stopped at choice` : `[${language}] ${where} 選択肢で検査終了`);
  }
  if (o.github) {
    for (const issue of issues) {
      const file = issue.file ? relative(process.cwd(), join(project.paths.scenario, `${issue.file}.lim`)) : "liminalia.json";
      const d: Diagnostic = {
        code: issue.kind,
        severity: "error",
        file: issue.file || "liminalia.json",
        line: issue.line,
        message: `[${issue.language}] ${issue.message}`,
      };
      console.log(githubAnnotation(d, file, `lim overflow ${issue.kind}`));
    }
  }

  for (const f of failed) {
    console.log(
      en
        ? `Could not check scene [${f.language}] ${f.scene} (${f.error})`
        : `確認できなかったシーン [${f.language}] ${f.scene}（${f.error}）`,
    );
  }

  if (issues.length > 0) {
    console.log(
      en
        ? `Found ${countEn(issues.length, "layout issue")} (${countEn(languages.length, "language")}, ${countEn(scenes.length, "scene")}, ${countEn(checkedPages, "page")})`
        : `はみ出しまたは重なりが見つかりました: ${issues.length} 件（${languages.length} 言語、${scenes.length} シーン、${checkedPages} ページ）`,
    );
    for (const issue of issues) {
      const where = issue.file ? `${issue.file}.lim:${issue.line}` : issue.scene;
      console.log(`  [${issue.language}] ${where} [${issue.kind}] ${issue.message}`);
    }
  } else if (failed.length === 0) {
    console.log(
      en
        ? `No text overflow or ruby overlap found on checked pages (${countEn(languages.length, "language")}, ${countEn(scenes.length, "scene")}, ${countEn(checkedPages, "page")})`
        : `検査したページには、はみ出しやルビの重なりはありません（${languages.length} 言語、${scenes.length} シーン、${checkedPages} ページ）`,
    );
  }
  return ok;
}
