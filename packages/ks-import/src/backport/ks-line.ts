/**
 * 書き戻し時に .ks の行をセグメント単位で編集するためのヘルパー群。
 *
 * 字句解析器（`lexer.ts`）はタグの位置を行番号単位でしか保持しないため、ここで1行内の
 * タグと地の文の文字オフセット範囲を同じ規則で求め、特定のタグ属性値だけを差し替えられるようにする。
 */

/** 1行内のセグメント（タグは `[` `]` を含む範囲、`@` 行は `@` から行末までの全体）。 */
export interface KsPiece {
  kind: "tag" | "text";
  start: number;
  end: number;
}

/**
 * 1行内のタグと地の文の文字範囲を抽出する。`lexer.ts` の行処理（前後空白のトリム、`_` で始まる行、
 * `[` `]` のネストとクォート、`\` エスケープ）と同じ規則で走査する。`;` / `#` / `*` 行および `[iscript]` 内の行は呼び出し側で除外すること。
 */
export function scanKsLine(raw: string): KsPiece[] {
  const lead = raw.length - raw.trimStart().length;
  const row = raw.trim();
  const base = lead;
  if (row.startsWith("@")) return [{ kind: "tag", start: base, end: base + row.length }];
  const pieces: KsPiece[] = [];
  let i = row.startsWith("_") ? 1 : 0;
  let textStart = -1;
  let tagStart = -1;
  let depth = 0;
  let quote = "";
  let escaped = false;
  const flushText = (end: number) => {
    if (textStart >= 0 && end > textStart) pieces.push({ kind: "text", start: base + textStart, end: base + end });
    textStart = -1;
  };
  for (; i < row.length; i++) {
    const c = row[i]!;
    if (tagStart >= 0) {
      if (c === "]") {
        if (quote === "") {
          depth--;
          if (depth === 0) {
            pieces.push({ kind: "tag", start: base + tagStart, end: base + i + 1 });
            tagStart = -1;
          }
        }
      } else if (c === "[") {
        if (quote === "") depth++;
      } else if (c === '"' || c === "'" || c === "`") {
        if (quote === c) quote = "";
        else if (quote === "") quote = c;
      }
    } else if (escaped) {
      escaped = false;
    } else if (c === "[") {
      flushText(i);
      tagStart = i;
      depth = 1;
      quote = "";
    } else {
      if (textStart < 0) textStart = i;
      if (c === "\\") escaped = true;
    }
  }
  if (tagStart >= 0) pieces.push({ kind: "tag", start: base + tagStart, end: base + row.length });
  flushText(row.length);
  return pieces;
}

/** タグ文字列（`[…]` または `@…`）から外枠を除いた本体（タグ名と属性部分）を取り出す。 */
export function tagBody(piece: string): string {
  const t = piece.trim();
  if (t.startsWith("@")) return t.slice(1);
  return t.endsWith("]") ? t.slice(1, -1) : t.slice(1);
}

interface AttrSpan {
  key: string;
  /** 属性全体の開始オフセット（キー先頭）と終了オフセット（閉じ引用符の直後）。 */
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
  quote: string;
}

/** タグ本体のタグ名末尾位置と各属性の範囲を走査する（`parseTag` と同じ区切り規則）。 */
function scanBody(body: string): { name: string; nameEnd: number; attrs: AttrSpan[] } {
  let i = 0;
  while (i < body.length && body[i] === " ") i++;
  const nameStart = i;
  while (i < body.length && body[i] !== " ") i++;
  const name = body.slice(nameStart, i);
  const nameEnd = i;
  const attrs: AttrSpan[] = [];
  while (i < body.length) {
    while (i < body.length && body[i] === " ") i++;
    if (i >= body.length) break;
    const start = i;
    while (i < body.length && body[i] !== " " && body[i] !== "=") i++;
    const key = body.slice(start, i);
    let j = i;
    while (j < body.length && body[j] === " ") j++;
    if (body[j] !== "=") {
      attrs.push({ key, start, end: i, valueStart: i, valueEnd: i, quote: "" });
      continue;
    }
    j++;
    while (j < body.length && body[j] === " ") j++;
    const q = body[j];
    if (q === '"' || q === "'" || q === "`") {
      let k = j + 1;
      while (k < body.length && body[k] !== q) {
        if (body[k] === "\\") k++;
        k++;
      }
      attrs.push({ key, start, end: Math.min(body.length, k + 1), valueStart: j + 1, valueEnd: Math.min(body.length, k), quote: q });
      i = k + 1;
    } else {
      let k = j;
      while (k < body.length && body[k] !== " ") k++;
      attrs.push({ key, start, end: k, valueStart: j, valueEnd: k, quote: "" });
      i = k;
    }
  }
  return { name, nameEnd, attrs };
}

