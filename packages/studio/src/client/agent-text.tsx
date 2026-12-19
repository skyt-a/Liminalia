import { createMemo, For } from "solid-js";
import type { JSX } from "@solidjs/web";

/**
 * エージェント応答の軽量 Markdown レンダラ。生の HTML タグは解釈せず、安全な JSX 要素ツリーとして構築する。
 * 見出し（`#`）、箇条書き（`-` および `1.`）、引用（`>`）、コードブロック（```` ``` ````）、テーブル（`|`）、段落、
 * およびインラインの `` `コード` ``、`**太字**`、`[テキスト](リンク)` に対応する。
 * 標準ではリンクをクリック可能な `<a>` にせずテキスト／コード表示に留める（作業コピー内のローカルパス等を指すため）。
 * `code` レンダラを渡すとインラインコードとリンクをカスタム描画（アセット名をクリック可能にする等）でき、
 * `lineRef` レンダラを渡すと本文中の行番号表記（「373行」「360〜373 行目」等）をエディタジャンプ用のボタン等に変換できる。
 */

export type TableAlign = "left" | "center" | "right" | null;

export type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "code"; text: string; lang?: string }
  | { kind: "table"; headers: string[]; align: TableAlign[]; rows: string[][] }
  | { kind: "para"; text: string };

/** Markdown テーブルの 1 行をセル配列に分割する。パイプ `|` を含まない行は null を返す。 */
function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const cells: string[] = [];
  let cur = "";
  let pipes = 0;
  let startsWithPipe = false;
  let endsWithPipe = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      const end = trimmed.indexOf("`", i + 1);
      if (end !== -1) {
        for (let j = i; j <= end; j++) {
          if (trimmed[j] === "\\" && trimmed[j + 1] === "|" && j + 1 < end) {
            cur += "|";
            j++;
          } else {
            cur += trimmed[j]!;
          }
        }
        i = end;
        continue;
      }
    }
    if (ch === "|") {
      if (i === 0) startsWithPipe = true;
      if (i === trimmed.length - 1) endsWithPipe = true;
      pipes++;
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (pipes === 0) return null;
  cells.push(cur.trim());
  if (startsWithPipe) cells.shift();
  if (endsWithPipe) cells.pop();
  return cells.length > 0 ? cells : null;
}

