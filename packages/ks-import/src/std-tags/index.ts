import type { TyranoImportProfile } from "../import.ts";
import type { TagMapping } from "../mapping.ts";
import { MAPPINGS as anim } from "./anim.ts";
import { MAPPINGS as image } from "./image.ts";
import { MAPPINGS as movie } from "./movie.ts";
import { MAPPINGS as screen, UNSUPPORTED_TAGS } from "./screen.ts";
import { MAPPINGS as text } from "./text.ts";

/**
 * 標準コマンドパッケージ（@liminalia/std）向けのタグマッピング定義一式。
 * TyranoScript や TyranoBuilder 標準の画像、レイヤー、ブレンド合成、フィルタ、立ち絵移動、動画、アニメーション、
 * トランジション、画面振動、レイヤーテキスト系タグを標準コマンドへ変換する。
 * 標準コマンドはすべてのプロジェクトで利用可能なため、lim import は常にこのプロファイルを先頭に適用する。
 * コマンド仕様自体はインポート時の registry から参照する（本パッケージは @liminalia/std に直接依存しない）。
 */
export const STD_MAPPINGS: readonly TagMapping[] = [...image, ...movie, ...anim, ...screen, ...text];

/** 標準プロファイルではインポート対象外とするタグ一覧（タグ名から非対応理由へのマップ）。 */
export const STD_UNSUPPORTED_TAGS: Readonly<Record<string, string>> = UNSUPPORTED_TAGS;

/** 標準コマンド用のベースインポートプロファイル（combineImportProfiles の先頭に配置する）。 */
export const STD_IMPORT: TyranoImportProfile = { mappings: STD_MAPPINGS, unsupportedTags: STD_UNSUPPORTED_TAGS };
