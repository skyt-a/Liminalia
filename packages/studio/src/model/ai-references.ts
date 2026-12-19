import { AI_REFERENCE_MAX, AI_REFERENCES_MAX } from "../protocol.ts";

/**
 * AI 相談に添付する参照資料ファイルパス（プロジェクトルートからの相対パス）を検証・正規化する。
 * Git 共有設定と Studio 設定 UI の双方で使用し、区切り文字を `/` に統一して先頭 `./` と末尾 `/` を除去する。
 * プロジェクト外参照（絶対パス・ドライブ文字・`..`）、ドット始まりの隠しファイル・フォルダ（`.git` や `.liminalia` 等）、長すぎる文字列、非文字列は `null` として拒否する。
 */
export function cleanReference(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const slashed = raw.trim().replace(/\\/g, "/");
  if (slashed === "" || slashed.includes("\0") || slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = slashed.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.some((part) => part.startsWith("."))) return null;
  const path = parts.join("/");
  return path.length > AI_REFERENCE_MAX ? null : path;
}

/** 参照資料パス配列を正規化する（不正パス除外・重複除去・最大 `AI_REFERENCES_MAX` 件までの制限を行い、非配列なら `undefined`）。 */
export function cleanReferences(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: string[] = [];
  for (const item of raw) {
    const path = cleanReference(item);
    if (path !== null && !kept.includes(path)) kept.push(path);
    if (kept.length >= AI_REFERENCES_MAX) break;
  }
  return kept;
}
