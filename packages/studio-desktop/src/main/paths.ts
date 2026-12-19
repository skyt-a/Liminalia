import { createHash } from "node:crypto";
import { join } from "node:path";
import { app } from "electron";

/** アプリ内部のリソースファイルおよび userData 配下の保存先パス定義。 */
export const paths = {
  /** アプリパッケージのルートディレクトリ（開発時は packages/studio-desktop、パッケージ済みアプリでは Resources/app）。 */
  get appRoot(): string {
    return app.getAppPath();
  },
  get dist(): string {
    return join(app.getAppPath(), "dist");
  },
  get preload(): string {
    return join(app.getAppPath(), "dist/preload.cjs");
  },
  get preloadExport(): string {
    return join(app.getAppPath(), "dist/preload-export.cjs");
  },
  get preloadStudio(): string {
    return join(app.getAppPath(), "dist/preload-studio.cjs");
  },
  get preloadTestPlay(): string {
    return join(app.getAppPath(), "dist/preload-test-play.cjs");
  },
  page(name: "welcome" | "loading" | "pending" | "export"): string {
    return join(app.getAppPath(), "dist/pages", `${name}.html`);
  },
  get engineEntry(): string {
    return join(app.getAppPath(), "src/engine/entry.mjs");
  },
  /** 最近使ったプロジェクト一覧の保存先ファイル。 */
  get recentFile(): string {
    return join(app.getPath("userData"), "recent.json");
  },
  /** 前回開いていたプロジェクト一覧と次回起動時の自動復元設定ファイル（shared/session.ts）。 */
  get sessionFile(): string {
    return join(app.getPath("userData"), "session.json");
  },
  /** ウィンドウ位置・サイズの保存先ファイル。 */
  get windowsFile(): string {
    return join(app.getPath("userData"), "windows.json");
  },
  /** 前回新規プロジェクトを作成した親フォルダ等の保存先ファイル（次回作成時の初期値に使用）。 */
  get newProjectFile(): string {
    return join(app.getPath("userData"), "new-project.json");
  },
  /** アセット選択ダイアログで前回開いたフォルダの記憶ファイル（プロジェクト×アセット種別ごと。studio-ipc.ts の pickAssetFiles）。 */
  get assetPickFile(): string {
    return join(app.getPath("userData"), "asset-pick.json");
  },
  /** プラグイン実行許可済み／制限モード指定済みプロジェクトの記録ファイル（shared/restricted-open.ts）。 */
  get restrictedFile(): string {
    return join(app.getPath("userData"), "restricted.json");
  },
  /** 初回ツアー表示済み状態の記録ファイル。 */
  get tourFile(): string {
    return join(app.getPath("userData"), "tour.json");
  },
  /** 同意済み利用規約バージョンの記録ファイル（shared/terms.ts）。 */
  get termsFile(): string {
    return join(app.getPath("userData"), "terms.json");
  },
  /** アプリのテーマ設定ファイル（main/theme.ts）。 */
  get themeFile(): string {
    return join(app.getPath("userData"), "theme.json");
  },
  /** 前回起動時のアプリビルド識別情報ファイル（バージョン変更時の HTTP キャッシュ破棄判定に使用。main.ts の dropStaleCache）。 */
  get buildFile(): string {
    return join(app.getPath("userData"), "build.json");
  },
  get logFile(): string {
    return join(app.getPath("logs"), "studio.log");
  },
  /** プロジェクト別の開発サーバーキャッシュディレクトリ（Vite の依存事前バンドル等。削除しても自動再生成される）。 */
  cacheFor(root: string): string {
    const hash = createHash("sha256").update(root).digest("hex").slice(0, 16);
    return join(app.getPath("userData"), "cache", hash);
  },
};
