// Windows / Mac 向けに書き出す（デスクトップ版 Studio の書き出し画面と、プロジェクト設定の「書き出し」）
// 書き出し画面はデスクトップ版 Studio のウィンドウなので、tutorial.ts の ch9 と同様に openExport（lib.ts）でデスクトップ連携のモックを差し込んで開く。
import { tr } from "../howto.ts";
import { chooseTargets, openExport, targetRow, type Studio } from "../lib.ts";

export default async function (s: Studio): Promise<void> {
  const w = await openExport(s, { title: tr(s, "図書室の栞", "Shiori of the Library") });
  await chooseTargets(w, ["mac", "windows"]);
  await s.shot("h-export-desktop-targets", { page: w, mark: [targetRow(w, "mac"), targetRow(w, "windows"), w.locator("#start")], full: true });
  await w.close();

  // プロジェクト設定の「書き出し」セクション（書き出し画面の設定ボタンから遷移する画面）
  const p = s.page;
  await p.locator("button.proj").first().click();
  await p.waitForTimeout(1200);
  await p.locator(".proj-bar").getByRole("button", { name: s.t("書き出し", "project.sections.build"), exact: true }).click();
  await p.waitForTimeout(1500);
  const encrypt = p.locator('[data-path="build.encrypt"]');
  await encrypt.scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
  await s.shot("h-export-desktop-project", { mark: [encrypt, p.locator('[data-path="build.executableName"]')], full: true });
  const signing = p.locator(".proj-section-head", { hasText: s.t("署名と公証（Mac、Windows）", "project.settingsGroups.signing") }).first();
  await signing.scrollIntoViewIfNeeded();
  await p.evaluate(() => window.scrollBy(0, 0));
  await p.waitForTimeout(400);
  await s.shot("h-export-desktop-signing", { mark: [signing], full: true });
  console.log(await p.locator(".proj-section-head").allTextContents());
}
