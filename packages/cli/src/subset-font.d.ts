declare module "subset-font" {
  /** text に含まれる文字だけを残してフォントをサブセット化する（HarfBuzz の hb-subset ラッパー）。 */
  export default function subsetFont(font: Buffer, text: string, options?: { targetFormat?: "sfnt" | "woff" | "woff2"; preserveNameIds?: number[] }): Promise<Buffer>;
}
