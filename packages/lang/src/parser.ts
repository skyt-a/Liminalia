import type {
  Argument,
  ChoiceOption,
  Diagnostic,
  DiagnosticFix,
  Expr,
  IfBranch,
  IgnoreDirective,
  Inline,
  Param,
  Script,
  Severity,
  Statement,
  Target,
} from "./ast.ts";
import { parseArgs as parseArgsText, parseLiteral, parseTargetText, printLiteral } from "./args.ts";
import { ExprError, parseExpr } from "./expr.ts";
import { parseInline } from "./inline.ts";
import { opensBody } from "./credits.ts";
import { splitLineId } from "./line-ids.ts";
import { speechOpenAt } from "./speech.ts";
import { commandShape } from "./fix.ts";
import { splitBom, stripBom } from "./encoding.ts";

export interface ParseOptions {
  /**
   * 台詞の話者として認識する名前の一覧。行頭がいずれかの話者名で始まり、直後に `「` `『` `（` `(` `"` `“` のいずれかが続く行を台詞としてパースする（`"` と `“` の直前には半角スペース1つを許容）。
   * 未登録の名前で始まる行は地の文として扱う（`それは「愛」だった` のような地の文を誤って台詞にしないため）。
   */
  speakers?: Iterable<string>;
}

export const NAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;

/** 行単位の条件ガード `if=(式)` を付与できない構文キーワード（ブロック開閉やトップレベル宣言）。 */
const NO_GUARD: ReadonlySet<string> = new Set(["if", "elif", "else", "end", "while", "for", "with", "choice", "define", "function", "script", "use"]);

/**
 * コマンド行のパラメータ文字列から条件ガード `if=(式)` を探す（引用符 `"…"` や括弧 `(…)` の外側で、先頭または空白直後にあるもの）。
 * `at` と `end` は `rest` 内での `if=(…)` の範囲、`source` は括弧内の式文字列を表す。存在しないか括弧が閉じていなければ null。
 */
export function takeGuard(rest: string): { at: number; end: number; source: string } | null {
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && rest.startsWith("if=(", i) && (i === 0 || /\s/.test(rest[i - 1]!))) {
      const close = closingParen(rest.slice(i + 3));
      if (close < 0) return null;
      const end = i + 3 + close + 1;
      if (end < rest.length && !/\s/.test(rest[end]!)) return null;
      return { at: i, end, source: rest.slice(i + 4, end - 1) };
    }
  }
  return null;
}

/** 通常のパラメータ列ではなく式やジャンプ先を直接記述するコマンド。`if=(式)` は使えるが、括弧なしの `if=…` は `parseArgs` を通らないため `takeBareGuard` で検出する。 */
const EXPRESSION_LINE: ReadonlySet<string> = new Set(["set", "let", "jump", "call", "return"]);

/** コマンド行から括弧 `(…)` で囲まれていない不正な `if=…` を検出する（引用符や括弧の外側で先頭または空白直後にあるもの。値は行末まで）。 */
function takeBareGuard(rest: string): { at: number; value: string } | null {
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && rest.startsWith("if=", i) && rest[i + 3] !== "(" && (i === 0 || /\s/.test(rest[i - 1]!))) {
      const value = rest.slice(i + 3).trim();
      return value === "" ? null : { at: i, value };
    }
  }
  return null;
}
const COMMAND_NAME = /^[a-z][a-z0-9-]*$/;
/** `@end` で閉じるブロックを開始する構文キーワード（`@html` と `@staff-roll` は本体行を持つ場合のみブロックになる。`credits.ts` の `opensBody`）。 */
const BLOCK_OPENERS: ReadonlySet<string> = new Set(["if", "while", "for", "with", "choice", "define", "script"]);

type Frame =
  | { kind: "root"; body: Statement[] }
  | { kind: "if"; node: Extract<Statement, { kind: "if" }>; body: Statement[] }
  /** `@while` / `@for` / `@with` のフレーム（AST 上は `loop` / `each` / `with` 付きの `if` ノードとして表現し、`@elif` や `@else` は許可しない）。 */
  | { kind: "while" | "for" | "with"; node: Extract<Statement, { kind: "if" }>; body: Statement[] }
  | { kind: "define"; node: Extract<Statement, { kind: "define" }>; body: Statement[] }
  | { kind: "choice"; node: Extract<Statement, { kind: "choice" }>; body: Statement[] };

// ---- .lim パーサ（行頭の ASCII インデントは構文上の意味を持たず、本文の字下げに使う全角スペースは保持する） ----
/** 幅ゼロ文字（全行で警告）および ASCII 空白以外の特殊スペース（コマンド、ラベル、選択肢のジャンプ先以降で警告）。 */
const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/;
const ODD_SPACE = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/;
const SPACE_NAMES: Record<string, string> = {
  "\u00a0": "ノーブレークスペース",
  "\u3000": "全角スペース",
  "\u200b": "幅ゼロの空白",
  "\u200c": "幅ゼロの非接合子",
  "\u200d": "幅ゼロの接合子",
  "\u2060": "単語結合子",
  "\ufeff": "BOM",
};

const NAME_OPEN = "{name ";

/** 診断抑制ディレクティブ `// lim-ignore コード…`（次の非コメント行に適用）および `// lim-ignore-file コード…`（ファイル全体に適用）。 */
const IGNORE_COMMENT = /^\/\/\s*lim-ignore(-file)?(?:\s+(.*))?$/;
/** ファイル先頭コメントに記述する下書き指定ディレクティブ `// lim: draft`。 */
const DRAFT_COMMENT = /^\/\/\s*lim:\s*draft\s*$/;

/** シナリオ先頭のコメント領域に `// lim: draft` が含まれるか判定する（`parse` の `Script.draft` と同条件で、フルパースせずに高速判定したい箇所で使用）。 */
export function isDraftSource(source: string): boolean {
  for (const raw of stripBom(source).split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (!line.startsWith("//")) return false;
    if (DRAFT_COMMENT.test(line)) return true;
  }
  return false;
}

/** 下書き設定時にファイル先頭へ挿入するコメント行（解除時は `DRAFT_COMMENT` にマッチする先頭コメント行を除去する）。 */
export const DRAFT_LINE = "// lim: draft";

/** シナリオの下書き指定（`// lim: draft`）を有効化（`on=true`）または解除（`on=false`）したテキストを返す。状態が変わらない場合は元の文字列をそのまま返す。 */
export function setDraftSource(source: string, on: boolean): string {
  if (isDraftSource(source) === on) return source;
  // ファイル先頭の UTF-8 BOM はディレクティブ行の後ろに回らないよう常に最先頭に維持する
  const { bom, text } = splitBom(source);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  if (on) return `${bom}${DRAFT_LINE}${newline}${text}`;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const at = lines.findIndex((r) => DRAFT_COMMENT.test(r.trim()));
  if (at < 0) return source;
  if (at === lines.length - 1 && at > 0 && !lines[at]!.endsWith("\n")) {
    lines[at - 1] = lines[at - 1]!.replace(/\r?\n$/, "");
  }
  lines.splice(at, 1);
  return bom + lines.join("");
}