/** タグ本体からタグ名を取り出す。 */
export function tagName(body: string): string {
  return scanBody(body).name;
}

/** 属性値を囲むクォート文字を決定する（既存の記法を優先し、値に含まれないクォートを選ぶ）。 */
function quoteFor(value: string, preferred: string): string {
  if (preferred === "" && /^[^\s"'`\]\[=]+$/.test(value)) return "";
  // 値に \ を含む場合は " で囲む（" 内では \" と \\ で表現できるが、' や ` で囲むと閉じクォートがエスケープに巻き込まれるため）
  if (value.includes("\\")) return '"';
  for (const q of [preferred || '"', '"', "'", "`"]) if (!value.includes(q)) return q;
  return '"';
}

/**
 * タグ本体内の属性を書き換える（値が null の属性は削除）。既存の書式（属性間の空白幅、クォート種別、並び順）を維持し、
 * 新規属性は末尾の属性の後ろに同じ区切り空白で追加する。
 */
export function editTagBody(body: string, edits: Readonly<Record<string, string | null>>): string {
  const { nameEnd, attrs } = scanBody(body);
  // 属性間の区切り空白（TyranoBuilder は半角スペース2つ）と既定のクォート種別を推定する
  const sep = attrs.length > 0 ? body.slice(attrs.length > 1 ? attrs.at(-2)!.end : nameEnd, attrs.at(-1)!.start) || " " : / {2}/.test(body.slice(nameEnd)) ? "  " : " ";
  const preferredQuote = attrs.find((a) => a.quote !== "")?.quote ?? (attrs.length > 0 ? "" : '"');
  let out = body;
  const done = new Set<string>();
  // オフセットがずれないよう末尾の属性から逆順に書き換える
  for (const a of [...attrs].reverse()) {
    if (!(a.key in edits)) continue;
    done.add(a.key);
    const value = edits[a.key];
    if (value === null || value === undefined) {
      // 直前の区切りスペースも含めて削除する
      let s = a.start;
      while (s > 0 && out[s - 1] === " ") s--;
      out = out.slice(0, s) + out.slice(a.end);
      continue;
    }
    const q = quoteFor(value, a.quote);
    out = out.slice(0, a.start) + `${a.key}=${q}${value}${q}` + out.slice(a.end);
  }
  const added = Object.entries(edits).filter(([k, v]) => !done.has(k) && v !== null && v !== undefined);
  if (added.length > 0) {
    const { attrs: now, nameEnd: end } = scanBody(out);
    const at = now.length > 0 ? now.at(-1)!.end : end;
    const text = added.map(([k, v]) => {
      const q = quoteFor(v!, preferredQuote);
      return `${sep}${k}=${q}${v}${q}`;
    });
    out = out.slice(0, at) + text.join("") + out.slice(at);
  }
  return out;
}

/** タグ本体を元のタグ形式（`@…` または `[…]`）で囲む。 */
export function wrapTag(body: string, at: boolean): string {
  return at ? `@${body.trim()}` : `[${body}]`;
}

/** 地の文テキストを .ks 出力用にエスケープする（`\` と `[` の前に `\` を付与）。 */
export function escapeKsText(text: string): string {
  return text.replace(/[\\[]/g, (c) => `\\${c}`);
}

/** 地の文の行頭が制御行（コメント、ラベル、話者指定、単一行タグ、ブロックコメント）と誤認されないよう先頭に `_` を補う。 */
export function guardKsLine(text: string): string {
  return /^[;#*@_\s]|^\/\*/.test(text) ? `_${text}` : text;
}
