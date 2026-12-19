import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, DiagnosticFix, Script, Statement } from "./ast.ts";
import { parseLiteral } from "./args.ts";
import type { CommandSpec, Registry } from "./registry.ts";
import { storyCalls } from "./story.ts";

/**
 * エンディング種別の定義、解決、マイグレーション、および静的チェック（ゲーム終了系コマンドの `ending=`。例: `@title-screen ending=bad title="沈黙"`）。
 *
 * - `ending=` には表示文言ではなく種別識別子を指定する。組み込み種別は `bad`, `normal`, `good`, `true` および汎用フォールバックの `other`。
 *   プロジェクトごとに liminalia.json の `endingKinds` でカスタム種別の追加や組み込み種別の表示ラベル上書きが可能（例: `"endingKinds": { "secret": "SECRET END" }`）。
 * - `title=` には個別エンディングのタイトル（翻訳対象テキスト）を指定する。画面上は種別ラベル（システム画面の `ending.kinds` またはプロジェクトの `endingKinds`）に `title` を添えて表示し、`other` は種別ラベルなしで `title` のみを表示する。
 * - 動画撮影や `lim playtest` の回避指定（`--avoid-ending`, `playtest.avoidEndings`）、`lim coverage` や全ルートテストの集計、シナリオテストの `expect ending`、
 *   フローチャートやおまけ画面の一覧、MCP、実績条件（`extra.achievements` の `endings` および式の `endings()`）はすべて種別識別子（および原文 title）で照合するため、プレイ中の表示言語に左右されない。
 * - 旧記法（format バージョン 2 以下で `ending=` に `"BAD END"` や `"通り雨"` などの表示文言を直接書いていた形式）も後方互換として動作する。
 *   文言から種別を判別できるもの（BAD / GOOD / TRUE / NORMAL END とその表記ゆれ）は該当種別に、判別できないものは `other`＋`title` として扱い、`lim migrate`（migrateEndingValue）で現行記法へ移行できる。
 */

/** 組み込みのエンディング種別一覧（一覧表示および入力補完の並び順）。 */
export const ENDING_KINDS: readonly string[] = ["bad", "normal", "good", "true", "other"];

/** 種別ラベルを持たず個別タイトルのみを表示する汎用エンディング種別（旧記法で種別を判別できない文字列もここに分類される）。 */
export const OTHER_ENDING = "other";

/** 組み込みエンディング種別のデフォルト表示ラベル（日英共通、標準システム画面の `ending.kinds` と同一。`other` はラベルを持たない）。 */
export const ENDING_KIND_LABELS: Readonly<Record<string, string>> = { bad: "BAD END", normal: "NORMAL END", good: "GOOD END", true: "TRUE END" };

/**
 * デフォルトで回避対象とするエンディング条件（`lim playtest --avoid-ending` を値なしで指定した場合や、AI テストプレイの自動リトライ対象）。
 * 種別 `bad` に加え、個別タイトル（`title=` または旧記法の `ending=` 文言）に "DEAD END" や "GAME OVER" 等を含むエンディングを対象とする
 * （これらは `lim migrate` 後に `ending=other title="DEAD END"` となるため種別 `bad` だけでは捕捉できない。プロジェクトの `endingKinds` に同文言のカスタム種別がある場合も endingMatches で種別一致する）。
 */
export const DEFAULT_AVOID_ENDINGS: readonly string[] = ["bad", "DEAD END", "GAME OVER", "デッドエンド", "ゲームオーバー"];

/** 有効なエンディング種別識別子の正規表現（英小文字で始まり、英小文字、数字、`-`、`_` で構成）。 */
export const ENDING_KIND_NAME = /^[a-z][a-z0-9_-]*$/;

/** 到達済みエンディングを記録するシステム変数キー（式言語の識別子に使えない `@` で始まるためプロジェクト側の変数と衝突しない）。式の `endings()` が参照する。 */
export const ENDINGS_KEY = "@endings";

/** 単一のエンディング参照情報。kind は種別識別子、title は個別タイトル（原文）、legacy は未移行プロジェクトで `ending=` に直接書かれた旧形式の文字列。 */
export interface EndingRef {
  kind: string;
  title?: string;
  legacy?: string;
}

