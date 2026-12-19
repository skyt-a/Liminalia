/**
 * Electron の `setSpellCheckerLanguages` に設定する Chromium スペルチェッカー辞書言語コードを解決する。
 * プロジェクトの原文言語（liminalia.json の `languages[0]`）から決定し、日本語（`ja`）は Chromium 辞書がないため null（無効）を返す。
 * `"en"` のように地域コードを含まない場合は利用可能な辞書一覧から一致する先頭候補（`"en-US"` 等）を選択する。
 */
export function spellcheckDictionary(language: string, available: readonly string[]): string | null {
  const lang = language.trim();
  if (lang === "" || /^ja(?:-|$)/i.test(lang)) return null;
  const exact = available.find((d) => d.toLowerCase() === lang.toLowerCase());
  if (exact) return exact;
  const base = lang.split("-")[0]!.toLowerCase();
  if (base === "en" && available.includes("en-US")) return "en-US";
  return available.find((d) => d.toLowerCase() === base || d.toLowerCase().startsWith(`${base}-`)) ?? null;
}

/** liminalia.json オブジェクトから原文言語コード（`languages` 配列の先頭、未指定時は `"ja"`）を取り出す。 */
export function projectSourceLanguage(config: unknown): string {
  const languages = (config as { languages?: unknown } | null)?.languages;
  return Array.isArray(languages) && typeof languages[0] === "string" && languages[0] !== "" ? languages[0] : "ja";
}
