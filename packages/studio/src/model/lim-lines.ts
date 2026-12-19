import { splitLineId } from "@liminalia/lang";

/**
 * `.lim` シナリオ断片の行種別判定と AI 提案テキストの構造検証。
 * AI 提案は選択範囲のみの行断片であり前後のブロック文脈（`@choice` や `@define` 内部など）を持たないため、
 * フルパーサではなく行頭構文から軽量に行種別を判定する（仕様は `docs/design/format.md` の「2. 行の種類」準拠）。
 */

export type LineKind = "command" | "label" | "comment" | "empty" | "dialogue" | "prose" | "option";

/** 日本語台詞の開始括弧一覧（英語の引用符 `"` / `“` は `speakerOf` 側で別途判定）。 */
const OPEN = ["「", "『", "（", "("];

/** `rest` 先頭の `{…}`（内部の `{= 式}` ネストや `\{` エスケープを考慮）に対応する閉じ `}` の位置を返す（未閉鎖なら `-1`）。 */
function closingBrace(rest: string): number {
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (c === "\\") i++;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

const indentless = (line: string) => line.replace(/^[ \t]+/, "");

/**
 * 行頭から登録済み話者名を抽出する（台詞行でなければ `null`）。
 * 登録話者名の直後（`{name …}` 表示名指定を挟んでもよい）に開き括弧（`「` `『` `（` `(`）または英語引用符（`"` `“`、直前の半角空白1つを許容）が続く行を台詞とみなす。
 */
export function speakerOf(line: string, speakers: readonly string[]): string | null {
  const s = indentless(line);
  for (const name of [...speakers].sort((a, b) => b.length - a.length)) {
    if (!name || !s.startsWith(name)) continue;
    let rest = s.slice(name.length);
    if (rest.startsWith("{name")) {
      const end = closingBrace(rest);
      if (end < 0) continue;
      rest = rest.slice(end + 1);
    }
    if (OPEN.some((o) => rest.startsWith(o)) || /^ ?["“]/.test(rest)) return name;
  }
  return null;
}

/** 1行の種別を判定する（`speakers` は `cast.json` の登録話者名一覧）。 */
export function lineKind(line: string, speakers: readonly string[]): LineKind {
  // 行頭の ASCII 空白・タブはインデントとして除去する（全角空白は段落字下げ用の本文文字として残す）
  const s = indentless(line);
  if (s === "") return "empty";
  // 行頭のバックスラッシュエスケープは次の記号を地の文（prose）として出力する指定
  if (s.startsWith("\\")) return "prose";
  if (s.startsWith("@")) return "command";
  if (s.startsWith("#")) return "label";
  if (s.startsWith("//")) return "comment";
  // 選択肢行（`- 表示文 -> ジャンプ先`）は遷移先を持つため通常の本文置換対象から区別する
  if (/^-[ \t]/.test(s)) return "option";
  if (speakerOf(s, speakers) !== null) return "dialogue";
  return "prose";
}

export const isText = (kind: LineKind) => kind === "dialogue" || kind === "prose";

/** 台詞の開き括弧から対応する閉じ括弧への対応マップ。 */
const CLOSE: Readonly<Record<string, string>> = { "「": "」", "『": "』", "（": "）", "(": ")", '"': '"', "“": "”" };

/** 本文中で構文上の意味を持つ特殊文字（`{`・`}`・`\`）をリテラル表示用にエスケープする。 */
export const escapeText = (text: string): string => text.replace(/[\\{}]/g, (c) => `\\${c}`);

/**
 * 台詞行の発話括弧内テキストを `said` に差し替える（「キャラクターに聞く」の回答台詞からの提案生成用）。
 * インデント・話者名・`{name …}`・括弧種別を維持し、`said` 内の `{` `}` `\` はエスケープする。行末の `#line:ID` は `keepId: true`（置換）なら残し、
 * `false`（直後追加）なら重複防止のため除去する。非台詞行・閉じ括弧後に余分な文字がある行・空の `said` では `null` を返す。
 */
export function withSaid(line: string, speakers: readonly string[], said: string, keepId: boolean): string | null {
  const text = said.trim();
  const { body, id } = splitLineId(line);
  const name = speakerOf(body, speakers);
  if (name === null || text === "") return null;
  let head = body.slice(0, body.length - indentless(body).length) + name;
  let rest = body.slice(head.length);
  if (rest.startsWith("{name")) {
    const end = closingBrace(rest);
    head += rest.slice(0, end + 1);
    rest = rest.slice(end + 1);
  }
  const open = OPEN.find((o) => rest.startsWith(o)) ?? /^ ?["“]/.exec(rest)?.[0];
  if (!open) return null;
  const close = CLOSE[open.trim()]!;
  if (!rest.trimEnd().endsWith(close) || rest.trimEnd().length <= open.length) return null;
  return `${head}${open}${escapeText(text)}${close}${keepId && id ? line.slice(body.length) : ""}`;
}

/**
 * 本文行内から実行フローや状態に関わるインライン記法（`{@…}`・`{= …}`・`{img …}`・`{click}`・`{noclick}`・`{br}` 等）を出現順に抽出する。
 * 装飾のみの記法（ルビ・太字・色など）やエスケープされた `\{` は校正での変更を許容するため除外する。
 */
export function flowMarks(line: string): string[] {
  return line.match(/(?<!\\)\{(?:@[^}]*\}|=[^}]*\}|img [^}]*\}|click\}|noclick\}|br\}|(?:seq|cycle|once|shuffle|speed|name)(?=[\s}|]))/g) ?? [];
}