/** プロジェクトで利用可能なエンディング種別定義（組み込み種別＋liminalia.json の `endingKinds` から有効な項目を統合したもの）。 */
export interface EndingKinds {
  /** 利用可能なエンディング種別名の集合（組み込み種別＋プロジェクト定義種別）。 */
  names: ReadonlySet<string>;
  /** プロジェクト側で定義または上書きされた種別表示ラベル（種別名 → 表示文言）。 */
  labels: Readonly<Record<string, string>>;
}

/** liminalia.json の `endingKinds` 設定値（不正なエントリはスキップ）から EndingKinds を構築する。 */
export function endingKinds(config?: unknown): EndingKinds {
  const labels: Record<string, string> = {};
  if (config && typeof config === "object" && !Array.isArray(config)) {
    for (const [k, v] of Object.entries(config as Record<string, unknown>)) if (ENDING_KIND_NAME.test(k) && typeof v === "string") labels[k] = v;
  }
  return { names: new Set([...ENDING_KINDS, ...Object.keys(labels)]), labels };
}

/** 組み込み種別のみの EndingKinds（プロジェクト設定を参照しない箇所でのデフォルト用）。 */
const BUILTIN: EndingKinds = endingKinds();

/** 種別に対応するデフォルト表示ラベルを返す（プロジェクト定義 → 組み込み定義の順、該当なしや `other` は `""`）。ゲーム実行時の多言語ラベル解決はシステム画面側で行う。 */
export function endingKindLabel(kind: string, kinds: EndingKinds = BUILTIN): string {
  return kinds.labels[kind] ?? ENDING_KIND_LABELS[kind] ?? "";
}

/** 表記ゆれ吸収のため文字列を正規化する（NFKC 半角化、小文字化、空白・区切り記号の除去、"ENDING" の "END" への統一。"エンディング" と "エンド" は PHRASES 側で両方マッチさせる）。 */
function squash(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_\-・·.]+/g, "")
    .replace(/ending$/, "end");
}

/** 正規化後の文字列に対する組み込み種別フレーズのパターン表（"BAD END"、"バッドエンド" など）。 */
const PHRASES: readonly [string, RegExp][] = [
  ["bad", /^(?:bad|バッド)(?:end|エン(?:ド|ディング))$/],
  ["normal", /^(?:normal|ノーマル)(?:end|エン(?:ド|ディング))$/],
  ["good", /^(?:good|グッド)(?:end|エン(?:ド|ディング))$/],
  ["true", /^(?:true|トゥルー)(?:end|エン(?:ド|ディング))$/],
];

/** 単独の 1 語で種別を表すパターン表（"BAD"、"バッド" など、回避条件クエリ用。"Bad timing" 等のタイトル先頭と誤一致しないよう前方一致には使わない）。 */
const WORDS: readonly [string, RegExp][] = [
  ["bad", /^(?:bad|バッド)$/],
  ["normal", /^(?:normal|ノーマル)$/],
  ["good", /^(?:good|グッド)$/],
  ["true", /^(?:true|トゥルー)$/],
];

/** 文字列全体がいずれかのエンディング種別を表しているか判定する（組み込みフレーズ、プロジェクトの `endingKinds` ラベル、種別識別子。words: true なら 1 語表記も許可）。 */
function phraseKind(text: string, kinds: EndingKinds, words: boolean): string | null {
  const s = squash(text);
  if (s === "") return null;
  for (const [kind, label] of Object.entries(kinds.labels)) if (label !== "" && squash(label) === s) return kind;
  for (const [kind, re] of PHRASES) if (re.test(s)) return kind;
  if (words) {
    for (const [kind, re] of WORDS) if (re.test(s)) return kind;
    if (kinds.names.has(s)) return s;
  }
  return null;
}

