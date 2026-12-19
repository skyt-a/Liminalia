/**
 * トップページのインタラクティブデモ「触れる Studio」用の DOM・CSS スナップショットを生成する。
 * チュートリアル完成版プロジェクトで実物の Studio を起動し、シナリオ画面（サイドレール、トップバー、エディタ、プレビュー）の DOM と
 * 適用される CSS ルールのみを抽出して public/studio-mock/<言語>.json に出力する。参照画像は public/studio-mock/img/ に保存する。
 * チェック画面（意図的なエラーを3件入れたシナリオ）も同様にスナップショット化し、public/studio-mock/check-<言語>.json に出力する。
 * トップページ（src/components/Home.astro と src/scripts/studio-mock.ts）はこの JSON を読み込んで軽量に動作再現する。
 * Studio 本体の UI が変わった際は、このスクリプトを再実行するだけでデモ表示も追従できる（pnpm run shots の studio-snapshot）。
 *
 *   pnpm exec tsx site/scripts/studio-snapshot.ts [--lang en]
 *
 * 出力 JSON の構成:
 * - css: 抽出した CSS ルール（.sm 配下にのみ効くようセレクタをスコープ化）と使用中の CSS 変数定義。
 *   ビューポート依存の単位（vh / vw）や幅条件の @media は、キャプチャ時のサイズ（1280×760）で固定値に展開する。
 * - shell: Studio 画面の HTML（非表示要素は除外し、プレビュー用 iframe は .sm-stage の空コンテナに置換）。
 * - rows: 各行番号に対応する背景・立ち絵表情・話者・本文のスナップショット（行クリック時のプレビュー更新用）。
 * - poster: 読み込み完了前や JS 無効時に表示する静止画 WebP のパス。
 *
 * インタラクティブに書き換える要素には data-mock 属性（行番号は data-line、立ち絵差分名は expr、プレビュー行は line、
 * 右ペインの差分名と顔サムネイルは chara-sub / chara-face、テストプレイボタンは play、問題件数は count）を付与し、
 * スクロール済みコンテナには初期スクロール位置（data-mock-scroll="top,left"）を記録する。
 *
 * 開発サーバーのポートは 5890 以降の空きポートを使用する。
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { baseProject } from "./shots/howto.ts";
import { SITE, Studio, stuckShot } from "./shots/lib.ts";
import type { Lang } from "./shots/story.ts";

const args = process.argv.slice(2);
const LANG: Lang = args.includes("--lang") && args[args.indexOf("--lang") + 1] === "en" ? "en" : "ja";
const OUT = join(SITE, "public/studio-mock");
/** スナップショット取得時の基準ビューポートサイズ（トップページ上ではコンテナ幅に合わせて縮小表示する）。 */
const SIZE = { width: 1280, height: 760 };
/** 立ち絵の表情（チュートリアルの栞）。 */
const EXPRS = ["normal", "smile", "surprised", "think", "trouble"];
/** 初期 DOM 上に存在しなくても CSS 抽出対象に含める状態クラス（クリック等の操作で後から付与されるクラス）。 */
const STATES = ["on", "cm-activeLine", "cm-activeLineGutter", "cm-focused"];

interface Row {
  line: number;
  kind: "prose" | "say" | "choice" | "cue";
  text: string;
  speaker: string;
  bg: string;
  expr: string;
}

/** シナリオを先頭から走査し、各行時点での背景・立ち絵表情・話者・本文のテーブルを作成する。 */
function rowsOf(source: string, speaker: string): Row[] {
  const rows: Row[] = [];
  let bg = "";
  let expr = "";
  source.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    const at = i + 1;
    const [head, ...rest] = line.split(/\s+/);
    if (head === "@bg" || head === "@scene-change") {
      bg = rest[0] ?? bg;
      if (head === "@scene-change") expr = "";
    }
    else if (head === "@chara") expr = rest[1] ?? expr;
    else if (line.startsWith("@") || line.startsWith("#") || line.startsWith("//") || line.startsWith("-") || line === "") return;
    else {
      const say = line.startsWith(speaker);
      const text = say ? line.slice(speaker.length).trim() : line.replace(/^　/, "");
      rows.push({ line: at, kind: say ? "say" : "prose", text, speaker: say ? speaker : "", bg, expr });
      return;
    }
    rows.push({ line: at, kind: "cue", text: line, speaker: "", bg, expr });
  });
  return rows;
}

