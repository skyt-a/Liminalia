import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Expr, Inline, Script, Statement } from "./ast.ts";
import type { DataText } from "./data-schema.ts";
import { legacyEndingText } from "./endings.ts";
import { parseInline, printInline } from "./inline.ts";
import { projectTexts, type ProjectTextSource } from "./project-texts.ts";
import { CHOICE_OPTION, type CommandSpec, type Registry } from "./registry.ts";
import { hash, similarity } from "./text-hash.ts";

/**
 * 多言語対応（i18n）。元のシナリオファイルは変更せず、言語ごとの翻訳データを `lang/<言語>.json` で管理する。
 *
 * - 翻訳対象: 本文行、選択肢テキスト、話者名、システム UI 文言、コマンド内テキスト（`@layer-text` など仕様で `translate: "text"` を持つパラメータの文字列リテラル、
 *   および `@set 変数 = "文字列"` の右辺リテラル）、プロジェクト設定テキスト（章タイトル、おまけのタイトルや説明、アイテム名など。project-texts.ts）
 * - キー生成と訳文の維持: 本文行、選択肢、コマンド内テキストは「ファイル名 + 種別 + 原文ハッシュ」をキーとする（プロジェクト設定テキストのファイル名は `liminalia.json`）。
 *   原文を編集するとハッシュが変わるが、`lim i18n`（および Studio の翻訳更新）は以下の優先順で既存の訳文を保全する:
 *   1. 同一原文のエントリが別キーに存在する（ファイル名変更や別ファイルへの行移動）→ 訳文をそのまま引き継ぐ
 *   2. 同一ファイル内に類似度の高い旧原文が存在する（原文の微修正）→ 訳文は空にしつつ `previous` に旧原文と旧訳を添付する
 *   3. いずれにも該当しない未使用の訳文 → `stale` に退避する（原文を元に戻せば自動復帰する）
 * - 訳文の記法: `.lim` の本文と同じインライン記法（ルビ、改行、クリック待ち、インラインコマンド）を使用できる。訳文が空の項目は実行時に原文を表示する
 * - シーン別翻訳: 同一ファイル内の同一原文は原則1つの訳文を共有する。シーン（ラベル）ごとに訳し分ける場合は `contexts` にラベル別の訳文を記述する
 *   （同一原文が複数シーンに出現する項目には `lim i18n` が空のシーン枠を自動生成する）
 * - 固定行 ID（`#line:ID`、line-ids.ts）: 付与された行は原文に依存しないキー `ファイル:l@ID`（選択肢は `ファイル:c@ID`）を使用する。
 *   原文を編集してもキーが変わらず既存の訳文が使われ続け、翻訳時点の旧原文が `translatedFrom` に記録される（再翻訳を取り込むと消去される）
 * - システム UI 文言（ui）: 日本語と英語は組み込み辞書を使用する。それ以外の言語では `lim i18n` が英語原文付きのエントリを生成し、未翻訳項目は英語にフォールバックする
 */
export interface TranslationFile {
  /** 言語コード（"en"、"zh-Hans" など）。 */
  language: string;
  /** 話者名・表示名の翻訳マップ（原文の名前 → 訳名）。 */
  speakers?: Record<string, string>;
  /** シナリオ本文、選択肢、コマンド、設定テキストの翻訳マップ（翻訳キー → エントリ）。 */
  lines?: Record<string, TranslationEntry>;
  /** 現在のシナリオから参照されなくなった退避済みの翻訳エントリ（不要なら削除可）。 */
  stale?: Record<string, TranslationEntry>;
  /**
   * システム UI 文言の翻訳マップ（"title.start" などのキー → 訳文文字列または英語原文付きオブジェクト）。
   * 日本語と英語以外の言語では `lim i18n` が英語原文付きエントリを出力し、訳文が空の場合は英語文言にフォールバックする。
   */
  ui?: Record<string, string | UiTranslation>;
}

/** システム UI 文言の翻訳エントリ（英語原文付き形式）。 */
export interface UiTranslation {
  /** 英語の原文（標準 UI の strings-en.ts で定義された文言）。 */
  source: string;
  /** 訳文。空文字の場合は英語の原文を表示する。 */
  text: string;
  /** 翻訳時点の英語原文（エンジン更新で英語原文が変更された期間のみ保持される。訳文は引き続き使用され、再翻訳時にクリアされる）。 */
  translatedFrom?: string;
}

/** システム UI 文言のキーと英語原文のペア（標準 UI の strings-en.ts の文字列項目）。 */
export interface UiSourceText {
  key: string;
  source: string;
}

/** システム UI 文言エントリ（文字列または UiTranslation）から訳文文字列を取り出す。未設定時は "" を返す。 */
export function uiTranslationText(value: string | UiTranslation | undefined | null): string {
  if (typeof value === "string") return value;
  return value && typeof value === "object" && typeof value.text === "string" ? value.text : "";
}