/** 先頭の種別フレーズ直後に続く区切り・番号・開き括弧として許容する文字パターン。 */
const AFTER_PHRASE = /^[\s:：\-－‐—―~～〜・「『(（[【〔<＜#＃0-9０-９.。、,]/;
/** 切り出した個別タイトルの先頭から除去する区切り記号パターン。 */
const LEADING_SEPARATORS = /^[\s:：\-－‐—―・.。、,]+/;
/** 個別タイトル全体を囲む外側の括弧パターン（除去用）。 */
const WRAPPED = /^(?:「(.+)」|『(.+)』|（(.+)）|\((.+)\)|【(.+)】|〔(.+)〕|\[(.+)\])$/s;

/**
 * 旧記法のエンディング文言（例: `ending="BAD END"`）から種別と個別タイトルを抽出する。
 * 文字列全体が種別を表す場合は `title: ""`、先頭が種別で後続テキストがある場合はその残りを `title` として返す（例: `"BAD END 2：沈黙"` → `{ kind: "bad", title: "2：沈黙" }`）。判別不能なら null。
 */
export function endingKindOfText(text: string, kinds: EndingKinds = BUILTIN): { kind: string; title: string } | null {
  const whole = phraseKind(text, kinds, false);
  if (whole) return { kind: whole, title: "" };
  // 最長一致で先頭の種別フレーズを探す
  const trimmed = text.trim();
  for (let i = trimmed.length - 1; i > 0; i--) {
    const rest = trimmed.slice(i);
    if (!AFTER_PHRASE.test(rest)) continue;
    const kind = phraseKind(trimmed.slice(0, i), kinds, false);
    if (!kind) continue;
    let title = rest.replace(LEADING_SEPARATORS, "").trim();
    const wrapped = WRAPPED.exec(title);
    if (wrapped) title = wrapped.slice(1).find((x) => x !== undefined)!.trim();
    return { kind, title };
  }
  return null;
}

/** `ending=` の値が種別識別子ではなく旧記法の表示文言（"BAD END"、"通り雨" など）かどうかを判定する。移行完了までは翻訳対象テキストとしても扱う。 */
export function legacyEndingText(value: string): boolean {
  const v = value.trim();
  return v !== "" && !ENDING_KIND_NAME.test(v);
}

/** `ending=` パラメータの値を文字列に正規化する（`ending=true` は真偽値リテラルとしてパースされるため種別名 `"true"` に変換する。未指定時は `""`）。 */
export function endingValueText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value === true) return "true";
  return "";
}

/**
 * 終了系コマンドの `ending=` と `title=` の値から EndingRef を構築する（両方とも未指定・空なら null）。
 * `ending=` が有効な種別名でない場合は旧記法とみなして文言から種別とタイトルを抽出し（判別不能なら `other`＋その文言）、`title=` のみ指定時は `other` とする。
 */
export function endingRef(ending: unknown, title: unknown, kinds: EndingKinds = BUILTIN): EndingRef | null {
  const value = endingValueText(ending);
  const name = typeof title === "string" ? title.trim() : "";
  if (value === "") return name === "" ? null : { kind: OTHER_ENDING, title: name };
  if (kinds.names.has(value)) return { kind: value, ...(name ? { title: name } : {}) };
  const read = endingKindOfText(value, kinds);
  const t = name || (read ? read.title : value);
  return { kind: read?.kind ?? OTHER_ENDING, ...(t ? { title: t } : {}), legacy: value };
}

/**
 * エンディング参照（ref）が回避指定や `expect ending` のクエリ文字列（query）に一致するか判定する。
 * query が種別識別子または種別フレーズ（"BAD END"、"バッド" など、大文字小文字不問）であれば種別一致で判定し、
 * それ以外は個別タイトル（または旧記法の文言）への部分一致（大文字小文字・全角半角不問）で判定する。常に原文基準で比較するためプレイ言語に依存しない。
 */
export function endingMatches(ref: EndingRef, query: string, kinds: EndingKinds = BUILTIN): boolean {
  const kind = queryKind(query, kinds);
  if (kind !== undefined) return kind !== null && ref.kind === kind;
  const needle = query.trim().normalize("NFKC").toLowerCase();
  return [ref.title, ref.legacy].some((t) => t !== undefined && t.normalize("NFKC").toLowerCase().includes(needle));
}

/** query がエンディング種別を指していればその種別名、空文字なら null、種別以外（タイトル部分一致用）なら undefined を返す。 */
export function queryKind(query: string, kinds: EndingKinds = BUILTIN): string | null | undefined {
  const q = query.trim();
  if (q === "") return null;
  if (kinds.names.has(q.toLowerCase())) return q.toLowerCase();
  return phraseKind(q, kinds, true) ?? undefined;
}

/** CLI（`lim coverage`）、MCP、Studio 等で表示するエンディング表記（例: `bad「沈黙」`）をフォーマットする。 */
export function endingLabel(ref: EndingRef): string {
  return `${ref.kind}${ref.title ? `「${ref.title}」` : ""}`;
}

/** コマンドの引数配列をパラメータ仕様に基づき「パラメータ名 → Argument」の Map に変換する（名前なしパラメータも対応するパラメータ名に解決）。 */
function namedArgs(spec: CommandSpec, args: readonly Argument[]): Map<string, Argument> {
  const out = new Map<string, Argument>();
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const name = a.key ?? spec.positional[position++];
    if (name !== undefined) out.set(name, a);
  }
  return out;
}

