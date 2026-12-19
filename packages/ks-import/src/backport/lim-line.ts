import { normalizeBooleanArgs, opensBody, parseArgs, parseInline, printInline, speakerWithName, speechOpenAt, splitLineId, takeGuard, type Argument, type Inline, type Literal, type Registry } from "@liminalia/lang";

/**
 * 書き戻し処理で扱う .lim の行表現。通常の構文解析（`parse`）では行単位の対応が失われる要素があるため、行ごとに分類して読み取る。
 * `@if`、`@choice`、`@script`、`@html`、`@define` などのブロック構造はファイル先頭から順にスタックで追跡する（`readLimLines`）。
 */
export type LimLine =
  | { kind: "blank" }
  | { kind: "comment"; text: string }
  | { kind: "label"; name: string }
  /** `name` は台詞行の `{name …}` 指定（その行限りの表示名上書き。.ks には対応構文がないため戻せない）。 */
  | { kind: "text"; speaker: string; name?: string; body: string; content: Inline[] }
  /** `cond` は行末の `if=(式)` ガードの条件式（.ks の `cond=` 属性へ書き戻す）。 */
  | { kind: "command"; name: string; rest: string; args: Argument[]; cond?: string }
  | { kind: "set"; rest: string; cond?: string }
  | { kind: "jump"; name: "jump" | "call"; target: string; cond?: string }
  | { kind: "if" | "elif"; expr: string }
  | { kind: "else" }
  | { kind: "end"; closes: Block | null }
  | { kind: "choice" }
  | { kind: "option"; body: string; content: Inline[]; target: string; args: Argument[] }
  /** `@script` の開始行（`open: true`）およびその内部行（`@html` ブロック内の行もこの種別で保持）。 */
  | { kind: "script"; code: string; open?: true }
  | { kind: "define"; text: string }
  | { kind: "use"; file: string };

/**
 * `@end` で閉じるブロック種別。`while` / `for` / `with` / `body`（`@staff-roll` などの本体）は TyranoScript に対応構文がないため、
 * 書き戻し時には未対応エラーとして報告する（`body` ブロック内の行はコメント扱いで読み飛ばす）。
 */
type Block = "if" | "choice" | "script" | "html" | "define" | "while" | "for" | "with" | "body";

/** シナリオ全体を行単位で解析する。話者一覧は台詞行の判定に使用する（`parse` と同様に長い名前から優先マッチ）。 */
export function readLimLines(source: string, speakers: Iterable<string>): LimLine[] {
  const names = [...speakers].sort((a, b) => b.length - a.length);
  const rows = source.replace(/\n$/, "").split("\n");
  const out: LimLine[] = [];
  const stack: Block[] = [];
  for (const raw of rows) {
    let line = raw.replace(/\r$/, "").replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
    const top = stack.at(-1);
    if (top === "body") {
      if (line === "@end") {
        stack.pop();
        out.push({ kind: "end", closes: top });
      } else out.push({ kind: "comment", text: raw });
      continue;
    }
    if (top === "script" || top === "html") {
      if (line === "@end") {
        stack.pop();
        out.push({ kind: "end", closes: top });
      } else out.push({ kind: "script", code: raw });
      continue;
    }
    if (line === "") {
      out.push({ kind: "blank" });
      continue;
    }
    if (top === "define" && line !== "@end") {
      out.push({ kind: "define", text: raw });
      continue;
    }
    if (line.startsWith("//")) {
      out.push({ kind: "comment", text: line.slice(2) });
      continue;
    }
    if (top === "choice" && line !== "@end") {
      // 行末の固定行 ID（#line:ID）は翻訳・ボイス紐付け用のキーであり、.ks には書き戻さない
      out.push(readOption(withoutLineId(line)) ?? { kind: "comment", text: line });
      continue;
    }
    if (line.startsWith("# ")) {
      out.push({ kind: "label", name: line.slice(2).trim() });
      continue;
    }
    const m = /^@([a-z][a-z0-9-]*)(?: (.*))?$/.exec(line);
    if (m) {
      const name = m[1]!;
      let rest = (m[2] ?? "").trim();
      // 行末の if=(式) ガードは .ks の cond= 属性へ変換する。ブロック開始キーワードには付与できない
      const g = ["if", "elif", "else", "end", "while", "for", "with", "choice", "define", "function", "script", "use"].includes(name) ? null : takeGuard(rest);
      const cond = g ? { cond: g.source.trim() } : {};
      if (g) rest = `${rest.slice(0, g.at)}${rest.slice(g.end)}`.replace(/\s+/g, " ").trim();
      switch (name) {
        case "if":
          stack.push("if");
          out.push({ kind: "if", expr: rest });
          continue;
        case "while":
        case "for":
        case "with":
          stack.push(name);
          out.push({ kind: "command", name, rest, args: [] });
          continue;
        case "elif":
          out.push({ kind: "elif", expr: rest });
          continue;
        case "else":
          out.push({ kind: "else" });
          continue;
        case "end":
          out.push({ kind: "end", closes: stack.pop() ?? null });
          continue;
        case "choice":
          stack.push("choice");
          out.push({ kind: "choice" });
          continue;
        case "script":
          stack.push("script");
          out.push({ kind: "script", code: "", open: true });
          continue;
        case "define":
          stack.push("define");
          out.push({ kind: "define", text: raw });
          continue;
        case "function":
          // @function による式関数定義は TyranoScript に対応構文がないため、新規追加分は書き戻し不可として扱う
          out.push({ kind: "define", text: raw });
          continue;
        case "set":
          out.push({ kind: "set", rest, ...cond });
          continue;
        case "jump":
        case "call":
          out.push({ kind: "jump", name, target: rest, ...cond });
          continue;
        case "use":
          out.push({ kind: "use", file: rest });
          continue;
        default:
          // @html は対応する @end までの生テキストを保持する
          if (name === "html") stack.push("html");
          else if (opensBody(name, rest)) stack.push("body");
          out.push({ kind: "command", name, rest, args: parseArgs(rest, 1).args, ...cond });
          continue;
      }
    }
    // 台詞行（`話者「…」` または `話者 "…"`）。クォート直前の半角スペース1つは区切りとして除き、.ks にはクォートから本文として出力する
    // 行末の固定行 ID（#line:ID）は翻訳・ボイス用のキーであり本文ではないため除去する
    line = withoutLineId(line);
    const speaker = names.find((s) => line.startsWith(s) && speechOpenAt(line, s.length) >= 0) ?? "";
    const named = speaker === "" ? speakerWithName(line, names) : null;
    if (named) {
      const body = line.slice(named.end);
      out.push({ kind: "text", speaker: named.speaker, name: named.inner, body, content: parseInline(body).content });
      continue;
    }
    const body = line.slice(speaker === "" ? 0 : speechOpenAt(line, speaker.length));
    out.push({ kind: "text", speaker, body, content: parseInline(body).content });
  }
  return out;
}

