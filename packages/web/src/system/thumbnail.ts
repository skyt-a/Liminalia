/**
 * セーブスロット一覧用のステージ縮小サムネイル生成。
 * ステージ内の描画要素（カメラ内部およびエフェクトレイヤーの <img> / <canvas> / <video>、単色背景、暗転マスク）のみを
 * 現在の表示位置と不透明度を維持してオフスクリーン Canvas に縮小描画する（メッセージウィンドウやシステム UI は除外）。
 * 立ち絵の上下左右反転（transform）、色調補正（@tone の SVG feColorMatrix）、非発話キャラの減光などの CSS filter も再現し、
 * チャット風吹き出し演出（ui.chat.dialogue）では背景オーバーレイと吹き出し枠の形状も描画する（テキストは描画しない）。
 * 同一オリジンのアセットのみを扱うため Canvas が汚染されず Data URL として出力できる（外部ライブラリ不使用）。
 */
export const THUMB_WIDTH = 256;
export const THUMB_HEIGHT = 144;

export function captureThumbnail(stage: HTMLElement): string {
  // ステージのアスペクト比を維持する（16:9 以外の解像度では長辺を THUMB_WIDTH に合わせる）
  const w = stage.offsetWidth;
  const h = stage.offsetHeight;
  if (!w || !h || Math.abs(w / h - THUMB_WIDTH / THUMB_HEIGHT) < 0.01) return captureStage(stage, THUMB_WIDTH, THUMB_HEIGHT, "image/jpeg");
  const scale = THUMB_WIDTH / Math.max(w, h);
  return captureStage(stage, Math.round(w * scale), Math.round(h * scale), "image/jpeg");
}

/** ステージの描画レイヤーを指定サイズでレンダリングして Data URL を返す（スクリーンショット機能ではステージ実論理サイズで呼び出す）。 */
export function captureStage(stage: HTMLElement, width: number, height: number, type = "image/png"): string {
  const box = stage.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return "";
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d");
  if (!g) return "";
  g.fillStyle = "#000";
  g.fillRect(0, 0, width, height);
  const sx = width / box.width;
  const sy = height / box.height;
  // 既定解像度のプロジェクトでは --stage-w が設定されないため、その場合は要素矩形全体にそのまま描画する
  const fitsCover = stage.style.getPropertyValue("--stage-w") !== "";

  // DOM 順（背面から前面への重なり順）に走査して描画する
  for (const el of stage.querySelectorAll<HTMLElement>(".camera *, .fx *, .mask, .lim-chat.is-dialogue, .lim-chat.is-dialogue .lim-chat-bubble")) {
    const isMedia = el instanceof HTMLImageElement || el instanceof HTMLCanvasElement || el instanceof HTMLVideoElement;
    const filled = el.classList.contains("fill") || el.classList.contains("mask") || el.classList.contains("lim-chat") || el.classList.contains("lim-chat-bubble");
    const fill = !isMedia && filled ? getComputedStyle(el).backgroundColor : "";
    if (!isMedia && !fill) continue;
    if (el instanceof HTMLImageElement && (!el.complete || el.naturalWidth === 0)) continue;
    const alpha = opacityOf(el, stage);
    if (alpha <= 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    g.globalAlpha = alpha;
    const x = (r.left - box.left) * sx;
    const y = (r.top - box.top) * sy;
    try {
      const crop = fitsCover && el instanceof HTMLImageElement ? coverCrop(el, r.width / r.height) : null;
      const look = isMedia ? lookOf(el, stage) : null;
      if (look && (look.flipX || look.flipY || look.css || look.matrices.length > 0)) {
        const shot = drawWithLook(el as CanvasImageSource, crop, Math.max(1, Math.round(r.width * sx)), Math.max(1, Math.round(r.height * sy)), look);
        if (shot) g.drawImage(shot, x, y, r.width * sx, r.height * sy);
      } else if (crop) {
        g.drawImage(el as HTMLImageElement, crop.x, crop.y, crop.width, crop.height, x, y, r.width * sx, r.height * sy);
      } else if (isMedia) {
        g.drawImage(el as CanvasImageSource, x, y, r.width * sx, r.height * sy);
      } else {
        g.fillStyle = fill;
        g.fillRect(x, y, r.width * sx, r.height * sy);
      }
    } catch {
      // 読み込み途中の動画など描画できない要素はスキップする
    }
  }
  g.globalAlpha = 1;
  try {
    return canvas.toDataURL(type, 0.8);
  } catch {
    return "";
  }
}

/** object-fit: cover が適用された画像の可視トリミング領域（元画像ピクセル座標、object-position 反映）を返す。非該当時は null。 */
function coverCrop(img: HTMLImageElement, boxRatio: number): { x: number; y: number; width: number; height: number } | null {
  const s = getComputedStyle(img);
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (s.objectFit !== "cover" || Math.abs(nw / nh - boxRatio) < 0.001) return null;
  const width = Math.min(nw, nh * boxRatio);
  const height = Math.min(nh, nw / boxRatio);
  const [fx = 50, fy = 50] = s.objectPosition.split(" ").map((v) => (v.endsWith("%") ? parseFloat(v) : 50));
  return { x: ((nw - width) * fx) / 100, y: ((nh - height) * fy) / 100, width, height };
}

/** 要素の視覚変形・フィルタ情報（上下左右反転、標準 CSS filter、SVG 色変換行列）。 */
interface Look {
  flipX: boolean;
  flipY: boolean;
  /** url() 参照を除いた CSS filter 文字列（Canvas 2D の ctx.filter 用。無ければ空文字）。 */
  css: string;
  /** url(#...) で参照された SVG feColorMatrix（type="matrix" の 20 要素配列。内側祖先から外側祖先の順）。 */
  matrices: number[][];
}

/** 対象要素からステージルートまでの transform 反転成分と filter を収集する（位置とスケール自体は getBoundingClientRect に含まれる）。 */
function lookOf(el: Element, stage: Element): Look {
  let a = 1;
  let d = 1;
  const css: string[] = [];
  const matrices: number[][] = [];
  for (let e: Element | null = el; e && e !== stage; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.transform && s.transform !== "none") {
      try {
        const m = new DOMMatrixReadOnly(s.transform);
        if (Math.abs(m.b) < 1e-6 && Math.abs(m.c) < 1e-6) {
          a *= Math.sign(m.a) || 1;
          d *= Math.sign(m.d) || 1;
        }
      } catch {
        // パースできない transform 値は無視する
      }
    }
    if (s.filter && s.filter !== "none") {
      const own: string[] = [];
      for (const part of s.filter.match(/url\([^)]*\)|[a-z-]+\([^()]*(?:\([^()]*\)[^()]*)*\)/g) ?? []) {
        if (part.startsWith("url(")) {
          const id = /#([^"')]+)/.exec(part)?.[1];
          const node = id ? stage.ownerDocument.getElementById(id)?.querySelector("feColorMatrix") : null;
          const values = node?.getAttribute("type") === "matrix" ? (node.getAttribute("values") ?? "").trim().split(/[\s,]+/).map(Number) : [];
          if (values.length === 20 && values.every(Number.isFinite)) matrices.push(values);
        } else own.push(part);
      }
      // 内側の要素の filter から先に適用される順序で並べる
      css.push(...own);
    }
  }
  return { flipX: a < 0, flipY: d < 0, css: css.join(" "), matrices };
}

