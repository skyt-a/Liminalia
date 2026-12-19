import { textContent, type LineInfo } from "./lines.ts";

/**
 * ルビ記法（`{r 親文字|よみ}`）および傍点記法（`{dot …}`）の付与ヘルパー。
 * 選択テキストへの個別付与と、用語集（liminalia.json の extra.glossary）の読みを使ったシーンごとの初出語一括ルビ振りで使用する。
 * 本文行（台詞・地の文）のうち既存のインライン記法（`{…}`）の外側にあるプレーンテキスト部分のみを対象とする。
 */

export interface RubyTerm {
  term: string;
  reading: string;
}

/** ルビのインライン記法文字列を生成する。 */
export function rubyText(base: string, reading: string): string {
  return `{r ${base}|${reading}}`;
}

/** 傍点のインライン記法文字列を生成する。 */
export function emphasisText(text: string): string {
  return `{dot ${text}}`;
}

/** 用語集エントリから読み（reading）を持つ語句のみを抽出し、最長一致優先（文字数降順、重複は先着優先）で返す。 */
export function rubyTerms(glossary: readonly { term?: unknown; reading?: unknown }[]): RubyTerm[] {
  const seen = new Set<string>();
  const out: RubyTerm[] = [];
  for (const g of glossary) {
    if (typeof g.term !== "string" || typeof g.reading !== "string" || g.term.trim() === "" || g.reading.trim() === "" || g.term === g.reading) continue;
    const term = g.term.trim();
    if (seen.has(term)) continue;
    seen.add(term);
    out.push({ term, reading: g.reading.trim() });
  }
  return out.sort((a, b) => b.term.length - a.term.length);
}

/** 位置 from の "{" に対応する閉じ "}" のインデックスを返す（引用符とネストを考慮、見つからなければ -1）。 */
function closingBrace(s: string, from: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/** 本文行内でインライン記法（`{…}`）やエスケープ（`\x`）・話者名を除いたプレーンテキスト区間 `[start, end)` の配列を返す。 */
export function plainRanges(line: string, info: LineInfo): [number, number][] {
  if (info.kind !== "say" && info.kind !== "prose") return [];
  const { offset } = textContent(line, info);
  const out: [number, number][] = [];
  let start = offset;
  for (let i = offset; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      if (i > start) out.push([start, i]);
      i++;
      start = i + 1;
      continue;
    }
    if (c !== "{") continue;
    const end = closingBrace(line, i);
    if (end < 0) break;
    if (i > start) out.push([start, i]);
    i = end;
    start = end + 1;
  }
  if (start < line.length) out.push([start, line.length]);
  return out;
}

/** 行内の範囲 `[from, to)` が単一のプレーンテキスト区間内に収まっておりルビを付与可能か判定する。 */
export function canRuby(line: string, info: LineInfo, from: number, to: number): boolean {
  if (from >= to || /[\r\n]/.test(line.slice(from, to))) return false;
  return plainRanges(line, info).some(([a, b]) => from >= a && to <= b);
}

/**
 * 用語集の読みに基づき、各シーン（ラベル行〜次ラベル直前）ごとに各用語の初出箇所へ一括でルビを振る。
 * 同一シーン内で既にその語にルビが振られている場合はスキップする。変更対象は `[from, to]`（1 始まり）の行範囲に限定する。
 */
export function glossaryRuby(lines: readonly string[], table: readonly LineInfo[], terms: readonly RubyTerm[], from = 1, to = lines.length): { lines: string[]; count: number; first: number | null } {
  const next = [...lines];
  let count = 0;
  let first: number | null = null;
  // シーン開始行のリストを構築（ファイル先頭 1 行目、および @define 外の各ラベル行）
  const starts = [1, ...table.flatMap((info, i) => (info.kind === "label" && !info.inDefine && i > 0 ? [i + 1] : []))];
  for (let s = 0; s < starts.length; s++) {
    const a = Math.max(starts[s]!, from);
    const b = Math.min((starts[s + 1] ?? lines.length + 1) - 1, to);
    if (a > b) continue;
    for (const { term, reading } of terms) {
      const ruby = new RegExp(`\\{r\\s+${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`);
      if (next.slice(starts[s]! - 1, b).some((l) => ruby.test(l))) continue;
      search: for (let l = a; l <= b; l++) {
        const info = table[l - 1]!;
        if (info.inDefine) continue;
        const line = next[l - 1]!;
        for (const [x, y] of plainRanges(line, info)) {
          const at = line.slice(x, y).indexOf(term);
          if (at < 0) continue;
          const pos = x + at;
          next[l - 1] = line.slice(0, pos) + rubyText(term, reading) + line.slice(pos + term.length);
          count++;
          first = first === null ? l : Math.min(first, l);
          break search;
        }
      }
    }
  }
  return { lines: next, count, first };
}
