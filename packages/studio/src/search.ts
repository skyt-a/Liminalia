import { TEXT_VARIANTS } from "@liminalia/lang";
import type { SearchOptions, SearchSpan } from "./protocol.ts";

/**
 * プロジェクト全体検索および一括置換のマッチングロジック（開発サーバーの POST /search とクライアントの置換プレビューで共用。DOM・Node API 非依存）。
 * - 複数行をまたぐ検索は行わず、1 行内で重複しないよう左から順にマッチさせる（空文字マッチは除外）
 * - kana: ひらがな・カタカナを同一視する（カタカナをひらがなに正規化して比較。文字数は不変）
 * - caseSensitive が false なら大文字・小文字を区別しない（小文字化で文字数が変わる特殊文字はそのまま比較）
 * - regex: JavaScript 正規表現を使用。置換文字列では `$&`・`$1`〜`$99`・`$$` を展開する
 * - 本文限定（body）検索では、台詞・地の文の構造を把握している呼び出し側が行内の本文範囲（bodyRanges）を渡す
 */

/** 不正な正規表現パターンに対するエラー。 */
export class SearchPatternError extends Error {}

/** カタカナ（ァ〜ヶ、ヽヾ）を対応するひらがなに変換する（文字数は変わらない）。 */
export function foldKana(text: string): string {
  return text.replace(/[ァ-ヶヽヾ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** 文字列を小文字化する（小文字化で文字長が変化する文字は元の文字を維持する）。 */
function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const ch of text) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

/** 1 行内のマッチ範囲一覧を返す関数。ranges 指定時はいずれかの範囲（`[開始, 終了)`）内に完全に収まるマッチのみ返す。 */
export type LineMatcher = (line: string, ranges?: readonly (readonly [number, number])[]) => SearchSpan[];

/** 検索オプションから行マッチャー関数を生成する。検索クエリが空なら null を返し、不正な正規表現なら SearchPatternError を投げる。 */
export function lineMatcher(opts: SearchOptions): LineMatcher | null {
  if (opts.query === "") return null;
  const fold = (s: string) => {
    const k = opts.kana ? foldKana(s) : s;
    return opts.caseSensitive || opts.regex ? k : foldCase(k);
  };
  const inside = (ranges: readonly (readonly [number, number])[] | undefined, at: number, end: number) => !ranges || ranges.some(([a, b]) => a <= at && end <= b);
  if (!opts.regex) {
    const needle = fold(opts.query);
    return (line, ranges) => {
      const hay = fold(line);
      const out: SearchSpan[] = [];
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
        if (inside(ranges, at, at + needle.length)) out.push({ at, length: needle.length });
      }
      return out;
    };
  }
  let re: RegExp;
  try {
    re = new RegExp(opts.kana ? foldKana(opts.query) : opts.query, `gd${opts.caseSensitive ? "" : "i"}`);
  } catch (e) {
    throw new SearchPatternError(e instanceof Error ? e.message : String(e));
  }
  return (line, ranges) => {
    const hay = opts.kana ? foldKana(line) : line;
    const out: SearchSpan[] = [];
    re.lastIndex = 0;
    for (let m = re.exec(hay); m; m = re.exec(hay)) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const at = m.index;
      const end = at + m[0].length;
      if (!inside(ranges, at, end)) continue;
      // キャプチャグループは正規化前の元テキストから切り出す（かな同一視検索でも原文の表記を保持するため）
      const groups = (m.indices ?? []).slice(1).map((g) => (g ? line.slice(g[0], g[1]) : ""));
      out.push({ at, length: end - at, ...(groups.length > 0 ? { groups } : {}) });
    }
    return out;
  };
}

/** マッチ箇所の置換後テキストを組み立てる（regex 有効時は `$&`・`$1`〜`$99`・`$$` をキャプチャ内容で展開する）。 */
export function replacementText(replacement: string, matched: string, span: SearchSpan, regex: boolean): string {
  if (!regex) return replacement;
  return replacement.replace(/\$(\$|&|\d{1,2})/g, (all, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return matched;
    const groups = span.groups ?? [];
    // 2 桁の番号がキャプチャグループ数を超える場合は 1 桁の参照として解釈する（JavaScript の String.prototype.replace と同じ仕様）
    const n = Number(key);
    if (n >= 1 && n <= groups.length) return groups[n - 1]!;
    if (key.length === 2 && Number(key[0]) >= 1 && Number(key[0]) <= groups.length) return groups[Number(key[0]) - 1]! + key[1];
    return all;
  });
}