/** 収集した反転・フィルタ効果（Look）を適用して画像をオフスクリーン Canvas に描画する。 */
function drawWithLook(source: CanvasImageSource, crop: { x: number; y: number; width: number; height: number } | null, width: number, height: number, look: Look): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d", { willReadFrequently: look.matrices.length > 0 });
  if (!g) return null;
  g.setTransform(look.flipX ? -1 : 1, 0, 0, look.flipY ? -1 : 1, look.flipX ? width : 0, look.flipY ? height : 0);
  if (look.css && "filter" in g) g.filter = look.css;
  if (crop) g.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  else g.drawImage(source, 0, 0, width, height);
  if (look.matrices.length > 0) {
    const image = g.getImageData(0, 0, width, height);
    for (const m of look.matrices) applyColorMatrix(image.data, m);
    g.putImageData(image, 0, 0);
  }
  return canvas;
}

/** SVG feColorMatrix（type="matrix"）を非乗算済み RGBA ピクセル配列へ適用する（sRGB 色空間）。 */
export function applyColorMatrix(px: Uint8ClampedArray, m: readonly number[]): void {
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]! / 255;
    const gr = px[i + 1]! / 255;
    const b = px[i + 2]! / 255;
    const a = px[i + 3]! / 255;
    px[i] = (m[0]! * r + m[1]! * gr + m[2]! * b + m[3]! * a + m[4]!) * 255;
    px[i + 1] = (m[5]! * r + m[6]! * gr + m[7]! * b + m[8]! * a + m[9]!) * 255;
    px[i + 2] = (m[10]! * r + m[11]! * gr + m[12]! * b + m[13]! * a + m[14]!) * 255;
    px[i + 3] = (m[15]! * r + m[16]! * gr + m[17]! * b + m[18]! * a + m[19]!) * 255;
  }
}

/** 対象要素からステージルートまでの不透明度（opacity）の積を返す（途中に非表示要素があれば 0）。 */
function opacityOf(el: Element, stage: Element): number {
  let a = 1;
  for (let e: Element | null = el; e && e !== stage; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.display === "none" || s.visibility === "hidden") return 0;
    a *= Number(s.opacity);
  }
  return a;
}
