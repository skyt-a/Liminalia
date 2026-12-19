/**
 * キャンバスのバッキング解像度倍率を算出する。
 * ステージは論理解像度（1280×720 など）で組まれ画面サイズに合わせて拡大表示されるため、論理 px のまま描画すると高 DPI 画面や大画面でぼやける。
 * 要素の実表示幅（width に対する拡大率）に devicePixelRatio を掛け、描画負荷を抑えるため 1〜max 倍の範囲にクランプして返す。
 */
export function backingScale(el: Element, width: number, max = 2): number {
  const shown = el.getBoundingClientRect().width;
  if (!(shown > 0) || !(width > 0)) return 1;
  const k = (shown / width) * (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
  // 微小なリサイズで毎フレーム再確保されないよう 0.25 倍刻みに丸める
  return Math.max(1, Math.min(max, Math.round(k * 4) / 4));
}