/** チュートリアル完成版プロジェクトから、未使用話者の警告が出る追加サンプルキャラクターを除いた一時プロジェクトを作成する。 */
function project(): string {
  const dir = baseProject(LANG);
  const file = join(dir, "cast.json");
  const cast = JSON.parse(readFileSync(file, "utf8")) as { speakers: string[]; cast: Record<string, unknown> };
  for (const id of ["アカリ", "ソウ", "Akari", "Sou"]) delete cast.cast[id];
  cast.speakers = cast.speakers.filter((x) => x in cast.cast);
  writeFileSync(file, `${JSON.stringify(cast, null, 2)}\n`);
  return dir;
}

interface Taken {
  html: string;
  css: string;
  urls: string[];
  found: string[];
}

/** root 要素配下の可視 DOM と、そこに適用される CSS ルール・CSS 変数・画像 URL 一覧を抽出する。 */
function take(s: Studio, root: string): Promise<Taken> {
  return s.page.evaluate(
    ({ root: rootSel, states, exprs, size }) => {
      const root = document.querySelector(rootSel)!;
      const found: string[] = [];
      // ---- インタラクティブ操作用の data-mock 属性付与（CodeMirror の再描画で消える前にクローンする） ----
      type View = { posAtDOM(n: Node): number; state: { doc: { lineAt(p: number): { number: number } } } };
      const view = (window as unknown as { __liminaliaStudioApp?: { debug?: { editor?: { view?: View } } } }).__liminaliaStudioApp?.debug?.editor?.view;
      for (const el of root.querySelectorAll<HTMLElement>(".cm-content > .cm-line")) {
        try {
          if (view) el.dataset.line = String(view.state.doc.lineAt(view.posAtDOM(el)).number);
        } catch {
          // CodeMirror のドキュメント位置を解決できない装飾行などはスキップする
        }
        if ((el.textContent ?? "").trim().startsWith("@chara")) {
          for (const span of el.querySelectorAll<HTMLElement>("span")) {
            if (span.children.length === 0 && exprs.includes((span.textContent ?? "").trim())) span.dataset.mock = "expr";
          }
        }
      }
      for (const el of root.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")) {
        const n = Number((el.textContent ?? "").trim());
        if (n > 0 && el.style.visibility !== "hidden") el.dataset.line = String(n);
      }
      const leaves = (sel: string) => [...root.querySelectorAll<HTMLElement>(`${sel} *`)].filter((el) => el.children.length === 0);
      const lineLabel = leaves("aside.right").find((el) => /^(\d+ 行目|Line \d+)$/.test((el.textContent ?? "").trim()));
      if (lineLabel) lineLabel.dataset.mock = "line";
      const sub = leaves("aside.right").find((el) => new RegExp(`^(${exprs.join("|")})(\\s|$)`).test((el.textContent ?? "").trim()));
      if (sub) {
        sub.dataset.mock = "chara-sub";
        // 同じインスペクタ行内の顔サムネイル要素（img または background-image 付き要素）を探す
        for (let box: HTMLElement | null = sub.parentElement, depth = 0; box && depth < 4; box = box.parentElement, depth++) {
          const face = [...box.querySelectorAll<HTMLElement>(".face, img, [style*='url(']")].find((f) => f.classList.contains("face") || /characters/.test(f.getAttribute("src") ?? f.getAttribute("style") ?? ""));
          if (face) {
            face.dataset.mock = "chara-face";
            break;
          }
        }
      }
      const play = root.querySelector<HTMLElement>(".topbar-play");
      if (play) play.dataset.mock = "play";
      for (const [k, v] of [["line", lineLabel], ["chara-sub", sub], ["chara-face", root.querySelector("[data-mock='chara-face']")], ["play", play]] as const) found.push(`${k}: ${v ? `${v.tagName.toLowerCase()}.${[...v.classList].join(".")} "${(v.textContent ?? "").trim().slice(0, 20)}"` : "なし"}`);
      found.push(`expr: ${root.querySelectorAll("[data-mock='expr']").length}、行: ${root.querySelectorAll(".cm-line[data-line]").length}`);

      // ---- DOM クローンと不要要素の除去（非表示要素は除外する） ----
      for (const el of root.querySelectorAll("*")) if (getComputedStyle(el).display === "none") el.setAttribute("data-mock-drop", "");
      // 描画済みの canvas（エディタ右端のミニマップなど）は cloneNode すると内容が空になるため、Data URL の背景画像に変換して残す
      const drawn = [...root.querySelectorAll("canvas")].map((cv) => {
        try {
          return cv.width > 0 && cv.height > 0 ? cv.toDataURL("image/png") : "";
        } catch {
          return "";
        }
      });
      // スクロール位置が動いているコンテナ（エディタなど）は、モック表示時にも同じ位置を復元できるよう座標を記録する
      for (const el of root.querySelectorAll<HTMLElement>("*")) if (el.scrollTop > 0 || el.scrollLeft > 0) el.dataset.mockScroll = `${Math.round(el.scrollTop)},${Math.round(el.scrollLeft)}`;
      const c = root.cloneNode(true) as Element;
      for (const el of root.querySelectorAll("[data-mock-scroll]")) el.removeAttribute("data-mock-scroll");
      c.querySelectorAll<HTMLCanvasElement>("canvas").forEach((cv, i) => {
        if (drawn[i]) cv.style.background = `url("${drawn[i]}") 0 0 / 100% 100% no-repeat`;
      });
      for (const el of root.querySelectorAll("[data-mock-drop]")) el.removeAttribute("data-mock-drop");
      // トースト通知（「修正しました」「元に戻す」など）やカーソル・選択レイヤーも除外する
      for (const x of c.querySelectorAll("[data-mock-drop], script, template, .cm-cursorLayer, .cm-selectionLayer, .cm-announced, [aria-live]:empty, .notice, .notice-kept")) x.remove();
      for (const f of c.querySelectorAll("iframe")) {
        const box = document.createElement("div");
        box.className = "sm-stage";
        f.replaceWith(box);
      }
      // ホストページの見出し構造や ID と衝突する属性、および直接編集できてしまう contenteditable 属性を除去する
      for (const el of c.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");
      for (const el of c.querySelectorAll("[id]")) el.removeAttribute("id");

      // ---- 参照画像 URL の収集（img[src] とインライン style の background-image） ----
      const urls = new Set<string>();
      for (const img of c.querySelectorAll("img")) {
        const src = img.getAttribute("src");
        if (src) urls.add(new URL(src, location.href).href);
        img.removeAttribute("srcset");
      }
      for (const el of c.querySelectorAll<HTMLElement>("[style*='url(']")) for (const m of el.style.cssText.matchAll(/url\("?([^")]+)"?\)/g)) if (!/^(blob|data):/.test(m[1]!)) urls.add(new URL(m[1]!, location.href).href);

      // ---- CSS 抽出: クローンした DOM 内のクラスとタグのみで構成されるルールを選別する ----
      const classes = new Set<string>(states);
      const tags = new Set<string>(["html", "body"]);
      for (const el of [c, ...c.querySelectorAll("*")]) {
        el.classList.forEach((k) => classes.add(k));
        tags.add(el.tagName.toLowerCase());
      }
      const usable = (sel: string) => {
        if (/#[\w-]/.test(sel.replace(/\[[^\]]*\]/g, ""))) return false;
        const bare = sel.replace(/::?[\w-]+(\([^)]*\))?/g, " ").replace(/\[[^\]]*\]/g, " ");
        for (const m of bare.matchAll(/\.([\w-]+)/g)) if (!classes.has(m[1]!)) return false;
        for (const m of bare.matchAll(/(?:^|[\s>+~(])([a-z][a-z0-9]*)/g)) if (!tags.has(m[1]!) && m[1] !== "not") return false;
        return true;
      };
      const scope = (sel: string) => {
        const t = sel.trim();
        if (/^(:root|html|body)\b/.test(t)) return t.replace(/^(:root|html|body)/, ".sm");
        return `.sm ${t}`;
      };
      // ビューポート基準の単位（vh / vw / vmin / vmax）はキャプチャ時のピクセル値に固定し、
      // ページ内埋め込みで崩れる background-attachment: fixed は scroll に置き換える
      const fix = (css: string) =>
        css.replace(/background-attachment: fixed/g, "background-attachment: scroll").replace(/(-?\d*\.?\d+)(?:d|s|l)?(vh|vw|vmin|vmax)\b/g, (_, n: string, u: string) => {
          const per = u === "vh" ? size.height : u === "vw" ? size.width : u === "vmin" ? Math.min(size.width, size.height) : Math.max(size.width, size.height);
          return `${Math.round(Number(n) * per) / 100}px`;
        });
      // CSS 変数を含むショートハンド宣言（background: var(--a) など）に個別プロパティを重ねたルールは CSSOM 経由だと値が空になるため、
      // 該当ルールは元のスタイルシート文字列（開発サーバーが挿入した <style> のテキスト）から宣言ブロックを直接抽出する
      const SHORT = ["background", "border", "border-top", "border-right", "border-bottom", "border-left", "border-color", "border-width", "border-style", "border-radius", "margin", "padding", "font", "transition", "animation", "inset", "flex", "grid-template", "grid-area", "grid-row", "grid-column", "gap", "outline", "list-style", "text-decoration", "mask", "overflow", "place-items", "place-content"];
      const sources = new Map<CSSStyleSheet, string>();
      const raw = (rule: CSSStyleRule): string | null => {
        const sheet = rule.parentStyleSheet;
        if (!sheet) return null;
        let text = sources.get(sheet);
        if (text === undefined) {
          text = (sheet.ownerNode?.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ");
          sources.set(sheet, text);
        }
        const head = `${rule.selectorText.replace(/\s+/g, " ")} {`;
        for (let at = text.indexOf(head); at >= 0; at = text.indexOf(head, at + 1)) {
          const before = text.slice(0, at).trimEnd();
          if (before !== "" && !before.endsWith("}") && !before.endsWith("{") && !before.endsWith(";")) continue;
          let depth = 1;
          let i = at + head.length;
          for (; i < text.length && depth > 0; i++) {
            if (text[i] === "{") depth++;
            else if (text[i] === "}") depth--;
          }
          return text.slice(at + head.length, i - 1).trim();
        }
        return null;
      };
      const declarations = (st: CSSStyleDeclaration) => {
        const full: string[] = [];
        const empty: string[] = [];
        for (let i = 0; i < st.length; i++) {
          const name = st.item(i);
          const value = st.getPropertyValue(name);
          if (value === "") empty.push(name);
          else full.push(`${name}: ${value}${st.getPropertyPriority(name) ? " !important" : ""};`);
        }
        const shorts = SHORT.filter((sh) => st.getPropertyValue(sh) !== "" && empty.some((n) => n.startsWith(`${sh}-`)));
        return [...shorts.map((sh) => `${sh}: ${st.getPropertyValue(sh)};`), ...full].join(" ");
      };
      const bodyOf = (rule: CSSStyleRule) => (/(^|;\s*)[\w-]+: ;/.test(rule.style.cssText) ? (raw(rule) ?? declarations(rule.style)) : rule.style.cssText);
      const out: string[] = [];
      const used = new Set<string>();
      const keyframes = new Map<string, string>();
      const grab = (rules: CSSRuleList, sink: string[]) => {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule) {
            // トップページのモックはライトテーマ固定のため、ダークテーマ専用セレクタは除外する
            if (/\.dark\b|dark-theme|\[data-theme="?dark/.test(rule.selectorText)) continue;
            const list = rule.selectorText.split(/,(?![^(]*\))/).filter(usable);
            if (list.length === 0) continue;
            const body = bodyOf(rule);
            sink.push(`${list.map(scope).join(", ")} { ${fix(body)} }`);
            for (const m of body.matchAll(/var\((--[\w-]+)/g)) used.add(m[1]!);
            const anim = rule.style.animationName;
            if (anim) for (const a of anim.split(",")) used.add(`@${a.trim()}`);
          } else if (rule instanceof CSSMediaRule) {
            const cond = rule.conditionText;
            if (/prefers-color-scheme:\s*dark/.test(cond)) continue;
            // 画面サイズ条件の @media はキャプチャ時のビューポートサイズで評価して展開する（閲覧端末の画面幅でモック内部のレイアウトが崩れないようにする）
            if (/(width|height|aspect-ratio|orientation)/.test(cond) && !/prefers-|hover|pointer/.test(cond)) {
              if (matchMedia(cond).matches) grab(rule.cssRules, sink);
              continue;
            }
            const inner: string[] = [];
            grab(rule.cssRules, inner);
            if (inner.length) sink.push(`@media ${cond} { ${inner.join("\n")} }`);
          } else if (rule instanceof CSSSupportsRule) {
            const inner: string[] = [];
            grab(rule.cssRules, inner);
            if (inner.length) sink.push(`@supports ${rule.conditionText} { ${inner.join("\n")} }`);
          } else if (typeof CSSContainerRule !== "undefined" && rule instanceof CSSContainerRule) {
            const inner: string[] = [];
            grab(rule.cssRules, inner);
            if (inner.length) sink.push(`@container ${rule.conditionText} { ${inner.join("\n")} }`);
          } else if (rule instanceof CSSKeyframesRule) keyframes.set(rule.name, rule.cssText);
          else if (rule instanceof CSSLayerBlockRule) grab(rule.cssRules, sink);
        }
      };
      for (const sheet of document.styleSheets) {
        try {
          grab(sheet.cssRules, out);
        } catch {
          // クロスオリジン等で cssRules にアクセスできないスタイルシートは無視する
        }
      }
      // 要素のインライン style（パネル幅など）で参照されている CSS 変数も収集対象に加える
      for (const el of [c, ...c.querySelectorAll<HTMLElement>("[style]")]) for (const m of ((el as HTMLElement).style?.cssText ?? "").matchAll(/var\((--[\w-]+)/g)) used.add(m[1]!);
      // 参照されている CSS 変数（変数の値から間接参照される変数も含む）をライトテーマの計算値で解決する
      const rootStyle = getComputedStyle(document.documentElement);
      const vars: string[] = [];
      const seen = new Set<string>();
      const queue = [...used].filter((v) => v.startsWith("--"));
      while (queue.length) {
        const v = queue.shift()!;
        if (seen.has(v)) continue;
        seen.add(v);
        const value = rootStyle.getPropertyValue(v).trim();
        if (!value) continue;
        vars.push(`${v}: ${fix(value)};`);
        for (const m of value.matchAll(/var\((--[\w-]+)/g)) queue.push(m[1]!);
      }
      const frames = [...used].filter((v) => v.startsWith("@")).map((v) => keyframes.get(v.slice(1))).filter(Boolean);
      // クローン要素のインライン style 内のビューポート単位も固定ピクセル値に変換する
      for (const el of [c, ...c.querySelectorAll<HTMLElement>("[style]")]) {
        const st = (el as HTMLElement).getAttribute("style");
        if (st && /v(h|w|min|max)\b/.test(st)) (el as HTMLElement).setAttribute("style", fix(st));
      }
      return { html: c.outerHTML, css: `.sm { ${vars.join(" ")} }\n${out.join("\n")}\n${frames.join("\n")}`, urls: [...urls], found };
    },
    { root, states: STATES, exprs: EXPRS, size: SIZE },
  );
}

/** 参照画像をリサイズして public/studio-mock/img/ に WebP で保存し、元 URL から公開パスへの対応表を更新する。 */
async function copyImages(s: Studio, urls: Iterable<string>, images: Map<string, string>): Promise<void> {
  for (const url of urls) {
    if (images.has(url)) continue;
    const res = await s.page.request.get(url).catch(() => null);
    if (!res?.ok()) continue;
    const body = await res.body();
    const name = `${createHash("sha1").update(body).digest("hex").slice(0, 12)}.webp`;
    const meta = await sharp(body).metadata().catch(() => null);
    if (!meta) continue;
    // 立ち絵は顔サムネイルと縮小プレビューでしか使わないため最大幅 512px、背景とプロジェクト画像は最大幅 640px に縮小する
    await sharp(body).resize({ width: Math.min(meta.width ?? 640, url.includes("characters") ? 512 : 640) }).webp({ quality: 78 }).toFile(join(OUT, "img", name));
    images.set(url, `/studio-mock/img/${name}`);
  }
}

function relink(html: string, images: Map<string, string>): string {
  let out = html;
  for (const [from, to] of images) {
    const u = new URL(from);
    const path = u.pathname + u.search;
    for (const v of [from, from.replace(/&/g, "&amp;"), path, path.replace(/&/g, "&amp;"), decodeURI(path), decodeURI(path).replace(/&/g, "&amp;")]) out = out.split(v).join(to);
  }
  return out;
}

/** AI パネルを閉じて、デモ上でエディタ・プレビュー・チェック画面を広く表示できるようにする。 */
async function closeAi(s: Studio): Promise<void> {
  // シナリオ画面では左ドック、その他の画面では右サイドパネルとして AI パネルが配置されている
  for (const sel of ["aside.ai-dock button.panel-close", "aside.ai-side button.ai-side-close"]) {
    const close = s.page.locator(sel).first();
    if (await close.isVisible().catch(() => false)) await close.click();
  }
  await s.page.waitForTimeout(800);
}

/** 抽出対象 DOM の要素階層アウトライン（タグ・クラス・先頭テキスト）をデバッグ確認用に文字列化する。 */
function outline(s: Studio, root: string): Promise<string> {
  return s.page.evaluate((rootSel) => {
    const lines: string[] = [];
    const walk = (el: Element, depth: number) => {
      if (depth > 14 || getComputedStyle(el).display === "none" || el.closest(".cm-content, svg")) return;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent?.trim()).join("").slice(0, 40);
      const attrs = ["data-mock", "data-kind", "data-category", "data-severity", "data-count", "aria-label", "title"].map((a) => (el.getAttribute(a) ? ` ${a}="${el.getAttribute(a)!.slice(0, 30)}"` : "")).join("");
      lines.push(`${"  ".repeat(depth)}${el.tagName.toLowerCase()}${el.classList.length ? `.${[...el.classList].join(".")}` : ""}${attrs}${own ? ` "${own}"` : ""}`);
      for (const c of el.children) walk(c, depth + 1);
    };
    walk(document.querySelector(rootSel)!, 0);
    return lines.join("\n");
  }, root);
}

const dir = project();
const speaker = { ja: "栞", en: "Shiori" }[LANG];
const images = new Map<string, string>();
mkdirSync(join(OUT, "img"), { recursive: true });

// ---- シナリオ画面のスナップショット取得 ----
let s = await Studio.launch(dir, 5890, LANG);
const source0 = s.scenario();
try {
  await s.page.setViewportSize(SIZE);
  s.page.setDefaultNavigationTimeout(120_000);
  await s.open();
  await s.code();
  await closeAi(s);
  const st = { ja: "わたしは栞。", en: "I'm Shiori." }[LANG];
  await s.select(st);
  await s.page.mouse.move(2, SIZE.height - 2);
  await s.page.waitForTimeout(3000);
  await sharp(await s.page.screenshot({ type: "png" })).webp({ quality: 82 }).toFile(join(OUT, `${LANG}.webp`));

  // 仮想スクロールで省略されないよう一時的にビューポート高を広げて末尾行まで DOM に描画させ、CSS 変換基準は SIZE のままにする
  await s.page.setViewportSize({ width: SIZE.width, height: SIZE.height + 720 });
  await s.page.locator(".cm-content .cm-line", { hasText: /帰り道、借りた|On the way home/ }).waitFor({ state: "attached" });
  await s.page.addScriptTag({ content: "window.__name = (f) => f;" });
  const desk = await take(s, ".studio");
  console.log(`  見つけた印: ${desk.found.join("、")}`);
  if (process.env.SNAPSHOT_OUTLINE) writeFileSync(`${process.env.SNAPSHOT_OUTLINE}/desk-${LANG}.txt`, await outline(s, ".studio"));
  await copyImages(s, desk.urls, images);
  // 行クリックで表情を切り替えた際に使用する全差分の立ち絵画像も保存する（右ペインの顔表示とプレビュー画面用）
  const folder = LANG === "en" ? "Shiori" : "栞";
  const faces: Record<string, string> = {};
  for (const expr of EXPRS) {
    const url = new URL(`assets/characters/${encodeURIComponent(folder)}/${expr}.webp`, s.url).href;
    await copyImages(s, [url], images);
    const to = images.get(url);
    if (to) faces[expr] = to;
  }
  const rows = rowsOf(source0, speaker);
  const backgroundUrls = new Map(
    [...new Set(rows.map((row) => row.bg).filter(Boolean))].map((name) => [name, new URL(`assets/backgrounds/${name}`, s.url).href]),
  );
  await copyImages(s, [...backgroundUrls.values()], images);
  // 右ペインの顔サムネイルは立ち絵から切り出した一時的な blob: URL になっているため、該当表情の立ち絵画像パスに差し替える
  const nowExpr = /data-mock="chara-sub">\s*(\w+)/.exec(desk.html)?.[1] ?? "";
  const shell = relink(desk.html, images).replace(/blob:[^"&)]+/g, faces[nowExpr] ?? faces.normal ?? "");
  const data = {
    css: desk.css,
    shell,
    rows,
    faces,
    backgrounds: Object.fromEntries([...backgroundUrls].map(([name, url]) => [name, images.get(url)])),
    speaker,
    poster: `/studio-mock/${LANG}.webp`,
    size: SIZE,
  };
  writeFileSync(join(OUT, `${LANG}.json`), JSON.stringify(data));
  console.log(`  studio-mock/${LANG}.json（${Math.round(JSON.stringify(data).length / 1024)} KB、CSS ${Math.round(data.css.length / 1024)} KB）`);
} catch (e) {
  await stuckShot(s, `studio-snapshot-${LANG}`);
  throw e;
} finally {
  await s.close();
}

// ---- チェック画面のスナップショット取得: 意図的なタイポを3件入れた状態で修正前と自動修正後の両方を記録する ----
const broken = source0
  .replace(`@chara ${speaker} smile`, `@chara ${speaker} simle`)
  .replace(`@chara ${speaker} surprised`, `@chara ${speaker} surprised time=400`)
  .replace("@jump #ending", "@jump #endng");
if (broken === source0) throw new Error("打ち間違いを入れられませんでした");
s.writeScenario(broken);
s = await Studio.launch(dir, 5890, LANG);
try {
  await s.page.setViewportSize(SIZE);
  s.page.setDefaultNavigationTimeout(120_000);
  await s.open();
  await s.view("チェック");
  await closeAi(s);
  const fixes = s.page.locator(".check-problems .diag-fix");
  await fixes.nth(2).waitFor({ timeout: 30_000 });
  if ((await fixes.count()) !== 3) throw new Error(`直すボタンが ${await fixes.count()} 個あります（3 個のはず）`);
  await s.page.mouse.move(2, SIZE.height - 2);
  await s.page.waitForTimeout(1500);
  await sharp(await s.page.screenshot({ type: "png" })).webp({ quality: 82 }).toFile(join(OUT, `check-${LANG}.webp`));
  await s.page.addScriptTag({ content: "window.__name = (f) => f;" });
  const before = await take(s, ".studio");
  if (process.env.SNAPSHOT_OUTLINE) writeFileSync(`${process.env.SNAPSHOT_OUTLINE}/check-${LANG}.txt`, await outline(s, ".studio"));
  // Studio UI 上で1件ずつ修正する。差分名と時間の誤りは「修正」ボタン、未定義ラベルはコンテキストメニューの置換を使う（「シーンを追加」ボタン側ではない）
  for (let left = 3; left > 0; left--) {
    const row = s.page.locator(".check-problems li.check-row").first();
    if ((await row.locator(".diag-fix").innerText()).trim() === s.t("修正", "check.fix")) await row.locator(".diag-fix").click();
    else {
      await row.locator(".diag-more").click();
      await s.page.locator(".ctx-menu .ctx-item", { hasText: "#ending" }).first().click();
    }
    await s.page.waitForFunction((n) => document.querySelectorAll(".check-problems .diag-fix").length < n, left, { timeout: 30_000 });
    await s.page.waitForTimeout(800);
  }
  // 修正操作によってシナリオ画面へ遷移していた場合はチェック画面へ戻す
  if (!(await s.page.locator(".check-clear").first().isVisible().catch(() => false))) {
    await s.view("チェック");
    await closeAi(s);
  }
  await s.page.locator(".check-clear").first().waitFor({ timeout: 30_000 });
  await s.page.mouse.move(2, SIZE.height - 2);
  await s.page.waitForTimeout(1500);
  if (process.env.SNAPSHOT_OUTLINE) await s.page.screenshot({ path: `${process.env.SNAPSHOT_OUTLINE}/check-clean-${LANG}.png` });
  await s.page.addScriptTag({ content: "window.__name = (f) => f;" });
  const after = await take(s, ".studio");
  if (process.env.SNAPSHOT_OUTLINE) writeFileSync(`${process.env.SNAPSHOT_OUTLINE}/check-clean-${LANG}.txt`, await outline(s, ".studio"));
  console.log(`  直した後の台本: ${s.scenario() === source0 ? "元と同じ" : "元と違う（ボタンで直した形）"}`);
  await copyImages(s, [...before.urls, ...after.urls], images);
  const check = { css: [...new Set(`${before.css}\n${after.css}`.split("\n"))].join("\n"), shell: relink(before.html, images), clean: relink(after.html, images), poster: `/studio-mock/check-${LANG}.webp`, size: SIZE };
  writeFileSync(join(OUT, `check-${LANG}.json`), JSON.stringify(check));
  console.log(`  studio-mock/check-${LANG}.json（${Math.round(JSON.stringify(check).length / 1024)} KB）、絵 ${images.size} 枚`);
} catch (e) {
  await stuckShot(s, `studio-snapshot-check-${LANG}`);
  throw e;
} finally {
  await s.close();
}
