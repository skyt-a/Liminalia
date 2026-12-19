/**
 * フォント読み込み待機インターフェース（DomHost.fonts）。カスタム演出側で FontFace 登録やタイムアウト処理を個別に実装せずに済むよう共通化する。
 * 読み込み失敗時も例外は投げず、フォールバックフォントでの描画に委ねる。
 */
export interface HostFonts {
  /**
   * 使用フォントの読み込み完了を待つ（document.fonts.ready および add() で追加した全フォント）。最大 timeout ミリ秒（既定 3000ms）でタイムアウトして解決する。
   * フォント確定後に文字寸法を計測する演出（章扉やタイプライター表示など）で使用する。
   */
  ready(timeout?: number): Promise<void>;
  /** フォントファイルを指定 family 名で 1 度だけ登録・ロードする（同一 family + url の再ロードは行わない）。成功時は true を返す。 */
  add(family: string, url: string, descriptors?: FontFaceDescriptors): Promise<boolean>;
  /** CSS font 指定文字列（例: '500 16px "Shippori Mincho"'）のグリフをロードする。最大 timeout ミリ秒（既定 3000ms）待ち、成功時は true を返す。 */
  load(font: string, timeout?: number): Promise<boolean>;
}

const within = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

export function createHostFonts(): HostFonts {
  const added = new Map<string, Promise<boolean>>();
  return {
    async ready(timeout = 3000) {
      if (typeof document === "undefined" || !document.fonts) return;
      await within(Promise.all([document.fonts.ready.then(() => true), ...added.values()]).then(() => undefined), timeout, undefined);
    },
    add(family, url, descriptors) {
      const key = `${family}\n${url}`;
      let p = added.get(key);
      if (!p) {
        if (typeof FontFace === "undefined" || typeof document === "undefined") return Promise.resolve(false);
        const face = new FontFace(family, `url("${url.replace(/"/g, "%22")}")`, { display: "swap", ...descriptors });
        document.fonts.add(face);
        p = face.load().then(
          () => true,
          () => {
            console.warn(`書体を読み込めません: ${family}（${url}）`);
            return false;
          },
        );
        added.set(key, p);
      }
      return p;
    },
    load(font, timeout = 3000) {
      if (typeof document === "undefined" || !document.fonts) return Promise.resolve(false);
      return within(
        document.fonts.load(font).then(
          (faces) => faces.length > 0,
          () => false,
        ),
        timeout,
        false,
      );
    },
  };
}
