/**
 * プロジェクトオープン時に VFS へ先行読み込み（プリロード）するファイルの判定規則。
 * Studio 開発サーバーの処理（診断チェック、リネーム、エクスポート前検証など）は node:fs の同期読み取りを使うため、対象ファイルは事前にメモリへ読み込んでおく。
 * 対象外ファイル（アセットなど）はアクセス時にオンデマンドで読み込んでリトライするが（backend.ts）、書き込み開始後はリトライできないため、
 * リネーム処理で書き換え対象となる全ファイル種別（@liminalia/project の PROJECT_FILE_KINDS）はこの先行読み込み対象に含まれる必要がある（test/eager.test.ts で検証）。
 */

/** 先行読み込み対象とするテキストファイルの拡張子パターン。 */
export const TEXT_FILE = /\.(?:lim|limtest|json|txt|csv|tsv|md|xliff|xlf)$/i;
/** 先行読み込みする単一ファイルサイズの上限（これを超えるファイルは遅延読み込みとする）。 */
export const EAGER_LIMIT = 4 * 1024 * 1024;

/** 先行読み込み対象ディレクトリ一覧（プロジェクトルートからの相対パス、末尾 `/` 付き。liminalia.json の paths 設定に追従）。 */
export function eagerDirs(config: Uint8Array | null): string[] {
  let paths: Record<string, string | undefined> = {};
  try {
    if (config) paths = (JSON.parse(new TextDecoder().decode(config)) as { paths?: Record<string, string> }).paths ?? {};
  } catch {
    // liminalia.json のパースに失敗した場合はデフォルトのディレクトリ構成を使用する
  }
  const dir = (key: string, fallback: string) => `${(paths[key] ?? fallback).replace(/^\.\//, "").replace(/\/$/, "")}/`;
  // tests/ はシナリオテスト（.limtest）用。リネーム処理で書き換え対象になるため、書き込み途中の未ロードエラーを防ぐべく先行読み込みに含める
  return [dir("scenario", "scenario"), dir("data", "data"), dir("lang", "lang"), "tests/", "reviews/", "themes/"];
}

/** Studio 用メタデータのうちプロジェクトと共有する設定ファイル（Git 管理対象、@liminalia/studio の STUDIO_SHARED_FILE）。 */
export const STUDIO_SHARED_PATH = ".liminalia/shared.json";

/** プロジェクトルートからの相対パス rel を先行読み込みすべきか判定する（ルート直下のファイル、プラグインの package.json、対象フォルダ内のテキスト、共有メタデータ）。 */
export function isEagerPath(rel: string, size: number, dirs: readonly string[]): boolean {
  if (size > EAGER_LIMIT || !TEXT_FILE.test(rel)) return false;
  return !rel.includes("/") || rel.endsWith("/package.json") || rel === STUDIO_SHARED_PATH || dirs.some((d) => rel.startsWith(d));
}