/** `lim i18n` でシステム UI 文言を翻訳ファイルへ出力する対象言語か判定する（組み込み辞書がある日本語と英語は除外）。 */
export function listsUiTexts(language: string): boolean {
  const base = language.split("-")[0]!.toLowerCase();
  return base !== "ja" && base !== "en";
}

export interface TranslationEntry {
  /** 原文テキスト（翻訳者への参照用およびキー算出元）。 */
  source: string;
  /** 訳文テキスト。空文字の場合は原文を表示する。 */
  text: string;
  /**
   * 翻訳時点の旧原文。固定行 ID（`#line:ID`）付きの行で、翻訳後に原文が変更された間のみ保持される（既存の訳文は引き続き表示される）。
   * CSV / XLIFF エクスポートの `--changed` 対象になり、再翻訳をインポートすると消去される。
   */
  translatedFrom?: string;
  /** 話者名（翻訳者向けの参照情報。選択肢では "choice"）。 */
  speaker?: string;
  /** テキストの出現箇所メモ（コマンドは "@layer-text" など、プロジェクト設定は "extra.cg" など。翻訳者向けの参照情報）。 */
  note?: string;
  /** 原文変更前の旧原文と旧訳（text が未入力の間のみ保持され、翻訳者が差分を確認するために使う）。 */
  previous?: { source: string; text: string };
  /**
   * シーン（ラベル）別の訳文マップ（ラベル名 → 訳文）。同一原文が複数のラベル配下に出現する項目に生成される（最初のラベルより前や @define 内はシーンなし扱い）。
   * 該当シーンの値が空文字の場合は共通の text にフォールバックする。
   */
  contexts?: Record<string, string>;
}

/** コンフィグ画面等で表示する言語コードから言語表示名へのマップ（未登録コードはコード文字列をそのまま表示）。 */
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  ja: "日本語",
  en: "English",
  ko: "한국어",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
  it: "Italiano",
  pt: "Português",
  ru: "Русский",
};

/** 翻訳対象テキストの種別。line は本文行、option は選択肢テキスト、arg はコマンド内テキスト、text はプロジェクト設定やデータのテキスト。 */
export type TranslatableKind = "line" | "option" | "arg" | "text";

const KIND_LETTER: Readonly<Record<TranslatableKind, string>> = { line: "l", option: "c", arg: "a", text: "t" };

/** プロジェクト設定テキストの翻訳キーでファイル名部分に使用する固定識別子。 */
export const PROJECT_TEXT_FILE = "liminalia.json";

/**
 * 原文ベースの翻訳キーを生成する。本文行（"line"）と選択肢（"option"）の source には printInline で正規化した文字列を渡す。
 * コマンド内テキスト（"arg"）は記述元シナリオ名、プロジェクト設定テキスト（"text"）は `liminalia.json` を file に指定する。
 */
export function translationKey(file: string, kind: TranslatableKind, source: string): string {
  return `${file}:${KIND_LETTER[kind]}${hash(source)}`;
}

/** プロジェクト設定テキスト（liminalia.json）用の翻訳キーを生成する。 */
export function projectTextKey(source: string): string {
  return translationKey(PROJECT_TEXT_FILE, "text", source);
}

/** プロジェクトデータ（`data/*.json`）由来の翻訳キーに付く接頭辞（例: `data/archive.json:t…`）。 */
export const DATA_TEXT_PREFIX = "data/";

/** プロジェクトデータ内の翻訳対象テキスト用キーを生成する（file は paths.data からの相対パス）。 */
export function dataTextKey(file: string, source: string): string {
  return translationKey(`${DATA_TEXT_PREFIX}${file}`, "text", source);
}

const isDataKey = (key: string) => key.startsWith(DATA_TEXT_PREFIX);

/** TranslationSources から data を除いたコピーを返す（data は対象言語に応じたフィルタリングが必要なため別枠で収集する）。 */
function withoutData(sources: TranslationSources): TranslationSources {
  const { data: _data, ...rest } = sources;
  return rest;
}

/** 固定行 ID（`#line:ID`）付きの本文行または選択肢用の翻訳キー（`ファイル:l@ID` または `ファイル:c@ID`）を生成する。原文変更の影響を受けない。 */
export function lineIdKey(file: string, kind: "line" | "option", id: string): string {
  return `${file}:${KIND_LETTER[kind]}@${id}`;
}

/** 翻訳キーから固定行 ID を取り出す（固定行 ID 形式のキーでなければ null）。 */
export function lineIdOfKey(key: string): string | null {
  const at = key.lastIndexOf(":");
  return key.charAt(at + 2) === "@" ? key.slice(at + 3) : null;
}

/** 翻訳キーから種別（TranslatableKind）を判定する（不正な形式なら null）。 */
export function translationKeyKind(key: string): TranslatableKind | null {
  const letter = key.slice(key.lastIndexOf(":") + 1, key.lastIndexOf(":") + 2);
  return (Object.keys(KIND_LETTER) as TranslatableKind[]).find((k) => KIND_LETTER[k] === letter) ?? null;
}

