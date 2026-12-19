import { forwardFunction } from "./host.ts";
import type * as Ks from "@liminalia/ks-import";

/**
 * TyranoScript インポート拡張（プラグインの "./import" エントリ）向け API 定義。
 * プロファイルの型定義を公開し、castFromTatieSettings は lim import 実行時にホスト側のインポート実装へ転送する。
 */

/** TyranoScript の Tatie 形式の設定オブジェクトを Liminalia のキャスト定義へ変換する。 */
export const castFromTatieSettings = forwardFunction<typeof Ks.castFromTatieSettings>("import", "castFromTatieSettings");

export type {
  AfterImportContext,
  AfterImportResult,
  ConvertOptions,
  ImportOptions,
  ImportReport,
  TagConversion,
  TagMapping,
  TagMappingContext,
  TagProfile,
  TatieSettings,
  TyranoImportProfile,
  WriteCastContext,
} from "@liminalia/ks-import";
