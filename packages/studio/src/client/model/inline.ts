/**
 * 本文中のインライン記法（`{r 漢字|かんじ}`・`{br}`・`{click}`・`{noclick}`・`{= 式}`・`{@コマンド}`・`{speed 90ms …}`・`{b …}`・`{i …}`・`{c #色 …}`）を
 * プレビュー・一覧表示用のトークン列へパースする（ソース文字列は変更せず、未知の記法はそのままテキストとして保持）。
 */
export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "ruby"; base: string; ruby: string }
  | { kind: "br" }
  | { kind: "click" }
  /** 行末のクリック待ちをスキップする `{noclick}` トークン。 */
  | { kind: "noclick" }
  | { kind: "value"; expr: string }
  | { kind: "command"; source: string }
  | { kind: "styled"; style: "speed" | "b" | "i" | "c"; children: InlineToken[] };

/** `from` 位置の `"{"` に対応する閉じ `"}"` の位置を返す（引用符内とネスト深度を考慮し、未閉鎖なら `-1`）。 */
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

export function parseInline(s: string): InlineToken[] {
  const out: InlineToken[] = [];
  let buf = "";
  const text = (t: string) => {
    buf += t;
  };
  const flush = () => {
    if (buf) out.push({ kind: "text", text: buf });
    buf = "";
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && i + 1 < s.length) {
      text(s[++i]!);
      continue;
    }
    if (c !== "{") {
      text(c);
      continue;
    }
    const end = closingBrace(s, i);
    if (end < 0) {
      text(s.slice(i));
      break;
    }
    const body = s.slice(i + 1, end);
    i = end;
    const styled = /^(speed|b|i|c)\s+(?:(\S+)\s+)?([\s\S]*)$/.exec(body);
    const known = body === "br" || body === "click" || body === "noclick" || body.startsWith("@") || body.startsWith("=") || (body.startsWith("r ") && body.includes("|")) || styled !== null;
    if (!known || (styled && styled[1] !== "b" && styled[1] !== "i" && styled[2] === undefined)) {
      text(`{${body}}`);
      continue;
    }
    flush();
    if (body === "br") out.push({ kind: "br" });
    else if (body === "click") out.push({ kind: "click" });
    else if (body === "noclick") out.push({ kind: "noclick" });
    else if (body.startsWith("@")) out.push({ kind: "command", source: body.slice(1).trim() });
    else if (body.startsWith("=")) out.push({ kind: "value", expr: body.slice(1).trim() });
    else if (body.startsWith("r ") && body.includes("|")) {
      const bar = body.indexOf("|");
      out.push({ kind: "ruby", base: body.slice(2, bar).trim(), ruby: body.slice(bar + 1).trim() });
    } else if (styled && (styled[1] === "b" || styled[1] === "i")) {
      // `{b …}` と `{i …}` はパラメータを取らず、空白以降すべてを装飾対象の本文として再帰パースする
      out.push({ kind: "styled", style: styled[1], children: parseInline(body.slice(2)) });
    } else if (styled && styled[2] !== undefined) out.push({ kind: "styled", style: styled[1] as "speed" | "c", children: parseInline(styled[3]!) });
    else out.push({ kind: "text", text: `{${body}}` });
  }
  flush();
  return out;
}

/** インライン記法トークン列から装飾や制御を除いたプレーンテキストを生成する（ルビは親文字のみ、改行は空白化、シーン一覧やフィルム帯の抜粋用）。 */
export function plainInline(tokens: readonly InlineToken[]): string {
  return tokens
    .map((t) => {
      switch (t.kind) {
        case "text":
          return t.text;
        case "ruby":
          return t.base;
        case "br":
          return " ";
        case "value":
          return `{${t.expr}}`;
        case "styled":
          return plainInline(t.children);
        default:
          return "";
      }
    })
    .join("");
}
