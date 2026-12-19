import type { CatalogEntry } from "@liminalia/lang/message-catalog";

/** エージェント関連エラーメッセージの日英翻訳カタログ（利用制限の案内は API エラー応答とタスク履歴の双方で使用される）。 */
const reasons: readonly CatalogEntry[] = [
  ["AI アカウントまたは組織の利用制限により停止しました。制限解除後に Studio 設定の「エージェント」で再開してください", "The provider restricted your account or organization. Once the restriction is lifted, resume under Agents in Studio settings."],
  ["この接続ではサブスクリプションを利用できません。契約と認証方法を確認後、Studio 設定の「エージェント」で再開してください", "Your subscription cannot be used with this connection. Check your plan and authentication method, then resume under Agents in Studio settings."],
  ["AI サービスがアクセスを拒否しました。利用権限と契約を確認してください", "The AI provider denied access. Check your permissions and plan."],
  ["AI の利用上限またはレート制限に達したため停止しました。時間を置いてからもう一度実行してください", "The AI provider's usage or rate limit was reached. Try again later."],
  ["AI エージェントの認証に失敗しました。ログイン状態と認証設定を確認してください", "Agent authentication failed. Check your sign-in and authentication settings."],
];

export const AGENT_ERRORS: readonly CatalogEntry[] = [
  ...reasons,
  ...reasons.map(([ja, en]): CatalogEntry => [ja + "（{0}）", en + " ({0})"]),
  ...reasons.flatMap(([ja, en]): CatalogEntry[] => [
    [ja + "（保護のためあと {0} 秒は呼び出しを控えます）", en + " Requests paused for another {0|second}."],
    [ja + "（{0}）（保護のためあと {1} 秒は呼び出しを控えます）", en + " ({0}) Requests paused for another {1|second}."],
  ]),
];
