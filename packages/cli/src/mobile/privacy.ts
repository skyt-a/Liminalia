/**
 * アプリストア審査申告用の収集データ定義と iOS プライバシーマニフェスト生成（docs/distribution.md「ストアへの申告」参照）。
 * エンジンが外部送信するのはプロジェクト設定で送信先 URL が明示された項目のみ（クラッシュレポート `build.crashReport`、利用統計 `build.analytics`、テストプレイ用フィードバック `build.feedback`）。
 * いずれもプレイヤーの同意または明示的な操作で送信され、個人・端末識別子を付与せずトラッキングにも使用しない。
 * iOS 版ビルドではこの情報から `PrivacyInfo.xcprivacy` を自動生成して同梱する（`build.ios.privacyManifest` で独自ファイルに差し替え可能）。
 */

/** ビルドしたゲームが外部送信し得るデータの有無（プロジェクト設定から決定）。 */
export interface CollectedData {
  /** クラッシュレポートの送信有無（`build.crashReport.url` 設定時）。 */
  crashReport: boolean;
  /** プレイ統計の送信有無（`build.analytics.url` 設定時）。 */
  analytics: boolean;
  /** テストプレイ用フィードバックの送信有無（`--feedback` ビルドかつ `build.feedback.url` 設定時）。 */
  feedback: boolean;
}

/** Apple プライバシーマニフェストの収集データ種別と利用目的の対応定義（`NSPrivacyCollectedDataType*`）。 */
const APPLE_TYPES: Record<keyof CollectedData, { type: string; purpose: string }> = {
  crashReport: { type: "NSPrivacyCollectedDataTypeCrashData", purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality" },
  analytics: { type: "NSPrivacyCollectedDataTypeProductInteraction", purpose: "NSPrivacyCollectedDataTypePurposeAnalytics" },
  feedback: { type: "NSPrivacyCollectedDataTypeOtherUserContent", purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality" },
};

/**
 * iOS 用プライバシーマニフェスト（`PrivacyInfo.xcprivacy`）の XML を生成する。
 * トラッキングは無効（`NSPrivacyTracking: false`）とし、送信先が設定されたデータ種別のみをユーザー非紐付け（`Linked: false`）として記載する。
 * Required Reason API（UserDefaults やファイルタイムスタンプ等）は iOS ネイティブ層（mobile/ios.ts）で使用していないため空配列とする。
 */
export function privacyManifest(d: CollectedData): string {
  const kinds = (Object.keys(APPLE_TYPES) as (keyof CollectedData)[]).filter((k) => d[k]);
  const collected = kinds
    .map((k) =>
      [
        "\t\t<dict>",
        "\t\t\t<key>NSPrivacyCollectedDataType</key>",
        `\t\t\t<string>${APPLE_TYPES[k].type}</string>`,
        "\t\t\t<key>NSPrivacyCollectedDataTypeLinked</key>",
        "\t\t\t<false/>",
        "\t\t\t<key>NSPrivacyCollectedDataTypeTracking</key>",
        "\t\t\t<false/>",
        "\t\t\t<key>NSPrivacyCollectedDataTypePurposes</key>",
        "\t\t\t<array>",
        `\t\t\t\t<string>${APPLE_TYPES[k].purpose}</string>`,
        "\t\t\t</array>",
        "\t\t</dict>",
      ].join("\n"),
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSPrivacyTracking</key>
	<false/>
	<key>NSPrivacyTrackingDomains</key>
	<array/>
	<key>NSPrivacyCollectedDataTypes</key>
	${collected ? `<array>\n${collected}\n\t</array>` : "<array/>"}
	<key>NSPrivacyAccessedAPITypes</key>
	<array/>
</dict>
</plist>
`;
}

/** ビルドログに出力するストア申告対象データの要約テキストを返す。 */
export function collectedSummary(d: CollectedData): string {
  const items = [d.crashReport ? "クラッシュレポート" : "", d.analytics ? "利用統計" : "", d.feedback ? "フィードバック" : ""].filter(Boolean);
  return items.length === 0 ? "ストアへの申告: 収集する情報なし" : `ストアへの申告: 収集する情報（${items.join("、")}）`;
}
