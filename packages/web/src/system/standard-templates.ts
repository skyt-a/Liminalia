import { CONFIRM_TEMPLATE } from "./screens/confirm.ts";
import { ScreenTemplates } from "./template.ts";
import { showChoices } from "./choice-view.ts";
import { createEnding } from "./ending.ts";
import { createHelp } from "./help.ts";
import { menuPanel } from "./menu-panel.ts";
import { createSaveLoad } from "./saveload.ts";
import { createBacklogView } from "./backlog-view.ts";
import { createTitle } from "./title-view.ts";
import { createConfig } from "./config.ts";

/**
 * 標準画面テンプレートのレジストリ（標準テンプレートにプロジェクトの ui.templates を重ねたもので、システム画面と選択肢レイヤーで共用）と、
 * 各画面ビルダーの遅延読み込み管理（docs/design/screen-templates.md「標準のテンプレートをいつ読むか」参照）。
 *
 * ビルド後のエンジンでは、メニュー・エンディング・操作説明・選択肢・セーブ／ロード・バックログ・タイトル・設定画面の HTML テンプレート（lazy-screens.ts）を
 * 初期バンドルから分離し、いずれかを初めて開くタイミングで動的チャンク（engine/lazy-screens-<hash>.js）として取得する。
 * 画面ビルダー関数群自体はチャンク分割のオーバーヘッドを避けるため初期バンドル側に保持し、テンプレート取得完了まで生成を待機する（lazyScreensNow() === null）。
 * 確認ダイアログ（confirm）のみ、通信エラー時や起動直後の更新確認でも即座に表示できるよう初期バンドルに同梱する。
 * 開発サーバーおよびモバイル版 Studio プレビューでは待機時間をなくすため起動時にプリロードする。
 */

/** 標準画面のビルダー関数群（初期バンドルに配置し、遅延テンプレートの読み込み完了後に使用する）。 */
const VIEWS = { menuPanel, createHelp, createEnding, showChoices, createSaveLoad, createBacklogView, createTitle, createConfig };
export type LazyScreens = typeof VIEWS;

/** 画面テンプレート管理インスタンス（初期状態は confirm のみ保持し、遅延ロード完了時に残りの標準テンプレートを登録する）。 */
export const screenTemplates = new ScreenTemplates({ confirm: CONFIRM_TEMPLATE });

let loaded: LazyScreens | null = null;
let loading: Promise<LazyScreens> | null = null;

/** 読み込み済みの画面ビルダー群を同期取得する（テンプレート未読み込みの場合は null）。 */
export function lazyScreensNow(): LazyScreens | null {
  return loaded;
}

/** 遅延分割された標準画面テンプレートを読み込む（初回のみ取得し、失敗時は次回呼び出しで再試行する）。 */
export function loadScreenTemplates(): Promise<LazyScreens> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= import("./lazy-screens.ts").then(
    (m) => {
      screenTemplates.addStandard(m.STANDARD_TEMPLATES);
      loaded = VIEWS;
      return VIEWS;
    },
    (e: unknown) => {
      loading = null;
      throw e;
    },
  );
  return loading;
}

// 開発サーバー実行時（および Studio プレビュー）では初回オープン時の遅延をなくすため事前読み込みする（import.meta.env.DEV はビルド時にも真になる場合があるため import.meta.hot で判定）
if (import.meta.hot) void loadScreenTemplates().catch((e: unknown) => console.warn("標準の画面の型を読み込めません", e));