/** 行末の `#line:ID` を除去する（有効な行 ID 形式でなければ本文のまま残す）。 */
function withoutLineId(line: string): string {
  return splitLineId(line).body.replace(/[ \t]+$/, "");
}

function readOption(line: string): LimLine | null {
  const arrow = line.lastIndexOf(" -> ");
  if (!line.startsWith("- ") || arrow < 0) return null;
  const after = line.slice(arrow + 4).trim();
  const space = after.indexOf(" ");
  const body = line.slice(2, Math.max(2, arrow));
  return {
    kind: "option",
    body,
    content: parseInline(body).content,
    target: space < 0 ? after : after.slice(0, space),
    args: space < 0 ? [] : parseArgs(after.slice(space + 1).trim(), 1).args,
  };
}

/** リテラル値を意味比較用の正規化キーに変換する（時間はミリ秒、色は小文字、文字列はクォートなしの値に統一）。 */
export function literalKey(v: Literal): string {
  switch (v.kind) {
    case "string":
      return `s:${v.value}`;
    case "number":
      return `n:${v.value}`;
    case "duration":
      return `d:${v.ms}`;
    case "bool":
      return `b:${v.value}`;
    case "color":
      return `c:${v.value.toLowerCase()}`;
    case "expr":
      return `e:${v.source.replace(/\s+/g, "")}`;
  }
}

/**
 * コマンド行を意味比較用の正規化構造に変換する。名前付きパラメータの順序差を吸収し、
 * `registry` にコマンド仕様がある場合は既定値と一致する名前付きパラメータを省略時と同一視する。
 */
export function commandKey(name: string, args: readonly Argument[], registry?: Registry): { name: string; positional: string[]; named: Map<string, string> } {
  const spec = registry?.get(name);
  const positional: string[] = [];
  const named = new Map<string, string>();
  for (const a of spec ? normalizeBooleanArgs(spec, args) : args) {
    if (a.key === null) positional.push(literalKey(a.value));
    else named.set(a.key, literalKey(a.value));
  }
  if (spec) {
    for (const [key, p] of Object.entries(spec.params)) {
      if (p.default === undefined || !named.has(key)) continue;
      // @layer-text の overwrite などが有効な場合は、既定値と同じ値でも明示指定に意味があるため残す
      const sig = p.significantIf;
      if (sig !== undefined && (named.get(sig) ?? (spec.params[sig]?.default === "true" ? "b:true" : "b:false")) !== "b:false") continue;
      const def = parseArgs(p.default, 1).args[0];
      if (def && literalKey(def.value) === named.get(key)) named.delete(key);
    }
  }
  return { name, positional, named };
}

/**
 * 1行を意味比較用の正規化文字列に変換する。空行とコメントは比較対象外として null を返す。
 * 本文はエスケープ表記の揺れを揃え、コマンドはパラメータ順と既定値の有無を正規化する。
 */
export function normalizeLimLine(line: LimLine, registry?: Registry): string | null {
  switch (line.kind) {
    case "blank":
    case "comment":
    case "use":
      return null;
    case "text":
      return `text:${line.speaker}:${printInline(line.content)}`;
    case "option":
      return `option:${printInline(line.content)}->${line.target}:${argsText("", line.args, registry)}`;
    case "command":
      return argsText(line.name, line.args, registry) + condKey(line.cond);
    case "set":
      return `set:${line.rest.replace(/\s+/g, "")}${condKey(line.cond)}`;
    case "jump":
      return `${line.name}:${line.target}${condKey(line.cond)}`;
    case "if":
    case "elif":
      return `${line.kind}:${line.expr.replace(/\s+/g, "")}`;
    case "end":
      return `end:${line.closes ?? ""}`;
    case "label":
      return `label:${line.name}`;
    case "script":
      return `script:${line.code.trim()}`;
    case "define":
      return `define:${line.text.trim()}`;
    case "else":
    case "choice":
      return line.kind;
  }
}

/** 行末の `if=(式)` ガードを比較用キー文字列に整形する（条件なしなら空文字）。 */
function condKey(cond: string | undefined): string {
  return cond === undefined ? "" : ` if:${cond.replace(/\s+/g, "")}`;
}

function argsText(name: string, args: readonly Argument[], registry?: Registry): string {
  const k = commandKey(name, args, registry);
  return `@${name} ${k.positional.join(" ")} ${[...k.named].sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => `${key}=${v}`).join(" ")}`.trim();
}
