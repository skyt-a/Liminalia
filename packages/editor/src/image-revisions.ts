/** アセットディレクトリからの相対パスごとの画像リビジョン番号（キャッシュバスター用）。空文字キーは変更パスが特定できない場合の全体リビジョンを表す。 */
export type ImageRevisions = Record<string, number>;
let lastRevision = 0;

export function updateImageRevisions(revisions: ImageRevisions, paths?: readonly string[]): void {
  lastRevision = Math.max(Date.now(), lastRevision + 1);
  if (paths) {
    for (const path of paths) revisions[path] = lastRevision;
  } else {
    for (const key of Object.keys(revisions)) delete revisions[key];
    revisions[""] = lastRevision;
  }
}

export function imageRevision(revisions: ImageRevisions, path: string): number {
  return revisions[path] ?? revisions[""] ?? 0;
}

/** キャスト定義に記録されたバージョンキーを、既存のクエリパラメータと共存する形で画像 URL に付与する。 */
export function withCastImageVersion(url: string, key?: string): string {
  return key ? `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(key)}` : url;
}
