/**
 * CSS 内の外部リソース参照（@import, url(), image-set() の文字列 URL）およびレガシーブラウザの危険な構文（expression(), -moz-binding）を、
 * CSS Syntax 仕様に準拠したトークン分割で検出・除去する（DOM 非依存）。
 * システム画面テンプレートのサニタイズ（@liminalia/web の safeCss）、lim check の template-unsafe 診断（screen-templates.ts）、
 * および @html 内の style 属性検査（@liminalia/std の web/html.ts と本パッケージ html.ts の html-external-url）で使用する。
 *
 * 単純な正規表現マッチでは漏れる以下のような記法も、ブラウザと同等の字句解釈によって確実に検出する:
 * - CSS エスケープ（\75rl( → url(、@\69mport → @import、url(\2f\2f host) → //host）
 * - url() を介さない文字列 URL 指定（image-set("…" 1x), -webkit-image-set()）
 * - クォート内の閉じ括弧や別種のクォート（url("…a).png")）
 * - 除去後に前後の文字列が連結して新たに出現する構文（@im@import x;port "…"）— cleanCss が収束するまで反復適用して防ぐ
 */

/** 検出された危険または外部参照の CSS 断片。start から end（排他）までを replace に置換すると無害化できる。 */
export interface CssHazard {
  start: number;
  end: number;
  /** 診断メッセージに表示する構文名（"@import", "url(…)", "image-set()", "expression()", "-moz-binding" など）。 */
  what: string;
  replace: string;
}

/** 引数の文字列リテラルを直接 URL として解釈する CSS 関数名の集合。内部で var() などの遅延評価関数を併用している場合も除去対象とする（将来的なブラウザ対応に備え image(), src() も含める）。 */
const STRING_URL_FUNCTIONS = new Set(["image-set", "-webkit-image-set", "image", "src"]);

const isHex = (c: string) => /^[0-9a-fA-F]$/.test(c);
const isNewline = (c: string | undefined) => c === "\n" || c === "\r" || c === "\f";
const isSpace = (c: string | undefined) => c === " " || c === "\t" || isNewline(c);
/** CSS 識別子（ident）に使用できる文字か判定する（英数字、ハイフン、アンダースコア、非 ASCII 文字）。 */
const isNameChar = (c: string | undefined) => c !== undefined && (/^[A-Za-z0-9_-]$/.test(c) || c.charCodeAt(0) >= 0x80);
/** インデックス i の "\\" が有効な CSS エスケープの開始か判定する（直後が改行でないこと）。 */
const escapeAt = (css: string, i: number) => css[i] === "\\" && !isNewline(css[i + 1]);

/** インデックス i の "\\" から始まる CSS エスケープをデコードする（最大 6 桁の 16 進コードポイント＋直後の単一空白を消費）。 */
function readEscape(css: string, i: number): { ch: string; end: number } {
  let j = i + 1;
  if (j >= css.length) return { ch: "�", end: j };
  if (!isHex(css[j]!)) return { ch: String.fromCodePoint(css.codePointAt(j)!), end: j + (css.codePointAt(j)! > 0xffff ? 2 : 1) };
  let hex = "";
  while (j < css.length && hex.length < 6 && isHex(css[j]!)) hex += css[j++];
  if (css[j] === "\r" && css[j + 1] === "\n") j += 2;
  else if (isSpace(css[j])) j++;
  const n = Number.parseInt(hex, 16);
  return { ch: n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? "�" : String.fromCodePoint(n), end: j };
}

/** インデックス i から始まる CSS 識別子（エスケープ解除済み）と読み取り終了位置を返す。 */
function readName(css: string, i: number): { name: string; end: number } {
  let name = "";
  let j = i;
  for (;;) {
    if (escapeAt(css, j)) {
      const e = readEscape(css, j);
      name += e.ch;
      j = e.end;
    } else if (isNameChar(css[j])) name += css[j++];
    else return { name, end: j };
  }
}