/** Argument が文字列リテラルまたは `true` リテラルであればその値を返し、式などの場合は null を返す。 */
function literal(a: Argument | undefined): string | true | null {
  if (!a) return null;
  if (a.value.kind === "string") return a.value.value;
  if (a.value.kind === "bool" && a.value.value) return true;
  return null;
}

/** シナリオ内の終了系コマンドで `ending=` または `title=` が指定されている箇所（@if や @define の内部を含む）。 */
export interface EndingSite {
  file: string;
  line: number;
  /** コマンド名（`"title-screen"` など）。 */
  command: string;
  ref: EndingRef;
  /** `ending=` にリテラル指定された値とその Argument ノード（式指定時は undefined）。 */
  ending?: { value: string; arg: Argument };
  title?: { value: string; arg: Argument };
}

/** シナリオ AST 内の終了系コマンドから、リテラルで `ending=` または `title=` を持つ箇所をすべて収集する。 */
export function endingSitesIn(file: string, script: Script, registry: Registry, kinds: EndingKinds = BUILTIN): EndingSite[] {
  const out: EndingSite[] = [];
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "if") for (const b of s.branches) visit(b.body);
      if (s.kind === "define") visit(s.body);
      if (s.kind !== "command") continue;
      const spec = registry.get(s.name);
      if (!spec?.ends) continue;
      const args = namedArgs(spec, s.args);
      const e = literal(args.get("ending"));
      const t = literal(args.get("title"));
      const ref = endingRef(e, t, kinds);
      if (!ref) continue;
      out.push({
        file,
        line: s.line,
        command: s.name,
        ref,
        ...(e !== null ? { ending: { value: endingValueText(e), arg: args.get("ending")! } } : {}),
        ...(typeof t === "string" ? { title: { value: t, arg: args.get("title")! } } : {}),
      });
    }
  };
  visit(script.body);
  return out;
}

/** 旧記法の `ending=` 値を現行記法へ変換した結果。whole は元の文言全体が種別フレーズのみで構成されていたかを表す。 */
export interface EndingMigration {
  kind: string;
  title?: string;
  whole: boolean;
}

/** 旧記法の `ending=` 値を現行の種別＋タイトル形式に変換する（すでに有効な種別名または空文字の場合は変換不要として null を返す）。 */
export function migrateEndingValue(value: string, kinds: EndingKinds = BUILTIN): EndingMigration | null {
  const v = value.trim();
  if (v === "" || kinds.names.has(v)) return null;
  const read = endingKindOfText(v, kinds);
  if (read) return { kind: read.kind, ...(read.title ? { title: read.title } : {}), whole: read.title === "" };
  return { kind: OTHER_ENDING, title: v, whole: false };
}

/** `migrateEndingSource` で書き換えた 1 箇所分の変更記録（1 始まりの行番号、変更前の値、変換後の種別とタイトル）。 */
export interface EndingChange {
  line: number;
  from: string;
  kind: string;
  title?: string;
  whole: boolean;
  /** 元の文言に含まれていた種別表記部分（例: "BAD END", "Bad End" など。プロジェクト側の表示ラベル設定へ引き継ぐために記録）。 */
  phrase?: string;
}

/** 文字列を .lim のダブルクォート文字列リテラルに変換する。 */
function quoted(text: string): string {
  return JSON.stringify(text);
}

