import { MEDIA_EXTENSIONS, mediaKindOf, type MediaKind } from "@liminalia/lang";

/**
 * ドロップされたファイルをどの素材カテゴリフォルダへ振り分けるかの自動判定ロジック（UI 非依存モデル）。
 * 対応拡張子テーブルは開発サーバー（`server/data-store.ts`）およびビルド書き出しと同じ `@liminalia/lang` の `MEDIA_EXTENSIONS` を使用する。
 */

/** ファイルのメディア種別。 */
export type Media = MediaKind;

/** 素材として取り込み可能なファイル名であればメディア種別を返し、非対応拡張子なら `null` を返す。 */
export function mediaOf(name: string): Media | null {
  return mediaKindOf(name);
}

/** 標準の素材カテゴリフォルダ一覧（素材画面のナビゲーション順）。 */
export const ASSET_KINDS = ["backgrounds", "characters", "images", "bgm", "se", "voice", "video", "others"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** 各カテゴリフォルダに格納可能なメディア種別リスト（`others` は全種別を許可）。 */
const KIND_MEDIA: Record<AssetKind, readonly Media[]> = {
  backgrounds: ["image"],
  characters: ["image", "model"],
  images: ["image"],
  bgm: ["audio"],
  se: ["audio"],
  voice: ["audio"],
  video: ["video", "subtitle"],
  others: ["image", "audio", "video", "subtitle", "font", "shader", "model", "script"],
};

/** 指定メディア種別を格納可能なカテゴリフォルダ一覧を返す。 */
export function kindsFor(media: Media): AssetKind[] {
  return ASSET_KINDS.filter((k) => KIND_MEDIA[k].includes(media));
}

/** ファイル選択 `<input accept>` 用の拡張子リスト文字列を返す（標準外のカスタムフォルダでは制限なしの空文字）。 */
export function acceptFor(kind: string): string {
  const media = KIND_MEDIA[kind as AssetKind];
  if (!media || kind === "others") return "";
  return media.flatMap((m) => MEDIA_EXTENSIONS[m]).join(",");
}

/** ファイル内容の事前プローブで得られたメタデータ（カテゴリ推論の精度向上用）。 */
export interface MediaProbe {
  /** 画像のピクセル寸法とアルファチャンネル（透過部分）の有無。 */
  image?: { width: number; height: number; alpha: boolean };
  /** 音声ファイルの再生時間（秒）。 */
  duration?: number;
}

/** 再生時間がこの秒数を超える音声を BGM と推定する閾値（効果音・ボイスは通常これより短い）。 */
export const BGM_SECONDS = 30;
/** ゲーム画面のアスペクト比と一致しているとみなす許容誤差。 */
const ASPECT_TOLERANCE = 0.02;

/**
 * ファイル名とプローブ情報から最適な素材カテゴリフォルダを推定する。
 * - 画像: 透過ありかつ縦長なら立ち絵（`characters`）、ゲーム画面と同アスペクト比（縦長作品では切り抜き利用される 16:9 も含む）なら背景（`backgrounds`）、それ以外は `images`。
 * - 音声: ファイル名に `bgm` / `se` / `voice` 等のキーワードがあれば従い、なければ長尺を `bgm`、`yui_001` のような連番名を `voice`、その他を `se` とする。
 * - 動画・字幕ファイルは `video`、フォントファイルは `others` とする。
 */
export function guessKind(name: string, probe: MediaProbe, screen: { width: number; height: number }): AssetKind | null {
  const media = mediaOf(name);
  if (!media) return null;
  const stem = name.replace(/\.[^.]+$/, "").toLowerCase();
  switch (media) {
    case "image": {
      const img = probe.image;
      if (!img) return "images";
      if (img.alpha && img.height > img.width) return "characters";
      if (Math.abs(img.width / img.height - screen.width / screen.height) <= ASPECT_TOLERANCE) return "backgrounds";
      if (screen.height > screen.width && Math.abs(img.width / img.height - 16 / 9) <= ASPECT_TOLERANCE) return "backgrounds";
      return "images";
    }
    case "audio": {
      const words = stem.split(/[^a-z]+/).filter(Boolean);
      if (words.some((w) => w === "bgm" || w === "music" || w === "theme")) return "bgm";
      if (words.some((w) => w === "voice" || w === "vo")) return "voice";
      if (words.some((w) => w === "se" || w === "sfx")) return "se";
      if (probe.duration !== undefined && probe.duration >= BGM_SECONDS) return "bgm";
      if (/(^|[^\d])\d{2,}$/.test(stem) && /\p{L}/u.test(stem)) return "voice";
      return "se";
    }
    case "video":
    case "subtitle":
      return "video";
    case "font":
    case "shader":
    case "script":
      return "others";
    case "model":
      return "characters";
  }
}

/** `characters/` 内のファイルパス一覧から Live2D（`.model3.json`）および Spine（`.skel` または非 Cubism の `.json`）モデルを抽出する。 */
export function modelFiles(paths: readonly string[]): { live2d: string[]; spine: string[] } {
  const live2d = paths.filter((p) => p.endsWith(".model3.json"));
  const spine = paths.filter((p) => p.endsWith(".skel") || (p.endsWith(".json") && !/\.[a-z]+3\.json$/.test(p)));
  return { live2d, spine };
}

/** プレビュー非対応ファイルに表示する拡張子ラベルを取り出す（拡張子がなければ空文字）。 */
export function extOf(path: string): string {
  const m = /\.([^./]+)$/.exec(path);
  return m ? m[1]!.toLowerCase() : "";
}