/** コマンドの実パラメータ配列を仕様上のパラメータ名と対応付ける（名前なしのパラメータは positional 定義順に割り当てる）。 */
function namedArgs(spec: CommandSpec, args: readonly Argument[]): [string, Argument][] {
  const out: [string, Argument][] = [];
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const name = a.key ?? spec.positional[position++];
    if (name !== undefined) out.push([name, a]);
  }
  return out;
}

/** コマンド仕様で `translate: want` が指定されたパラメータに文字列リテラルで渡されたテキスト一覧を抽出する。 */
function translatableArgs(spec: CommandSpec | undefined, args: readonly Argument[], want: "text" | "name"): string[] {
  if (!spec) return [];
  const out: string[] = [];
  for (const [name, a] of namedArgs(spec, args)) {
    const type = spec.params[name]?.type;
    if (type?.kind === "string" && type.translate === want && a.value.kind === "string" && a.value.value.trim() !== "") out.push(a.value.value);
    // 終了コマンドの ending= は種別識別子の場合は翻訳対象外とし、旧仕様の直接表示文言（"BAD END" など識別子形式でない文字列）のみ移行完了まで翻訳対象に含める
    else if (want === "text" && spec.ends === true && name === "ending" && a.value.kind === "string" && legacyEndingText(a.value.value)) out.push(a.value.value);
  }
  return out;
}

/**
 * `@set` の右辺から翻訳対象となる文字列リテラルを抽出する。単純代入 `=` かつ右辺が文字（かな、漢字、英字など `\p{L}`）を1文字以上含む文字列リテラルの場合のみ返す。
 * 式による文字列連結（`"第" + n + "話"` など）や `+=` 等の複合代入は対象外とし、キー種別はコマンド内テキストと同じ `"arg"`（`ファイル:a…`）を使う。
 * ランタイムは対応する訳文があれば代入時に訳文を格納する（代入後に言語を切り替えても格納済みの値は変わらない）。
 */
export function translatableSetValue(op: string, value: Expr): string | null {
  if (op !== "=" || value.kind !== "literal" || typeof value.value !== "string") return null;
  return /\p{L}/u.test(value.value) ? value.value : null;
}

/** 左辺式からドット区切りの変数名（`game.name` など）を取得する（単純な識別子・メンバ参照以外は空文字）。翻訳者向けの note に使用する。 */
function variableName(e: Expr): string {
  if (e.kind === "name") return e.name;
  if (e.kind === "member") {
    const object = variableName(e.object);
    return object ? `${object}.${e.property}` : "";
  }
  return "";
}

/**
 * シナリオ内に文字列リテラルで記述されたキャラクター表示名（`話者{name …}「…」` の固定文字列および `@name 話者 as=…`）を収集し、翻訳ファイルの speakers 登録対象として返す。
 * registry 指定時は `translate: "name"` を持つコマンドパラメータ（`@chat` の話者名など）のリテラルも含める。
 * `{= 式}` や `(式)` で動的に決まる名前（プレイヤー入力名など）は除外する。
 */
export function displayNames(script: Script, registry?: Registry): string[] {
  const out = new Set<string>();
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "say" && s.name?.every((n) => n.kind === "text")) out.add(s.name.map((n) => (n.kind === "text" ? n.text : "")).join(""));
      else if (s.kind === "command" && s.name === "name") {
        const as = s.args.find((a) => a.key === "as")?.value;
        if (as?.kind === "string") out.add(as.value);
      } else if (s.kind === "command" && registry) for (const name of translatableArgs(registry.get(s.name), s.args, "name")) out.add(name);
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  return [...out];
}

/** 重複集約済みの翻訳対象エントリ。 */
export interface Translatable {
  key: string;
  kind: TranslatableKind;
  source: string;
  /** 話者名（地の文、コマンド内テキスト、設定テキストでは null）。 */
  speaker: string | null;
  /** シナリオ内の初出行番号（設定テキストやデータテキストでは 0）。 */
  line: number;
  /** 出現箇所の補足ラベル（コマンドは "@layer-text" など、設定テキストは "extra.cg" など）。 */
  note?: string;
  /** 同一原文が複数のシーン（ラベル）に出現する場合のラベル名一覧（ラベルなし領域は含めない）。シーン別の訳し分け枠に使用する。 */
  contexts?: string[];
  /** 固定行 ID（`#line:ID` が付与された行のみ。キーは lineIdKey になる）。 */
  id?: string;
}

/** シナリオ内での翻訳対象テキストの個別出現箇所（同一キーが複数回出現する場合は出現ごとに生成される）。 */
export interface TranslatableOccurrence {
  key: string;
  kind: TranslatableKind;
  source: string;
  speaker: string | null;
  line: number;
  note?: string;
  /** 出現箇所のシーン名（直前のラベル名。最初のラベルより前および @define ブロック内は ""）。 */
  context: string;
  id?: string;
}

/**
 * シナリオ内の翻訳対象テキストを出現順にすべて列挙する（同一キーも出現ごとに返す。collectTranslatable の元データ）。
 * 固定行 ID を持つ本文行と選択肢には lineIdKey 形式のキーを割り当てる。
 */