/** 行内のマッチ範囲をすべて置換した文字列を返す。 */
export function replaceSpans(line: string, spans: readonly SearchSpan[], replacement: string, regex = false): string {
  let out = "";
  let from = 0;
  for (const s of spans) {
    out += line.slice(from, s.at) + replacementText(replacement, line.slice(s.at, s.at + s.length), s, regex);
    from = s.at + s.length;
  }
  return out + line.slice(from);
}

/**
 * 台詞・地の文の行から純粋な本文テキストの範囲リスト（`[開始, 終了)` の行内オフセット）を抽出する。from は本文開始位置（台詞なら話者名の後ろ）。
 * インライン構文（`{@…}` コマンド・`{= 式}`・`{click}` 等の制御タグ・装飾タグの開始部と閉じ `}`・バリアント区切り `|`・エスケープ用 `\`）は除外し、
 * ルビの親文字と読み、装飾タグやバリアント内の表示テキストは本文に含める。
 */
export function bodyRanges(line: string, from: number): [number, number][] {
  const end = line.replace(/[ \t\r]+$/, "").length;
  const out: [number, number][] = [];
  let run = -1;
  let i = from;
  const close = () => {
    if (run >= 0 && i > run) out.push([run, i]);
    run = -1;
  };
  const text = () => {
    if (run < 0) run = i;
    i++;
  };
  /** `{=` または `{@` から対応する閉じ `}` の直後まで読み飛ばす（文字列リテラル `"…"` や括弧 `(…)` 内の `}` は無視する）。 */
  const skipCode = () => {
    let quoted = false;
    let depth = 0;
    i += 2;
    while (i < end && (quoted || depth > 0 || line[i] !== "}")) {
      if (quoted && line[i] === "\\") i++;
      else if (line[i] === '"') quoted = !quoted;
      else if (!quoted && line[i] === "(") depth++;
      else if (!quoted && line[i] === ")") depth--;
      i++;
    }
    i++;
  };
  /** ネストを持たない区間（ルビ内部）を stop 文字まで本文として読み進める。 */
  const plain = (stop: string) => {
    while (i < end && line[i] !== stop) {
      if (line[i] === "\\" && i + 1 < end) {
        close();
        i++;
      }
      text();
    }
    close();
    i++;
  };
  // ネストした `{ … }` の種別スタック（variant はテキスト出し分け構文で、内部の `|` は選択肢区切りのため本文に含めない）
  const frames: ("variant" | "other")[] = [];
  while (i < end) {
    const c = line[i]!;
    if (c === "\\") {
      // エスケープ文字 `\` 自体は除外し、直後のエスケープされた文字を本文に含める
      close();
      i++;
      if (i < end) text();
      continue;
    }
    if (c === "}") {
      close();
      frames.pop();
      i++;
      continue;
    }
    if (c === "|" && frames.at(-1) === "variant") {
      // バリアント構文の項目区切り `|` は本文に含めない（ルビ `{r 親|読み}` は plain 側で処理済み）
      close();
      i++;
      continue;
    }
    if (c !== "{") {
      text();
      continue;
    }
    close();
    const next = line[i + 1];
    if (next === "=" || next === "@") {
      skipCode();
      continue;
    }
    const rest = line.slice(i + 1, end);
    const word = /^[a-z]+/.exec(rest)?.[0] ?? "";
    const after = rest[word.length];
    if ((word === "click" || word === "br" || word === "noclick") && after === "}") {
      i += word.length + 2;
      continue;
    }
    if (word === "img" && after === " ") {
      const stop = line.indexOf("}", i);
      i = stop < 0 ? end : stop + 1;
      continue;
    }
    if (word === "r" && after === " ") {
      i += 3;
      plain("|");
      plain("}");
      continue;
    }
    // テキスト出し分け構文（`{seq `・`{cycle `・`{once `・`{shuffle `）。`|` で区切られた各パートが本文になる
    if ((TEXT_VARIANTS as readonly string[]).includes(word) && after === " ") {
      frames.push("variant");
      i += word.length + 2;
      continue;
    }
    // インライン装飾の開始部（`{b `・`{i `・`{dot `、および引数を取る `{c #色 `・`{mark #色 `・`{size 32 `・`{speed 600ms `・`{fx wave [strength=N] [speed=N] `）。
    // 引数値に `}` は含まれない（`{c #fff}X` の `X` は本文）。`{fx` のオプション指定は末尾スペースが必須で、スペースがなければ本文とみなす（`{fx wave speed=2}` は本文が `speed=2` の `{fx wave}`）
    const head = /^(?:(?:b|i|dot) |(?:c|mark|size|speed) [^\s}]+ ?|fx [^\s}]+ ?(?:strength=[^\s}]* )?(?:speed=[^\s}]* )?)/.exec(rest)?.[0];
    frames.push("other");
    i += 1 + (head?.length ?? 0);
  }
  close();
  return out;
}
