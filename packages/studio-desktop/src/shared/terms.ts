/** 初回起動時のライセンス・利用規約バージョンの識別子（規約表示内容が更新された場合のみ変更し、再同意を求める）。 */
export const TERMS_VERSION = "mit-1";
export const TERMS_URL = "https://github.com/skyt-a/Liminalia/blob/main/LICENSE";

/** terms.json のデータ構造（規約バージョン → 同意日時の ISO 8601 文字列。過去バージョンの同意履歴も保持する）。 */
export interface TermsRecord {
  accepted: Record<string, string>;
}

/** 読み取った JSON を TermsRecord に正規化する（未作成や破損時は空の同意履歴として扱う）。 */
export function termsRecord(raw: unknown): TermsRecord {
  const accepted: Record<string, string> = {};
  const given = raw && typeof raw === "object" ? (raw as { accepted?: unknown }).accepted : undefined;
  if (given && typeof given === "object" && !Array.isArray(given)) {
    for (const [version, at] of Object.entries(given)) if (typeof at === "string") accepted[version] = at;
  }
  return { accepted };
}

export function hasAcceptedTerms(raw: unknown, version: string = TERMS_VERSION): boolean {
  return Object.hasOwn(termsRecord(raw).accepted, version);
}

/** 指定バージョンへの同意日時を追記した新しい TermsRecord を返す（既存の同意履歴は維持）。 */
export function withAcceptedTerms(raw: unknown, at: Date, version: string = TERMS_VERSION): TermsRecord {
  const record = termsRecord(raw);
  return { accepted: { ...record.accepted, [version]: at.toISOString() } };
}