/** インデックス i のクォートから始まる CSS 文字列リテラル（エスケープ解除済み）と終了位置を返す。閉じクォート前に改行が現れた場合はブラウザ仕様に合わせて改行直前で終了する。 */
function readString(css: string, i: number): { value: string; end: number } {
  const quote = css[i];
  let value = "";
  let j = i + 1;
  while (j < css.length) {
    const c = css[j]!;
    if (c === quote) return { value, end: j + 1 };
    if (isNewline(c)) return { value, end: j };
    if (c === "\\") {
      // 文字列リテラル内のバックスラッシュ＋改行は行継続として無視する
      if (isNewline(css[j + 1])) {
        j += css[j + 1] === "\r" && css[j + 2] === "\n" ? 3 : 2;
        continue;
      }
      const e = readEscape(css, j);
      value += e.ch;
      j = e.end;
      continue;
    }
    value += c;
    j++;
  }
  return { value, end: j };
}

/** インデックス i 以降でネスト深さ 0 の閉じ丸括弧 ")" の直後位置を返す（見つからなければ末尾）。文字列とコメントはスキップし、strings が渡された場合は出現した文字列リテラルを収集する。 */
function closeParen(css: string, i: number, strings?: string[]): number {
  let depth = 0;
  let j = i;
  while (j < css.length) {
    const c = css[j]!;
    if (c === "/" && css[j + 1] === "*") {
      const close = css.indexOf("*/", j + 2);
      j = close < 0 ? css.length : close + 2;
    } else if (c === '"' || c === "'") {
      const s = readString(css, j);
      strings?.push(s.value);
      j = s.end;
    } else if (c === "\\") j = escapeAt(css, j) ? readEscape(css, j).end : j + 1;
    else if (c === "(" || c === "[" || c === "{") {
      depth++;
      j++;
    } else if (c === ")" || c === "]" || c === "}") {
      j++;
      if (depth === 0) return c === ")" ? j : j - 1;
      depth--;
    } else j++;
  }
  return j;
}

/** url( の引数部分（i は "(" の直後）を読み取る。クォートなし URL にクォート、括弧、途中の空白などの不正文字が含まれる場合は bad: true とする。 */
function readUrl(css: string, i: number): { url: string; end: number; bad: boolean } {
  let j = i;
  while (isSpace(css[j])) j++;
  if (css[j] === '"' || css[j] === "'") {
    const s = readString(css, j);
    return { url: s.value, end: closeParen(css, s.end), bad: false };
  }
  let url = "";
  while (j < css.length) {
    const c = css[j]!;
    if (c === ")") return { url, end: j + 1, bad: false };
    if (isSpace(c)) {
      let k = j;
      while (isSpace(css[k])) k++;
      if (k >= css.length || css[k] === ")") return { url, end: Math.min(k + 1, css.length), bad: false };
      return { url, end: closeParen(css, k), bad: true };
    }
    if (c === '"' || c === "'" || c === "(" || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f) return { url, end: closeParen(css, j), bad: true };
    if (c === "\\") {
      if (!escapeAt(css, j)) return { url, end: closeParen(css, j + 1), bad: true };
      const e = readEscape(css, j);
      url += e.ch;
      j = e.end;
      continue;
    }
    url += c;
    j++;
  }
  return { url, end: j, bad: false };
}

/** @import 文の終端位置を返す（ネスト深さ 0 の ";" の直後。";" より先に "{" または "}" が現れた場合はその直前、なければ文字列末尾）。 */
function atRuleEnd(css: string, i: number): number {
  let j = i;
  while (j < css.length) {
    const c = css[j]!;
    if (c === ";") return j + 1;
    if (c === "{" || c === "}") return j;
    if (c === "/" && css[j + 1] === "*") {
      const close = css.indexOf("*/", j + 2);
      j = close < 0 ? css.length : close + 2;
    } else if (c === '"' || c === "'") j = readString(css, j).end;
    else if (c === "(" || c === "[") j = closeParen(css, j + 1);
    else if (c === "\\") j = escapeAt(css, j) ? readEscape(css, j).end : j + 1;
    else j++;
  }
  return j;
}

/** 実行時に値を動的に展開する CSS 関数（var(), env(), attr()）。 */
const LATE_VALUE_FUNCTIONS = new Set(["var", "env", "attr"]);

/** インデックス from から to の範囲内で遅延評価関数（var(), env(), attr()）を呼び出しているか判定する（文字列・コメント内は除外）。 */
function callsLateValue(css: string, from: number, to: number): boolean {
  let j = from;
  while (j < to) {
    const c = css[j]!;
    if (c === "/" && css[j + 1] === "*") {
      const close = css.indexOf("*/", j + 2);
      j = close < 0 ? css.length : close + 2;
    } else if (c === '"' || c === "'") j = readString(css, j).end;
    else if (isNameChar(c) || escapeAt(css, j)) {
      const { name, end } = readName(css, j);
      if (css[end] === "(" && LATE_VALUE_FUNCTIONS.has(name.toLowerCase())) return true;
      j = end;
    } else j++;
  }
  return false;
}

