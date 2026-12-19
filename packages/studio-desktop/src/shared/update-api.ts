import type { StudioTheme } from "./theme.ts";

/**
 * アプリ更新画面（dist/pages/update.html）とメインプロセス間の IPC インターフェース定義（preload-update が `window.liminaliaStudioUpdate` に公開）。
 */

export type UpdatePhase =
  /** 新バージョンが検出されユーザーの確認を待っている状態。 */
  | "available"
  | "downloading"
  /** ダウンロード済みアーカイブを展開し署名・整合性を検証している状態。 */
  | "preparing"
  /** 開いているプロジェクトの未保存データを保存してウィンドウを閉じている状態。 */
  | "closing"
  | "restarting"
  /** ダウンロード完了済みだが現在の配置場所では自動置換できない状態（ダウンロード先ファイルを表示して案内）。 */
  | "downloaded"
  | "failed";

export interface UpdateState {
  phase: UpdatePhase;
  platform: "mac" | "windows" | "other";
  current: string;
  version: string;
  notes: string;
  /** 現在のアプリ配置場所で自動置換が可能かどうか。 */
  canReplace: boolean;
  /** Windows のアプリフォルダ直下に検出されたアプリ構成物以外の未知ファイル一覧（存在する場合は自動置換を行わない）。 */
  foreign: string[];
  /** マニフェスト内に現在の OS・アーキテクチャ向けのアーカイブが含まれているか（ない場合は配布ページを案内）。 */
  hasFile: boolean;
  done: number;
  total: number;
  /** ダウンロード済みアーカイブファイルのローカルパス。 */
  downloaded: string | null;
  /** エラー発生時または中断時の理由メッセージ。 */
  message: string | null;
  theme?: StudioTheme;
}

export interface UpdateApi {
  state(): Promise<UpdateState>;
  start(): Promise<void>;
  cancel(): Promise<void>;
  later(): Promise<void>;
  reveal(): Promise<void>;
  onChange(listener: (state: UpdateState) => void): void;
}

export const UPDATE_CHANNELS = ["state", "start", "cancel", "later", "reveal"] as const;
export const UPDATE_EVENT = "update:change";
