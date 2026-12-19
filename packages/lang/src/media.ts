/**
 * 素材ファイルとして扱うメディア種別と拡張子の定義。
 * - ゲーム書き出し（`lim build`）はこの定義に含まれる拡張子のファイルのみをバンドルし、Studio の素材追加画面も同じ一覧を受け付ける。
 * - 開発サーバーおよびデスクトップ版・モバイル版の配信処理も同じテーブルから MIME タイプを解決する。
 * - 対応拡張子を追加する場合は本ファイルを更新する（`packages/desktop/main.cjs` は CommonJS のため MIME テーブルのコピーを持っており、そちらも同期すること）。
 */
export type MediaKind = "image" | "audio" | "video" | "subtitle" | "font" | "shader" | "model" | "script";

/** メディア種別から対応拡張子一覧（小文字、ドット付き）へのマップ。 */
export const MEDIA_EXTENSIONS: Readonly<Record<MediaKind, readonly string[]>> = {
  image: [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif"],
  audio: [".mp3", ".ogg", ".m4a", ".wav", ".aac", ".opus"],
  video: [".mp4", ".webm", ".mov", ".ogv"],
  /** 字幕ファイル（WebVTT）。`@movie` の `subtitles` パラメータで video フォルダ内から読み込む。 */
  subtitle: [".vtt"],
  font: [".woff2", ".woff", ".ttf", ".otf", ".eot"],
  /** カスタムシェーダー（`@effect shader` の `file` パラメータ。GLSL ES 1.0 フラグメントシェーダー）。 */
  shader: [".frag", ".glsl"],
  /**
   * プラグインで描画する立ち絵モデルデータ（cast.json の model）。
   * Live2D の `.moc3` や `.model3.json` / `.motion3.json` 等の JSON、Spine のスケルトン（`.skel` または `.json`）と `.atlas` を含む（テクスチャは image 扱い）。
   */
  model: [".moc3", ".json", ".skel", ".atlas"],
  /** プラグインが読み込む外部ランタイムスクリプト（ユーザーが配置する Live2D Cubism Core や Spine ランタイムなど。others フォルダに配置する）。 */
  script: [".js"],
};

/** 拡張子から MIME タイプへのマップ。 */
export const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".opus": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".vtt": "text/vtt",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".frag": "text/plain; charset=utf-8",
  ".glsl": "text/plain; charset=utf-8",
  ".moc3": "application/octet-stream",
  ".json": "application/json",
  ".skel": "application/octet-stream",
  ".atlas": "text/plain; charset=utf-8",
  ".js": "text/javascript",
};

const KIND_OF = new Map(Object.entries(MEDIA_EXTENSIONS).flatMap(([kind, list]) => list.map((ext) => [ext, kind as MediaKind] as const)));

/** ファイル名またはパスから小文字のドット付き拡張子を返す（拡張子がない場合は ""）。 */
export function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

/** ファイル名またはパスから対応するメディア種別（MediaKind）を返す（未対応の拡張子は null）。 */
export function mediaKindOf(name: string): MediaKind | null {
  return KIND_OF.get(extensionOf(name)) ?? null;
}
