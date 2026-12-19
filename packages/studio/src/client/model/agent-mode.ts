import type { StudioState } from "../../protocol.ts";

/**
 * Studio における AI 画面配置と利用可否の判定モデル（`docs/design/ai-mode.md`）。エディタモードとエージェントモードの分離は行わず、
 * 上部バーの「AI」タブ（シナリオ画面の会話拡大レイアウト）と右ペインの AI タブで同一の会話セッションを共有する。
 */

/**
 * AI 入力欄の「現在の選択」ターゲットを、アクティブ画面に応じてどこから取得するかの定義（画面ごとの分散定義を避けここで一元管理する）。
 * - `cursor`: シナリオエディタのカーソル行または選択行範囲（シナリオ画面および「AI」タブ配分のみ）
 * - `scene`: フローチャートで選択中のシーン
 * - `thing`: その画面で選択中のアイテム（素材・キャラクター・画面パーツ）
 * - `none`: 暗黙の選択対象なし（コメントやチェック画面のように明示操作で渡された対象のみ扱う画面・プラグイン画面）
 */
export type AiSelection = "cursor" | "scene" | "thing" | "none";
const AI_SELECTIONS: Readonly<Record<string, AiSelection>> = { desk: "cursor", map: "scene", assets: "thing", cast: "thing", screens: "thing" };
export const aiSelection = (surface: string): AiSelection => AI_SELECTIONS[surface] ?? "none";

/** AI 機能の利用可否を判定するための実行環境フラグ。 */
export interface AiEnv {
  /** 制限付きモードで開かれたプロジェクトか（プラグインやエージェントの実行を禁止）。 */
  restricted: boolean;
  /**
   * モバイル版シェル（`@liminalia/studio-mobile`）を使用しているか（ブラウザ単体版および LAN 接続スマホの双方で `true`）。
   * ブラウザ単体版にはエージェント実行バックエンドが存在しない一方、LAN 接続スマホは接続先 Mac の Studio 上で実行できる。
   */
  mobile: boolean;
  /** Mac の Studio に LAN 共有接続しているスマートフォン（`?lan=1`）か。 */
  lan: boolean;
}

/** AI 機能一式（対話・インライン相談・AI テストプレイ）が実行可能な環境か判定する（PC 版 Studio および LAN 接続スマホで `true`）。 */
export const aiAvailable = (env: AiEnv): boolean => !env.restricted && (!env.mobile || env.lan);

/** AI UI と各導線を表示するか判定する（実行可能環境であり、かつユーザーが「AI を使う」をオフにしていないこと。既定はオン）。 */
export const aiShown = (env: AiEnv, enabled: boolean): boolean => aiAvailable(env) && enabled;

/** 旧来のスマホ向け閲覧・承認専用ミニビューを使う環境か（現在は LAN スマホもフル AI タブを使うため常に `false`）。 */
export const phoneAgentsAvailable = (_env: AiEnv): boolean => false;

/** スマホ向け閲覧・承認専用ビューを表示するか。 */
export const phoneAgentsShown = (env: AiEnv, enabled: boolean): boolean => phoneAgentsAvailable(env) && enabled;

/** 「AI を使う」設定を `.liminalia/studio.json`（ローカル専用メタデータ）へ反映する（既定オンのためオフ時のみ `false` を書き込み、オン時はキーを削除）。 */
export function withAi(state: Pick<StudioState, "ai">, enabled: boolean): void {
  if (enabled) delete state.ai;
  else state.ai = { enabled: false };
}
