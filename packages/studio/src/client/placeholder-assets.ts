/**
 * プレースホルダ用ダミーアセット生成（素材画面の「仮の素材を作る」）。
 * 本番イラストが未用意の段階でも執筆を始められるよう、単色背景と人物シルエット立ち絵をブラウザ上の Canvas で PNG 生成し、通常のアセット追加 API（`POST /asset`）で保存する。
 */

/** 生成するプレースホルダアセットの定義（種別、デフォルトファイル名、描画関数）。 */
export interface PlaceholderAsset {
  kind: "backgrounds" | "characters";
  name: string;
  draw(screen: { width: number; height: number }): HTMLCanvasElement;
}

/** プレースホルダ背景色（メッセージ枠の白文字が読みやすい落ち着いたトーン）。 */
const BACKGROUND = "#5f6b7a";
/** 人物シルエットの塗り色と輪郭色（背景上で形状を識別しやすい明度）。 */
const FIGURE = "#c9c4d4";
const FIGURE_EDGE = "#8f889e";

function canvas(width: number, height: number): { el: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const el = document.createElement("canvas");
  el.width = Math.max(1, Math.round(width));
  el.height = Math.max(1, Math.round(height));
  const g = el.getContext("2d");
  if (!g) throw new Error("仮の素材画像を作成できませんでした");
  return { el, g };
}

/** ゲーム画面解像度に合わせた単色背景キャンバスを生成する。 */
export function drawBackground(screen: { width: number; height: number }): HTMLCanvasElement {
  const { el, g } = canvas(screen.width, screen.height);
  g.fillStyle = BACKGROUND;
  g.fillRect(0, 0, el.width, el.height);
  return el;
}

/**
 * 人物シルエット（頭部・首・肩〜胴体、背景透過）の立ち絵キャンバスを生成する（高さは画面高の約 90%、幅は高さの 50%）。
 * キャラクター画面の「位置」調整でサイズや立ち位置の検証にそのまま使用できる。
 */
export function drawFigure(screen: { width: number; height: number }): HTMLCanvasElement {
  const h = Math.round(screen.height * 0.9);
  const w = Math.round(h * 0.5);
  const { el, g } = canvas(w, h);
  const cx = w / 2;
  g.fillStyle = FIGURE;
  g.strokeStyle = FIGURE_EDGE;
  g.lineWidth = Math.max(2, h / 300);
  // 胴体（肩から裾へ広がるシルエット）
  const shoulder = h * 0.27;
  g.beginPath();
  g.moveTo(cx - w * 0.36, shoulder + h * 0.06);
  g.quadraticCurveTo(cx - w * 0.36, shoulder, cx - w * 0.2, shoulder);
  g.lineTo(cx + w * 0.2, shoulder);
  g.quadraticCurveTo(cx + w * 0.36, shoulder, cx + w * 0.36, shoulder + h * 0.06);
  g.lineTo(cx + w * 0.44, h);
  g.lineTo(cx - w * 0.44, h);
  g.closePath();
  g.fill();
  g.stroke();
  // 首
  g.fillRect(cx - w * 0.06, h * 0.2, w * 0.12, shoulder - h * 0.2 + g.lineWidth);
  // 頭
  g.beginPath();
  g.ellipse(cx, h * 0.13, w * 0.16, h * 0.095, 0, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  return el;
}

/** 一括生成するプレースホルダアセット一覧。 */
export const PLACEHOLDERS: readonly PlaceholderAsset[] = [
  { kind: "backgrounds", name: "placeholder-bg.png", draw: drawBackground },
  { kind: "characters", name: "placeholder-person.png", draw: drawFigure },
];

/** Canvas 要素を PNG Blob にエンコードする。 */
export function toPng(el: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => el.toBlob((b) => (b ? resolve(b) : reject(new Error("仮の素材画像を PNG に変換できませんでした"))), "image/png"));
}

/** 既存ファイル名と重複する場合に `-2`, `-3`, ... の連番を付けた未使用ファイル名を返す。 */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}${ext}`)) return `${stem}-${i}${ext}`;
}