export function translatableOccurrences(script: Script, registry?: Registry): TranslatableOccurrence[] {
  const out: TranslatableOccurrence[] = [];
  /** 現在のシーン名（直前のラベル名。@define ブロック内は ""）。 */
  let context = "";
  const push = (kind: TranslatableKind, source: string, speaker: string | null, line: number, note?: string, id?: string) => {
    if (source.trim() === "") return;
    const key = id && (kind === "line" || kind === "option") ? lineIdKey(script.file, kind, id) : translationKey(script.file, kind, source);
    out.push({ key, kind, source, speaker, line, ...(note ? { note } : {}), context, ...(id ? { id } : {}) });
  };
  const add = (kind: "line" | "option", content: Inline[], speaker: string | null, line: number, id?: string) => push(kind, printInline(content), speaker, line, undefined, id);
  const args = (name: string, spec: CommandSpec | undefined, list: readonly Argument[], line: number) => {
    for (const text of translatableArgs(spec, list, "text")) push("arg", text, null, line, `@${name}`);
  };
  const visit = (body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "say") add("line", s.content, s.speaker, s.line, s.id);
      else if (s.kind === "prose") add("line", s.content, null, s.line, s.id);
      else if (s.kind === "choice")
        for (const o of s.options) {
          add("option", o.content, null, o.line, o.id);
          if (registry) args("choice", CHOICE_OPTION, o.args, o.line);
        }
      else if (s.kind === "command" && registry) args(s.name, registry.get(s.name), s.args, s.line);
      else if (s.kind === "set") {
        const text = translatableSetValue(s.op, s.value);
        if (text !== null) push("arg", text, null, s.line, `@set ${variableName(s.target)}`.trimEnd());
      } else if (s.kind === "label") context = s.name;
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") {
        const outside = context;
        context = "";
        visit(s.body);
        context = outside;
      }
    }
  };
  visit(script.body);
  return out;
}

/**
 * 単一シナリオから翻訳対象エントリをキー単位で重複なく収集する（本文行、選択肢、`@set 変数 = "文字列"`。@define 内も含む）。
 * registry 指定時はコマンド行および選択肢オプションの `translate: "text"` パラメータに書かれた文字列リテラルも収集する。
 * 本文中のインラインコマンド（`{@…}`）は本文行全体の訳文内で扱われるため個別の項目にはしない。
 */
export function collectTranslatable(script: Script, registry?: Registry): Translatable[] {
  const out: Translatable[] = [];
  const seen = new Map<string, Translatable>();
  /** エントリごとの出現シーン集合（"" はラベルなし領域）。 */
  const places = new Map<Translatable, Set<string>>();
  for (const o of translatableOccurrences(script, registry)) {
    let t = seen.get(o.key);
    if (!t) {
      t = { key: o.key, kind: o.kind, source: o.source, speaker: o.speaker, line: o.line, ...(o.note ? { note: o.note } : {}), ...(o.id ? { id: o.id } : {}) };
      seen.set(o.key, t);
      places.set(t, new Set());
      out.push(t);
    }
    places.get(t)!.add(o.context);
  }
  for (const [t, at] of places) if (at.size >= 2) t.contexts = [...at].filter((c) => c !== "");
  return out;
}

/**
 * 現在の実行位置に対応するシーン名（翻訳の contexts キー）を返す。
 * labels はラベル名からインストラクションインデックスへのマップ（コンパイル済み Unit.labels）、index は現在実行中のインストラクションインデックス。
 * index 以下で最大のインデックスを持つラベル名を返し、該当がなければ "" を返す。
 */
export function contextAt(labels: Readonly<Record<string, number>>, index: number): string {
  let best = "";
  let at = -1;
  for (const [name, i] of Object.entries(labels)) if (i <= index && i > at) [best, at] = [name, i];
  return best;
}

/** プロジェクト設定（liminalia.json）から翻訳対象テキスト一式を収集する。 */
export function collectProjectTexts(config: ProjectTextSource): Translatable[] {
  return projectTexts(config).map(({ source, note }) => ({ key: projectTextKey(source), kind: "text" as const, source, speaker: null, line: 0, note }));
}

/**
 * 翻訳対象テキストの追加収集ソース。registry はコマンド内テキスト、project はプロジェクト設定テキストの収集に使用する（未指定のソースは収集しない）。
 * ui はシステム UI 文言の英語原文リスト（@liminalia/web の ui-strings.ts）で、日本語と英語以外の翻訳ファイルに出力する。
 */
