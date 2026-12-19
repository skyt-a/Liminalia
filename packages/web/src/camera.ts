/**
 * ステージカメラの CSS transform 文字列を生成する（TyranoScript の [camera] と同じく scale → rotate → translate の順）。
 * x / y はシーン座標系のオフセットで、ズーム倍率が高いほど画面上の見かけの移動量も大きくなる。
 */
export function cameraTransform(c: { zoom: number; x: number; y: number; rotate: number }): string {
  return `scale(${c.zoom}) rotate(${c.rotate}deg) translate(${-c.x}px, ${-c.y}px)`;
}

/**
 * ズーム倍率 zoom においてステージ全面の背景端が見切れない範囲内にカメラ中心座標 (x, y) をクランプする（zoom <= 1 の場合は移動余地がないため 0）。
 */
export function coverCamera(c: { zoom: number; x: number; y: number }, screen: { width: number; height: number }): { x: number; y: number } {
  const room = (size: number) => (size / 2) * Math.max(0, 1 - 1 / c.zoom);
  const clamp = (v: number, r: number) => Math.max(-r, Math.min(r, v));
  return { x: clamp(c.x, room(screen.width)), y: clamp(c.y, room(screen.height)) };
}
