import { STUDIO_EXPORT, STUDIO_PLAY } from "../../protocol.ts";
import { errorText } from "../errors.ts";
import { ExportHelpError, showExportHelp } from "../export-dialog.tsx";
import { askConfirm } from "../confirm-dialog.tsx";
import { playFrom as launchFrom } from "../play-launch.ts";
import { clearGamePlayData } from "../play-data.ts";
import { gameUrl } from "../game-origin.ts";
import { openProjectSetting } from "../project-view.tsx";
import { S } from "../strings.ts";
import { inDesktop } from "./desktop.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/** テストプレイ・エクスポート操作が参照する最小コンテキスト（分割エディタの usecase 内からも呼び出される）。 */
interface RunApp {
  store: StudioStore;
  tools: Pick<StudioTools, "api" | "script" | "notify" | "askApp" | "mobile" | "env" | "layout">;
}

/**
 * テストプレイ起動・ゲーム書き出し・動画録画の実行エントリ。
 * 上部バー・メニュー・⌘K・ショートカット・行／シーンメニューから呼ばれ、未保存変更をフラッシュしたうえでデスクトップ版では専用ウィンドウ、ブラウザ版では別タブまたはダウンロードを起動する。
 */

/**
 * 最初からテストプレイを起動する（デスクトップ版は専用プレイヤーウィンドウ、ブラウザ版は新規タブ）。
 * query は「ここからテストプレイ」用の起動パラメータ（`?play=1&from=…&start=…`、play-launch.ts）。
 */
export function testPlay(app: RunApp, query?: URLSearchParams): void {
  const { tools } = app;
  const extra = query ? `&${query}` : "";
  void tools.script.flushOrTell().then((saved) => {
    if (!saved) return;
    if (inDesktop()) tools.askApp(query ? `${STUDIO_PLAY}?${query}` : STUDIO_PLAY);
    else if (tools.mobile) tools.mobile.play(extra);
    else if (tools.env.mobile || query) window.open(gameUrl(`/?play=1${extra}`), "liminalia-play");
    else window.open(gameUrl(tools.env.playerUrl?.replace(/[?&]studio=1/, "") || "/"), "liminalia-play");
  });
}

/** 指定ファイル・行の時点からテストプレイを起動する（行・シーン・フローチャートノードのメニューおよび ⌘⌥P から呼ばれる）。 */
export function playFrom(app: RunApp, file: string, line: number): void {
  const { tools, store } = app;
  void launchFrom(
    { api: tools.api, speakers: () => store.project.peek()!.speakers, flush: () => tools.script.flush(), notify: (text) => tools.notify(text), open: (query) => testPlay(app, query) },
    file,
    line,
  );
}

/** ゲームの書き出しを実行する（デスクトップ版はエクスポート設定ウィンドウを開き、ブラウザ版は Web ZIP のダウンロードまたは CLI 案内を表示）。 */
export function exportGame(app: RunApp): void {
  const { tools } = app;
  if (inDesktop()) void tools.script.flushOrTell().then((saved) => { if (saved) tools.askApp(STUDIO_EXPORT); });
  else {
    const mobile = tools.env.mobile;
    const notify = (text: string) => tools.notify(text);
    if (!mobile?.exportWeb) {
      showExportHelp(notify);
      return;
    }
    const start = () => {
      void mobile.exportWeb?.(() => tools.script.flush(), notify).catch((error: unknown) => {
        if (error instanceof ExportHelpError) showExportHelp(notify, error.message, {
          ...error.guidance,
          retry: start,
          openEncryption: () => openProjectSetting((surface) => tools.layout.setSurface(surface), "build.browser.encrypt"),
        });
        else showExportHelp(notify, errorText(error));
      });
    };
    start();
  }
}

/** 動画録画ウィンドウを開く（デスクトップ版の上部バー専用）。 */
export function recordVideo(app: RunApp): void {
  const { tools } = app;
  void tools.script.flushOrTell().then((saved) => { if (saved) tools.askApp(`${STUDIO_EXPORT}?mode=video`); });
}

/** テストプレイ用のセーブデータを消去する（play-data.ts。「…」メニューおよび ⌘K から実行）。 */
export async function clearPlayData(app: RunApp): Promise<void> {
  const { tools, store } = app;
  if (!(await askConfirm(S.playData.confirm, { ok: S.playData.ok }))) return;
  try {
    const n = await clearGamePlayData(store.project.peek()!.id);
    tools.notify(n > 0 ? S.playData.cleared : S.playData.none);
  } catch (e) {
    tools.notify(S.playData.failed(errorText(e)));
  }
}