/**
 * シナリオソース内の旧記法 `ending=`（表示文言）を種別識別子と `title=` に書き換える
 * （例: `ending="BAD END"` → `ending=bad`、`ending="通り雨"` → `ending=other title="通り雨"`）。
 * すでに `title=` がある行は `ending=` のみを種別名に置換し、元の改行コード（CRLF / LF）は維持する。
 */
export function migrateEndingSource(source: string, script: Script, registry: Registry, kinds: EndingKinds = BUILTIN): { text: string; changes: EndingChange[] } {
  const rows = source.split("\n");
  const changes: EndingChange[] = [];
  for (const site of endingSitesIn(script.file, script, registry, kinds)) {
    if (!site.ending) continue;
    const m = migrateEndingValue(site.ending.value, kinds);
    if (!m) continue;
    const row = rows[site.line - 1];
    if (row === undefined) continue;
    const cr = row.endsWith("\r") ? "\r" : "";
    const body = cr ? row.slice(0, -1) : row;
    const span = argumentSpan(body, site.ending.arg.column);
    if (!span) continue;
    const token = body.slice(span.start, span.end);
    const key = site.ending.arg.key ? `${site.ending.arg.key}=` : "";
    const written = parseLiteral(token.slice(key.length));
    if (!token.startsWith(key) || written.kind !== "string" || written.value !== site.ending.value) continue;
    // ending= を種別識別子（クォート不要）に置換し、既存の title= がなく個別タイトルが抽出された場合は直後に title="…" を補う
    const title = site.title ? undefined : m.title;
    rows[site.line - 1] = `${body.slice(0, span.start)}${key}${m.kind}${title !== undefined ? ` title=${quoted(title)}` : ""}${body.slice(span.end)}${cr}`;
    const phrase = m.whole ? site.ending.value : m.title !== undefined && m.kind !== OTHER_ENDING ? phrasePart(site.ending.value, kinds) : undefined;
    changes.push({ line: site.line, from: site.ending.value, kind: m.kind, ...(title !== undefined ? { title } : {}), whole: m.whole, ...(phrase ? { phrase } : {}) });
  }
  return { text: rows.join("\n"), changes };
}

/** 行文字列内で column（Argument.column、1 始まり）から始まるパラメータ 1 トークン分の範囲を返す（クォート文字列や丸括弧内の空白では分割しない。該当なしは null）。 */
function argumentSpan(line: string, column: number): { start: number; end: number } | null {
  const start = column - 1;
  if (start < 0 || start >= line.length || line[start] === " " || line[start] === "\t") return null;
  let i = start;
  let inQuote = false;
  let depth = 0;
  while (i < line.length && (inQuote || depth > 0 || (line[i] !== " " && line[i] !== "\t"))) {
    if (inQuote && line[i] === "\\") i++;
    else if (line[i] === '"') inQuote = !inQuote;
    else if (!inQuote && line[i] === "(") depth++;
    else if (!inQuote && line[i] === ")") depth--;
    i++;
  }
  return { start, end: Math.min(i, line.length) };
}

/** 文言先頭にある種別フレーズ部分の原文を切り出す（例: "BAD END 2：沈黙" から "BAD END" を取得）。 */
function phrasePart(text: string, kinds: EndingKinds): string | undefined {
  const trimmed = text.trim();
  for (let i = trimmed.length - 1; i > 0; i--) if (AFTER_PHRASE.test(trimmed.slice(i)) && phraseKind(trimmed.slice(0, i), kinds, false)) return trimmed.slice(0, i).trim();
  return undefined;
}

/** `checkEndings` に渡すプロジェクト検証入力。 */
export interface EndingCheckInput {
  scripts: ReadonlyMap<string, Script>;
  registry: Registry;
  /** liminalia.json の `endingKinds`, `format`（シナリオフォーマットバージョン）, `playtest`, `extra` の各設定値。 */
  endingKinds?: unknown;
  format?: unknown;
  playtest?: unknown;
  extra?: unknown;
}

/** 診断ヒントに表示する有効なエンディング種別名の一覧文字列を生成する。 */
function kindList(kinds: EndingKinds): string {
  return [...kinds.names].join("、");
}

