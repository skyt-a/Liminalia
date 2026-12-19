import { screenScripts } from "virtual:liminalia/screen-scripts";
import { setScreenScripts } from "./system/screen-script.ts";

/**
 * プロジェクトの画面スクリプト（`virtual:liminalia/screen-scripts`、`packages/web/screen-scripts-module.ts`）をランタイム（`system/screen-script.ts`）へ登録する。
 * 開発サーバーでのファイル保存時は仮想モジュールの HMR カスタムイベントを受けて差し替える（次回画面オープン時から反映）。
 */
export function installScreenScripts(): void {
  setScreenScripts(screenScripts);
  window.addEventListener("liminalia:screen-scripts", (e) => setScreenScripts((e as CustomEvent<Record<string, unknown>>).detail ?? {}));
}
