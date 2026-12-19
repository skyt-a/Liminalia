import { opensBody, speechOpenAt, splitLineId } from "@liminalia/lang";
/**
 * AST を構築せずに行単位で軽量に行種別を判定する分類器（キー入力のたびに全行を再走査するため高速性を優先）。
 * 判定ルールは `@liminalia/lang` のパーサと揃えてあり、エディタのシンタックスハイライト、コマンドチップ表示、コード折りたたみ、演出持続トラックで使用する。
 */

export type LineKind =
  | "blank"
  | "comment"
  | "label"
  /** 演出などの通常コマンド行（制御フロー系コマンドを除く）。 */
  | "command"
  /** 制御フロー・宣言系コマンド行（`@if`, `@choice`, `@end`, `@set`, `@jump` など）。 */
  | "flow"
  /** `@choice` ブロック内の選択肢行。 */
  | "option"
  /** `@script` や `@html` などの生テキストブロック内部の行。 */
  | "script"
  | "say"
  | "prose";

export interface LineInfo {
  kind: LineKind;
  /** コマンド名（command / flow）、ラベル名（label）、または話者名（say）。 */
  name: string | null;
  /** 台詞行の `{name 表示名}` 指定の内容（その行限りで名前欄に表示する文字列、記述されたままのテキスト）。 */
  display?: string;
  /** `@define` マクロ定義ブロック内の行かどうか。 */
  inDefine: boolean;
  /** `@end` までの後続行を生テキスト本体として持つ開始コマンド行か（`@html`、および `file=` 指定のない `@staff-roll`）。 */
  body?: true;
}

/** 制御フロー・宣言系コマンド名の一覧（エディタ上でコマンドチップ化や折りたたみの対象外とする）。 */
export const FLOW_COMMANDS: ReadonlySet<string> = new Set(["if", "elif", "else", "while", "for", "with", "content", "end", "choice", "define", "function", "script", "set", "let", "jump", "call", "return", "use"]);

/** エディタ色分け用のコマンド分類（bg: 背景・トランジション、bgm: BGM、se: 効果音・ボイス、ch: 立ち絵、flow: 変数・選択肢・分岐などの制御フロー、sys: その他システム系）。 */
export type CommandKind = "bg" | "bgm" | "se" | "ch" | "flow" | "sys";

const KIND_OF: Record<string, CommandKind> = Object.fromEntries([
  ...["bg", "scene-change", "bg-place", "transition", "wait-transition", "image", "free-image", "movie", "bg-movie", "stop-bg-movie", "wait-bg-movie", "blend-movie"].map((n) => [n, "bg"]),
  ...["bgm", "stop-bgm", "pause-bgm", "resume-bgm", "bgm-volume", "wait-bgm"].map((n) => [n, "bgm"]),
  ...["se", "stop-se", "pause-se", "resume-se", "se-volume", "wait-se", "voice", "voice-auto", "voice-auto-off", "stop-voice", "wait-voice", "text-sound", "text-sound-off"].map((n) => [n, "se"]),
  ...["chara", "chara-hide", "chara-hide-all", "chara-move", "chara-shake", "chara-config"].map((n) => [n, "ch"]),
]);

/** コマンド名から色分け分類を返す（制御フロー系は "flow"、未登録コマンドやプロジェクト独自マクロは "sys"）。 */
export function commandKind(name: string): CommandKind {
  return KIND_OF[name] ?? (FLOW_COMMANDS.has(name) ? "flow" : "sys");
}

const NAME_OPEN = "{name ";

/**
 * `話者{name 表示名}「…」`（または `Yui{name ???} "…"`）形式の台詞行であれば、話者名と `{name …}` 内の表示名を返す。
 * `{name …}` の直後に台詞の開き括弧または引用符（引用符の前に限り半角スペース 1 つ許容）が続く場合のみ一致とする。speakers は文字数の長い順に渡すこと。
 */
export function speakerWithName(line: string, speakers: readonly string[]): { speaker: string; inner: string } | null {
  for (const s of speakers) {
    if (!line.startsWith(s) || !line.startsWith(NAME_OPEN, s.length)) continue;
    let depth = 1;
    let i = s.length + NAME_OPEN.length;
    for (; i < line.length && depth > 0; i++) {
      const c = line[i];
      if (c === "\\") i++;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
    }
    if (depth !== 0 || speechOpenAt(line, i) < 0) continue;
    return { speaker: s, inner: line.slice(s.length + NAME_OPEN.length, i - 1) };
  }
  return null;
}

