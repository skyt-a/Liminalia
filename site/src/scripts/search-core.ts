/**
 * サイト内検索のコアロジック（UI は src/pages/search.astro、インデックスは scripts/search-index.mjs が生成する /search/index.json）。
 *
 * 日本語に対応するため形態素解析は行わず部分文字列マッチで検索する。空白区切りの複数キーワードは AND 検索となる。
 * 英字の大文字・小文字、全角・半角の英数字と記号、ひらがな・カタカナは正規化して同一視する。
 * 英数字で始まる検索語は英単語の途中にはマッチさせない（例: fade は crossfade にマッチせず、fadeIn にはマッチする）。
 * スコアはタイトル一致、セクション見出し一致、概要（description）一致、本文の出現回数の順に重み付けして算出する。
 */

export type RawIndex = { v: 1; pages: [url: string, title: string, category: string, description: string, sections: [heading: string, id: string, text: string][]][] };

export interface Section {
  heading: string;
  id: string;
  text: string;
  headingKey: string;
  textKey: string;
  /** ページ内での出現順インデックス。 */
  order: number;
}

export interface Page {
  url: string;
  title: string;
  category: string;
  description: string;
  titleKey: string;
  descriptionKey: string;
  sections: Section[];
}

/** 検索結果の抜粋テキスト。marks は text 内のハイライト範囲（[開始, 終了)）。 */
export interface Excerpt {
  text: string;
  marks: [number, number][];
  /** 抜粋の前後に省略されたテキストがあるかどうか（UI 側で「…」を表示する）。 */
  head: boolean;
  tail: boolean;
}

export interface SubHit {
  section: Section;
  excerpt: Excerpt;
}

export interface Hit {
  page: Page;
  score: number;
  excerpt: Excerpt;
  /** マッチしたセクション（見出し ID を持つもの）。最大 3 件をページ内の出現順に格納する。 */
  subs: SubHit[];
}

const FOLD = /[A-Z　ぁ-ゖ！-～]/g;
const foldChar = (c: string): string => {
  const n = c.charCodeAt(0);
  if (n <= 0x5a) return String.fromCharCode(n + 0x20); // A-Z → a-z
  if (n === 0x3000) return " "; // 全角スペース
  if (n >= 0xff01) {
    const a = n - 0xfee0; // 全角英数字・記号 → 半角
    return String.fromCharCode(a >= 0x41 && a <= 0x5a ? a + 0x20 : a);
  }
  return String.fromCharCode(n + 0x60); // ひらがな → カタカナ
};

/** 文字列を検索比較用に正規化する。1 文字対 1 文字の変換のみ行うため、文字インデックスは元の文字列と一致する。 */
export const fold = (s: string): string => s.replace(FOLD, foldChar);

