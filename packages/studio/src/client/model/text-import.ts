/**
 * プレーンテキスト・表データ（CSV / TSV）・外部ノベル形式を .lim のシナリオ行に変換する（Studio の「テキストをインポート」機能）。
 *
 * テキスト形式: 1 行を 1 ページとし、以下のパターンを台詞、それ以外を地の文に変換する（空行は除外）。
 * - `名前「…」` `名前『…』` `名前（…）`（そのまま出力）
 * - `Name "…"` `Name“…”`（英語台詞。話者名と引用符の間を半角スペース 1 つに正規化）
 * - `【名前】…` `[名前]…` `名前：…` `名前:…`（本文が括弧・引用符始まりでなければ「」、english=true なら "" で囲む）
 * - 開き括弧・引用符の途中で改行されている場合は閉じ括弧までの行を `{br}` で連結する
 * 表形式: ヘッダー行に「名前／話者／キャラ」と「本文／セリフ／台詞／テキスト」があれば該当列、無ければ 2 列なら名前＋本文、1 列なら本文として扱う（名前空欄は地の文）。
 * いずれも既存の .lim 記法行（`@コマンド`、`# ラベル`、`// コメント`）はそのまま通し、本文中の `{` `}` `\` と行頭の `@` `#` `//` はエスケープする。
 * 青空文庫形式のルビ（`｜親文字《よみ》`、`漢字《かな》`）は `{r 親文字|よみ}` に変換する（`絵画《星月夜》` のような非かな括弧は維持）。
 * Ink（.ink）、Yarn Spinner（.yarn）、Ren'Py（.rpy）、Twine Twee 3（.twee）は @liminalia/story-import で変換する（変数初期値は先頭の @set に出力）。
 */
import { aozoraToRuby, isSpeechOpener, isSpeechQuote, SPEECH_CLOSE } from "@liminalia/lang";
import { importInk, importRenpy, importTwine, importYarn } from "@liminalia/story-import";

export type ImportFormat = "auto" | "text" | "table" | StoryFormat;
/** @liminalia/story-import で変換する外部シナリオ形式。 */
type StoryFormat = "ink" | "yarn" | "renpy" | "twine";

export interface ImportOptions {
  /** プロジェクトに既存の登録済み話者名一覧（台詞行判定に使用）。 */
  speakers: readonly string[];
  format: ImportFormat;
  /** 地の文の先頭に全角スペース字下げを付与するか（括弧・空白始まりの行は対象外）。 */
  indentProse: boolean;
  /** 原文が英語のプロジェクトか（liminalia.json の languages 先頭が en。括弧なし台詞を「」ではなく "" で囲む）。 */
  english?: boolean;
  /** Studio の UI 表示言語。外部エンジン形式からの変換時に挿入する先頭注記コメントの言語に使用する（既定は "ja"）。 */
  language?: "ja" | "en";
}

export interface ImportResult {
  lines: string[];
  /** 既存の登録話者に含まれていない新規話者名一覧（出現順。cast.json 等へ未登録だと地の文扱いになるため案内する）。 */
  newSpeakers: string[];
  says: number;
  prose: number;
  format: "text" | "table" | StoryFormat;
  /** 未対応構文など変換できなかった箇所の注記一覧（行番号と理由。出力シナリオ内にもコメントとして残される）。 */
  notes: string[];
  /** Ren'Py の show 文で参照されたキャラクター名一覧（cast.json へのキャラクター・差分登録案内に使用）。 */
  castNames: string[];
}