export interface TranslationSources {
  registry?: Registry;
  project?: ProjectTextSource;
  ui?: readonly UiSourceText[];
  /**
   * プロジェクトデータ（`data/*.json`）由来の翻訳対象テキスト（dataTranslatables）。未指定時は翻訳ファイル内の `data/…` キーを変更せず維持し、
   * 未使用チェックの対象にも含めない。対象言語が英語（`en`）の場合、英語専用フィールド（`titleEn` など）が入力済みの項目は除外する。
   */
  data?: readonly DataText[];
  /**
   * この翻訳ファイルを参照しうる追加シナリオ群（`packs/<id>/scenario` 内のパックシナリオなど）。
   * これらのシナリオでのみ使われている翻訳キーも「使用中」とみなす（構文チェックで未使用警告を出さず、`lim i18n` でも stale に移動せず維持する）。未翻訳件数には計上しない。
   */
  alsoUsedBy?: readonly ReadonlyMap<string, Script>[];
  /**
   * 本体と一緒にプレイされ、この翻訳ファイルで表示される追加シナリオ群（独自の翻訳ファイルを持たないパックのシナリオなど）。
   * alsoUsedBy と同様に使用中とみなすほか、構文チェックで未翻訳件数（untranslated）の集計対象にも含める。
   */
  alsoShown?: readonly ReadonlyMap<string, Script>[];
}

/** 追加シナリオ群（alsoUsedBy および alsoShown）でのみ使用されている翻訳項目を収集する（本体 scripts に存在するキーは除外。shown は alsoShown 由来かを表す）。 */
function alsoUsedTranslatables(sources: TranslationSources, known: ReadonlySet<string>): Map<string, Translatable & { shown: boolean }> {
  const out = new Map<string, Translatable & { shown: boolean }>();
  const add = (sets: readonly ReadonlyMap<string, Script>[] | undefined, shown: boolean) => {
    for (const set of sets ?? []) for (const t of collectAllTranslatable(set, sources.registry ? { registry: sources.registry } : {})) if (!known.has(t.key) && !out.get(t.key)?.shown) out.set(t.key, { ...t, shown });
  };
  add(sources.alsoShown, true);
  add(sources.alsoUsedBy, false);
  return out;
}

/** 全シナリオおよび設定ソースから翻訳対象エントリを収集する（ファイル名順 → シナリオ記述順、プロジェクト設定テキストは末尾）。 */
export function collectAllTranslatable(scripts: ReadonlyMap<string, Script>, sources: TranslationSources = {}): Translatable[] {
  const out: Translatable[] = [];
  for (const name of [...scripts.keys()].sort()) out.push(...collectTranslatable(scripts.get(name)!, sources.registry));
  if (sources.project) out.push(...collectProjectTexts(sources.project));
  if (sources.data) out.push(...collectDataTexts(sources.data));
  return out;
}

/** プロジェクトデータの翻訳対象テキストを重複なく収集する（英語翻訳時は専用英語フィールドのない項目のみ残す）。 */
function collectDataTexts(data: readonly DataText[], language?: string): Translatable[] {
  const seen = new Set<string>();
  const out: Translatable[] = [];
  const english = !!language && language.toLowerCase().startsWith("en");
  for (const d of data) {
    if (english && d.en) continue;
    const key = dataTextKey(d.file, d.source);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, kind: "text", source: d.source, speaker: null, line: 0, note: `${DATA_TEXT_PREFIX}${d.file} ${d.note}` });
  }
  return out;
}

/** 旧原文の微修正とみなして previous に候補添付する類似度の下限しきい値。 */
const NEAR = 0.6;

/** 翻訳キーからファイル名部分を取り出す（`"episode1:l1234abcd"` → `"episode1"`）。 */
const fileOfKey = (key: string) => key.slice(0, key.lastIndexOf(":"));

export interface TranslationUpdate {
  file: TranslationFile;
  /** 新規追加された項目数（訳文は空。類似旧訳が previous に添付された項目も含む）。 */
  added: number;
  /** 同一原文または固定行 ID により別キーから訳文を自動引き継ぎした項目数（ファイル名変更や行移動）。 */
  carried: number;
  /** 類似する旧原文と旧訳を previous として添付した項目数。 */
  suggested: number;
  /** 現在のどの項目にも一致せず stale に退避した翻訳済み項目数。 */
  kept: number;
  /** 未翻訳（訳文が空）のまま参照されなくなり削除した項目数。 */
  removed: number;
  translated: number;
  total: number;
  /** 固定行 ID を持ち、翻訳後に原文が変更された項目数（既存の訳文は維持され translatedFrom が記録される）。 */
  outdated: number;
  /** システム UI 文言の集計（日本語と英語以外の言語で sources.ui が渡された場合のみ）。outdated は英語原文が更新された翻訳済み項目数。 */
  ui?: { total: number; translated: number; added: number; outdated: number };
}

/**
 * 翻訳ファイルを現在のシナリオと設定に同期する。既存の訳文は維持し、新規項目は空の訳文でファイル名順・記述順に追加する。
 * 参照されなくなった翻訳済みエントリは破棄せず、別キーへの引き継ぎ、previous への候補添付、または stale への退避で保全する（未翻訳の不要エントリのみ削除する）。
 */