const LIM_FENCE = /```(?:lim|liminalia|ks)?[ \t]*\r?\n([\s\S]*?)```/i;
const EXPLICIT_LIM_FENCE = /```(?:lim|liminalia|ks)[ \t]*\r?\n([\s\S]*?)```/i;

/** AI 応答テキストから ```` ```lim ```` コードブロックの中身を抽出する（`explicit: false` 時は言語タグなしのコードブロックも対象、なければ `""`）。 */
export function extractLim(text: string, options?: { explicit?: boolean }): string {
  const m = (options?.explicit ? EXPLICIT_LIM_FENCE : LIM_FENCE).exec(text);
  return m ? m[1]!.replace(/\r\n/g, "\n").replace(/\n$/, "") : "";
}

/** AI 応答テキストから提案コードブロックを除去した説明文のみを返す（連続する空行は1つに圧縮）。 */
export function withoutFence(text: string, options?: { explicit?: boolean }): string {
  return text
    .replace(options?.explicit ? EXPLICIT_LIM_FENCE : LIM_FENCE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const KIND_NAMES: Record<LineKind, string> = { command: "コマンドの行", label: "ラベル", comment: "コメント", empty: "空行", option: "選択肢の行", dialogue: "台詞", prose: "地の文" };

/**
 * 校正提案（`revised`）が元テキスト（`original`）の行構造を厳密に保持しているか検証し、違反箇所の警告文リストを返す。
 * 行数・行順の一致、コマンド・ラベル・コメント・空行・選択肢行の完全一致、台詞話者の不変、および本文内制御記法の順序維持を検査する。
 */
export function checkProofread(original: string, revised: string, speakers: readonly string[]): string[] {
  const a = original.split("\n");
  const b = revised.split("\n");
  if (a.length !== b.length) return [`行数が ${a.length} 行から ${b.length} 行に変わっています`];
  const errors: string[] = [];
  a.forEach((line, i) => {
    const kind = lineKind(line, speakers);
    const next = b[i]!;
    const n = i + 1;
    if (!isText(kind)) {
      if (line !== next) errors.push(`${n} 行目（${KIND_NAMES[kind]}）が変わっています`);
      return;
    }
    if (kind === "dialogue" && speakerOf(line, speakers) !== speakerOf(next, speakers)) errors.push(`${n} 行目の話者が変わっています`);
    else if (!isText(lineKind(next, speakers))) errors.push(`${n} 行目が本文でなくなっています`);
    else if (JSON.stringify(flowMarks(line)) !== JSON.stringify(flowMarks(next))) errors.push(`${n} 行目の本文の中のコマンド、クリック待ちなどが変わっています`);
  });
  return errors;
}

/** 加筆・膨らませ提案（`revised`）が元のコマンド・ラベル・コメント・選択肢行および本文内制御記法を同じ順序で保持しているか検証する。 */
export function checkExpansion(original: string, revised: string, speakers: readonly string[]): string[] {
  const a = original.split("\n");
  const b = revised.split("\n");
  const errors: string[] = [];
  let at = 0;
  for (const line of a) {
    const kind = lineKind(line, speakers);
    if (isText(kind) || kind === "empty") continue;
    const found = b.indexOf(line, at);
    if (found < 0) errors.push(`もとの行が残っていません: ${line}`);
    else at = found + 1;
  }
  const before = a.flatMap((l) => (isText(lineKind(l, speakers)) ? flowMarks(l) : []));
  const after = b.flatMap(flowMarks);
  at = 0;
  for (const mark of before) {
    const found = after.indexOf(mark, at);
    if (found < 0) errors.push(`本文の中の ${mark} が残っていません`);
    else at = found + 1;
  }
  return errors;
}

/** 素材ファイルパスらしき拡張子付きトークンを検出する正規表現。 */
const ASSET_FILE = /[\w./-]+\.(?:png|jpe?g|webp|avif|gif|svg|mp3|ogg|opus|m4a|wav|flac|mp4|webm)\b/gi;

/**
 * 適用前の AI 提案シナリオに対する軽量リントを実行し、未登録話者の台詞形式・未知のコマンド名・存在しない素材パスを警告リストとして返す。
 * 地の文中の英単語等を誤検知しないよう、素材パス照合はコマンド行および `{@…}` / `{img …}` 内に限定する。
 */
export function lintProposal(lim: string, speakers: readonly string[], commands: ReadonlySet<string>, assets: ReadonlySet<string>): { line: number; message: string }[] {
  const out: { line: number; message: string }[] = [];
  const known = (file: string) => [...assets].some((a) => a.endsWith(`/${file}`) || a === file);
  lim.split("\n").forEach((line, i) => {
    const n = i + 1;
    const kind = lineKind(line, speakers);
    if (kind === "prose") {
      const m = /^[ \t]*([^\s「『（(　]{1,12})[「『（(].*[」』）)]$/.exec(line);
      if (m) out.push({ line: n, message: `話者に登録していない名前の台詞の形です: ${m[1]}` });
    }
    if (kind === "command") {
      const name = /^[ \t]*@([a-z][a-z0-9-]*)/.exec(line)?.[1];
      if (name && commands.size > 0 && !commands.has(name)) out.push({ line: n, message: `コマンドにありません: @${name}` });
    }
    const places = kind === "command" ? [line] : (line.match(/(?<!\\)\{(?:@|img )[^}]*\}/g) ?? []);
    if (assets.size === 0) return;
    for (const place of places) for (const file of place.match(ASSET_FILE) ?? []) if (!known(file)) out.push({ line: n, message: `素材にないファイルです: ${file}` });
  });
  return out;
}

/**
 * エージェントの構造化 JSON 応答を安全にパースする。
 * 複数の JSON オブジェクトが `}{` 等で連結出力された場合も文字列リテラル外の波括弧バランスで個別抽出し、最後の有効な JSON を返す。
 */
export function safeJson(text: string): unknown {
  const source = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(source);
  } catch {
    const docs: unknown[] = [];
    let start = -1;
    let depth = 0;
    let quote = "";
    let escaped = false;
    for (let i = 0; i < source.length; i++) {
      const c = source[i]!;
      if (quote) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === quote) quote = "";
        continue;
      }
      if (c === '"') {
        quote = c;
        continue;
      }
      if (c === "{") {
        if (depth === 0) start = i;
        depth++;
        continue;
      }
      if (c !== "}" || depth === 0) continue;
      depth--;
      if (depth !== 0 || start < 0) continue;
      try {
        docs.push(JSON.parse(source.slice(start, i + 1)));
      } catch {
        // パース不能な断片はスキップして後続を探す
      }
      start = -1;
    }
    return docs.at(-1) ?? null;
  }
}
