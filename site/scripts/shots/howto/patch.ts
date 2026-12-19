// アップデート用パッチの作成（書き出し画面の「パッチを作る…」）
// 書き出し画面はデスクトップ版 Studio のウィンドウなので、export.html に window.liminaliaExport のモックを注入して開く。
// モックの状態は Mac 版 Studio で「図書室の栞」を開いた状態に合わせ、patch() を未解決の Promise にして
// 前回ビルドの選択ダイアログ（OS ネイティブのため画面には映らない）を待機している状態を撮影する。
import { join } from "node:path";
import type { Page } from "playwright-core";
import { tr } from "../howto.ts";
import { ENGINE, type Studio } from "../lib.ts";

async function openExport(s: Studio): Promise<Page> {
  const w = await s.newPage(640, 900);
  const title = tr(s, "図書室の栞", "Shiori of the Library");
  await w.addInitScript({
    content: `window.liminaliaExport = {
      state: async () => ({ title: ${JSON.stringify(title)}, outDir: ${JSON.stringify(`/Users/you/Documents/Liminalia/${title}/dist`)}, running: false, host: "mac",
        names: { id: "library_shiori", title: ${JSON.stringify(title)} },
        targets: ["browser", "mac", "windows", "linux", "android", "ios"].map((id) => ({ id, available: true })),
        settings: { encrypt: false, savesProtect: false }, editions: [], packaging: { macZip: false, macDmg: false, browserZip: false } }),
      start: async () => {}, cancel: async () => {}, setName: async () => null,
      onEvent: () => {}, reveal: async () => {}, openSetting: async () => {}, patch: () => new Promise(() => {}),
    };`,
  });
  await w.goto(`file://${join(ENGINE, "packages/studio-desktop/dist/pages/export.html")}${tr(s, "", "?lang=en")}`);
  await w.waitForTimeout(800);
  return w;
}

export default async function (s: Studio): Promise<void> {
  const w = await openExport(s);
  await s.shot("h-patch-button", { page: w, mark: [w.locator("#patch")] });
  await w.locator("#patch").click();
  await w.waitForTimeout(600);
  await s.shot("h-patch-choose", { page: w, mark: [w.locator("#status")] });
  await w.close();
}
