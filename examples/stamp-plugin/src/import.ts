import type { TyranoImportProfile } from "@liminalia/sdk/import";

/**
 * TyranoScript プロジェクトを `lim import` でインポートする際の変換プロファイル（"./import" エントリ）。
 * インポート処理でのみ読み込まれ、ビルド後のゲームバンドルには含まれない。
 * コマンドの仕様（パラメータの型、名前なしのパラメータ、既定値）は "./commands" の定義から参照されるため、ここでは .ks タグとの対応のみを定義する。
 */
const profile: TyranoImportProfile = {
  mappings: [
    // TyranoScript 側で [stamp_show] マクロが使われていた場合、インポート時に @stamp コマンドへ変換する
    { command: "stamp", tags: ["stamp_show"], params: { image: "storage" } },
    { command: "stamp-clear", tags: ["stamp_clear"] },
  ],
};

export default profile;
