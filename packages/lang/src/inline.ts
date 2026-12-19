import { TEXT_EFFECTS, TEXT_VARIANTS, type DiagnosticFix, type Inline, type TextEffect, type TextVariantMode } from "./ast.ts";
import { parseArgs, printLiteral } from "./args.ts";
import { ExprError, parseExpr } from "./expr.ts";

export interface InlineError {
  code: string;
  message: string;
  /** 本文文字列の先頭からのオフセット（0始まり、UTF-16 コード単位）。 */
  offset: number;
  hint?: string;
  /** 診断レベル（省略時はエラー。全角記号の混入など解釈可能だが修正推奨のものは "warning"）。 */
  severity?: "warning";
  /** 対象行に適用可能な自動修正案。 */
  fix?: DiagnosticFix;
}

/**
 * シナリオ本文のインライン記法をパースする。特殊文字は `{`, `}`, `\` のみで、`{` は常にインライン要素の開始を表す。
 * リテラルの `{`, `}`, `\` を表示したい場合は `\{`, `\}`, `\\` とエスケープする。
 *
 * - `{r 漢字|かんじ}`: ルビ
 * - `{= 式}`: 式の評価値の埋め込み
 * - `{click}`: 行途中のクリック待ち
 * - `{noclick}`: 行末でクリック待ちせずに次へ進む（行末のみ記述可。パーサ側で検証する）
 * - `{br}`: 同一ページ内の改行
 * - `{speed 600ms ……}`: 囲んだ範囲のテキスト表示速度を変更
 * - `{@chara ユイカ smile}`: 本文の表示がその位置に達した時点でコマンドを実行
 * - `{b …}`, `{i …}`, `{c #rrggbb …}`: 太字、斜体、文字色（他のインライン要素のネスト可）
 * - `{size 32 …}`, `{mark #rrggbb …}`: 文字サイズ（px）、ハイライト背景色
 * - `{fx wave …}`: 文字アニメーション（shake / wave / pop / fade / glow）。`strength=`（振幅倍率）と `speed=`（速度倍率）を指定可（例: `{fx wave strength=2 speed=0.5 …}`）
 * - `{seq a|b|c}`, `{cycle …}`, `{once …}`, `{shuffle …}`: テキストの出し分け（通過回数に応じて `|` 区切りのいずれかを表示。リテラルの `|` は `\|`）
 *
 * column は src 先頭文字の行内列番号（1始まり）。インラインコマンドおよびそのパラメータの列番号（Argument.column）を行全体の列番号へ変換するために使用する。
 */
