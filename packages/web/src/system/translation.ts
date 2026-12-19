import { dataTextKey, LANGUAGE_NAMES, lineIdKey, parseInline, projectTextKey, translationKey, type Inline, type TranslationFile } from "@liminalia/lang";
import type { Translator } from "@liminalia/runtime";

/**
 * 翻訳ファイル（TranslationFile）から Runtime 用の Translator インスタンスを生成する。
 * 本文行および選択肢の翻訳文字列は初回参照時に .lim インライン構文としてパースしてキャッシュし、
 * コマンド引数テキストやプロジェクト設定テキストは文字列のまま返す。シーン文脈（context）別の訳（contexts）があれば優先する。
 */
export function createTranslator(file: TranslationFile): Translator {
  /** 指定キーの翻訳文字列を取得する（シーン別訳 contexts[context] があれば優先し、無ければ共通訳 text を返す）。 */
  const textOf = (key: string, context?: string): string | undefined => {
    const entry = file.lines?.[key];
    return (context ? entry?.contexts?.[context] : undefined) || entry?.text;
  };
  const cache = new Map<string, Inline[] | null>();
  const get = (key: string, context?: string): Inline[] | null => {
    const id = context ? `${key}#${context}` : key;
    const hit = cache.get(id);
    if (hit !== undefined) return hit;
    const text = textOf(key, context);
    let value: Inline[] | null = null;
    if (typeof text === "string" && text !== "") {
      const { content, errors } = parseInline(text);
      if (errors.length > 0) console.warn(`翻訳に構文エラーがあるため、原文を表示します: ${key} ${errors.map((e) => e.message).join(" ")}`);
      else value = content;
    }
    cache.set(id, value);
    return value;
  };
  // 固定行 ID（#line:ID）がある場合は ID キーで優先検索し、未ヒット時は原文キーにフォールバックする（ID 付与後に lim i18n 未同期の翻訳への対応）
  const byId = (f: string, kind: "line" | "option", source: string, context: string | undefined, id: string | undefined) => (id ? get(lineIdKey(f, kind, id), context) : null) ?? get(translationKey(f, kind, source), context);
  return {
    line: (f, source, context, id) => byId(f, "line", source, context, id),
    option: (f, source, context, id) => byId(f, "option", source, context, id),
    speaker: (name) => file.speakers?.[name] || null,
    arg: (f, source, context) => textOf(translationKey(f, "arg", source), context) || null,
    text: (source) => file.lines?.[projectTextKey(source)]?.text || null,
  };
}

/** 現在選択されている言語の翻訳データ（data/*.json の翻訳参照用。原文言語でプレイ中は null）。 */
let dataTranslation: TranslationFile | null = null;

/** 現在のプレイ言語の翻訳データを設定する（システム画面の言語切り替え時に呼び出される）。 */
export function setDataTranslation(file: TranslationFile | null): void {
  dataTranslation = file;
}

/**
 * プロジェクトデータ（data/*.json）内の翻訳対象文字列（d.string の translate 指定項目）を現在のプレイ言語へ翻訳する（未訳時は原文を返す）。
 * file は paths.data からの相対ファイル名（例: "archive.json"）。標準コマンド画面（図鑑・調査・マップ選択）やカスタムプラグイン描画から参照される。
 */
export function dataText(file: string, source: string): string {
  if (!source || !dataTranslation) return source;
  return dataTranslation.lines?.[dataTextKey(file, source)]?.text || source;
}

/**
 * 初期プレイ言語を決定する。保存済みの選択言語が有効ならそれを使い、無ければブラウザの優先言語に一致する言語（"en-US" → "en" 等）、
 * いずれも一致しなければプロジェクトの原文言語（languages の先頭）を返す。
 */
export function pickLanguage(languages: readonly string[], saved: string, preferred: readonly string[]): string {
  if (languages.length === 0) return "";
  if (saved && languages.includes(saved)) return saved;
  for (const p of preferred) {
    const exact = languages.find((l) => l.toLowerCase() === p.toLowerCase());
    if (exact) return exact;
    const base = languages.find((l) => l.split("-")[0]!.toLowerCase() === p.split("-")[0]!.toLowerCase());
    if (base) return base;
  }
  return languages[0]!;
}

/** 設定画面に表示する言語のネイティブ表記名を返す。 */
export function languageName(language: string): string {
  return LANGUAGE_NAMES[language] ?? language;
}
