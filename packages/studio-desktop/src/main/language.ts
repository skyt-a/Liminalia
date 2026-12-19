import { join } from "node:path";
import { app } from "electron";
import { appLanguage, asLanguage, languageFromLocale, setAppLanguage, type AppLanguage } from "../shared/i18n.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/**
 * アプリの表示言語の管理と永続化（userData/language.json）。未保存時は OS ロケールから決定する（日本語ロケールなら日本語、それ以外は英語）。
 * 言語変更時は登録されたリスナーへ通知し、メニューや各ウィンドウを再構築する（main.ts）。
 */
const file = () => join(app.getPath("userData"), "language.json");
const listeners: (() => void)[] = [];

/** アプリ起動時に一度だけ保存済み言語または OS ロケールを読み込む（app.getLocale() 参照のため app ready 後に呼び出す）。 */
export function loadLanguage(): void {
  const saved = asLanguage((readJsonFile(file()) as { language?: unknown } | undefined)?.language);
  setAppLanguage(saved ?? languageFromLocale(app.getLocale()));
}

export function changeLanguage(language: AppLanguage): void {
  if (language === appLanguage()) return;
  setAppLanguage(language);
  writeTextFile(file(), `${JSON.stringify({ language })}\n`);
  for (const fn of listeners) fn();
}

export function onLanguageChange(fn: () => void): void {
  listeners.push(fn);
}
