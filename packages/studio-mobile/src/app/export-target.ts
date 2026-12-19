import { chooseExportFormat } from "../../../studio/src/client/export-dialog.tsx";
import { tr } from "../lang.ts";

/**
 * 大規模プロジェクトのエクスポートでは、保存先選択の前に形式確認ダイアログを挟む（そのボタン押下のユーザー操作を起点に showSaveFilePicker を開くため）。
 * ブラウザ版が出力するのは Web 用 ZIP のみで、Windows / macOS 向け実行ファイルはデスクトップ版 Studio から書き出す。
 */
export function confirmBrowserExport(large: boolean): Promise<boolean> {
  if (!large) return Promise.resolve(true);
  return chooseExportFormat(tr("書き出し形式", "Export format"), [{
    title: tr("ブラウザ向け Web ZIP", "Web ZIP for browsers"),
    detail: tr("itch.io などのゲーム公開サイトや Web サイトに公開", "Publish on a game hosting site such as itch.io or on a website"),
    value: true,
  }]).then((chosen) => chosen === true);
}
