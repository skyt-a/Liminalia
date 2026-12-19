import { opensBody, speechOpenAt } from "@liminalia/lang";
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StreamParser, type StringStream } from "@codemirror/language";
import { Tag } from "@lezer/highlight";
import { commandKind, FLOW_COMMANDS } from "../model/lines.ts";

/**
 * `.lim` シナリオ構文のシンタックスハイライト定義。`StreamLanguage` で表示領域付近から行単位に逐次トークン化するため長大なファイルでも軽量に動作する。
 * 台詞の話者名・地の文・`@` コマンドと引数・`#` ラベル・`//` コメント・本文中の `{…}` インライン記法を識別する。
 */

export const limTags = {
  speaker: Tag.define(),
  command: Tag.define(),
  /** コマンドカテゴリ別のコマンド名ハイライトタグ（背景・BGM・効果音・立ち絵）。 */
  cmdBg: Tag.define(),
  cmdBgm: Tag.define(),
  cmdSe: Tag.define(),
  cmdCh: Tag.define(),
  flow: Tag.define(),
  param: Tag.define(),
  value: Tag.define(),
  string: Tag.define(),
  number: Tag.define(),
  expr: Tag.define(),
  label: Tag.define(),
  comment: Tag.define(),
  target: Tag.define(),
  option: Tag.define(),
  inline: Tag.define(),
  cue: Tag.define(),
  ruby: Tag.define(),
  escape: Tag.define(),
  script: Tag.define(),
  /** 台詞・地の文・選択肢行末の固定行 ID（`#line:ID`）用ハイライトタグ。 */
  lineId: Tag.define(),
};

/** 行末の固定行 ID（` #line:ID`、`@liminalia/lang` の `LINE_ID_PATTERN` と同一規則）の開始位置を返す（存在しなければ `-1`）。 */
function lineIdStart(line: string): number {
  const m = /[ \t]+#line:[A-Za-z0-9_-]+$/.exec(line);
  return m ? m.index : -1;
}

type Mode = "none" | "args" | "expr" | "target" | "option" | "option-args" | "text";

interface State {
  inChoice: boolean;
  inScript: boolean;
  mode: Mode;
  /** `{b …}` などのインライン装飾タグのネスト深度。 */
  depth: number;
}

