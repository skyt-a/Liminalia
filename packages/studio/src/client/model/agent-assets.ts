import type { AssetAdoptRequest, AssetChange } from "@liminalia/editor/asset-change-types";

/**
 * AI 提案の素材変更レビュー（`agents-assets.tsx`）における選択・競合解決ロジック（UI 非依存モデル）。
 * 反映対象の選択状態・保存先フォルダ・同名ファイル競合時の方針から反映 API リクエストを組み立てる。
 */

/** 素材1件ごとの反映オプション（省略時は現在のフォルダおよび別名保存を既定とする）。 */
export interface AssetChoice {
  dest?: string;
  conflict?: "rename" | "overwrite";
}

/** 現在反映可能な素材か判定する（未反映かつ拒否対象でないこと）。 */
export const canAdopt = (i: AssetChange): boolean => !i.adopted && !i.refused;

/** 現行プロジェクトに同名ファイルが存在する未反映の競合素材か判定する（別名追加または上書きの選択が必要）。 */
export const isConflict = (i: AssetChange): boolean => i.existing !== null && !i.adopted;

/** 素材パスから親フォルダ部分を切り出す（例: `"backgrounds/night/a.png"` → `"backgrounds/night"`）。 */
export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/"));

/** 競合解決方針を決定する（既存素材の意図的な差し替えは同一パスを上書きし、新規追加先で偶然名前が衝突した場合は別名または指定方針に従う）。 */
export function assetConflict(i: AssetChange, choice: AssetChoice): "rename" | "overwrite" | "replace-original" {
  if (choice.conflict) return choice.conflict;
  return i.status === "modified" && !i.authorChanged && !i.unsure && (!choice.dest || choice.dest === folderOf(i.path)) ? "replace-original" : "rename";
}

/** 新規追加（同名なし）と既存変更（同名あり）の件数を集計する。 */
export function counts(items: readonly AssetChange[]): { added: number; changed: number } {
  const added = items.filter((i) => i.existing === null).length;
  return { added, changed: items.length - added };
}

/** バイト数を人間が読みやすい単位（B / KB / MB）に整形する。 */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * ユーザーのチェック選択マップ（パス → 選択有無）を最新一覧に合わせて整理する。
 * 反映可能な項目は明示的に外されていない限り既定で選択状態とし、一覧から消えたパスや反映済みパスの記録は除去する。
 */
export function prunePicks(items: readonly AssetChange[], previous: ReadonlyMap<string, boolean>): Map<string, boolean> {
  const paths = new Set(items.map((i) => i.path));
  return new Map([...previous].filter(([path]) => paths.has(path)));
}

/** 指定素材が反映対象としてチェックされているか判定する（反映可能かつユーザーが外していないこと）。 */
export const isPicked = (i: AssetChange, picks: ReadonlyMap<string, boolean>): boolean => canAdopt(i) && picks.get(i.path) !== false;

/** 選択中の素材群に対する反映リクエストペイロードを構築する（保存先変更時のみ `dest` を、同名競合時のみ解決方針を付与）。 */
export function adoptRequest(id: string, items: readonly AssetChange[], picks: ReadonlyMap<string, boolean>, choices: ReadonlyMap<string, AssetChoice>, o: { scenario: boolean; keep: boolean }): AssetAdoptRequest {
  const chosen = items
    .filter((i) => isPicked(i, picks))
    .map((i) => {
      const c = choices.get(i.path);
      return { path: i.path, ...(c?.dest && c.dest !== folderOf(i.path) ? { dest: c.dest } : {}), ...(i.existing !== null ? { conflict: assetConflict(i, c ?? {}) } : {}) };
    });
  return { id, items: chosen, ...(o.scenario ? { scenario: true } : {}), ...(o.keep ? {} : { keepOriginals: false }) };
}