/**
 * CSS 文字列を 1 パス走査し、許可されない外部 URL 参照および危険な構文をすべて検出する（除去後に連結で生じる構文は cleanCss 側の反復で検出する）。
 * allowUrl にはエスケープ解除済みの URL 文字列が渡され、true を返した URL のみ維持する。
 */
export function cssHazards(css: string, allowUrl: (url: string) => boolean): CssHazard[] {
  const out: CssHazard[] = [];
  let i = 0;
  while (i < css.length) {
    const c = css[i]!;
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i = readString(css, i).end;
      continue;
    }
    if (c === "@" && (isNameChar(css[i + 1]) || escapeAt(css, i + 1))) {
      const { name, end } = readName(css, i + 1);
      if (name.toLowerCase() === "import") {
        const stop = atRuleEnd(css, end);
        out.push({ start: i, end: stop, what: "@import", replace: "" });
        i = stop;
      } else i = end;
      continue;
    }
    if (isNameChar(c) || escapeAt(css, i)) {
      const { name, end } = readName(css, i);
      const lower = name.toLowerCase();
      if (lower === "-moz-binding") {
        out.push({ start: i, end, what: "-moz-binding", replace: "" });
        i = end;
        continue;
      }
      if (css[end] !== "(") {
        i = end;
        continue;
      }
      if (lower === "url") {
        const u = readUrl(css, end + 1);
        if (u.bad || !allowUrl(u.url.trim())) out.push({ start: i, end: u.end, what: `url(${u.url.trim()})`, replace: "none" });
        i = u.end;
        continue;
      }
      if (lower === "expression") {
        const stop = closeParen(css, end + 1);
        out.push({ start: i, end: stop, what: "expression()", replace: "" });
        i = stop;
        continue;
      }
      if (STRING_URL_FUNCTIONS.has(lower)) {
        const strings: string[] = [];
        const stop = closeParen(css, end + 1, strings);
        // var() などで URL を動的に組み立てる呼び出しは静的に安全性を検証できないため除去する
        if (strings.some((s) => !allowUrl(s.trim())) || callsLateValue(css, end + 1, stop)) {
          out.push({ start: i, end: stop, what: `${lower}()`, replace: "none" });
          i = stop;
          continue;
        }
      }
      // 通常の関数の引数内部にある url() なども検査できるよう、"(" の直後から走査を継続する
      i = end + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** 検出された CssHazard 一覧をそれぞれの replace 文字列で置換した CSS を返す。 */
function applyHazards(css: string, hazards: readonly CssHazard[]): string {
  let out = "";
  let at = 0;
  for (const h of hazards) {
    out += css.slice(at, h.start) + h.replace;
    at = h.end;
  }
  return out + css.slice(at);
}

/**
 * 許可されない URL 参照および危険な構文を除去した CSS と、除去した項目一覧（行番号は 0 始まり、2 パス目以降は前パス適用後の行番号）を返す。
 * 除去後に前後のトークンが結合して新たな危険構文（@im@import x;port "…" など）が生じないよう、検出数が 0 になるまで反復する（各置換で文字列長は単調減少するため必ず停止する）。
 */
export function cleanCss(css: string, allowUrl: (url: string) => boolean): { css: string; removed: { what: string; line: number }[] } {
  const removed: { what: string; line: number }[] = [];
  let now = css;
  for (;;) {
    const hazards = cssHazards(now, allowUrl);
    if (hazards.length === 0) return { css: now, removed };
    for (const h of hazards) removed.push({ what: h.what, line: (now.slice(0, h.start).match(/\n/g) ?? []).length });
    now = applyHazards(now, hazards);
  }
}

/** HTML の style 属性値が外部リソース参照や危険な CSS 構文を含むか判定する（@html の style 属性では相対パスを含むあらゆる url() を禁止する）。 */
export function styleLoadsUrl(style: string): boolean {
  return /url\s*\(|expression\s*\(|@import/i.test(style) || cssHazards(style, () => false).length > 0;
}