/** 話者名とみなす最大文字数と除外文字パターン、および既存 .lim 構文行の判定パターン。 */
const NAME_MAX = 20;
const NOT_NAME = /[\s「」『』（）()【】[\]：:、。,.!?！？…"“”]/;
const LIM_LINE = /^(@[A-Za-z]|# [\p{L}\p{N}_-]+$|\/\/)/u;

/** 本文中の `{` `}` `\` をエスケープし、青空文庫形式の《》ルビを `{r 親文字|よみ}` に変換する。 */
const escape = (text: string) => aozoraToRuby(text.replace(/[\\{}]/g, (c) => `\\${c}`));

export function importText(input: string, o: ImportOptions): ImportResult {
  const { format, csvRows } = o.format === "auto" ? guessFormat(input) : { format: o.format };
  if (format !== "text" && format !== "table") return importStory(input, format, o);
  const known = new Set(o.speakers);
  const out: ImportResult = { lines: [], newSpeakers: [], says: 0, prose: 0, format, notes: [], castNames: [] };
  const say = (name: string, body: string) => {
    const n = name.trim();
    if (!known.has(n) && !out.newSpeakers.includes(n)) out.newSpeakers.push(n);
    out.lines.push(speech(n, escape(body.trim()), o.english === true));
    out.says++;
  };
  const prose = (text: string) => {
    let t = escape(text.trim());
    // 行頭の記号が .lim のコマンド・ラベル・コメントと誤認されないようエスケープする
    if (/^(@|#|\/\/)/.test(t)) t = `\\${t}`;
    if (o.indentProse && !/^[\s　「『（("“]/.test(t)) t = `　${t}`;
    out.lines.push(t);
    out.prose++;
  };

  if (format === "table") {
    const rows = csvRows ?? parseTable(input);
    const header = rows[0]?.map((c) => c.trim().toLowerCase()) ?? [];
    const find = (names: string[]) => header.findIndex((c) => names.some((n) => c.includes(n)));
    let nameCol = find(["名前", "話者", "キャラ", "name", "speaker"]);
    let textCol = find(["本文", "セリフ", "台詞", "テキスト", "text"]);
    let body = rows;
    if (nameCol >= 0 || textCol >= 0) body = rows.slice(1);
    else if ((rows[0]?.length ?? 0) >= 2) [nameCol, textCol] = [0, 1];
    else [nameCol, textCol] = [-1, 0];
    if (textCol < 0) textCol = nameCol === 0 ? 1 : 0;
    for (const row of body) {
      const text = (row[textCol] ?? "").trim();
      if (text === "") continue;
      if (LIM_LINE.test(text)) {
        out.lines.push(text);
        continue;
      }
      const name = nameCol >= 0 ? (row[nameCol] ?? "").trim() : "";
      if (name) say(name, text);
      else prose(text);
    }
    return out;
  }

  const rows = input.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i]!.replace(/\s+$/, "");
    if (line.trim() === "") continue;
    if (LIM_LINE.test(line.trim())) {
      out.lines.push(line.trim());
      continue;
    }
    const parsed = speakerLine(line.trim(), known);
    const name = parsed?.name ?? null;
    const body = parsed?.body ?? "";
    // 開き括弧・引用符が閉じていない場合は、閉じる行までを {br} で連結して 1 行の台詞にまとめる
    if (name !== null && isQuoteOpen(body)) {
      const parts = [body];
      while (i + 1 < rows.length && isQuoteOpen(parts.join(""))) {
        const next = rows[i + 1]!.trim();
        if (next === "") break;
        parts.push(next);
        i++;
      }
      const joined = parts.map(escape).join("{br}");
      if (!known.has(name) && !out.newSpeakers.includes(name)) out.newSpeakers.push(name);
      out.lines.push(speech(name, joined, o.english === true));
      out.says++;
      continue;
    }
    if (name !== null) say(name, body);
    else prose(line);
  }
  return out;
}

/** 話者名と本文から .lim の台詞行を組み立てる（括弧始まりは直結、引用符始まりは半角スペース区切り、その他は「」または "" で囲む）。 */
function speech(name: string, body: string, english: boolean): string {
  if (isSpeechQuote(body[0] ?? "")) return `${name} ${body}`;
  if (isSpeechOpener(body[0] ?? "")) return `${name}${body}`;
  return english ? `${name} "${body}"` : `${name}「${body}」`;
}

/**
 * 行を台詞として解釈できれば話者名と本文を返す。`【名前】…` `[名前]…` `名前：…` は本文形式を問わず台詞とし、
 * `名前「…」` 形式は既知の話者名であるか、括弧が行末で閉じている（または次行へ継続する）場合のみ台詞と判定する（「そして「…」と言った」等の地の文との誤認防止）。
 */
function speakerLine(line: string, known: ReadonlySet<string>): { name: string; body: string } | null {
  const ok = (name: string) => name.length > 0 && name.length <= NAME_MAX && !NOT_NAME.test(name);
  let m = /^【([^】]+)】\s*(.+)$/.exec(line) ?? /^\[([^\]]+)\]\s*(.+)$/.exec(line);
  if (m && ok(m[1]!.trim())) return { name: m[1]!.trim(), body: m[2]! };
  m = /^([^：:]+)[：:]\s*(.+)$/.exec(line);
  if (m && ok(m[1]!.trim())) return { name: m[1]!.trim(), body: m[2]! };
  m = /^([^「『（("“ ]+)( ?)([「『（("“].*)$/.exec(line);
  if (!m || !ok(m[1]!)) return null;
  const body = m[3]!;
  // 話者名と本文の間の空白はダブルクォート系引用符の場合のみ許可する
  if (m[2] !== "" && !isSpeechQuote(body[0]!)) return null;
  const closes = body.length >= 2 && body.endsWith(SPEECH_CLOSE[body[0]!]!) && !isQuoteOpen(body);
  if (known.has(m[1]!) || closes || isQuoteOpen(body)) return { name: m[1]!, body };
  return null;
}

/** 先頭の開き括弧・引用符が未閉鎖のまま行末に達しているか判定する（" は開閉同一文字のため奇数個なら未閉鎖）。 */
function isQuoteOpen(text: string): boolean {
  const open = text[0];
  const close = open ? SPEECH_CLOSE[open] : undefined;
  if (!open || !close) return false;
  if (close === open) return [...text].filter((c) => c === open).length % 2 === 1;
  let depth = 0;
  for (const c of text) {
    if (c === open) depth++;
    else if (c === close) depth--;
  }
  return depth > 0;
}

/** Ink / Yarn Spinner / Ren'Py / Twine ソースを単一ファイルの .lim 行配列に変換する。 */
function importStory(input: string, format: StoryFormat, o: ImportOptions): ImportResult {
  const base = { speakers: o.speakers, variables: "set" as const, ...(o.language ? { language: o.language } : {}) };
  const r =
    format === "ink"
      ? importInk(input, { ...base, file: "input.ink" })
      : format === "yarn"
        ? importYarn([{ file: "input.yarn", text: input }], base)
        : format === "renpy"
          ? importRenpy([{ file: "input.rpy", text: input }], base)
          : importTwine(input, { ...base, file: "input.twee" });
  const lines = (r.files[0]?.text ?? "").replace(/\n+$/, "").split("\n");
  return {
    lines: lines.length === 1 && lines[0] === "" ? [] : lines,
    newSpeakers: r.newSpeakers,
    says: r.stats.says,
    prose: r.stats.prose,
    format,
    notes: r.issues.filter((i) => i.severity !== "info").map((i) => `${i.line}: ${i.message}`),
    castNames: "cast" in r ? Object.keys(r.cast as Record<string, unknown>) : [],
  };
}

/** 入力テキストの特徴から外部シナリオ形式（Yarn Spinner / Twine / Ren'Py / Ink）を自動推定する。 */
function guessStory(input: string): StoryFormat | null {
  if (/^title:\s*\S/m.test(input) && /^---\s*$/m.test(input) && /^===\s*$/m.test(input)) return "yarn";
  if (/^::\s*\S/m.test(input)) return "twine";
  if (/^label\s+[\p{L}_][\p{L}\p{N}_.]*\s*(\(.*\))?\s*:\s*$/mu.test(input) || /^define\s+[\p{L}_][\p{L}\p{N}_]*\s*=\s*Character\(/mu.test(input)) return "renpy";
  if (/^\s*={2,}\s*[\p{L}_][\p{L}\p{N}_]*\s*=*\s*$/mu.test(input) || /^\s*(VAR|CONST)\s+[\p{L}_][\p{L}\p{N}_]*\s*=/mu.test(input)) return "ink";
  if (/^\s*[*+]\s/m.test(input) && /->\s*(END|DONE|[\p{L}_])/mu.test(input)) return "ink";
  return null;
}

/** 入力テキストからフォーマットを自動推定する（外部シナリオ形式 → TSV / CSV 表形式 → プレーンテキストの順）。 */
function guessFormat(input: string): { format: ImportResult["format"]; csvRows?: string[][] } {
  const story = guessStory(input);
  if (story) return { format: story };
  const rows = input.split(/\r\n?|\n/).filter((l) => l.trim() !== "");
  if (rows.length === 0) return { format: "text" };
  const tabs = rows.filter((l) => l.includes("\t")).length;
  if (tabs >= rows.length * 0.6 && tableSeparator(input) === "\t") return { format: "table" };
  const header = /名前|話者|キャラ|本文|セリフ|台詞|テキスト|name|speaker|text/i.test(rows[0]!);
  if (!header) return { format: "text" };
  const csv = readTable(rows.join("\n"), ",");
  const columns = csv.rows[0]?.length ?? 0;
  // セル内改行を含む CSV は 1 行 1 ページの単純表として誤判定しないよう自動判定では除外する。
  return !csv.unterminatedQuote && csv.rows.length === rows.length && columns > 1 && csv.rows.every((row) => row.length === columns)
    ? { format: "table", csvRows: csv.rows }
    : { format: "text" };
}

/** CSV（ダブルクォート囲み・"" エスケープ対応）または TSV を 2 次元配列にパースする（クォート外にタブがあれば TSV と判定）。 */
export function parseTable(input: string): string[][] {
  return readTable(input, tableSeparator(input)).rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function tableSeparator(input: string): "," | "\t" {
  let inQuote = false;
  let cellStart = true;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (inQuote) {
      if (c === '"' && input[i + 1] === '"') i++;
      else if (c === '"') inQuote = false;
    } else if (c === "\t") {
      return "\t";
    } else if (c === '"' && cellStart) {
      inQuote = true;
      cellStart = false;
    } else cellStart = c === "," || c === "\n" || c === "\r";
  }
  return ",";
}

function readTable(input: string, sep: "," | "\t"): { rows: string[][]; unterminatedQuote: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const text = input.replace(/\r\n?/g, "\n");
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
      continue;
    }
    if (c === '"' && cell === "") quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return { rows, unterminatedQuote: quoted };
}
