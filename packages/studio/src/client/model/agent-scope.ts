/**
 * 相談モードで AI に渡す読み取りコンテキスト範囲の設定モデル（UI 非依存、入力欄ごとに送信時のパラメータへ変換する）。
 * 明示選択された対象行自体は常に送信される。
 */

/** 読み取りコンテキスト範囲の選択状態。 */
export interface ReadScope {
  /** 対象行の前後の周辺行も渡すか（`false` なら選択行のみ）。 */
  aroundOn: boolean;
  /** 前後に含める行数（`null` なら文字数上限ベースの標準の広い周辺コンテキスト）。 */
  around: number | null;
  /** エディタ上の未保存の編集中テキストを反映して渡すか（`false` ならディスク上の保存済みシナリオを参照）。 */
  unsaved: boolean;
  /** 今回の相談に限って送信対象から除外する参照資料パス一覧（プロジェクト設定で有効な資料のうち一時オフにしたもの）。 */
  refsOff: readonly string[];
}

/** コンテキスト範囲のデフォルト設定。 */
export const DEFAULT_SCOPE: ReadScope = { aroundOn: true, around: null, unsaved: true, refsOff: [] };

/** 前後行数の選択肢リスト。 */
export const AROUND_CHOICES = [5, 10, 20, 50] as const;

/** プロジェクト設定の参照資料 `refs` から、今回一時除外されたものを除いた送信対象リストを返す。 */
export const passedRefs = (scope: ReadScope, refs: readonly string[]): string[] => refs.filter((r) => !scope.refsOff.includes(r));

/** API リクエストに付与するスコープ指定フィールドを組み立てる（既定値のままなら省略し、資料除外があるときのみ `references` を明示）。 */
export function scopeFields(scope: ReadScope, refs: readonly string[]): { around?: number; references?: string[] } {
  const around = !scope.aroundOn ? 0 : (scope.around ?? undefined);
  const references = scope.refsOff.some((r) => refs.includes(r)) ? passedRefs(scope, refs) : undefined;
  return { ...(around !== undefined ? { around } : {}), ...(references ? { references } : {}) };
}
