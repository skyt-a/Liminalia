// Web 向けに書き出す（デスクトップ版 Studio の書き出し画面でブラウザ出力を選択する）
// 書き出し画面はデスクトップ版 Studio のウィンドウなので、tutorial.ts の ch9 と同様に openExport（lib.ts）でデスクトップ連携のモックを差し込んで開く。
import { tr } from "../howto.ts";
import { chooseTargets, openExport, targetRow, type Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  const w = await openExport(s, { title: tr(s, "図書室の栞", "Shiori of the Library") });
  await chooseTargets(w, ["browser"]);
  await s.shot("h-export-web-browser", { page: w, mark: [targetRow(w, "browser"), w.locator("#where"), w.locator("#start")], full: true });
  await w.close();
}