export function updateTranslation(existing: TranslationFile | null, language: string, scripts: ReadonlyMap<string, Script>, speakers: readonly string[], sources: TranslationSources = {}): TranslationUpdate {
  // sources.data が未指定の場合は既存の data/… キーをそのまま保持する
  const kept = (entries: Record<string, TranslationEntry> | undefined) => Object.fromEntries(Object.entries(entries ?? {}).filter(([k]) => !sources.data && isDataKey(k)));
  const keptLines = kept(existing?.lines);
  const keptStale = kept(existing?.stale);
  const managed = (entries: Record<string, TranslationEntry> | undefined) => Object.fromEntries(Object.entries(entries ?? {}).filter(([k]) => sources.data || !isDataKey(k)));
  const base = [...collectAllTranslatable(scripts, withoutData(sources)), ...(sources.data ? collectDataTexts(sources.data, language) : [])];
  // 本体と一緒に表示される追加シナリオ（alsoShown: 独自翻訳を持たないパック）の項目も本体シナリオの後ろに並べる
  const others = alsoUsedTranslatables(sources, new Set(base.map((t) => t.key)));
  const current: Translatable[] = [...base, ...[...others.values()].filter((t) => t.shown).map(({ shown: _, ...t }) => t)];
  const live = new Set(current.map((t) => t.key));
  // 別翻訳を持つ追加シナリオ（alsoUsedBy）でのみ使われているキーは現状維持とする（stale へ移さず、他行への引き継ぎ元にも使わない）
  const keptOthers = Object.fromEntries(Object.entries(existing?.lines ?? {}).filter(([k]) => others.has(k) && !live.has(k)));
  const old: Record<string, TranslationEntry> = Object.fromEntries(Object.entries({ ...managed(existing?.stale), ...managed(existing?.lines) }).filter(([k]) => !(k in keptOthers)));
  // 現在のシナリオに存在しない旧エントリのうち訳文が入っているもの（引き継ぎおよび類似候補の抽出元）
  const orphans = new Map(Object.entries(old).filter(([k, e]) => !live.has(k) && typeof e?.text === "string" && (e.text !== "" || Object.values(e.contexts ?? {}).some((v) => v !== ""))));
  const bySource = new Map<string, string>();
  const byContext = new Map<string, string>();
  for (const [k, e] of orphans) {
    const index = e.text ? bySource : byContext;
    const key = e.text ? e.source : `${translationKeyKind(k)}\u0000${e.source}`;
    if (!index.has(key)) index.set(key, k);
  }

  // 固定行 ID → 未使用になった旧キーのマップ（固定行 ID 付きの行が別ファイルへ移動した場合に訳文を引き継ぐ）
  const byId = new Map<string, string>();
  for (const k of orphans.keys()) {
    const id = lineIdOfKey(k);
    if (id !== null && !byId.has(`${translationKeyKind(k)}\u0000${id}`)) byId.set(`${translationKeyKind(k)}\u0000${id}`, k);
  }

  const lines: Record<string, TranslationEntry> = {};
  let added = 0;
  let carried = 0;
  let suggested = 0;
  let translated = 0;
  let outdated = 0;
  const fresh: Translatable[] = [];
  for (const t of current) {
    let prev = old[t.key];
    /** 翻訳時点の旧原文（固定行 ID 付きの行で、翻訳後に原文が変更された場合に保持する）。 */
    let from: string | undefined = prev && typeof prev.translatedFrom === "string" && prev.text ? prev.translatedFrom : undefined;
    if (prev && typeof prev.source === "string" && prev.source !== t.source) {
      // 固定行 ID 付きの行は原文が変わっても既存の訳文を維持し、翻訳時点の原文を translatedFrom に記録する
      if (t.id) from = prev.text ? (from ?? prev.source) : undefined;
      // ハッシュ衝突等で同一キーのまま原文が異なる場合は訳文をクリアし、旧訳を previous に退避する
      else prev = { source: t.source, text: "", ...(prev.text ? { previous: { source: prev.source, text: prev.text } } : {}) };
    }
    let text = prev?.text ?? "";
    let previous = text === "" ? prev?.previous : undefined;
    let before = prev?.contexts ?? {};
    if (!prev) {
      const same = bySource.get(t.source) ?? byContext.get(`${t.kind}\u0000${t.source}`);
      const moved = t.id ? byId.get(`${t.kind}\u0000${t.id}`) : undefined;
      if (same && orphans.has(same)) {
        text = orphans.get(same)!.text;
        before = orphans.get(same)!.contexts ?? {};
        orphans.delete(same);
        carried++;
      } else if (moved && orphans.has(moved) && similarity(t.source, orphans.get(moved)!.source) >= NEAR) {
        // 同じ固定行 ID の行が別ファイルへ移動し、かつ原文も微修正された場合
        const e = orphans.get(moved)!;
        text = e.text;
        before = e.contexts ?? {};
        from = e.translatedFrom ?? e.source;
        orphans.delete(moved);
        carried++;
      } else {
        added++;
        fresh.push(t);
      }
    }
    if (from === t.source || text === "") from = undefined;
    if (text !== "") translated++;
    if (from !== undefined) outdated++;
    // シーン別翻訳: 現在複数シーンに出現するラベル枠を並べつつ、翻訳済みの既存シーン訳はシーン減少後も失われないよう残す
    const contexts = t.contexts ? { ...Object.fromEntries(t.contexts.map((c) => [c, before[c] ?? ""])), ...Object.fromEntries(Object.entries(before).filter(([, v]) => v !== "")) } : Object.fromEntries(Object.entries(before).filter(([, v]) => v !== ""));
    lines[t.key] = {
      source: t.source,
      text,
      ...(from !== undefined ? { translatedFrom: from } : {}),
      ...(t.kind === "option" ? { speaker: "choice" } : t.speaker ? { speaker: t.speaker } : {}),
      ...(t.note ? { note: t.note } : {}),
      ...(previous ? { previous } : {}),
      ...(Object.keys(contexts).length > 0 ? { contexts } : {}),
    };
  }
  // 未翻訳の新規項目に対し、同一ファイル内で類似度の高い旧エントリを類似度順で previous に添付する
  const byFile = new Map<string, Map<string, TranslationEntry>>();
  for (const [k, e] of orphans) {
    if (!e.text) continue;
    const file = fileOfKey(k);
    if (!byFile.has(file)) byFile.set(file, new Map());
    byFile.get(file)!.set(k, e);
  }
  for (const t of fresh) {
    const candidates = byFile.get(fileOfKey(t.key));
    if (!candidates) continue;
    let best: [string, number] | null = null;
    for (const [k, e] of candidates) {
      const score = similarity(t.source, e.source);
      if (score >= NEAR && (!best || score > best[1])) best = [k, score];
    }
    if (!best) continue;
    const e = orphans.get(best[0])!;
    lines[t.key]!.previous = { source: e.source, text: e.text };
    orphans.delete(best[0]);
    candidates.delete(best[0]);
    suggested++;
  }
  const stale: Record<string, TranslationEntry> = { ...keptStale };
  for (const [k, e] of orphans) stale[k] = { source: e.source, text: e.text, ...(e.translatedFrom !== undefined ? { translatedFrom: e.translatedFrom } : {}), ...(e.speaker ? { speaker: e.speaker } : {}), ...(e.note ? { note: e.note } : {}), ...(e.contexts ? { contexts: e.contexts } : {}) };
  const removed = Object.keys(old).filter((k) => !live.has(k)).length - (Object.keys(stale).length - Object.keys(keptStale).length) - carried - suggested;
  const total = Object.keys(lines).length;
  Object.assign(lines, keptOthers, keptLines);
  const speakerNames: Record<string, string> = {};
  // シナリオ内のリテラル表示名（`{name …}` や `@name as=`）も話者名と同様に speakers の翻訳対象に含める
  for (const s of [...speakers, ...[...scripts.values()].flatMap((script) => displayNames(script, sources.registry))]) speakerNames[s] = existing?.speakers?.[s] ?? "";
  const ui = sources.ui && listsUiTexts(language) ? updateUiTexts(existing?.ui, sources.ui) : null;
  const uiFile = ui?.ui ?? existing?.ui;
  const file: TranslationFile = {
    language,
    speakers: speakerNames,
    lines,
    ...(Object.keys(stale).length ? { stale } : {}),
    ...(uiFile && Object.keys(uiFile).length > 0 ? { ui: uiFile } : {}),
  };
  return { file, added, carried, suggested, kept: Object.keys(stale).length - Object.keys(keptStale).length, removed, translated, total, outdated, ...(ui ? { ui: ui.counts } : {}) };
}