export function parseInline(src: string, column = 1): { content: Inline[]; errors: InlineError[] } {
  if (!/[{}\\]/.test(src)) return { content: src ? [{ kind: "text", text: src }] : [], errors: [] };
  const errors: InlineError[] = [];
  let i = 0;

  /** closing=true の場合は対応する `}` まで読み進めて停止し、閉じられたかも返す。bar=true の場合は出し分け区切りの `|` でも停止する。 */
  const parseSeq = (closing: boolean, bar = false): { nodes: Inline[]; closed: boolean; bar?: true } => {
    const out: Inline[] = [];
    let text = "";
    const flush = () => {
      if (text !== "") out.push({ kind: "text", text });
      text = "";
    };
    while (i < src.length) {
      const c = src[i]!;
      if (c === "\\") {
        const e = src[i + 1];
        if (e === undefined) {
          errors.push({ code: "dangling-escape", message: "行末の \\ は何もエスケープしていません", offset: i, hint: "\\ を表示するなら \\\\ と書きます" });
          i++;
          continue;
        }
        text += e;
        i += 2;
        continue;
      }
      if (bar && c === "|") {
        flush();
        i++;
        return { nodes: out, closed: false, bar: true };
      }
      if (c === "}") {
        if (closing) {
          flush();
          i++;
          return { nodes: out, closed: true };
        }
        errors.push({ code: "stray-brace", message: "対応する { のない } です", offset: i, hint: "} を本文に表示するなら \\} と書きます" });
        i++;
        continue;
      }
      if (c === "{") {
        flush();
        const element = parseElement();
        if (element) out.push(element);
        continue;
      }
      text += c;
      i++;
    }
    flush();
    return { nodes: out, closed: false };
  };

  /** 現在位置 i（`{` を指している）から1つのインライン要素をパースする。 */
  const parseElement = (): Inline | null => {
    const start = i;
    i++;
    if (src[i] === "=") {
      i++;
      const exprStart = i;
      let quoted = false;
      // 式中のオブジェクトリテラル `{…}` の閉じ括弧ではインライン要素を閉じないようネスト深さを追跡する
      let depth = 0;
      while (i < src.length && (quoted || depth > 0 || src[i] !== "}")) {
        if (src[i] === "\\" && quoted) i++;
        else if (src[i] === '"') quoted = !quoted;
        else if (!quoted && src[i] === "{") depth++;
        else if (!quoted && src[i] === "}") depth--;
        i++;
      }
      if (i >= src.length) return unclosed(start);
      const source = src.slice(exprStart, i).trim();
      i++;
      try {
        return { kind: "value", expr: parseExpr(source), source };
      } catch (e) {
        const offset = e instanceof ExprError ? exprStart + e.offset : exprStart;
        errors.push({ code: "bad-expression", message: e instanceof Error ? e.message : String(e), offset });
        return null;
      }
    }

    if (src[i] === "@") {
      // インラインコマンド。引用符 `"…"` や括弧 `(…)` 内の `}` では閉じない
      const bodyStart = i + 1;
      let quoted = false;
      let depth = 0;
      while (i < src.length && (quoted || depth > 0 || src[i] !== "}")) {
        if (quoted && src[i] === "\\") i++;
        else if (src[i] === '"') quoted = !quoted;
        else if (!quoted && src[i] === "(") depth++;
        else if (!quoted && src[i] === ")") depth--;
        i++;
      }
      if (i >= src.length) return unclosed(start);
      const body = src.slice(bodyStart, i);
      i++;
      const m = /^([a-z][a-z0-9-]*)(?: (.*))?$/s.exec(body);
      if (!m) {
        errors.push({ code: "bad-command-name", message: `コマンド名に使えるのは英小文字、数字、- だけです: {@${body}}`, offset: start });
        return null;
      }
      const argsText = m[2] ?? "";
      const argsOffset = bodyStart + m[1]!.length + 1;
      const parsed = parseArgs(argsText, column + argsOffset);
      for (const e of parsed.errors) errors.push({ code: e.code, message: e.message, offset: argsOffset + e.offset, ...(e.severity ? { severity: e.severity } : {}), ...(e.fix ? { fix: e.fix } : {}) });
      return { kind: "command", name: m[1]!, args: parsed.args, column: column + bodyStart - 1 };
    }

    const keyword = /^[a-z]+/.exec(src.slice(i))?.[0] ?? "";
    const after = src[i + keyword.length];
    if (keyword === "click" && after === "}") {
      i += keyword.length + 1;
      return { kind: "click" };
    }
    if (keyword === "noclick" && after === "}") {
      i += keyword.length + 1;
      return { kind: "noclick" };
    }
    if (keyword === "br" && after === "}") {
      i += keyword.length + 1;
      return { kind: "br" };
    }
    if ((keyword === "b" || keyword === "i") && after === " ") {
      i += 2;
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "style", style: keyword === "b" ? "bold" : "italic", children: nodes };
    }
    if (keyword === "speed" && after === " ") {
      i += keyword.length + 1;
      const d = /^(\d+(?:\.\d+)?)(ms|s)(?= )/.exec(src.slice(i));
      if (!d) {
        errors.push({ code: "bad-speed", message: "{speed の直後には一文字あたりの時間が必要です", offset: i, hint: "{speed 600ms ……}" });
        skipTo("}");
        return null;
      }
      i += d[0].length + 1;
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "speed", perChar: Number(d[1]) * (d[2] === "s" ? 1000 : 1), source: d[0], children: nodes };
    }
    if (keyword === "c" && after === " ") {
      i += 2;
      const color = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?= )/.exec(src.slice(i))?.[0];
      if (!color) {
        errors.push({ code: "bad-color", message: "{c の直後には #rgb / #rrggbb / #rrggbbaa の色が必要です", offset: i, hint: "{c #cc3333 本文}" });
        skipTo("}");
        return null;
      }
      i += color.length + 1;
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "color", color: color.toLowerCase(), children: nodes };
    }
    if (keyword === "size" && after === " ") {
      i += keyword.length + 1;
      const n = /^\d+(?:\.\d+)?(?= )/.exec(src.slice(i))?.[0];
      if (!n || Number(n) <= 0) {
        errors.push({ code: "bad-size", message: "{size の直後には文字サイズ（px の正の数）が必要です", offset: i, hint: "{size 32 本文}" });
        skipTo("}");
        return null;
      }
      i += n.length + 1;
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "size", size: Number(n), children: nodes };
    }
    if (keyword === "mark" && after === " ") {
      i += keyword.length + 1;
      const color = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?= )/.exec(src.slice(i))?.[0];
      if (!color) {
        errors.push({ code: "bad-color", message: "{mark の直後には #rgb / #rrggbb / #rrggbbaa の色が必要です", offset: i, hint: "{mark #ffff00 本文}" });
        skipTo("}");
        return null;
      }
      i += color.length + 1;
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "mark", color: color.toLowerCase(), children: nodes };
    }
    if (keyword === "dot" && after === " ") {
      i += keyword.length + 1;
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "emphasis", children: nodes };
    }
    if (keyword === "img" && after === " ") {
      i += keyword.length + 1;
      const m = /^([^\s{}]+)(?: (\d+(?:\.\d+)?))?\}/.exec(src.slice(i));
      if (!m || (m[2] !== undefined && Number(m[2]) <= 0)) {
        errors.push({ code: "bad-image", message: "{img の直後には画像（image フォルダからのパス）と、省けば高さ（px）を書きます", offset: i, hint: "{img icons/heart.png} か {img icons/heart.png 32}" });
        skipTo("}");
        return null;
      }
      const at = column + i;
      i += m[0].length;
      return { kind: "image", path: m[1]!, ...(m[2] !== undefined ? { height: Number(m[2]) } : {}), column: at };
    }
    if (keyword === "fx" && after === " ") {
      i += keyword.length + 1;
      const name = /^[a-z]+(?= )/.exec(src.slice(i))?.[0];
      if (!name || !(TEXT_EFFECTS as readonly string[]).includes(name)) {
        errors.push({ code: "bad-fx", message: `{fx の直後には文字の動き（${TEXT_EFFECTS.join("、")}）が必要です`, offset: i, hint: "{fx wave 本文}" });
        skipTo("}");
        return null;
      }
      i += name.length + 1;
      // 振幅倍率（strength=）と速度倍率（speed=）をこの順で読み取る（いずれも省略可）
      const tune: { strength?: number; speed?: number } = {};
      for (const key of ["strength", "speed"] as const) {
        const m = new RegExp(`^${key}=([^ }]*) `).exec(src.slice(i));
        if (!m) continue;
        const value = Number(m[1]);
        if (!/^\d+(?:\.\d+)?$/.test(m[1]!) || !(value > 0)) {
          errors.push({ code: "bad-fx", message: `{fx の ${key}= には正の数（1 で標準）を書きます`, offset: i, hint: "{fx wave strength=2 speed=0.5 本文}" });
          skipTo("}");
          return null;
        }
        tune[key] = value;
        i += m[0].length;
      }
      const { nodes, closed } = parseSeq(true);
      if (!closed) return unclosed(start);
      return { kind: "fx", effect: name as TextEffect, ...tune, children: nodes };
    }
    if ((TEXT_VARIANTS as readonly string[]).includes(keyword) && after === " ") {
      // テキストの出し分け。`|` で区切られた各分岐をインライン要素列としてパースする（内部にルビや `{= 式}` も記述可）
      i += keyword.length + 1;
      const items: Inline[][] = [];
      for (;;) {
        const part = parseSeq(true, true);
        if (!part.closed && !part.bar) return unclosed(start);
        items.push(part.nodes);
        if (part.closed) break;
      }
      return { kind: "variants", mode: keyword as TextVariantMode, items, children: items.flat() };
    }
    if (keyword === "r" && after === " ") {
      i += 2;
      // 親文字は区切り `|` まで読む。誤入力された全角 `｜` や区切りなしの `}` も検出し、具体的な診断メッセージを返す
      const base = readPlain("|", ["｜", "}"]);
      if (base === null) return unclosed(start);
      if (base.end === "}") {
        errors.push({ code: "bad-ruby", message: "ルビの読みの区切り | がありません", offset: start, hint: `{r ${base.text}|よみ} のように、親文字と読みを | で区切ります` });
        return null;
      }
      const separator = i - 1;
      const reading = readPlain("}");
      if (reading === null) return unclosed(start);
      if (base.end === "｜") {
        // IME 入力のまま打たれた全角 `｜` はルビとして解釈しつつ、半角 `|` への修正案付きエラーを報告する
        const head = src.slice(start, separator);
        errors.push({ code: "bad-ruby", message: "ルビの読みの区切りが全角の ｜ です（半角の | で区切ります）", offset: start, hint: `${head}|${reading.text}}`, fix: { kind: "replace", find: `${head}｜`, with: `${head}|` } });
      }
      if (base.text === "" || reading.text === "") {
        errors.push({ code: "empty-ruby", message: "ルビの親文字と読みは空にできません", offset: start, hint: "{r 漢字|かんじ}" });
        return null;
      }
      return { kind: "ruby", base: base.text, reading: reading.text };
    }

    errors.push({
      code: "unknown-inline",
      message: `{ のあとを解釈できません: {${src.slice(i, i + 8)}`,
      offset: start,
      hint: "ルビは {r 漢字|かんじ}、値は {= 式}、クリック待ちは {click}、行末でクリックを待たないなら {noclick}、改行は {br}、装飾は {b …} {i …} {c #色 …} {size 32 …} {mark #色 …} {dot …}（傍点）、画像は {img パス}、動きは {fx wave …}、出し分けは {seq a|b} {cycle …} {once …} {shuffle …}。{ を本文に表示するなら \\{ と書きます",
    });
    skipTo("}");
    return null;
  };

  /**
   * ネストを持たないプレーン文字列（ルビなど）を終端文字 end（または also のいずれか）まで読み取る。`\` によるエスケープに対応し、実際に停止した終端文字を end に返す。
   * 終端文字より先に `{` や予期しない `}` が出現するか行末に達した場合は null を返す。
   */
  const readPlain = (end: string, also: readonly string[] = []): { text: string; end: string } | null => {
    let out = "";
    while (i < src.length) {
      const c = src[i]!;
      if (c === "\\" && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      if (c === end || also.includes(c)) {
        i++;
        return { text: out, end: c };
      }
      if (c === "{" || c === "}") return null;
      out += c;
      i++;
    }
    return null;
  };

  const skipTo = (c: string) => {
    while (i < src.length && src[i] !== c) i++;
    if (i < src.length) i++;
  };

  const unclosed = (start: number): null => {
    errors.push({ code: "unclosed-inline", message: "{ が閉じていません", offset: start, hint: "} で閉じます。{ を本文に表示するなら \\{ と書きます" });
    i = src.length;
    return null;
  };

  const { nodes } = parseSeq(false);
  return { content: nodes, errors };
}

