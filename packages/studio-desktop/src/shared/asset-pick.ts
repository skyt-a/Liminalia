import { isAbsolute, join, relative } from "node:path";

/**
 * アセットファイル選択ダイアログ（Studio の「ファイルを追加」「差分を追加」、main/studio-ipc.ts の pickAssetFiles）の初期フォルダを決定する。
 * 同一プロジェクト・同一アセット種別で前回選択したフォルダ（last）が現存すればそこを開き、なければ `assets/<kind>/<folder>` → `assets/<kind>` → `assets` → プロジェクトルートの順で実在するフォルダを返す
 * （OS 標準のダイアログ履歴による別プロジェクトフォルダへの誤誘導を防ぐ）。
 */
export function pickStart(o: { root: string; assets: string; kind: string; folder: string; last: string | null; exists(path: string): boolean }): string {
  if (o.last && o.exists(o.last)) return o.last;
  const kind = join(o.assets, o.kind);
  const folder = join(kind, ...o.folder.split("/").filter((p) => p !== "" && p !== "." && p !== ".."));
  // アセット種別ディレクトリ外を指す相対パス（.. 等）は無視して種別ルートにフォールバックする
  const rel = relative(kind, folder);
  const inside = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  for (const p of [inside ? folder : kind, kind, o.assets]) if (o.exists(p)) return p;
  return o.root;
}