/**
 * システム UI 文言（ui）を最新の英語原文テーブルに同期する（日本語と英語以外の言語用）。既存の訳文は維持し、新規キーは空の訳文で追加する。
 * 英語原文が更新されたキーは既存の訳文を維持したまま旧英語原文を translatedFrom に記録し、テーブル外のキー（カスタムキーや旧バージョンのキー）もそのまま残す。
 * 文字列直書きの既存訳は現在の英語原文に対する翻訳とみなす。
 */
function updateUiTexts(existing: TranslationFile["ui"], table: readonly UiSourceText[]): { ui: Record<string, string | UiTranslation>; counts: { total: number; translated: number; added: number; outdated: number } } {
  const ui: Record<string, string | UiTranslation> = {};
  const counts = { total: 0, translated: 0, added: 0, outdated: 0 };
  for (const { key, source } of table) {
    const prev = existing?.[key];
    const text = uiTranslationText(prev);
    let from = typeof prev === "object" && prev ? (typeof prev.translatedFrom === "string" ? prev.translatedFrom : prev.source !== source ? prev.source : undefined) : undefined;
    if (from === source || text === "") from = undefined;
    ui[key] = { source, text, ...(from !== undefined ? { translatedFrom: from } : {}) };
    counts.total++;
    if (prev === undefined) counts.added++;
    if (text !== "") counts.translated++;
    if (from !== undefined) counts.outdated++;
  }
  for (const [key, value] of Object.entries(existing ?? {})) if (!(key in ui)) ui[key] = value;
  return { ui, counts };
}

