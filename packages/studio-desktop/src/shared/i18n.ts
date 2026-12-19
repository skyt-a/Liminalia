/**
 * デスクトップ版 Studio 本体（メニュー、スタート画面、エクスポート画面、ダイアログ）の表示言語管理。
 * 日本語と英語をサポートし、各箇所で `tr("日本語", "English")` で対訳を記述する。
 * メインプロセスは `language.json` または OS ロケールから言語を決定し、各画面（Studio 本体を含む）には `?lang=` で渡す（ログファイル出力は日本語固定）。
 */
export type AppLanguage = "ja" | "en";

let current: AppLanguage = "ja";

export function setAppLanguage(language: AppLanguage): void {
  current = language;
}

export function appLanguage(): AppLanguage {
  return current;
}

/** 現在設定されている表示言語に対応する値を返す。 */
export function tr<T>(ja: T, en: T): T {
  return current === "en" ? en : ja;
}

/** 値を AppLanguage（"ja" | "en"）として検証し、無効なら null を返す。 */
export function asLanguage(value: unknown): AppLanguage | null {
  return value === "ja" || value === "en" ? value : null;
}

/** OS またはブラウザのロケール文字列から表示言語を決定する（`ja` で始まる場合は日本語、それ以外は英語）。 */
export function languageFromLocale(locale: string): AppLanguage {
  return locale.toLowerCase().startsWith("ja") ? "ja" : "en";
}