/**
 * `話者{name 表示名}「…」`（または `Yui{name ???} "…"`）形式の台詞行を解析し、話者名、`{name …}` の内部文字列、本文開始位置を返す。
 * `{name …}` 内では `\` エスケープおよび `{= 式}` を使用できる。直後が開き括弧または引用符（引用符前は半角スペース1つ可）でなければ null を返す。
 */
export function speakerWithName(line: string, speakers: readonly string[]): { speaker: string; inner: string; end: number } | null {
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
    const start = depth === 0 ? speechOpenAt(line, i) : -1;
    if (start < 0) continue;
    return { speaker: s, inner: line.slice(s.length + NAME_OPEN.length, i - 1), end: start };
  }
  return null;
}

/**
 * 未登録の話者名による `名前{name 表示名}「…」` 形式の行を検出する（戻り値は `speakerWithName` と同形式）。
 * 名前部分は空白や括弧類を含まない20文字以内で、文字または数字を1文字以上含むものを対象とする。
 */
function strangerWithName(line: string): { speaker: string; inner: string; end: number } | null {
  const m = /^([^\s{}「」『』（）()"“”：:【】\\]{1,20})\{name /u.exec(line);
  return m && /[\p{L}\p{N}]/u.test(m[1]!) ? speakerWithName(line, [m[1]!]) : null;
}

/** 装飾などの子要素を持つインラインノードの内部に `{noclick}` がネストされているか判定する。 */
function hasNestedNoclick(node: Inline): boolean {
  return "children" in node && node.children.some((c) => c.kind === "noclick" || hasNestedNoclick(c));
}

export function parse(source: string, file: string, options: ParseOptions = {}): Script {
  const diagnostics: Diagnostic[] = [];
  const speakers = [...(options.speakers ?? [])].sort((a, b) => b.length - a.length);
  const root: Frame = { kind: "root", body: [] };
  const stack: Frame[] = [root];
  const top = () => stack.at(-1)!;

  const report = (severity: Severity, code: string, line: number, message: string, extra: { column?: number; hint?: string; fix?: DiagnosticFix; fixes?: Diagnostic["fixes"] } = {}) => {
    const d: Diagnostic = { severity, code, message, file, line };
    if (extra.column !== undefined) d.column = extra.column;
    if (extra.hint !== undefined) d.hint = extra.hint;
    if (extra.fix !== undefined) d.fix = extra.fix;
    if (extra.fixes !== undefined) d.fixes = extra.fixes;
    diagnostics.push(d);
  };

  const inline = (text: string, line: number, column: number, where: "text" | "option" = "text"): Inline[] => {
    const { content, errors } = parseInline(text, column);
    for (const e of errors) {
      const extra: { column: number; hint?: string; fix?: DiagnosticFix } = { column: column + e.offset };
      if (e.hint !== undefined) extra.hint = e.hint;
      if (e.fix !== undefined) extra.fix = e.fix;
      report(e.severity ?? "error", e.code, line, e.message, extra);
    }
    // `{noclick}` は本文行の末尾にのみ記述できる（装飾タグの内部や後続テキストがある位置は不可）
    const at = text.indexOf("{noclick}");
    if (at >= 0) {
      const misplaced = content.some((n, i) => (n.kind === "noclick" && i !== content.length - 1) || hasNestedNoclick(n));
      if (where === "option") report("error", "noclick-in-option", line, "選択肢の文には {noclick} を書けません", { column: column + at, hint: "選択肢の前の本文の行の最後に {noclick} を書きます" });
      else if (misplaced) report("error", "noclick-not-last", line, "{noclick} は行の最後に書きます", { column: column + at, hint: "行の終わりでクリックを待たないなら、行の最後に {noclick} を書きます" });
    }
    return content;
  };

  /**
   * 不可視文字や紛らわしい空白を検査する。幅ゼロ文字はすべての行で警告し、ノーブレークスペースや全角スペース等は
   * コマンド行・ラベル行（引用符内を除く）および選択肢の `->` 以降で警告する（トークン区切りにならず識別子の一部として連結されてしまうため）。
   */
  const lintSpaces = (raw: string, line: number, kind: "command" | "option" | "text", shift = 0) => {
    if (!ZERO_WIDTH.test(raw) && (kind === "text" || !ODD_SPACE.test(raw))) return;
    const from = kind === "option" ? Math.max(0, raw.lastIndexOf(" -> ")) : 0;
    let quoted = false;
    // 引用符 `"…"` 内の `\"` はエスケープとして扱い（引用符外の `\` は通常文字）、`\\` 直後の `"` は閉じ引用符として扱う（args.ts と同じ規則）
    let escaped = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i]!;
      const wasEscaped = escaped;
      escaped = false;
      if (kind === "command" && quoted && ch === "\\" && !wasEscaped) escaped = true;
      else if (kind === "command" && ch === '"' && !wasEscaped) quoted = !quoted;
      const zero = ZERO_WIDTH.test(ch);
      const odd = kind !== "text" && i >= from && !quoted && ODD_SPACE.test(ch);
      if (!zero && !odd) continue;
      const name = SPACE_NAMES[ch] ?? `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
      report("warning", "invisible-space", line, `見えない文字（${name}）があります`, { column: shift + i + 1, hint: zero ? "削除します" : "半角スペースに置き換えます" });
    }
  };

  /** 一時表示名（`{name …}` の内容）をパースする。プレーンテキストと `{= 式}` のみ許可し、空または他のインライン要素が含まれる場合はエラーを報告して null を返す。 */
  const displayName = (text: string, line: number, column: number): Inline[] | null => {
    const nodes = inline(text, line, column);
    if (nodes.some((n) => n.kind !== "text" && n.kind !== "value")) {
      report("error", "bad-speaker-name", line, "表示名に書けるのは文字と {= 式} だけです", { column, hint: "ユイ{name ？？？}「……」、主人公{name {= game.player}}「……」" });
      return null;
    }
    if (nodes.length === 0 || nodes.every((n) => n.kind === "text" && n.text.trim() === "")) {
      report("error", "bad-speaker-name", line, "表示名が空です", { column, hint: "ユイ{name ？？？}「……」" });
      return null;
    }
    return nodes;
  };

  const expr = (text: string, line: number, column: number): Expr | null => {
    if (text.trim() === "") {
      report("error", "missing-expression", line, "式が必要です", { column });
      return null;
    }
    try {
      return parseExpr(text);
    } catch (e) {
      const offset = e instanceof ExprError ? e.offset : 0;
      report("error", "bad-expression", line, e instanceof Error ? e.message : String(e), { column: column + offset });
      return null;
    }
  };

  /** このファイル内で既出の固定行 ID から初出行番号へのマップ（重複チェック用）。 */
  const seenIds = new Map<string, number>();

  /** 直前に連続している `//` コメント行の内容と最終行番号（`@define` マクロの説明文 doc として使用する）。 */
  let comments: string[] = [];
  let commentLine = -1;
  /** 診断抑制ディレクティブの一覧（対象行の出現を待っている `lim-ignore` は `pending` に保持する）。 */
  const ignores: IgnoreDirective[] = [];
  let pending: { line: number; codes: string[]; text: string }[] = [];
  /** まだ非コメント行が出現していないファイル先頭コメント領域内かどうか。 */
  let head = true;
  let draft = false;

  // 先頭の UTF-8 BOM は除去してパースする（splitBom）。1行目の列番号は修正案やリネームが元テキストと一致するよう BOM 分のオフセットを加算する
  const { bom, text: body } = splitBom(source);
  const rows = body.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const lineNo = i + 1;
    const raw = (rows[i] ?? "").replace(/\r$/, "");
    const indent = /^[ \t]*/.exec(raw)![0].length;
    const line = raw.slice(indent).replace(/[ \t]+$/, "");
    const shift = i === 0 ? bom.length : 0;
    const col = shift + indent + 1;
    if (line === "") continue;
    if (line.startsWith("//")) {
      if (commentLine !== lineNo - 1) comments = [];
      comments.push(line.slice(2).trim());
      commentLine = lineNo;
      const directive = IGNORE_COMMENT.exec(line);
      if (directive) {
        const codes = (directive[2] ?? "").split(/[\s,、]+/).filter((c) => c !== "");
        const text = line.trim().replace(/\s+/g, " ");
        if (directive[1]) ignores.push({ line: lineNo, target: "file", codes, text });
        else pending.push({ line: lineNo, codes, text });
      }
      if (head && DRAFT_COMMENT.test(line)) draft = true;
    } else {
      head = false;
      // `lim-ignore` は途中のコメント行や空行を跨いで直後の非コメント行に適用する
      for (const p of pending) ignores.push({ ...p, target: lineNo });
      pending = [];
    }
    lintWideHead(line, lineNo, col);

    const frame = top();
    lintSpaces(raw, lineNo, line.startsWith("@") || line.startsWith("#") ? "command" : frame.kind === "choice" && line !== "@end" ? "option" : "text", shift);

    // `@choice` ブロック内では `@end` とコメント以外の行をすべて選択肢としてパースする
    if (frame.kind === "choice" && line !== "@end" && !line.startsWith("//")) {
      const option = parseOption(line, lineNo, col);
      if (option) frame.node.options.push(option);
      continue;
    }

    if (line.startsWith("//")) continue;

    if (line.startsWith("#")) {
      const m = /^# (.+)$/.exec(line);
      if (!m || !NAME_PATTERN.test(m[1]!)) {
        const extra: { column: number; hint?: string } = { column: col };
        if (!line.startsWith("# ")) extra.hint = `本文なら \\${line}、ラベルなら # ${line.slice(1).trim()}`;
        report("error", "bad-label", lineNo, "ラベルは `# 名前` の形で書きます。名前に使えるのは文字、数字、_、- だけです", extra);
        continue;
      }
      frame.body.push({ kind: "label", name: m[1]!, line: lineNo });
      continue;
    }

    if (line.startsWith("@")) {
      const resumeAt = handleCommand(line, lineNo, col, i);
      if (resumeAt !== undefined) i = resumeAt;
      continue;
    }

    // 行末の固定行 ID（`#line:ID`、line-ids.ts）を本文から分離する
    const { body: text, id } = lineId(line, lineNo, col);
    const withId = id ? { id } : {};
    // `話者「…」` または `話者 "…"` 形式の台詞判定（引用符直前の半角スペース1つは本文に含めない）
    const speaker = speakers.find((s) => text.startsWith(s) && speechOpenAt(text, s.length) >= 0);
    // `話者{name 表示名}「…」`: この行のみ名前欄の表示名を差し替える（話者 ID 自体は維持する）
    const named = speaker ? null : speakerWithName(text, speakers);
    let stranger: ReturnType<typeof speakerWithName> = null;
    if (speaker) {
      const start = speechOpenAt(text, speaker.length);
      frame.body.push({ kind: "say", speaker, content: inline(text.slice(start), lineNo, col + start), line: lineNo, ...withId });
    } else if (named) {
      const name = displayName(named.inner, lineNo, col + named.speaker.length + NAME_OPEN.length);
      frame.body.push({ kind: "say", speaker: named.speaker, ...(name ? { name } : {}), content: inline(text.slice(named.end), lineNo, col + named.end), line: lineNo, ...withId });
    } else if (speakers.some((s) => text.startsWith(s + NAME_OPEN))) {
      // AST 上は地の文として残す（不正な `{name` に対するエラーはこの1件に集約する）
      report("error", "bad-speaker-name", lineNo, '{name …} のすぐ後には台詞の括弧（「『（(）か引用符（" “）を書きます', { column: col, hint: 'ユイ{name ？？？}「……」、Yui{name ???} "……"' });
      frame.body.push({ kind: "prose", content: parseInline(text, col).content, line: lineNo, ...withId });
    } else if ((stranger = strangerWithName(text))) {
      // 未登録話者による `{name …}「…」`: cast.json の speakers に追加すれば台詞になる旨を1件の警告で案内する（`{name` の構文エラーは重複報告しない）。
      // AST 上は `{name …}` 部分を除いた地の文として保持する
      const close = stranger.speaker.length + NAME_OPEN.length + stranger.inner.length + 1;
      report("warning", "unknown-speaker", lineNo, `${stranger.speaker} は話者に登録されていないため、この行は台詞ではなく地の文になります（{name …} は話者の台詞にだけ書けます）`, {
        column: col,
        hint: `${stranger.speaker} を話者（cast.json の speakers）に追加すると、名前欄を ${stranger.inner} にした台詞になります`,
        fixes: [{ kind: "add-speaker", name: stranger.speaker }],
      });
      frame.body.push({ kind: "prose", content: [{ kind: "text", text: stranger.speaker }, ...inline(text.slice(close), lineNo, col + close)], line: lineNo, ...withId });
    } else {
      if (/^- .+ -> \S/.test(text)) {
        report("warning", "option-outside-choice", lineNo, "選択肢の行（- … -> ジャンプ先）が @choice の外にあるため、本文になります", { column: col, hint: "選択肢の行の前に @choice、後に @end を書きます" });
      }
      frame.body.push({ kind: "prose", content: inline(text, lineNo, col), line: lineNo, ...withId });
    }
    // 台詞・地の文の行末に書かれた `//` はコメントにならずそのまま本文に表示されるため警告する
    if (!text.startsWith("@") && !text.startsWith("#") && !text.startsWith("//") && frame.kind !== "choice") {
      const cut = trailingComment(text, false);
      // 台詞の閉じ括弧より手前にある `//` は台詞内の文字として扱う
      if (cut >= 0 && !/[」』）)"”]/.test(text.slice(cut))) {
        report("warning", "trailing-comment", lineNo, "行末のコメントは書けません（// から後ろも本文として表示されます）", { column: col + cut, hint: "コメントは前の行に // で書きます", fix: { kind: "replace", find: text.slice(cut), with: "" } });
      }
    }
  }

  /**
   * 行末の固定行 ID（`#line:ID`）を分離する。同一ファイル内で ID が重複している場合は翻訳キーやボイス番号が衝突するためエラーとし、
   * `#line:` 以降が有効な ID 形式でない場合は警告を出して本文のまま残す。
   */
  function lineId(line: string, lineNo: number, col: number): { body: string; id: string | undefined } {
    const tagged = splitLineId(line);
    if (tagged.bad) report("warning", "bad-line-id", lineNo, "行 ID に使えるのは英数字、_、- だけです（#line: から後ろも本文として表示されます）", { column: col + tagged.column, hint: "ユイ「おはよう」 #line:a1b2c3d4" });
    if (!tagged.id) return { body: tagged.body, id: undefined };
    const first = seenIds.get(tagged.id);
    if (first !== undefined) report("error", "duplicate-line-id", lineNo, `行 ID ${tagged.id} は ${first} 行目でも使われています`, { column: col + tagged.column, hint: "どちらかの #line: を削除して、lim i18n --stamp-ids で振り直します" });
    else seenIds.set(tagged.id, lineNo);
    return { body: tagged.body, id: tagged.id };
  }

  /**
   * IME オンのまま入力された行頭の全角記号（`＠`、`＃`、`／／`）を検出する。コマンド・ラベル・コメントとして認識されず地の文になってしまうため、半角への修正案付きで警告する。
   */
  function lintWideHead(line: string, lineNo: number, col: number): void {
    const at = /^＠(?=[A-Za-zＡ-Ｚａ-ｚ])/.exec(line);
    // `＃` の直後に空白+識別子、または英数字のみの識別子が続く場合のみラベル誤記とみなす（「＃１位」などの通常の地の文は除外）
    const label = /^＃(?:[ 　](?=[\p{L}\p{N}_-]+$)|(?=[A-Za-z0-9_-]+$))/u.exec(line);
    const comment = /^(?:／／|／\/|\/／)/.exec(line);
    if (at) report("warning", "fullwidth-symbol", lineNo, "行頭の ＠ が全角のため、コマンドではなく本文になります（半角の @ で書きます）", { column: col, fix: { kind: "replace", find: "＠", with: "@" } });
    else if (label) report("warning", "fullwidth-symbol", lineNo, "行頭の ＃ が全角のため、ラベルではなく本文になります（半角の # と半角スペースで書きます）", { column: col, fix: { kind: "replace", find: label[0], with: "# " } });
    else if (comment) report("warning", "fullwidth-symbol", lineNo, "行頭の ／ が全角のため、コメントではなく本文になります（半角の // で書きます）", { column: col, fix: { kind: "replace", find: comment[0], with: "//" } });
  }

  for (const frame of stack.slice(1)) {
    const line = frame.kind === "root" ? 0 : frame.node.line;
    report("error", "unclosed-block", line, `@${frame.kind} が @end で閉じられていません`);
  }

  // 後続の非コメント行が存在しないファイル末尾の lim-ignore は適用対象がないため自己行番号を記録する（後段で unused-ignore として報告）
  for (const p of pending) ignores.push({ ...p, target: p.line });
  return { file, body: root.body, diagnostics, ...(ignores.length > 0 ? { ignores } : {}), ...(draft ? { draft: true as const } : {}) };

  // ---- コマンド行の解析 ----

  /** `@` で始まるコマンド行を解析する。`@script` 等で後続行まで消費した場合は最後に読み取った行インデックスを返す。 */
  function handleCommand(line: string, lineNo: number, col: number, rowIndex: number): number | undefined {
    // コマンド行末の `//` はパラメータの一部として誤解釈されるため、エラーとして報告した上で `//` 手前のみをコマンドとして解析する
    const cut = trailingComment(line, true);
    if (cut >= 0) {
      report("error", "trailing-comment", lineNo, "行末のコメントは書けません", { column: col + cut, hint: "コメントはコマンドの前の行に // で書きます", fix: { kind: "replace", find: line.slice(cut), with: "" } });
      line = line.slice(0, cut).trimEnd();
    }
    // コマンド名直後の区切りは任意の空白文字で分割する（ノーブレークスペース等の不正空白は lintSpaces 側で警告済み）
    const m = /^@(\S*)(?:\s+(.*))?$/u.exec(line)!;
    const name = m[1]!;
    let rest = (m[2] ?? "").trim();
    let restCol = col + 1 + name.length + 1;
    const frame = top();

    if (!COMMAND_NAME.test(name)) {
      report("error", "bad-command-name", lineNo, `コマンド名に使えるのは英小文字、数字、- だけです: @${name}`, { column: col, hint: `本文なら \\${line}` });
      return;
    }

    // 行単位の条件ガード `if=(式)`: 偽ならそのコマンドをスキップする（単一行を `@if` で囲んだのと同じ AST に変換する。ブロック開始キーワードには使用不可）
    let guard: { expr: Expr; source: string } | null = null;
    const g = takeGuard(rest);
    if (g) {
      if (NO_GUARD.has(name)) {
        report("error", "bad-guard", lineNo, `@${name} には if= を書けません`, { column: restCol + g.at, hint: name === "choice" ? "選択肢の行ごとに if=(式) を書くか、@if 〜 @end で囲みます" : "@if 〜 @end で囲みます" });
      } else {
        const e = expr(g.source, lineNo, restCol + g.at + 4);
        if (e) guard = { expr: e, source: g.source.trim() };
        if (g.at === 0) {
          const after = rest.slice(g.end);
          const leading = /^\s*/.exec(after)![0].length;
          rest = after.slice(leading).trimEnd();
          restCol += g.end + leading;
        } else {
          // 後続パラメータの列番号（column）がずれないよう、切り出した `if=(…)` 部分は同じ長さのスペースで埋める
          rest = (rest.slice(0, g.at) + " ".repeat(g.end - g.at) + rest.slice(g.end)).trimEnd();
        }
      }
    } else if (EXPRESSION_LINE.has(name)) {
      // 式を直接書くコマンド（`@set` など）は `parseArgs` を通らないため、括弧なしの `if=…` が式に混入して分かりにくいエラーになる前に検出し修正案を出す
      const bare = takeBareGuard(rest);
      if (bare) {
        report("error", "bad-guard", lineNo, "if= の値は (式) で書きます", { column: restCol + bare.at, hint: `if=(${bare.value})`, fix: { kind: "replace", find: `if=${bare.value}`, with: `if=(${bare.value})` } });
        rest = rest.slice(0, bare.at).trimEnd();
      }
    }
    const before = frame.body.length;
    const resume = dispatch();
    // 単一行で完結する文（通常コマンド、`@set`、`@let`、`@jump`、`@call`、`@return`、`@content`）のみを条件ガードの `if` ノードでラップする
    if (guard && frame.body.length === before + 1 && top() === frame) {
      const stmt = frame.body.pop()!;
      frame.body.push({ kind: "if", branches: [{ condition: guard.expr, body: [stmt], line: lineNo }], guard: guard.source, line: lineNo });
    }
    return resume;

    function dispatch(): number | undefined {
      const noArgs = () => {
        if (rest !== "") report("error", "unexpected-argument", lineNo, `@${name} にはパラメータを書けません`, { column: restCol });
      };

      switch (name) {
        case "if": {
          const node: Extract<Statement, { kind: "if" }> = { kind: "if", branches: [], line: lineNo };
          const branch: IfBranch = { condition: expr(rest, lineNo, restCol), body: [], line: lineNo };
          node.branches.push(branch);
          frame.body.push(node);
          stack.push({ kind: "if", node, body: branch.body });
          return;
        }
        case "while": {
          const branch: IfBranch = { condition: expr(rest, lineNo, restCol), body: [], line: lineNo };
          const node: Extract<Statement, { kind: "if" }> = { kind: "if", branches: [branch], loop: true, line: lineNo };
          frame.body.push(node);
          stack.push({ kind: "while", node, body: branch.body });
          return;
        }
        case "for": {
          // `@for 変数名 in 配列式` 〜 `@end`: 配列の各要素をローカル変数に束縛してブロック内を反復実行する
          const f = /^([\p{ID_Start}_][\p{ID_Continue}_]*)\s+in\s+(.+)$/u.exec(rest);
          if (!f) report("error", "bad-for", lineNo, "@for は `@for 名前 in 配列の式` の形で書き、@end までを配列の要素ごとにくり返します", { column: restCol, hint: "@for item in game.items" });
          const list = f ? expr(f[2]!, lineNo, restCol + rest.lastIndexOf(f[2]!)) : null;
          const branch: IfBranch = { condition: null, body: [], line: lineNo };
          const node: Extract<Statement, { kind: "if" }> = { kind: "if", branches: [branch], loop: true, each: { name: f?.[1] ?? "", list: list ?? { kind: "array", items: [] } }, line: lineNo };
          frame.body.push(node);
          stack.push({ kind: "for", node, body: branch.body });
          return;
        }
        case "with": {
          // `@with マクロ名 パラメータ…` 〜 `@end`: ブロック内の行を `@content` として対象マクロへ渡す
          const w = /^([a-z][a-z0-9-]*)(?:\s+(.*))?$/.exec(rest);
          if (!w) {
            report("error", "bad-with", lineNo, "@with は `@with マクロ パラメータ…` の形で書き、@end までの行を中身としてマクロに渡します", { column: restCol, hint: "@with flashback time=1s" });
          }
          const args = w?.[2] ? parseArgs(w[2], lineNo, restCol + w[1]!.length + 1) : [];
          const branch: IfBranch = { condition: null, body: [], line: lineNo };
          const node: Extract<Statement, { kind: "if" }> = { kind: "if", branches: [branch], with: { name: w?.[1] ?? "", args }, line: lineNo };
          frame.body.push(node);
          stack.push({ kind: "with", node, body: branch.body });
          return;
        }
        case "content":
          noArgs();
          frame.body.push({ kind: "content", line: lineNo });
          return;
        case "elif":
        case "else": {
          if (frame.kind !== "if") {
            report("error", "orphan-branch", lineNo, `@${name} の前に対応する @if がありません`, { column: col });
            return;
          }
          if (frame.node.branches.at(-1)!.condition === null) {
            report("error", "branch-after-else", lineNo, `@else のあとに @${name} は置けません`, { column: col });
            return;
          }
          let condition: Expr | null = null;
          if (name === "elif") condition = expr(rest, lineNo, restCol);
          else noArgs();
          const branch: IfBranch = { condition, body: [], line: lineNo };
          frame.node.branches.push(branch);
          frame.body = branch.body;
          return;
        }
        case "end":
          noArgs();
          if (frame.kind === "root") {
            report("error", "orphan-end", lineNo, "対応するブロックのない @end です", { column: col });
            return;
          }
          stack.pop();
          return;
        case "choice": {
          const args = rest === "" ? [] : parseArgs(rest, lineNo, restCol);
          const node: Extract<Statement, { kind: "choice" }> = { kind: "choice", options: [], line: lineNo, ...(args.length > 0 ? { args } : {}) };
          frame.body.push(node);
          stack.push({ kind: "choice", node, body: [] });
          return;
        }
        case "define": {
          const d = /^([a-z][a-z0-9-]*)\((.*)\)$/.exec(rest);
          if (!d) {
            report("error", "bad-define", lineNo, "@define は `@define 名前(パラメータ: 型 = 既定値, …)` の形で書きます", {
              column: restCol,
              hint: "@define title-card(text: string, time: duration = 1s)",
            });
            stack.push({ kind: "define", node: { kind: "define", name: "", params: [], body: [], line: lineNo }, body: [] });
            return;
          }
          // 直前に連続する `//` コメント行があればマクロのドキュメント要約として保持する（補完候補やホバー説明に表示）
          const doc = commentLine === lineNo - 1 ? comments.filter((c) => c !== "").join(" ") : "";
          const node: Extract<Statement, { kind: "define" }> = {
            kind: "define",
            name: d[1]!,
            params: parseParams(d[2]!, lineNo, restCol + d[1]!.length + 1),
            body: [],
            line: lineNo,
            ...(doc !== "" ? { doc } : {}),
          };
          if (frame.kind !== "root") report("error", "nested-define", lineNo, "@define はファイルの一番外側に置きます", { column: col });
          frame.body.push(node);
          stack.push({ kind: "define", node, body: node.body });
          return;
        }
        case "script": {
          noArgs();
          const { lines, end } = rawLines(rowIndex);
          if (end >= rows.length) report("error", "unclosed-block", lineNo, "@script が @end で閉じられていません");
          frame.body.push({ kind: "script", code: dedent(lines).text, line: lineNo });
          return end;
        }
        case "html":
        case "staff-roll": {
          // `@staff-roll file=…` は `data/` 内の外部ファイルを参照するため、`@end` までのインライン本体ブロックを持たない
          if (!opensBody(name, rest)) {
            frame.body.push({ kind: "command", name, args: parseArgs(rest, lineNo, restCol), line: lineNo });
            return;
          }
          // 開始行のパラメータを解析し、単独の `@end` 行までの生テキストを保持する（`@html` 内部の構文検証は後段の check が html.ts で行う）
          const args = parseArgs(rest, lineNo, restCol);
          const { lines, end } = rawLines(rowIndex);
          if (end >= rows.length) report("error", "unclosed-block", lineNo, `@${name} が @end で閉じられていません`);
          const { text, indent } = dedent(lines);
          frame.body.push({ kind: "command", name, args, body: { text, line: lineNo + 1, indent }, line: lineNo });
          return end;
        }
        case "set": {
          const s = splitSetOp(rest);
          if (!s) {
            report("error", "bad-set", lineNo, "@set は `@set 変数 = 式`（= += -= *= /=）の形で書きます", { column: restCol, hint: "@set game.trust += 1" });
            return;
          }
          const target = expr(s.target, lineNo, restCol);
          const value = expr(s.value, lineNo, restCol + s.valueAt);
          if (target && !isAssignable(target)) {
            report("error", "bad-set-target", lineNo, "@set の左辺は変数（game.x / system.x / temp.x / ローカル変数）です", { column: restCol });
            return;
          }
          if (target && value) frame.body.push({ kind: "set", target, op: s.op as "=", value, line: lineNo });
          return;
        }
        case "let": {
          // `@let 変数名 = 式`（複合代入 `+=`, `-=`, `*=`, `/=` も `@set` と同様にサポート）
          const l = /^([\p{ID_Start}_][\p{ID_Continue}_]*)\s*([+\-*/]?)=\s*(.*)$/u.exec(rest);
          if (!l) {
            report("error", "bad-let", lineNo, "@let は `@let 名前 = 式` の形で書きます（= += -= *= /=）", { column: restCol, hint: "@let count = 0" });
            return;
          }
          const value = expr(l[3]!, lineNo, restCol + rest.lastIndexOf(l[3]!));
          if (!value) return;
          const op = l[2] as "" | "+" | "-" | "*" | "/";
          frame.body.push({ kind: "let", name: l[1]!, value: op === "" ? value : { kind: "binary", op, left: { kind: "name", name: l[1]! }, right: value }, line: lineNo });
          return;
        }
        case "function": {
          // `@function 関数名(引数, …) = 式`: 式内から呼び出せるユーザー定義の純粋関数
          const fn = /^([\p{ID_Start}_][\p{ID_Continue}_]*)\s*\(([^()]*)\)\s*=\s*(.+)$/u.exec(rest);
          if (!fn) {
            // `=` のない `@function 名前(引数)` の後に `@end` までの行が続く場合は、誤ってブロック形式で書かれた関数定義として処理する
            const head = /^([\p{ID_Start}_][\p{ID_Continue}_]*)\s*\(([^()]*)\)$/u.exec(rest);
            const block = head ? functionBlock(rowIndex) : null;
            if (head && block) return blockFunction(head[1]!, head[2]!, block, lineNo, restCol);
            report("error", "bad-function", lineNo, "@function は `@function 名前(引数, …) = 式` の形で書きます", { column: restCol, hint: '@function rank(score) = score >= 80 ? "A" : "B"' });
            return;
          }
          const params = fn[2]!.split(",").map((p) => p.trim()).filter((p) => p !== "");
          const badParam = params.find((p) => !/^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(p));
          if (badParam !== undefined) {
            report("error", "bad-function", lineNo, `引数の名前に使えるのは文字、数字、_ だけです: ${badParam}`, { column: restCol });
            return;
          }
          const dup = params.find((p, i) => params.indexOf(p) !== i);
          if (dup !== undefined) report("error", "bad-function", lineNo, `引数 ${dup} が二回あります`, { column: restCol });
          if (frame.kind !== "root") report("error", "nested-function", lineNo, "@function はファイルの一番外側に置きます", { column: col });
          const body = expr(fn[3]!, lineNo, restCol + rest.lastIndexOf(fn[3]!));
          if (body) frame.body.push({ kind: "function", name: fn[1]!, params, body, line: lineNo });
          return;
        }
        case "jump":
        case "call": {
          // 式による動的ジャンプ先 `(式)` の場合は、閉じ括弧の後ろに遷移先候補 `to=` を記述できる
          const close = rest.startsWith("(") ? closingParen(rest) : -1;
          const tail = close >= 0 ? rest.slice(close + 1).trim() : "";
          const target = parseTarget(close >= 0 ? rest.slice(0, close + 1) : rest, lineNo, restCol);
          if (target && tail !== "") {
            const args = parseArgs(tail, lineNo, restCol + rest.indexOf(tail));
            for (const a of args) {
              if (a.key === "to" && a.value.kind === "string") target.candidates = splitCandidates(a.value.value);
              else report("error", "bad-target", lineNo, "式のジャンプ先のあとに書けるのは to=（ジャンプ先の候補）だけです", { column: a.column, hint: "@jump (game.next) to=#north,#south" });
            }
          }
          if (target) frame.body.push({ kind: name, target, line: lineNo });
          return;
        }
        case "return": {
          // `@define` マクロ内では `@return (式)` で戻り値を返せる（呼び出し側の `variable` 型パラメータへ格納される）
          if (rest === "") {
            frame.body.push({ kind: "return", line: lineNo });
            return;
          }
          if (!rest.startsWith("(") || closingParen(rest) !== rest.length - 1) {
            report("error", "bad-return", lineNo, "@return のあとに書けるのは (式) だけです（@define の中で値を返すとき）", { column: restCol, hint: "@return (game.score * 2)" });
            return;
          }
          const value = expr(rest.slice(1, -1), lineNo, restCol + 1);
          if (value) frame.body.push({ kind: "return", value, line: lineNo });
          return;
        }
        case "use": {
          if (!/^[\w./-]+$/.test(rest)) {
            report("error", "bad-use", lineNo, "@use は `@use ファイル` の形で書きます（拡張子は付けません）", { column: restCol, hint: "@use common" });
            return;
          }
          if (frame.kind !== "root") report("error", "nested-use", lineNo, "@use はファイルの一番外側に置きます", { column: col });
          frame.body.push({ kind: "use", file: rest, line: lineNo });
          return;
        }
        default: {
          const args = parseArgs(rest, lineNo, restCol);
          // `if=` パラメータが残っている場合は `(式)` で囲まれていない不正なガード指定としてエラーにする
          const bare = args.find((a) => a.key === "if");
          if (bare) {
            // 自動修正の `find` が元の行テキストに一致するよう、記述された字面のまま `(…)` で囲む修正案を作る
            const written = bare.text ?? `if=${printLiteral(bare.value)}`;
            const value = written.replace(/^if[=＝]/, "");
            report("error", "bad-guard", lineNo, "if= の値は (式) で書きます", { column: bare.column, hint: `if=(${value})`, fix: { kind: "replace", find: written, with: `if=(${value})` } });
          }
          frame.body.push({ kind: "command", name, args: bare ? args.filter((a) => a !== bare) : args, line: lineNo });
        }
      }
    }
  }

  /** `@script` や `@html` 等の次の行から単独の `@end` 行の手前までを生テキスト配列として収集する。`end` は `@end` 行のインデックス（未閉鎖時は総行数）。 */
  function rawLines(rowIndex: number): { lines: string[]; end: number } {
    const lines: string[] = [];
    let j = rowIndex + 1;
    for (; j < rows.length; j++) {
      const r = (rows[j] ?? "").replace(/\r$/, "");
      if (r.trim() === "@end") break;
      lines.push(r);
    }
    return { lines, end: j };
  }

  /**
   * `@function 名前(引数)` の次行から対応する `@end` までの非空行（前後空白除去済み）と `@end` の行インデックスを返す。
   * 内部の `@if` 等のネストした `@end` も考慮し、ラベル行に出くわすかファイル末尾まで対応する `@end` が無ければブロック形式ではないとみなして null を返す。
   */
  function functionBlock(rowIndex: number): { lines: string[]; end: number } | null {
    const lines: string[] = [];
    let depth = 1;
    for (let j = rowIndex + 1; j < rows.length; j++) {
      const r = (rows[j] ?? "").replace(/\r$/, "").trim();
      if (r.startsWith("#")) return null;
      const m = /^@([a-z][a-z0-9-]*)(?:\s+(.*))?$/.exec(r);
      if (m && m[1] === "end" && (m[2] ?? "") === "") {
        if (--depth === 0) return { lines, end: j };
      } else if (m && (BLOCK_OPENERS.has(m[1]!) || ((m[1] === "html" || m[1] === "staff-roll") && opensBody(m[1], m[2] ?? "")))) depth++;
      if (r !== "") lines.push(r);
    }
    return null;
  }

  /**
   * 誤ってブロック形式で書かれた `@function`（関数定義は1行の式のみ有効）を1件のエラーとして報告し、`@end` まで読み飛ばす（内部の `@return` や `@end` で連鎖エラーを出さないため）。
   * 呼び出し箇所で未定義関数エラーが連鎖しないようダミー関数ノードを登録し、中身が単一の `@return` のみであれば1行形式への自動修正案を添える。
   * 戻り値は最後に消費した `@end` 行のインデックス。
   */
  function blockFunction(name: string, paramText: string, block: { lines: string[]; end: number }, lineNo: number, column: number): number {
    const params = paramText.split(",").map((p) => p.trim()).filter((p) => p !== "");
    const head = `${name}(${params.join(", ")})`;
    // 空行やコメントを挟まず中身が `@return 式` 1行のみ（`@function`、`@return`、`@end` の連続3行）の場合
    const only = block.end === lineNo + 1 ? /^@return\s+(.+)$/.exec(block.lines[0] ?? "") : null;
    let value = only ? only[1]!.trim() : null;
    if (value !== null && value.startsWith("(") && closingParen(value) === value.length - 1) value = value.slice(1, -1).trim();
    if (value !== null) {
      try {
        parseExpr(value);
      } catch {
        // 式としてパースできない場合は1行形式への自動修正案を付けず、マクロ（`@define`）との使い分け案内にフォールバックする
        value = null;
      }
    }
    const message = "関数は一行の式で書きます（@function 名前(引数) = 式）。手順を書くなら @define にします";
    if (value !== null) {
      const one = `@function ${head} = ${value}`;
      const fix: DiagnosticFix = { kind: "replace-lines", lines: [rows[lineNo - 1]!, block.lines[0]!, rows[block.end]!].map((r) => commandShape(r) ?? r.trim()), with: one };
      report("error", "bad-function", lineNo, message, { column, hint: `${one} と書きます`, fix });
    } else {
      // 手続きブロックで値を返したい場合は `@define` の `variable` 型出力パラメータを使う方法を案内する
      const signature = `${name}(${[...params.map((p) => `${p}: number`), "into: variable"].join(", ")})`;
      report("error", "bad-function", lineNo, message, { column, hint: `値を計算するだけなら @function ${head} = 式 の一行に、手順を書くなら @define ${signature} の中で @return (式) を書きます` });
    }
    if (top().kind === "root" && params.every((p) => /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(p))) top().body.push({ kind: "function", name, params, body: { kind: "literal", value: null }, line: lineNo });
    return block.end;
  }

  /** 選択肢行 `- 表示テキスト -> ジャンプ先 key=value…` をパースする。ジャンプ先以降のパラメータは選択肢の条件や表示オプション（画像ボタンなど）。 */
  function parseOption(line: string, lineNo: number, col: number): ChoiceOption | null {
    // 行末の固定行 ID（`#line:ID`）を分離する
    const tagged = lineId(line, lineNo, col);
    line = tagged.body;
    const withId = tagged.id ? { id: tagged.id } : {};
    const cut = trailingComment(line, true, Math.max(0, line.lastIndexOf(" -> ")));
    if (cut >= 0) {
      report("error", "trailing-comment", lineNo, "行末のコメントは書けません", { column: col + cut, hint: "コメントは選択肢の前の行に // で書きます", fix: { kind: "replace", find: line.slice(cut), with: "" } });
      line = line.slice(0, cut).trimEnd();
    }
    const arrow = line.lastIndexOf(" -> ");
    if (!line.startsWith("- ") || arrow < 0) {
      report("error", "bad-option", lineNo, "@choice の中に書けるのは `- 表示するテキスト -> ジャンプ先` の行だけです", { column: col, hint: "- 北の道を行く -> #north_road" });
      return null;
    }
    const after = line.slice(arrow + 4).trim();
    // 式によるジャンプ先 `(…)` は対応する閉じ括弧までをジャンプ先とする（式内の空白を許容）。直後にパラメータが続く場合は空白区切りを要求する
    const close = after.startsWith("(") ? closingParen(after) : -1;
    const space = close >= 0
      ? (after.length > close + 1 && /[ \t]/.test(after[close + 1]!) ? close + 1 : -1)
      : after.search(/[ \t]/);
    const targetText = space < 0 ? after : after.slice(0, space);
    const target = parseTarget(targetText, lineNo, col + arrow + 4);
    if (!target) return null;
    const tail = space < 0 ? "" : after.slice(space + 1);
    const lead = /^[ \t]*/.exec(tail)![0].length;
    let args = space < 0 ? [] : parseArgs(tail.slice(lead), lineNo, col + arrow + 4 + space + 1 + lead);
    // 動的ジャンプ先の遷移先候補パラメータ `to=` は `Target.candidates` 側へ格納する
    const to = target.expr ? args.find((a) => a.key === "to") : undefined;
    if (to && to.value.kind === "string") {
      target.candidates = splitCandidates(to.value.value);
      args = args.filter((a) => a !== to);
    }
    return { content: inline(line.slice(2, Math.max(2, arrow)), lineNo, col + 2, "option"), target, args, line: lineNo, ...withId };
  }

  function parseTarget(text: string, lineNo: number, col: number): Target | null {
    const t = text.trim();
    if (t.startsWith("(") && closingParen(t) === t.length - 1) {
      try {
        return { file: null, label: null, expr: parseExpr(t.slice(1, -1)) };
      } catch (e) {
        if (!(e instanceof ExprError)) throw e;
        report("error", "bad-expression", lineNo, `ジャンプ先の式を解釈できません: ${e.message}`, { column: col });
        return null;
      }
    }
    const target = parseTargetText(text);
    if (!target) report("error", "bad-target", lineNo, "ジャンプ先は `#ラベル`、`ファイル`、`ファイル#ラベル` のどれかで書きます", { column: col, hint: "#north_road / chapter2 / chapter2#start" });
    return target;
  }

  function parseParams(text: string, lineNo: number, col: number): Param[] {
    if (text.trim() === "") return [];
    const params: Param[] = [];
    for (const part of splitOutsideQuotes(text, ",")) {
      // パラメータ型は単純型名または引数付き型名（`asset(backgrounds)`、`enum(a|b)` など）
      const p = /^\s*([a-z][a-z0-9-]*)\s*:\s*([a-z]+(?:\([^()]*\))?)\s*(?:=\s*(.+?))?\s*$/.exec(part);
      if (!p) {
        report("error", "bad-param", lineNo, `パラメータは \`名前: 型 = 既定値\` の形で書きます: ${part.trim()}`, { column: col, hint: "time: duration = 1s" });
        continue;
      }
      params.push({ name: p[1]!, type: p[2]!, defaultValue: p[3] === undefined ? null : parseLiteral(p[3]) });
    }
    return params;
  }

  function parseArgs(text: string, lineNo: number, col: number): Argument[] {
    const { args, errors } = parseArgsText(text, col);
    for (const e of errors) report(e.severity ?? "error", e.code, lineNo, e.message, { column: col + e.offset, ...(e.fix ? { fix: e.fix } : {}) });
    return args;
  }
}


/** 引用符 `"…"` の外側にある区切り文字 `sep` で文字列を分割する（デフォルト値文字列内の `,` で分割しないため）。 */
function splitOutsideQuotes(text: string, sep: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted && c === "\\") {
      current += c + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (c === sep && !quoted) {
      parts.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts;
}

/**
 * 行末コメント（空白直後の `//`）の直前空白の開始位置を返す（存在しない場合は -1）。
 * 引用符 `"…"` 内は無視し、`args=true`（コマンド行・選択肢行）では `(…)` 内、`args=false`（本文行）では `{…}` 内も無視する。
 * `https://…` のように直前に空白がない `//` や `from` より手前の位置は対象外とする。
 */
export function trailingComment(line: string, args: boolean, from = 0): number {
  let quoted = false;
  let depth = 0;
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (args && c === '"') quoted = !quoted;
    else if (!quoted && (c === (args ? "(" : "{"))) depth++;
    else if (!quoted && (c === (args ? ")" : "}"))) depth = Math.max(0, depth - 1);
    else if (!quoted && depth === 0 && c === "/" && line[i + 1] === "/" && i > 0 && /[ \t\u3000]/.test(line[i - 1]!)) {
      let at = i;
      while (at > 0 && /[ \t\u3000]/.test(line[at - 1]!)) at--;
      return at;
    }
  }
  return -1;
}

function isAssignable(e: Expr): boolean {
  if (e.kind === "name") return true;
  if (e.kind === "member" || e.kind === "index") return isAssignable(e.object);
  return false;
}

function dedent(lines: string[]): { text: string; indent: number } {
  const indents = lines.filter((l) => l.trim() !== "").map((l) => /^[ \t]*/.exec(l)![0].length);
  const n = indents.length > 0 ? Math.min(...indents) : 0;
  return { text: lines.map((l) => l.slice(n)).join("\n"), indent: n };
}

/** `text[0]` の `"("` に対応する閉じ括弧 `")"` のインデックスを返す（引用符 `"…"` 内は無視。見つからなければ -1）。 */
function closingParen(text: string): number {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** `to=` パラメータにカンマ区切りで記述されたジャンプ先候補文字列（例: `#a,#b,ch2#start`）を配列に分割する。 */
function splitCandidates(text: string): string[] {
  return text.split(",").map((t) => t.trim()).filter((t) => t !== "");
}

/**
 * `@set` の引数を `左辺 演算子 右辺` に分割する。引用符（`'…'` / `"…"`）や括弧（`()` / `[]` / `{}`）内部の `=` は演算子として扱わない
 * （例: `@set game.d["x=y"] = 1` の添字内の `=` で誤分割しないため）。演算子が見つからなければ null を返す。
 */
export function splitSetOp(rest: string): { target: string; op: string; value: string; valueAt: number } | null {
  let quoted: string | null = null;
  let depth = 0;
  const at = (opStart: number, opEnd: number) => {
    let v = opEnd;
    while (rest[v] === " " || rest[v] === "\t") v++;
    return { target: rest.slice(0, opStart).trimEnd(), op: rest.slice(opStart, opEnd), value: rest.slice(v), valueAt: v };
  };
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quoted !== null) {
      if (c === "\\") i++;
      else if (c === quoted) quoted = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quoted = c;
    } else if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && c === "=") {
      return at(i, i + 1);
    } else if (depth === 0 && (c === "+" || c === "-" || c === "*" || c === "/") && rest[i + 1] === "=") {
      return at(i, i + 2);
    }
  }
  return null;
}
