/**
 * 端末ローカルの表示設定・状態永続化ヘルパー（localStorage の `liminalia.studio.` 名前空間）。
 * ストレージが無効化されている環境でも例外を出さずにフォールバック動作し、レイアウト設定・ファイルタブ順・プレビュー言語の保存に使用する。
 */

/** 保存済みの文字列値を取得する（未保存またはアクセス不可の環境では fallback を返す）。 */
export function stored<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(`liminalia.studio.${key}`) as T | null) ?? fallback;
  } catch {
    // localStorage が無効な環境では既定値を返す
    return fallback;
  }
}

/** 文字列値を localStorage に保存する（書き込み不可の環境では無視する）。 */
export function storeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(`liminalia.studio.${key}`, value);
  } catch {
    // ストレージへの書き込みが制限された環境でもエラーにしない
  }
}

/** JSON 配列文字列をパースして文字列配列として返す（不正値の場合は空配列）。 */
export function parseList(text: string): string[] {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    // パース失敗時は空配列へフォールバックする
    return [];
  }
}

/** 利用可能な場合は localStorage インスタンスを返し、アクセス不可の環境では null を返す。 */
export function storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    // ブラウザ設定等で localStorage がブロックされている場合は null を返す
    return null;
  }
}