function args(stream: StringStream): string | null {
  if (stream.eatSpace()) return null;
  if (stream.match(/^[a-z][a-z0-9-]*=/)) return "param";
  if (stream.match(/^"(?:\\.|[^"\\])*"?/)) return "string";
  if (stream.peek() === "(") {
    let depth = 0;
    while (!stream.eol()) {
      const c = stream.next();
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    return "expr";
  }
  if (stream.match(/^-?\d+(?:\.\d+)?(?:ms|s)?(?=\s|$)/)) return "number";
  if (stream.match(/^#[0-9a-fA-F]{3,8}(?=\s|$)/)) return "number";
  if (stream.match(/^(?:true|false)(?=\s|$)/)) return "number";
  stream.match(/^\S+/);
  return "value";
}

function expr(stream: StringStream): string | null {
  if (stream.eatSpace()) return null;
  if (stream.match(/^"(?:\\.|[^"\\])*"?/)) return "string";
  if (stream.match(/^-?\d+(?:\.\d+)?/)) return "number";
  if (stream.match(/^(?:game|temp|system)(?:\.[\p{L}\p{N}_]+)+/u)) return "param";
  if (stream.match(/^[\p{L}_][\p{L}\p{N}_]*/u)) return "value";
  stream.next();
  return "expr";
}

/** 本文（台詞括弧内および地の文）をトークン化し、`{…}` インライン記法を識別する。 */
function text(stream: StringStream, state: State): string | null {
  const c = stream.peek();
  if (c === "\\") {
    stream.next();
    stream.next();
    return "escape";
  }
  if (c === "}") {
    stream.next();
    if (state.depth > 0) state.depth--;
    return "inline";
  }
  if (c === "{") {
    if (stream.match(/^\{@/)) {
      // インラインコマンド `{@…}` は閉じ括弧までを1トークンとして扱う（引用符 `"…"` や括弧 `(…)` 内の `}` では閉じない）
      let quoted = false;
      let depth = 0;
      while (!stream.eol()) {
        const ch = stream.next();
        if (quoted && ch === "\\") stream.next();
        else if (ch === '"') quoted = !quoted;
        else if (!quoted && ch === "(") depth++;
        else if (!quoted && ch === ")") depth--;
        else if (!quoted && depth <= 0 && ch === "}") break;
      }
      return "cue";
    }
    if (stream.match(/^\{(?:click|noclick|br)\}/)) return "inline";
    // 話者名直後の表示名オーバーライド `{name 表示名}`（内部に `{= 式}` をネスト可能）
    if (stream.match(/^\{name (?:[^{}\\]|\\.|\{[^{}]*\})*\}/)) return "speaker";
    if (stream.match(/^\{r [^}]*\}?/)) return "ruby";
    if (stream.match(/^\{=[^}]*\}?/)) return "expr";
    if (stream.match(/^\{(?:b|i|c #[0-9a-fA-F]{3,8}|size \d+(?:\.\d+)?|mark #[0-9a-fA-F]{3,8}|fx (?:shake|wave|pop|fade|glow)(?: strength=\d+(?:\.\d+)?)?(?: speed=\d+(?:\.\d+)?)?|speed \d+(?:\.\d+)?(?:ms|s)) /)) {
      state.depth++;
      return "inline";
    }
    stream.next();
    return "inline";
  }
  stream.match(/^[^\\{}]+/);
  return null;
}

/** `.lim` 用 `StreamParser` を生成する（`speakers` は最長一致でマッチさせるため長い名前順に並んだ配列を返す関数）。 */
export function limParser(speakers: () => readonly string[]): StreamParser<State> {
  const tokenLine = (stream: StringStream, state: State): string | null => {
    if (stream.sol()) {
      state.mode = "none";
      state.depth = 0;
      if (state.inScript) {
        if (stream.match(/^\s*@end\s*$/)) {
          state.inScript = false;
          return "flow";
        }
        stream.skipToEnd();
        return "script";
      }
      if (stream.eatSpace()) return null;
    }
    if (state.mode === "none") {
      if (state.inChoice && !stream.match(/^@end\b/, false)) {
        if (stream.match("//")) {
          stream.skipToEnd();
          return "comment";
        }
        if (stream.match(/^- /)) {
          state.mode = "option";
          return "option";
        }
        stream.skipToEnd();
        return null;
      }
      if (stream.match("//")) {
        stream.skipToEnd();
        return "comment";
      }
      if (stream.peek() === "#") {
        stream.skipToEnd();
        return "label";
      }
      const cmd = stream.match(/^@([a-z][a-z0-9-]*)/) as RegExpMatchArray | null;
      if (cmd) {
        const name = cmd[1]!;
        if (name === "choice") state.inChoice = true;
        else if (name === "end") state.inChoice = false;
        else if (name === "script" || opensBody(name, stream.string.slice(stream.pos))) state.inScript = true;
        state.mode = ["if", "elif", "while", "for", "set", "let", "define", "function", "return"].includes(name) ? "expr" : ["jump", "call", "use"].includes(name) ? "target" : "args";
        if (FLOW_COMMANDS.has(name)) return "flow";
        const kind = commandKind(name);
        return kind === "bg" ? "cmdBg" : kind === "bgm" ? "cmdBgm" : kind === "se" ? "cmdSe" : kind === "ch" ? "cmdCh" : "command";
      }
      state.mode = "text";
      if (stream.peek() !== "\\") {
        const rest = stream.string.slice(stream.pos);
        const who = speakers().find((s) => rest.startsWith(s) && (speechOpenAt(rest, s.length) >= 0 || rest.startsWith("{name ", s.length)));
        if (who) {
          stream.pos += who.length;
          return "speaker";
        }
      }
    }
    switch (state.mode) {
      case "args":
      case "option-args":
        return args(stream);
      case "expr":
        return expr(stream);
      case "target":
        stream.skipToEnd();
        return "target";
      case "option": {
        if (stream.match(" -> ")) {
          stream.eatSpace();
          stream.match(/^\S+/);
          state.mode = "option-args";
          return "target";
        }
        if (stream.match(/^[^\\{}]+?(?= -> |$|[\\{}])/)) return null;
        return text(stream, state);
      }
      default:
        return text(stream, state);
    }
  };
  return {
    name: "lim",
    startState: () => ({ inChoice: false, inScript: false, mode: "none", depth: 0 }),
    copyState: (s) => ({ ...s }),
    token(stream, state) {
      // 台詞・地の文・選択肢行末の `#line:ID` は本文や引数に含めず独立した lineId トークンとして切り出す
      const idAt = !stream.sol() && (state.mode === "text" || state.mode === "option" || state.mode === "option-args") ? lineIdStart(stream.string) : -1;
      if (idAt >= 0 && stream.pos >= idAt) {
        stream.skipToEnd();
        return "lineId";
      }
      const start = stream.pos;
      const style = tokenLine(stream, state);
      const at = state.mode === "text" || state.mode === "option" || state.mode === "option-args" ? lineIdStart(stream.string) : -1;
      if (at > start && stream.pos > at) stream.backUp(stream.pos - at);
      return style;
    },
    tokenTable: Object.fromEntries(Object.entries(limTags)),
    languageData: { commentTokens: { line: "//" } },
  };
}

export function limLanguage(speakers: () => readonly string[]) {
  return StreamLanguage.define(limParser(speakers));
}

export const limHighlight = syntaxHighlighting(
  HighlightStyle.define(
    Object.entries(limTags).map(([name, tag]) => ({ tag, class: `lim-t-${name}` })),
  ),
);
