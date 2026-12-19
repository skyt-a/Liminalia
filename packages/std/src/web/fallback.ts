/**
 * 複数の候補 URL から順番に画像を探索して <img> に設定する（アセット配置フォルダの変更後に旧フォルダの素材もフォールバック参照するため）。
 * 図鑑のマップ画像やマップ選択の背景画像（backgrounds/ を優先し、なければ旧配置の images/ を参照）で使用する。
 * - ビルド済みゲーム: 先頭 URL から順に img.src を試行し、読み込み失敗（onerror / 404）時に次の候補へ切り替える。
 * - 開発サーバー: 未存在の画像パスに対してファイル名入りのプレースホルダ SVG を 200 で返すため、先に HEAD リクエストで確認し、
 *   プレースホルダ SVG でない最初の URL を採用する。
 */
export function srcWithFallback(img: HTMLImageElement, urls: readonly string[]): void {
  if (urls.length === 0) return;
  if (import.meta.hot) {
    void (async () => {
      for (const u of urls.slice(0, -1)) {
        // 通信失敗時（開発サーバー停止中など）はその候補をスキップして次を確認する
        const r = await fetch(u, { method: "HEAD", cache: "no-store" }).catch(() => null);
        if (r?.ok && !placeholder(r, u)) {
          img.src = u;
          return;
        }
      }
      img.src = urls.at(-1)!;
    })();
    return;
  }
  let i = 0;
  const next = () => {
    if (i >= urls.length - 1) {
      img.removeEventListener("error", next);
      return;
    }
    i++;
    img.src = urls[i]!;
  };
  img.addEventListener("error", next);
  img.src = urls[0]!;
}

/** 開発サーバーが未存在の画像に対して返したプレースホルダ SVG レスポンスか判定する（非 SVG URL のリクエストに対して image/svg+xml が返った場合）。 */
function placeholder(r: Response, url: string): boolean {
  return (r.headers.get("content-type") ?? "").startsWith("image/svg") && !/\.svg(?:[?#]|$)/i.test(url);
}
