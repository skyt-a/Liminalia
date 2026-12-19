/**
 * 日本語 HTML ページの本文に文節区切りの改行許可位置（<wbr>）を挿入するビルド後処理スクリプト（`astro build` と検索インデックス生成の後に実行）。
 * CSS の `word-break: auto-phrase` は Chromium 系のみ対応で、Safari 等では単語の途中で不自然に行折り返しが発生する。
 * site.css で `word-break: keep-all` を指定したうえで、本スクリプトが挿入した <wbr> の位置でのみ折り返させる。
 *
 * 区切り位置は Intl.Segmenter（ICU 辞書）の単語分割結果から判定する。助詞・助動詞などひらがなのみのセグメントの直後で、
 * かつ次のセグメントが漢字・カタカナ・英数字・開き括弧で始まる箇所にのみ <wbr> を入れる（例: 「画面の｜スクリーンショット付きで」）。
 * 漢字やカタカナが連続する複合語や送り仮名の途中には挿入しない。
 * <code>、<pre>、<script> 等の内部や HTML 属性値、および日本語以外のページ（lang !== "ja"）は変更しない。
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const segmenter = new Intl.Segmenter("ja", { granularity: "word" });

const HIRAGANA_ONLY = /^[\p{Script=Hiragana}ー]+$/u;
const STARTS_WORD = /^[\p{Script=Han}\p{Script=Katakana}A-Za-z0-9「『（(［\[]/u;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
/** テキスト変換を行わずスキップする HTML 要素名。 */
const SKIP = new Set(["script", "style", "pre", "code", "kbd", "samp", "textarea", "title", "svg", "math", "option", "select", "noscript", "template", "head"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|#39|apos|nbsp);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k === "amp") return "&";
  if (k === "lt") return "<";
  if (k === "gt") return ">";
  if (k === "quot") return '"';
  if (k === "apos" || k === "#39") return "'";
  if (k === "nbsp") return " ";
  return String.fromCodePoint(k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
});
const encode = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");

/**
 * 単一のテキストノード相当文字列に <wbr> を挿入して返す。
 * before には直前のテキスト末尾のセグメント（インライン要素境界を跨いで続く文節の判定用）を渡し、戻り値の tail に今回の末尾セグメントを返す。
 */
export function breakPhrases(raw, before = "") {
  if (!JAPANESE.test(raw)) return { html: raw, tail: /\S$/.test(raw) ? raw.slice(-1) : "" };
  const words = [...segmenter.segment(decode(raw))].map((s) => s.segment);
  let out = "";
  let changed = false;
  for (let i = 0; i < words.length; i++) {
    const prev = i === 0 ? before : words[i - 1];
    if (prev && HIRAGANA_ONLY.test(prev) && STARTS_WORD.test(words[i])) {
      out += "<wbr>";
      changed = true;
    }
    out += encode(words[i]);
  }
  return { html: changed ? out : raw, tail: words.at(-1) ?? "" };
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[!/?]?[a-zA-Z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/g;

/** HTML 文書全体の本文テキストに文節区切りの <wbr> を挿入する。 */
export function addPhraseBreaks(html) {
  let out = "";
  let last = 0;
  const stack = [];
  let tail = "";
  const text = (s) => {
    if (stack.length > 0 || s === "") return s;
    const r = breakPhrases(s, tail);
    tail = r.tail;
    return r.html;
  };
  for (const m of html.matchAll(TOKEN)) {
    out += text(html.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
    const tag = /^<(\/?)([a-zA-Z][\w-]*)/.exec(m[0]);
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    if (!SKIP.has(name) || VOID.has(name)) continue;
    if (tag[1]) {
      const at = stack.lastIndexOf(name);
      if (at >= 0) stack.length = at;
    } else if (!m[0].endsWith("/>")) stack.push(name);
  }
  return out + text(html.slice(last));
}

function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name.endsWith(".html")) yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let pages = 0;
  for (const file of htmlFiles(dist)) {
    const html = readFileSync(file, "utf8");
    if (!/<html[^>]*\slang="ja"/.test(html)) continue;
    const next = addPhraseBreaks(html);
    if (next !== html) {
      writeFileSync(file, next);
      pages++;
    }
  }
  console.log(`文節の切れ目: ${pages} ページ`);
}
