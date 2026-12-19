import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { TERMS_VERSION } from "../src/shared/terms.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio のアプリケーションメニュー「編集 → 検索」（⌘F）および「編集 → すべてのファイルを検索」（⌘⇧F）から
 * Studio 画面内の検索 UI が開くことを検証するスクリプト
 * （Electron にはブラウザ標準のページ内検索がないため、メニューから Studio 側の __liminaliaStudio.find / findAll を呼び出す）。
 *
 *   tsx packages/studio-desktop/scripts/find-check.ts [--shots フォルダ]
 *
 * dist/ を開発ビルドして Electron で起動し、デフォルトテンプレートのコピーを開いて検証する（利用規約は同意済み状態で開始）。
 */
const shotsAt = process.argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1]! : join(tmpdir(), "liminalia-find-check-shots"));
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-find-check-"));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
const userData = join(work, "user-data");
mkdirSync(userData, { recursive: true });
writeFileSync(join(userData, "terms.json"), JSON.stringify({ accepted: { [TERMS_VERSION]: new Date().toISOString() } }));

const ok = (name: string, cond: boolean, detail = "") => console.log(`${cond ? "OK  " : "NG  "} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}
/** アプリケーションメニュー「編集」内の指定ラベル項目のショートカット文字列を返す（存在しない場合は null）。 */
const editItem = (app: ElectronApplication, labels: [string, string]) =>
  app.evaluate(({ Menu }, labels) => {
    const item = Menu.getApplicationMenu()?.items.find((i) => i.label === "編集" || i.label === "Edit")?.submenu?.items.find((i) => labels.includes(i.label));
    return item ? String(item.accelerator) : null;
  }, labels);
/**
 * メニュー項目と同じ経路で Studio に検索実行を要求する。
 * ネイティブメニューの click は前面ウィンドウを対象とし、ヘッドレス・バックグラウンド実行環境では前面化できない場合があるため、
 * プロジェクトルートを指定して呼び出せるテスト用フック（main.ts の __liminaliaStudioDesktop.find）を使用する。
 */
const clickEdit = async (app: ElectronApplication, labels: [string, string], kind: "find" | "findAll") => {
  if ((await editItem(app, labels)) === null) return "no-item";
  await app.evaluate(async (_e, [root, kind]) => (globalThis as unknown as { __liminaliaStudioDesktop: { find(root: string, kind: string): Promise<void> } }).__liminaliaStudioDesktop.find(root, kind), [project, kind] as [string, string]);
  return "clicked";
};

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await _electron.launch({ executablePath: electron, args: [PACKAGE_DIR, project, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: userData }), timeout: 60_000 });
try {
  const page = await poll("制作画面が開きません", async () => app.windows().find((p) => p.url().includes(STUDIO_PAGE)), 90_000);
  await page.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  await page.waitForTimeout(2000);
  if (await page.locator(".tour").isVisible()) await page.keyboard.press("Escape");
  ok("メニューの「編集」に「検索」（⌘F）と「すべてのファイルを検索」（⌘⇧F）がある", (await editItem(app, ["検索", "Find"])) === "CmdOrCtrl+F" && (await editItem(app, ["すべてのファイルを検索", "Find in All Files"])) === "CmdOrCtrl+Shift+F");
  // コード表示モードで「編集 → 検索」を実行
  const second = await clickEdit(app, ["検索", "Find"], "find");
  await page.waitForTimeout(800);
  ok("メニューの「編集 → 検索」で、コード表示はエディタの検索が開く", second === "clicked" && (await page.locator(".cm-search").first().isVisible()), second);
  // 「編集 → すべてのファイルを検索」を実行
  const third = await clickEdit(app, ["すべてのファイルを検索", "Find in All Files"], "findAll");
  await page.waitForTimeout(800);
  ok("メニューの「編集 → すべてのファイルを検索」で、全体の検索の欄に入力が移る", third === "clicked" && (await page.evaluate("document.activeElement?.classList.contains('toc-search')")) === true, third);
  await page.screenshot({ path: join(shots, "desktop-find-all.png") });
} catch (e) {
  ok("途中で止まった", false, e instanceof Error ? (e.stack ?? e.message) : String(e));
} finally {
  await app.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true });
}