/** 検索クエリをキーワード配列に分割する。前後の括弧・引用符を除去し、他の検索語の部分文字列となる冗長な語は除外する。 */
export function parseQuery(input: string): string[] {
  const words = fold(input.normalize("NFKC"))
    .split(/\s+/)
    .map((w) => w.replace(/^[「『"'“”‘’]+|[」』"'“”‘’]+$/g, ""))
    .filter(Boolean);
  const unique = [...new Set(words)];
  return unique.filter((w) => !unique.some((o) => o !== w && o.includes(w)));
}

const isWordChar = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;

/** 正規化済み text 内で term が出現する開始位置を列挙する。英数字で始まる語は単語途中のマッチを除外する。 */
function positions(text: string, term: string, limit: number): number[] {
  const out: number[] = [];
  const word = isWordChar(term.charCodeAt(0));
  let i = text.indexOf(term);
  while (i >= 0 && out.length < limit) {
    if (!word || i === 0 || !isWordChar(text.charCodeAt(i - 1))) out.push(i);
    i = text.indexOf(term, i + 1);
  }
  return out;
}

const count = (text: string, term: string, limit: number): number => (text ? positions(text, term, limit).length : 0);

export function prepare(raw: RawIndex): Page[] {
  return raw.pages.map(([url, title, category, description, sections]) => ({
    url,
    title,
    category,
    description,
    titleKey: fold(title),
    descriptionKey: fold(description),
    sections: sections.map(([heading, id, text], order) => ({ heading, id, text, headingKey: fold(heading), textKey: fold(text), order })),
  }));
}

/** テキストから最初のマッチ箇所周辺の抜粋を生成する。マッチしない場合は先頭から切り出す。 */
export function excerpt(text: string, key: string, terms: string[], length = 120): Excerpt {
  let first = -1;
  for (const t of terms) {
    const p = positions(key, t, 1)[0];
    if (p !== undefined && (first < 0 || p < first)) first = p;
  }
  let start = 0;
  if (first > 16) {
    // マッチ位置の直前にある文や単語の区切りから開始する（30 文字以内に区切りが無ければ 10 文字前から）。
    // モバイル画面で行数制限（line-clamp）がかかってもマッチ箇所が隠れないよう、前方コンテキストは短めに取る
    const cut = Math.max(key.lastIndexOf("。", first - 1), key.lastIndexOf(" ", first - 1));
    start = cut >= first - 30 ? cut + 1 : first - 10;
    // 末尾が余る短いテキストでは開始位置を前に寄せる
    start = Math.min(start, Math.max(0, text.length - length));
  }
  const end = Math.min(text.length, start + length);
  const marks: [number, number][] = [];
  const slice = key.slice(start, end);
  for (const t of terms) for (const p of positions(slice, t, 50)) marks.push([p, Math.min(p + t.length, slice.length)]);
  marks.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const m of marks) {
    const prev = merged[merged.length - 1];
    if (prev && m[0] <= prev[1]) prev[1] = Math.max(prev[1], m[1]);
    else merged.push([m[0], m[1]]);
  }
  return { text: text.slice(start, end), marks: merged, head: start > 0, tail: end < text.length };
}

const sectionScore = (s: Section, terms: string[]): number => {
  let score = 0;
  let matched = 0;
  for (const t of terms) {
    const h = count(s.headingKey, t, 3);
    const b = count(s.textKey, t, 50);
    if (h || b) matched++;
    score += (h ? 12 : 0) + 3 * Math.log2(1 + b);
  }
  // 全検索語を含むセクションのスコアを優先する
  return matched === terms.length ? score + 100 : matched ? score : 0;
};

/** すべての検索語（terms）を含むページを検索し、スコア降順で返す。 */
export function search(pages: Page[], terms: string[]): Hit[] {
  if (!terms.length) return [];
  const hits: Hit[] = [];
  for (const page of pages) {
    let score = 0;
    let ok = true;
    for (const t of terms) {
      const title = count(page.titleKey, t, 3);
      const desc = count(page.descriptionKey, t, 3);
      let heads = 0;
      let body = 0;
      for (const s of page.sections) {
        heads += count(s.headingKey, t, 3);
        body += count(s.textKey, t, 50);
      }
      if (!title && !desc && !heads && !body) { ok = false; break; }
      score += (title ? 40 : 0) + (page.titleKey === t ? 60 : 0) + 10 * Math.min(heads, 3) + (desc ? 8 : 0) + 4 * Math.log2(1 + body);
    }
    if (!ok) continue;
    const scored = page.sections.map((s) => ({ s, score: sectionScore(s, terms) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    const subs = scored.filter((x) => x.s.id).slice(0, 3).sort((a, b) => a.s.order - b.s.order);
    // サブリンク一覧（subs）に含まれないセクションでマッチしていればそこを抜粋し、無ければページ概要や上位セクションを使う
    const rest = scored.find((x) => !subs.includes(x) && terms.some((t) => count(x.s.textKey, t, 1) > 0));
    let main: Excerpt;
    // タイトルに全検索語を含むページ（例: "@bg" で検索した @bg のページ）はページ概要を抜粋として表示する
    const titled = terms.every((t) => count(page.titleKey, t, 1) > 0);
    if (titled && page.description) main = excerpt(page.description, page.descriptionKey, terms);
    else if (rest) main = excerpt(rest.s.text, rest.s.textKey, terms);
    else if (page.description) main = excerpt(page.description, page.descriptionKey, terms);
    else {
      const s = subs[0]?.s ?? page.sections[0];
      main = s ? excerpt(s.text, s.textKey, terms) : { text: "", marks: [], head: false, tail: false };
    }
    hits.push({
      page,
      score,
      excerpt: main,
      subs: subs.map((x) => ({ section: x.s, excerpt: excerpt(x.s.text, x.s.textKey, terms, 90) })),
    });
  }
  return hits.sort((a, b) => b.score - a.score || (a.page.url < b.page.url ? -1 : 1));
}