/** パース済みインライン AST を `.lim` のインライン記法文字列へ逆変換する（フォーマッタやマイグレーションで使用）。bar=true の場合は出し分け内部としてリテラルの `|` も `\|` にエスケープする。 */
export function printInline(content: Inline[], bar = false): string {
  return content.map((n) => printOne(n, bar)).join("");
}

function escapeText(text: string, bar = false): string {
  return text.replace(bar ? /[\\{}|]/g : /[\\{}]/g, (c) => `\\${c}`);
}

function printOne(node: Inline, bar: boolean): string {
  switch (node.kind) {
    case "text":
      return escapeText(node.text, bar);
    case "variants":
      return `{${node.mode} ${node.items.map((item) => printInline(item, true)).join("|")}}`;
    case "ruby":
      return `{r ${escapeText(node.base).replace(/\|/g, "\\|")}|${escapeText(node.reading)}}`;
    case "value":
      return `{= ${node.source}}`;
    case "click":
      return "{click}";
    case "noclick":
      return "{noclick}";
    case "br":
      return "{br}";
    case "speed":
      return `{speed ${node.source} ${printInline(node.children)}}`;
    case "command":
      return `{@${[node.name, ...node.args.map((a) => (a.key === null ? "" : `${a.key}=`) + printLiteral(a.value))].join(" ")}}`;
    case "style":
      return `{${node.style === "bold" ? "b" : "i"} ${printInline(node.children)}}`;
    case "color":
      return `{c ${node.color} ${printInline(node.children)}}`;
    case "size":
      return `{size ${node.size} ${printInline(node.children)}}`;
    case "mark":
      return `{mark ${node.color} ${printInline(node.children)}}`;
    case "fx":
      return `{fx ${node.effect}${node.strength !== undefined ? ` strength=${node.strength}` : ""}${node.speed !== undefined ? ` speed=${node.speed}` : ""} ${printInline(node.children)}}`;
    case "emphasis":
      return `{dot ${printInline(node.children)}}`;
    case "image":
      return `{img ${node.path}${node.height !== undefined ? ` ${node.height}` : ""}}`;
  }
}

/** インライン構文を除いた表示用プレーンテキストを抽出する（文字数カウントやテキスト検索用）。 */
export function plainText(content: Inline[]): string {
  return content
    .map((n) => {
      switch (n.kind) {
        case "text":
          return n.text;
        case "ruby":
          return n.base;
        case "value":
          return "";
        case "click":
        case "noclick":
          return "";
        case "br":
          return "\n";
        case "command":
          return "";
        case "speed":
        case "style":
        case "color":
        case "size":
        case "mark":
        case "fx":
        case "emphasis":
          return plainText(n.children);
        case "image":
          return "";
        case "variants":
          // 出し分け要素は実行時の通過回数で表示分岐が変わるため、文字数集計や検索用に全分岐を "/" で連結する
          return n.items.map((item) => plainText(item)).join("/");
      }
    })
    .join("");
}