/** Markdown テーブルの区切り行（`|---|:---:|---:|` など）をパースし、列ごとの揃え位置配列を返す（区切り行でなければ null）。 */
function parseTableAlign(line: string): TableAlign[] | null {
  const cells = splitTableRow(line);
  if (!cells) return null;
  const align: TableAlign[] = [];
  for (const c of cells) {
    if (!/^:?-{1,}:?$/.test(c)) return null;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    align.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return align;
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) out.push({ kind: "para", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*```([^\s`]*)/.exec(line);
    if (fence) {
      flush();
      const lang = fence[1] ?? "";
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      out.push(lang ? { kind: "code", lang, text: code.join("\n") } : { kind: "code", text: code.join("\n") });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ kind: "heading", level: h[1]!.length, text: h[2]! });
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = !item[1];
      const last = out.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[3]!);
      else out.push({ kind: "list", ordered, items: [item[3]!] });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      flush();
      const last = out.at(-1);
      if (last?.kind === "quote") last.text += `\n${q[1]}`;
      else out.push({ kind: "quote", text: q[1]! });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    const headers = splitTableRow(line);
    const align = headers && i + 1 < lines.length ? parseTableAlign(lines[i + 1]!) : null;
    if (headers && align && headers.length === align.length) {
      flush();
      const rows: string[][] = [];
      for (i += 2; i < lines.length; i++) {
        const rowLine = lines[i]!;
        if (
          rowLine.trim() === "" ||
          /^\s*```/.test(rowLine) ||
          /^(#{1,6})\s+/.test(rowLine) ||
          /^\s*(?:([-*+])|(\d+)[.)])\s+/.test(rowLine) ||
          /^\s*>\s?/.test(rowLine)
        ) {
          i--;
          break;
        }
        const cells = splitTableRow(rowLine);
        if (!cells) {
          i--;
          break;
        }
        rows.push(headers.map((_, idx) => cells[idx] ?? ""));
      }
      out.push({ kind: "table", headers, align, rows });
      continue;
    }
    // インデントされた継続行は直前のリスト項目の末尾に結合する
    const last = out.at(-1);
    if (para.length === 0 && last?.kind === "list" && /^\s{2,}\S/.test(line)) {
      last.items[last.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}

/** インライン要素のトークン。Markdown リンクは code トークンに変換し、リンク先を href に保持する。 */
export type InlinePart = { kind: "text" | "code" | "strong"; text: string; href?: string };

/** インラインコードおよびリンクを描画するカスタムレンダラ（target はリンクなら href、通常コードなら text。null を返すと標準の `<code>` で描画）。 */
export type CodeRenderer = (text: string, target: string) => JSX.Element | null;

/** 本文中の行番号参照を描画するカスタムレンダラ（from〜to は行範囲、text は元表記。null を返すとプレーンテキストのまま描画）。 */
export type LineRefRenderer = (from: number, to: number, text: string) => JSX.Element | null;

/** 本文中の行番号表記にマッチする正規表現（「373行」「373 行目」「360〜373行」「360-373 行」「L373」「L360-L373」「line 373」など）。 */
const RANGE = String.raw`\s*[〜~～\-–]\s*`;
const LINE_REF = new RegExp(
  [
    // 「L373」「L360-L373」「L360–373」（「L373行」も単一マッチに含め、英数字に続く L は除外する）
    String.raw`(?<![A-Za-z0-9])L(\d{1,6})(?:${RANGE}L?(\d{1,6}))?(?![0-9])(?:\s*行目?)?`,
    // 「line 373」「lines 360-373」（英語応答での行番号表記）
    String.raw`(?<![A-Za-z0-9])[Ll]ines?\s+(\d{1,6})(?:${RANGE}(\d{1,6}))?(?![0-9])`,
    // 「373行」「373 行目」「360〜373行」（日本語の行番号表記）
    String.raw`(?<!\d)(\d{1,6})(?:${RANGE}(\d{1,6}))?\s*行目?`,
  ].join("|"),
  "g",
);

/** テキストを行番号参照トークンと通常テキストトークンに分割する。 */
export function lineRefParts(text: string): ({ kind: "text"; text: string } | { kind: "line"; text: string; from: number; to: number })[] {
  const out: ({ kind: "text"; text: string } | { kind: "line"; text: string; from: number; to: number })[] = [];
  let at = 0;
  for (const m of text.matchAll(LINE_REF)) {
    if (m.index > at) out.push({ kind: "text", text: text.slice(at, m.index) });
    const from = Number(m[1] ?? m[3] ?? m[5]);
    const end = m[2] ?? m[4] ?? m[6];
    const to = end !== undefined ? Number(end) : from;
    out.push({ kind: "line", text: m[0], from, to: Math.max(from, to) });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

/** コードブロックを描画するカスタムレンダラ（null を返すと標準の `<pre><code>` で描画）。 */
export type CodeBlockRenderer = (code: string, lang: string, index: number) => JSX.Element | null;

function strListEqual(a: readonly (string | null)[], b: readonly (string | null)[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 2 つのブロックが同一内容かを判定する（ストリーミング更新時に変化のない既存ブロックの DOM 再生成を防ぎ、スクロール位置のリセットを抑止する）。 */
function blockEqual(a: Block, b: Block): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind === "heading" && b.kind === "heading") return a.level === b.level && a.text === b.text;
  if (a.kind === "list" && b.kind === "list") return a.ordered === b.ordered && strListEqual(a.items, b.items);
  if (a.kind === "quote" && b.kind === "quote") return a.text === b.text;
  if (a.kind === "code" && b.kind === "code") return a.text === b.text && (a.lang ?? "") === (b.lang ?? "");
  if (a.kind === "table" && b.kind === "table") {
    if (!strListEqual(a.headers, b.headers) || !strListEqual(a.align, b.align) || a.rows.length !== b.rows.length) return false;
    for (let i = 0; i < a.rows.length; i++) if (!strListEqual(a.rows[i]!, b.rows[i]!)) return false;
    return true;
  }
  if (a.kind === "para" && b.kind === "para") return a.text === b.text;
  return false;
}

/** 1 行のテキストをインライン要素（`` `コード` ``、`**太字**`、`[文字](リンク先)`）と通常テキストに分解する。 */
export function inlineParts(text: string): InlinePart[] {
  const out: InlinePart[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > at) out.push({ kind: "text", text: text.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ kind: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "strong", text: m[2] });
    else out.push({ kind: "code", text: m[3]!, href: m[4]! });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

/** プレーンテキストを描画する（lineRef が指定されていれば行番号表記をカスタム要素に変換）。 */
function words(text: string, lineRef: LineRefRenderer | undefined): JSX.Element {
  if (!lineRef) return <>{text}</>;
  return <>{lineRefParts(text).map((p) => (p.kind === "line" ? (lineRef(p.from, p.to, p.text) ?? p.text) : p.text))}</>;
}

/** リンクではないインラインコードの中身が行番号表記のみ（`` `L373` `` や `` `373行` ``）であれば行番号参照として描画する。 */
function codeLineRef(p: InlinePart, lineRef: LineRefRenderer | undefined): JSX.Element | null {
  if (!lineRef || p.href) return null;
  const parts = lineRefParts(p.text.trim());
  const only = parts.length === 1 ? parts[0]! : null;
  return only?.kind === "line" ? lineRef(only.from, only.to, p.text) : null;
}

/** インラインテキストを JSX 要素配列に変換する。 */
function inline(text: string, code: CodeRenderer | undefined, lineRef?: LineRefRenderer): JSX.Element[] {
  return inlineParts(text).map((p) =>
    p.kind === "code" ? (codeLineRef(p, lineRef) ?? code?.(p.text, p.href ?? p.text) ?? <code>{p.text}</code>) : p.kind === "strong" ? <strong>{words(p.text, lineRef)}</strong> : words(p.text, lineRef),
  );
}

function block(b: Block, code: CodeRenderer | undefined, codeBlock: CodeBlockRenderer | undefined, index: number, lineRef: LineRefRenderer | undefined): JSX.Element {
  if (b.kind === "heading") return <p class="agent-text-h">{inline(b.text, code, lineRef)}</p>;
  if (b.kind === "list") {
    const items = b.items.map((it) => <li>{inline(it, code, lineRef)}</li>);
    return b.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
  }
  if (b.kind === "quote") return <blockquote>{inline(b.text, code, lineRef)}</blockquote>;
  if (b.kind === "code") return codeBlock?.(b.text, b.lang ?? "", index) ?? <pre><code>{b.text}</code></pre>;
  if (b.kind === "table") {
    return (
      <div class="agent-text-table">
        <table>
          <thead>
            <tr>
              {b.headers.map((h, i) => (
                <th data-align={b.align[i] ?? undefined}>{inline(h, code, lineRef)}</th>
              ))}
            </tr>
          </thead>
          {b.rows.length > 0 ? (
            <tbody>
              {b.rows.map((row) => (
                <tr>
                  {row.map((cell, i) => (
                    <td data-align={b.align[i] ?? undefined}>{inline(cell, code, lineRef)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          ) : null}
        </table>
      </div>
    );
  }
  return <p>{inline(b.text, code, lineRef)}</p>;
}

function BlockView(props: { block: Block; index: number; code?: CodeRenderer | undefined; codeBlock?: CodeBlockRenderer | undefined; lineRef?: LineRefRenderer | undefined }): JSX.Element {
  return <>{block(props.block, props.code, props.codeBlock, props.index, props.lineRef)}</>;
}

export function AgentText(props: { text: string; class?: string; code?: CodeRenderer | undefined; codeBlock?: CodeBlockRenderer | undefined; lineRef?: LineRefRenderer | undefined }): JSX.Element {
  const blocks = createMemo(() => parseBlocks(props.text));
  return (
    <div class={["agent-text", props.class ?? ""]}>
      <For each={blocks()} keyed={false}>
        {(b, i) => {
          const stable = createMemo(b, { equals: blockEqual });
          return <BlockView block={stable()} index={i} code={props.code} codeBlock={props.codeBlock} lineRef={props.lineRef} />;
        }}
      </For>
    </div>
  );
}