/** インライン AST 内のコマンド名を列挙する（訳文でインラインコマンドが欠落していないか検証するため）。 */
function commandNames(content: Inline[], out: string[] = []): string[] {
  for (const n of content) {
    if (n.kind === "command") out.push(n.name);
    else if ("children" in n) commandNames(n.children, out);
  }
  return out;
}

/**
 * 翻訳ファイルの内容を検証する。
 * - インライン構文エラー（ルビやインラインコマンドの閉じ忘れなど）はエラーとして報告する。
 * - 原文にあるインラインコマンド（`{@voice …}` など）が訳文から欠落している場合や、未使用の訳文が残っている場合は警告を返す。
 * - コマンド内テキスト（arg）と設定・データテキスト（text）の未使用判定は、対応する収集ソース（registry / project / data）が渡された場合のみ行う。
 * - 未翻訳項目（訳文が空または翻訳ファイル未登録の項目）および原文変更済み項目は件数を情報（info）として通知する。
 */
export function checkTranslation(file: unknown, path: string, scripts: ReadonlyMap<string, Script>, sources: TranslationSources = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const at = (severity: Diagnostic["severity"], code: string, message: string, hint?: string) => out.push({ severity, code, message, file: path, line: 1, ...(hint ? { hint } : {}) });
  if (!file || typeof file !== "object") {
    at("error", "bad-translation", "翻訳ファイルが JSON オブジェクトではありません");
    return out;
  }
  const f = file as TranslationFile;
  const known = new Map<string, Translatable>();
  for (const t of [...collectAllTranslatable(scripts, withoutData(sources)), ...(sources.data ? collectDataTexts(sources.data, typeof f.language === "string" ? f.language : undefined) : [])]) known.set(t.key, t);
  // 追加シナリオ（パック）側でのみ使用される翻訳項目も使用中として扱い、インライン構文チェックの対象にする（alsoUsedBy 分は未翻訳件数には含めない）
  const others = alsoUsedTranslatables(sources, new Set(known.keys()));
  let unused = 0;
  for (const [key, entry] of Object.entries(f.lines ?? {})) {
    const t = known.get(key) ?? others.get(key);
    if (!t) {
      const kind = translationKeyKind(key);
      // 対応する収集ソースが渡されていない種別のキーは使用中かどうか判定できないためスキップする
      if ((kind === "arg" && !sources.registry) || (kind === "text" && (isDataKey(key) ? !sources.data : !sources.project))) continue;
      unused++;
      continue;
    }
    // コマンド内テキストと設定・データテキストはプレーン文字列のため .lim インライン構文のパース対象外とする
    if (t.kind === "arg" || t.kind === "text") continue;
    // 共通訳文とシーン別訳文（`キー#シーン名`）の両方を検証対象にする
    const texts: [string, string][] = [[key, typeof entry?.text === "string" ? entry.text : ""], ...Object.entries(entry?.contexts ?? {}).map(([c, v]): [string, string] => [`${key}#${c}`, typeof v === "string" ? v : ""])];
    for (const [where, text] of texts) {
      if (text === "") continue;
      const { content, errors } = parseInline(text);
      for (const e of errors) at("error", "bad-translation", `${where}（${t.source}）の訳の書き方が正しくありません: ${e.message}`);
      const want = commandNames(parseInline(t.source).content);
      const have = commandNames(content);
      const lost = want.filter((n) => !have.includes(n));
      if (lost.length > 0) at("warning", "translation-lost-command", `${where}（${t.source}）の訳に、原文の本文中のコマンド ${[...new Set(lost)].map((n) => `@${n}`).join(" ")} がありません`);
    }
  }
  let untranslated = 0;
  let outdated = 0;
  for (const t of [...known.values(), ...[...others.values()].filter((o) => o.shown)]) {
    const entry = f.lines?.[t.key];
    const text = entry?.text;
    if (typeof text !== "string" || text === "") untranslated++;
    // 固定行 ID 付きで翻訳後に原文が変更された項目（既存の訳文は引き続き使用される）
    else if (typeof entry?.translatedFrom === "string" || (t.id && typeof entry?.source === "string" && entry.source !== t.source)) outdated++;
  }
  if (untranslated > 0) at("info", "untranslated", `訳のない項目が ${untranslated} 件あります（原文を表示します）`, "lim i18n で一覧に追加し、訳を書きます（--count で文字数を数えます）");
  if (outdated > 0) at("info", "outdated-translation", `訳のあとで原文が変わった項目が ${outdated} 件あります（前の原文の訳を表示します）`, "lim i18n --export xliff --changed で訳し直す分を書き出します");
  if (unused > 0) at("warning", "unused-translation", `使われていない訳が ${unused} 件あります（原文が変わったか削除された行）`, "lim i18n で今のシナリオに合わせます（訳は破棄せず、引き継ぐか stale に残します）");
  const stale = Object.keys(f.stale ?? {}).length;
  if (stale > 0) at("info", "stale-translation", `今のシナリオにない原文の訳が stale に ${stale} 件残っています`, "不要なら stale から削除します");
  return out;
}
