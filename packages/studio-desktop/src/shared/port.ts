import { createHash } from "node:crypto";

/** Studio 用開発サーバーポートの割り当て範囲（OS のエフェメラルポート帯 32768 以上およびブラウザの危険ポート制限を回避）。 */
const PORT_BASE = 20000;
const PORT_RANGE = 10000;

/**
 * プロジェクトルートパスから決定論的に開発サーバー（Studio 用）の待受けポート番号を算出する。
 * 次回起動時も同一ポート（同一オリジン）になるため、Studio の設定や localStorage の状態がそのまま引き継がれる。
 */
export function projectPort(root: string): number {
  return PORT_BASE + (createHash("sha256").update(root).digest().readUInt32BE(0) % PORT_RANGE);
}

/** ゲーム画面（プレビュー、テストプレイ）用ポートの割り当て基準値（他プロジェクトの Studio ポートと衝突して同一オリジンにならないよう別帯域に分離）。 */
const GAME_PORT_BASE = 10000;

/** プロジェクトのゲーム画面用ポート番号を算出する（Studio とは別オリジンに分離しつつ、次回起動時もテストプレイのセーブデータを引き継ぐ）。 */
export function projectGamePort(root: string): number {
  return GAME_PORT_BASE + (createHash("sha256").update(`game:${root}`).digest().readUInt32BE(0) % PORT_RANGE);
}
