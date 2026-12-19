/** 読み込み中または読み込み完了済みの外部スクリプトキャッシュ（URL → 完了 Promise）。 */
const scripts = new Map<string, Promise<void>>();

/**
 * 外部ランタイムスクリプト（開発者がプロジェクトに同梱した Live2D Cubism Core や Spine ランタイムなど）を
 * <script> タグの挿入により 1 度だけ読み込む。同一 URL の重複読み込みは行わず、失敗時（404 や CSP ブロック）はキャッシュから除去して再試行可能にする。
 * ビルド済みゲームの CSP は同一オリジンのスクリプトのみ許可するため、アセット URL（asset("others", …)）を渡すこと。
 */
export function loadScript(url: string): Promise<void> {
  let loading = scripts.get(url);
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = url;
    el.async = true;
    el.addEventListener("load", () => resolve());
    el.addEventListener("error", () => {
      el.remove();
      scripts.delete(url);
      reject(new Error(`スクリプトを読み込めません: ${url}`));
    });
    document.head.append(el);
  });
  scripts.set(url, loading);
  return loading;
}
