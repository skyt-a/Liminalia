/**
 * 縮小書き出しされた画像アセット（liminalia.json の build.mobile.images.scale 等、project/assets-scale.json）を元の論理サイズとして扱う互換レイヤー。
 * ビルド時に縮小された画像をそのまま <img> で読み込むとピクセル数減少分だけ小さく描画され、立ち絵レイアウトや @image の表示サイズが変わってしまう。
 * そこで対象 URL を <img> に設定する際、srcset（縮小幅 w）と sizes（元幅 px）を自動付与してブラウザに元の論理サイズとして認識させる
 * （これにより naturalWidth、DOM 表示サイズ、3・5引数の drawImage 描画サイズが元画像と一致する）。
 * 一方、9引数 drawImage による部分切り出し（顔アイコン、@image のクロップ、セーブサムネイル等）ではソース座標が実画像のピクセル座標基準になるため、
 * 縮小倍率を掛けて補正する。プラグインコードも透過的に動作するよう HTMLImageElement.prototype.src と drawImage をラップする（縮小アセットがないビルドでは無効）。
 */

/** アセットパス → [元幅, 元高さ, 縮小後幅, 縮小後高さ] の対応表（project/assets-scale.json）。 */
export type AssetScaleTable = Record<string, [number, number, number, number]>;

interface Scaled {
  width: number;
  height: number;
  scaledWidth: number;
  scaledHeight: number;
}

/** 解決済みアセット URL → 元のサイズおよび縮小後サイズのマップ。 */
const byUrl = new Map<string, Scaled>();
/** 画像要素に記録された縦横の縮小倍率を取得する（cloneNode された要素でも引き継げるよう data-lm-scale 属性に保持）。 */
const factorsOf = (img: HTMLImageElement): [number, number] | undefined => {
  const v = img.dataset.lmScale?.split(",").map(Number);
  return v && v.length === 2 && v.every((n) => n > 0) ? [v[0]!, v[1]!] : undefined;
};
let installed = false;

/** 縮小書き出しされたアセット URL とサイズ情報を登録する（アセット URL 解決時に呼ばれる）。 */
export function registerScaledAsset(url: string, size: AssetScaleTable[string]): void {
  const [width, height, scaledWidth, scaledHeight] = size;
  if (!(width > 0 && height > 0 && scaledWidth > 0 && scaledHeight > 0)) return;
  byUrl.set(url, { width, height, scaledWidth, scaledHeight });
  // img.src を読み取って再代入するコードにも対応できるよう絶対 URL でも引けるように登録する
  try {
    byUrl.set(new URL(url, document.baseURI).href, { width, height, scaledWidth, scaledHeight });
  } catch {
    // URL 解決できない環境や不正な URL 文字列は無視する
  }
}

/** 縮小画像を元の論理サイズで扱うための DOM パッチを適用する（縮小アセットを含むビルドで起動時に1回だけ呼ぶ）。 */
export function installAssetScale(): void {
  if (installed || typeof HTMLImageElement === "undefined") return;
  installed = true;
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  if (src?.set && src.get) {
    const set = src.set;
    const get = src.get;
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      enumerable: src.enumerable ?? true,
      get(this: HTMLImageElement) {
        return get.call(this) as string;
      },
      set(this: HTMLImageElement, value: string) {
        const s = byUrl.get(String(value));
        if (s) {
          // 幅記述子付き srcset と元の論理幅を指定した sizes を設定し、ブラウザ上の固有サイズ（naturalWidth / naturalHeight）を元画像サイズに揃える
          this.sizes = `${s.width}px`;
          this.srcset = `${String(value)} ${s.scaledWidth}w`;
          this.dataset.lmScale = `${s.scaledWidth / s.width},${s.scaledHeight / s.height}`;
        } else if (this.dataset.lmScale !== undefined) {
          this.removeAttribute("srcset");
          this.removeAttribute("sizes");
          delete this.dataset.lmScale;
        }
        set.call(this, value);
      },
    });
  }
  // 9引数 drawImage（部分切り出し）のソース矩形座標は元画像のピクセル単位で渡されるため、縮小倍率を掛けて実画像座標に変換する
  const wrap = (proto: { drawImage: (...args: never[]) => void } | undefined) => {
    if (!proto) return;
    const draw = proto.drawImage;
    proto.drawImage = function (this: unknown, ...args: unknown[]) {
      const f = args.length === 9 && args[0] instanceof HTMLImageElement ? factorsOf(args[0]) : undefined;
      if (f) {
        args[1] = (args[1] as number) * f[0];
        args[2] = (args[2] as number) * f[1];
        args[3] = (args[3] as number) * f[0];
        args[4] = (args[4] as number) * f[1];
      }
      return (draw as (...a: unknown[]) => void).apply(this, args);
    } as never;
  };
  wrap(typeof CanvasRenderingContext2D === "undefined" ? undefined : (CanvasRenderingContext2D.prototype as unknown as { drawImage: (...args: never[]) => void }));
  wrap(typeof OffscreenCanvasRenderingContext2D === "undefined" ? undefined : (OffscreenCanvasRenderingContext2D.prototype as unknown as { drawImage: (...args: never[]) => void }));
}