/** 行配列を走査して各行の種別情報を返す。戻り値配列のインデックスは 0 始まり（行番号 - 1）。 */
export function classifyLines(lines: readonly string[], speakers: readonly string[]): LineInfo[] {
  const sorted = [...speakers].sort((a, b) => b.length - a.length);
  const out: LineInfo[] = new Array(lines.length);
  const stack: ("if" | "define" | "choice")[] = [];
  let inScript = false;
  let defineDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.replace(/^[ \t]+/, "").replace(/[ \t\r]+$/, "");
    const inDefine = defineDepth > 0;
    if (inScript) {
      if (line === "@end") {
        inScript = false;
        out[i] = { kind: "flow", name: "end", inDefine };
      } else out[i] = { kind: "script", name: null, inDefine };
      continue;
    }
    if (line === "") {
      out[i] = { kind: "blank", name: null, inDefine };
      continue;
    }
    if (stack.at(-1) === "choice" && line !== "@end") {
      out[i] = { kind: line.startsWith("//") ? "comment" : "option", name: null, inDefine };
      continue;
    }
    if (line.startsWith("//")) {
      out[i] = { kind: "comment", name: null, inDefine };
      continue;
    }
    if (line.startsWith("#")) {
      const m = /^# (.+)$/.exec(line);
      out[i] = { kind: "label", name: m ? m[1]! : null, inDefine };
      continue;
    }
    if (line.startsWith("@")) {
      const m = /^@(\S*)(?:\s+(.*))?$/.exec(line)!;
      const name = m[1]!;
      if (!FLOW_COMMANDS.has(name)) {
        // @html および file= なしの @staff-roll は @script と同様に @end までを生テキスト本体として扱う
        const body = opensBody(name, m[2] ?? "");
        out[i] = { kind: "command", name, inDefine, ...(body ? { body: true as const } : {}) };
        if (body) inScript = true;
        continue;
      }
      out[i] = { kind: "flow", name, inDefine };
      switch (name) {
        case "if":
        case "choice":
          stack.push(name);
          break;
        case "while":
        case "for":
        case "with":
          stack.push("if");
          break;
        case "define":
          stack.push("define");
          defineDepth++;
          break;
        case "script":
          inScript = true;
          break;
        case "end": {
          const top = stack.pop();
          if (top === "define") defineDepth--;
          break;
        }
      }
      continue;
    }
    const speaker = sorted.find((s) => line.startsWith(s) && speechOpenAt(line, s.length) >= 0);
    // 話者{name 表示名}「…」形式の判定（@liminalia/lang の speakerWithName と同一ルール）
    const named = speaker ? null : speakerWithName(line, sorted);
    out[i] = speaker ? { kind: "say", name: speaker, inDefine } : named ? { kind: "say", name: named.speaker, display: named.inner, inDefine } : { kind: "prose", name: null, inDefine };
  }
  return out;
}

/** 本文テキスト行（ゲーム内で 1 ページ分の表示となる台詞または地の文）か判定する。 */
export function isText(info: LineInfo | undefined): boolean {
  return info !== undefined && (info.kind === "say" || info.kind === "prose");
}

/** コマンド行から先頭のインデント・`@`・行末空白を除いたコマンド本体部分を返す。 */
export function commandSource(line: string): string {
  return line.trim().replace(/^@/, "");
}

/** 話者名と台詞本文から 1 行の台詞テキストを組み立てる（和文括弧は直結、欧文引用符の前には半角スペースを挟む。例: `ユイ「…」`, `Yui "…"`）。 */
export { speechLine } from "@liminalia/lang";

/**
 * 台詞行から話者名（および引用符前の半角スペース 1 つ）を除いた本文テキストと行頭からの文字オフセットを返す（地の文はインデントを除いた全体）。
 * 行末の固定行 ID（` #line:ID`）は本文から除外し、本文編集時も末尾に維持できるようにする。
 */
export function textContent(line: string, info: LineInfo): { text: string; offset: number } {
  const indent = /^[ \t]*/.exec(line)![0].length;
  let skip = info.kind === "say" && info.name ? info.name.length + (info.display !== undefined ? NAME_OPEN.length + info.display.length + 1 : 0) : 0;
  if (info.kind === "say" && info.name) skip = Math.max(skip, speechOpenAt(line, indent + skip) - indent);
  return { text: splitLineId(line.replace(/\r$/, "")).body.slice(indent + skip).replace(/[ \t\r]+$/, ""), offset: indent + skip };
}
