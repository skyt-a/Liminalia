/** Vite が生成するカタログ画像一覧。配布アプリのビルド時は esbuild で同じフォルダを列挙する。 */
export const thumbnails = import.meta.glob<string>("./plugin-thumbnails/*.webp", { eager: true, import: "default", query: "?url" });