/**
 * エンディング関連の設定およびコマンド記述を一括検証する（lim check, Studio, VS Code 拡張, MCP の check_text で共通使用）。
 * - liminalia.json の `endingKinds` のスキーマ検証
 * - 終了系コマンドの `ending=`: 未登録の値は format <= 2 なら旧記法として警告（legacy-ending、lim migrate で移行可）、format >= 3 ならエラー（unknown-ending-kind）とし、Quick Fix を付与
 * - `playtest.avoidEndings`, `extra.achievements[].endings`, および式中の `endings("種別")` に指定された種別名の検証
 */
export function checkEndings(input: EndingCheckInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const config = "liminalia.json";
  const raw = input.endingKinds;
  if (raw !== undefined) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) out.push({ severity: "error", code: "bad-config", message: "endingKinds は種類の名前と文言の組で書きます", file: config, line: 1, hint: '"endingKinds": { "secret": "SECRET END" }' });
    else
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (!ENDING_KIND_NAME.test(k)) out.push({ severity: "error", code: "bad-config", message: `endingKinds の ${k} は種類の名前に使えません（英小文字で始め、英小文字、数字、-、_ で書きます）`, file: config, line: 1 });
        else if (typeof v !== "string") out.push({ severity: "error", code: "bad-config", message: `endingKinds の ${k} は文言の文字列で書きます`, file: config, line: 1, hint: `"${k}": "${k.toUpperCase()} END"` });
      }
  }
  const kinds = endingKinds(raw);
  const format = typeof input.format === "number" && Number.isInteger(input.format) ? input.format : 1;
  const refs: EndingRef[] = [];
  for (const [file, script] of input.scripts) {
    for (const site of endingSitesIn(file, script, input.registry, kinds)) {
      refs.push(site.ref);
      const value = site.ending?.value;
      if (value === undefined || value === "" || kinds.names.has(value)) continue;
      const m = migrateEndingValue(value, kinds)!;
      const written = `${site.ending!.arg.key ? `${site.ending!.arg.key}=` : ""}${site.ending!.arg.value.kind === "string" && site.ending!.arg.value.quoted ? quoted(value) : value}`;
      const now = `ending=${m.kind}${m.title !== undefined && !site.title ? ` title=${quoted(m.title)}` : ""}`;
      const fix: DiagnosticFix = { kind: "replace", find: written, with: now };
      const column = site.ending!.arg.column;
      if (format < 3) {
        out.push({ severity: "warning", code: "legacy-ending", message: `ending= に文言（${value}）を書いた前の書き方です。ending= には種類を、名前は title= に書きます`, file, line: site.line, column, hint: `${now} と書きます（プロジェクト全体は lim migrate で移せます）`, fix, fixes: [fix] });
        continue;
      }
      // 種別識別子の形式に合う未知の値であれば、編集距離の近い有効な種別名を修正候補として提示する
      const near = ENDING_KIND_NAME.test(value) ? nearest(value, kinds.names) : null;
      if (near) {
        const f: DiagnosticFix = { kind: "replace", find: `ending=${value}`, with: `ending=${near}` };
        out.push({ severity: "error", code: "unknown-ending-kind", message: `エンディングの種類 ${value} はありません`, file, line: site.line, column, hint: `${near} のことですか？（種類を追加するなら liminalia.json の endingKinds に書きます）`, fix: f, fixes: [f] });
      } else if (ENDING_KIND_NAME.test(value)) {
        out.push({ severity: "error", code: "unknown-ending-kind", message: `エンディングの種類 ${value} はありません`, file, line: site.line, column, hint: `種類は ${kindList(kinds)} のどれかです（種類を追加するなら liminalia.json の endingKinds に書きます）` });
      } else {
        out.push({ severity: "error", code: "unknown-ending-kind", message: `ending= には種類を書きます（${value} は種類ではありません）`, file, line: site.line, column, hint: `${now} と書きます（プロジェクト全体は lim migrate で移せます）`, fix, fixes: [fix] });
      }
    }
  }
  // playtest.avoidEndings の検証（種別名またはタイトル部分一致文字列）
  const playtest = input.playtest;
  const avoid = playtest && typeof playtest === "object" && !Array.isArray(playtest) ? (playtest as { avoidEndings?: unknown }).avoidEndings : undefined;
  if (Array.isArray(avoid)) {
    for (const q of avoid) {
      if (typeof q !== "string" || q.trim() === "") continue;
      if (queryKind(q, kinds) !== undefined) continue;
      if (refs.some((r) => endingMatches(r, q, kinds))) continue;
      out.push({ severity: "warning", code: "unknown-ending-kind", message: `playtest.avoidEndings の ${q} に当たるエンディングがありません`, file: config, line: 1, hint: `種類（${kindList(kinds)}）か、エンディングの title に含む文字を書きます` });
    }
  }
  // extra.achievements[].endings の検証（指定種別の到達エンディング数で進捗する実績）
  const extra = input.extra;
  const achievements = extra && typeof extra === "object" && !Array.isArray(extra) ? (extra as { achievements?: unknown }).achievements : undefined;
  if (Array.isArray(achievements)) {
    for (const a of achievements as { id?: unknown; endings?: unknown; goal?: unknown }[]) {
      if (!a || typeof a !== "object" || a.endings === undefined) continue;
      const id = typeof a.id === "string" ? a.id : "";
      if (typeof a.endings !== "string" || (a.endings !== "*" && !kinds.names.has(a.endings)))
        out.push({ severity: "error", code: "bad-config", message: `extra.achievements ${id} の endings は種類の名前か "*" で書きます`, file: config, line: 1, hint: `種類は ${kindList(kinds)} のどれかです` });
      if (typeof a.goal !== "number") out.push({ severity: "error", code: "bad-config", message: `extra.achievements ${id} に endings を書くときは goal（見る数）も書きます`, file: config, line: 1, hint: `"goal": 3` });
    }
  }
  // シナリオ式内の endings("種別") 呼び出しの検証
  for (const [file, script] of input.scripts) {
    for (const c of storyCalls(script)) {
      if (c.callee !== "endings" || c.value === "*" || kinds.names.has(c.value)) continue;
      out.push({ severity: "warning", code: "unknown-ending-kind", message: `endings() のエンディングの種類 ${c.value} はありません`, file, line: c.line, hint: `種類は ${kindList(kinds)} のどれかです` });
    }
  }
  return out;
}

