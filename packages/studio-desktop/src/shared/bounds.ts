/**
 * ウィンドウ位置・サイズの復元・画面内補正ロジック（プロジェクトウィンドウおよびスタート画面で共通使用）。
 * 外部ディスプレイの取り外し等で前回位置が画面外になっていた場合は、現在有効なディスプレイ作業領域内に収まるよう補正する。
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState extends Rect {
  maximized?: boolean;
}

/** 前回位置をそのまま維持するために最低限いずれかのディスプレイ作業領域内に見えている必要があるピクセル幅・高さ。 */
const VISIBLE_MIN = 120;

/**
 * 保存されていたウィンドウ位置・サイズを現在のディスプレイ作業領域（workAreas）に合わせて復元・補正する。
 * 未保存または不正値の場合は null を返す（呼び出し側でデフォルトサイズ・中央配置にする）。
 */
export function restoreBounds(saved: WindowState | undefined, workAreas: readonly Rect[], min: { width: number; height: number }): WindowState | null {
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite) || workAreas.length === 0) return null;
  const width = Math.max(min.width, Math.round(saved.width));
  const height = Math.max(min.height, Math.round(saved.height));
  const rect = { x: Math.round(saved.x), y: Math.round(saved.y), width, height };
  const visible = (a: Rect) => {
    const w = Math.min(rect.x + rect.width, a.x + a.width) - Math.max(rect.x, a.x);
    const h = Math.min(rect.y + rect.height, a.y + a.height) - Math.max(rect.y, a.y);
    return w >= VISIBLE_MIN && h >= Math.min(VISIBLE_MIN, rect.height) && rect.y >= a.y - 10;
  };
  const maximized = saved.maximized === true ? { maximized: true } : {};
  if (workAreas.some(visible)) return { ...rect, ...maximized };
  // いずれのディスプレイにも十分表示されていない場合は、中心座標に最も近いディスプレイの作業領域内にクランプする
  const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const nearest = [...workAreas].sort((a, b) => distance(center, a) - distance(center, b))[0]!;
  const w = Math.min(rect.width, nearest.width);
  const h = Math.min(rect.height, nearest.height);
  return {
    x: nearest.x + Math.round((nearest.width - w) / 2),
    y: nearest.y + Math.round((nearest.height - h) / 2),
    width: w,
    height: h,
    ...maximized,
  };
}

function distance(p: { x: number; y: number }, a: Rect): number {
  const dx = Math.max(a.x - p.x, 0, p.x - (a.x + a.width));
  const dy = Math.max(a.y - p.y, 0, p.y - (a.y + a.height));
  return Math.hypot(dx, dy);
}

/** ゲームの論理画面サイズ（例: 1280×720）をディスプレイ作業領域の 80% 以内にアスペクト比維持で収めた初期ウィンドウサイズを計算する（テストプレイ画面用）。 */
export function fitScreen(screen: { width: number; height: number }, area: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.min(1, (area.width * 0.8) / screen.width, (area.height * 0.8) / screen.height);
  return { width: Math.round(screen.width * scale), height: Math.round(screen.height * scale) };
}
