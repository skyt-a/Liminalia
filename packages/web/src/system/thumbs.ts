/**
 * おまけの CG ギャラリー用サムネイルのオンデマンド縮小生成（extra.cg に専用 thumb が未指定の CG 用）。
 * フル解像度画像を1回だけデコードして長辺 size px に縮小し、blob: URL として返すことで、元画像のデコード済みメモリを即座に解放する
 * （2560×1440 の CG を数十枚そのまま <img> に並べると非圧縮メモリが数百 MB に達し、モバイルブラウザでタブがクラッシュするため）。
 * Studio クライアント側の packages/studio/src/client/thumbs.ts と同等の仕組み（依存分離のため個別に保持）。
 * 縮小不能な画像（SVG 等）やエラー時は元 URL にフォールバックし、同一サイズ・URL はキャッシュする（アセット更新時は ?v= の変化で再生成される）。
 * フル解像度画像の同時デコード数を抑えるため並列実行数を制限する。
 */
const made = new Map<string, Promise<string>>();
const LIMIT = 4;
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= LIMIT) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** 指定 URL の画像を長辺 size px 以下に縮小した Blob URL を返す（元画像の方が小さい場合は元 URL をそのまま返す）。 */
export function thumbUrl(url: string, size = 256): Promise<string> {
  const key = `${size}\n${url}`;
  let task = made.get(key);
  if (!task) {
    task = /\.svg(\?|$)/i.test(url) ? Promise.resolve(url) : slot(() => shrink(url, size));
    made.set(key, task);
  }
  return task;
}

async function shrink(url: string, size: number): Promise<string> {
  try {
    const res = await fetch(url);
    if (!res.ok) return url;
    const bitmap = await createImageBitmap(await res.blob());
    try {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      if (scale === 1) return url;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return url;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.85));
      return blob ? URL.createObjectURL(blob) : url;
    } finally {
      bitmap.close();
    }
  } catch {
    // デコードや Canvas 変換に失敗した画像は元の URL をそのまま返す
    return url;
  }
}

/** CG ギャラリー一覧の縮小サムネイル長辺サイズ（HiDPI 画面の最大約 400px タイル表示でも鮮明に見える解像度）。 */
export const THUMB_SIZE = 640;

/** <img> 要素がビューポート付近に入ったタイミングで縮小サムネイルを生成・設定する（IntersectionObserver による遅延読み込み）。 */
export function lazyThumb(img: HTMLImageElement, url: string, size: number): HTMLImageElement {
  img.dataset.src = url;
  const load = () => void thumbUrl(url, size).then((src) => img.dataset.src === url && (img.src = src));
  if (typeof IntersectionObserver === "undefined") {
    load();
    return img;
  }
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    load();
  }, { rootMargin: "200px" });
  seen.observe(img);
  return img;
}