/** 編集距離（レーベンシュタイン距離）に基づきタイポ候補として最も近い識別子名を返す。 */
function nearest(word: string, names: Iterable<string>): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const n of names) {
    const d = editDistance(word, n);
    if (d < bestD) {
      best = n;
      bestD = d;
    }
  }
  return best !== null && bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

/** `extra` 設定から到達エンディング数で進捗する実績定義（実績 ID → 対象種別 `"*"` または種別名と目標数 `goal`）を抽出する（ランタイムの endingAchievements 用）。 */
export function endingAchievements(extra: unknown): Record<string, { endings: string; goal: number }> {
  const out: Record<string, { endings: string; goal: number }> = {};
  const list = extra && typeof extra === "object" && !Array.isArray(extra) ? (extra as { achievements?: unknown }).achievements : undefined;
  if (!Array.isArray(list)) return out;
  for (const a of list as { id?: unknown; endings?: unknown; goal?: unknown }[]) {
    if (a && typeof a.id === "string" && typeof a.endings === "string" && a.endings !== "" && typeof a.goal === "number" && a.goal > 0) out[a.id] = { endings: a.endings, goal: a.goal };
  }
  return out;
}

/** 到達済みエンディング記録（ENDINGS_KEY のオブジェクト: 記録キー → 種別名）から、指定種別（省略または `"*"` なら全種別）の到達数を数える。 */
export function countEndings(record: unknown, kind?: string): number {
  if (!record || typeof record !== "object" || Array.isArray(record)) return 0;
  let n = 0;
  for (const v of Object.values(record as Record<string, unknown>)) if (kind === undefined || kind === "*" || v === kind) n++;
  return n;
}

/** 到達済みエンディングの一意記録キー（`<シーン位置>|<種別>|<タイトル>` 形式。行番号の増減に影響されない）を生成する。 */
export function endingRecordKey(scene: string, ref: EndingRef): string {
  return `${scene}|${ref.kind}|${ref.title ?? ""}`;
}
