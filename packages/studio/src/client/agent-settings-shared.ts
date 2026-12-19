import type { AgentCatalogView, AgentTaskView, StudioState } from "../protocol.ts";
import type { Api } from "./api.ts";

/**
 * Studio 設定ダイアログ内の AI 設定（agent-settings.tsx および各セクション agent-settings-*.tsx）のホストインターフェースと共有コンテキスト定義。
 * チーム共有項目は `.liminalia/shared.json`、ローカル専用項目は `.liminalia/studio.json` に保存される（docs/design/ai-mode.md）。
 */

/** Studio 本体から AI 設定モジュールへ注入する依存インターフェース。 */
export interface AgentSettingsSource {
  api: Api;
  notify(text: string): void;
  /** Studio 用メタデータ（shared.json と studio.json を統合した状態）を読み込む。 */
  loadState(): Promise<StudioState>;
  /** 最新状態を読み直したうえで差分関数を適用して保存する（他項目の値や他箇所での変更を上書きしない。失敗時は reject）。 */
  updateState(change: (state: StudioState) => void): Promise<void>;
}

/** AI 設定の各セクション間で共有する状態・操作コンテキスト。 */
export interface SettingsCtx {
  src: AgentSettingsSource;
  /** 読み込み済みの Studio 設定状態（UI 上は楽観的更新で即時反映し、保存失敗時は再読み込みでロールバックする）。 */
  state(): StudioState;
  /** Studio 設定状態を更新して保存する。 */
  update(change: (state: StudioState) => void): void;
  /** 設定状態をサーバーから再読み込みする（共同編集者が更新した共有設定も反映）。 */
  reload(): Promise<void>;
  /** エージェント一覧およびタスク履歴データ（初回取得完了までは null）。 */
  catalog(): { agents: AgentCatalogView; tasks: AgentTaskView[] } | null;
  /** エージェント一覧とタスク履歴を再取得する（refresh が true の場合はインストール検出キャッシュも更新する）。 */
  loadCatalog(refresh?: boolean): Promise<void>;
}

/** AI 設定内のセクション識別子。 */
export type SettingsSection = "agents" | "context" | "perms" | "saved" | "storage" | "notify";
export const SETTINGS_SECTIONS: readonly SettingsSection[] = ["agents", "context", "perms", "saved", "storage", "notify"];

/** バイト数を人間向けのサイズ表記（B / KB / MB、小数第 1 位まで）に整形する。 */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
