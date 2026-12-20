import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { withAcceptedTerms } from "../src/shared/terms.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio におけるプラグイン付きプロジェクトの起動と問題報告機能（src/main/report.ts）を実機検証するスクリプト。
 *   npx tsx packages/studio-desktop/scripts/report-check.ts [--shots フォルダ]
 * - プラグインを含むプロジェクトを制限付きで開き、読み込みの許可後に実行されることを確認する
 * - 「ヘルプ → 問題を報告…」から直前のプロジェクト情報抜粋とログをプレビュー表示し、選択項目のみをコピーして報告先 URL に含めないことを確認する
 */

const shotsAt = process.argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1]! : join(tmpdir(), "liminalia-report-shots"));
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-report-"));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
// 読み込み確認用のマーカーファイルを書き出すテスト用ローカルプラグインを作成
const plugin = join(project, "plugins", "mine");
mkdirSync(join(plugin, "src"), { recursive: true });
writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "mine", type: "module", exports: { "./commands": "./src/commands.js" } }));
writeFileSync(join(plugin, "src", "commands.js"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(project, "ran.txt"))}, String(Date.now()));\nexport default { name: "mine", commands: [] };\n`);
const config = JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")) as Record<string, unknown>;
writeFileSync(join(project, "liminalia.json"), JSON.stringify({ ...config, plugins: ["./plugins/mine"] }, null, 2));
const userData = join(work, "user-data");
mkdirSync(userData, { recursive: true });
writeFileSync(join(userData, "terms.json"), JSON.stringify(withAcceptedTerms(null, new Date())));

const results: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => results.push(`${cond ? "OK  " : "NG  "} ${name}${detail ? ` — ${detail}` : ""}`);

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** OS ネイティブダイアログおよび外部ブラウザ起動・クリップボードをスタブ化し、表示内容を記録する。answer は選択するボタン番号。 */
async function stubDialogs(app: ElectronApplication, answer: number): Promise<void> {
  await app.evaluate(({ clipboard, dialog, shell }, answer) => {
    const g = globalThis as unknown as { checkDialogs: { message: string; detail: string; buttons: string[] }[]; opened: string[]; copied: string };
    g.checkDialogs = [];
    g.opened = [];
    g.copied = "";
    clipboard.writeText = async (value: string) => { g.copied = value; };
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const o = args.find((a) => a && typeof a === "object" && "message" in (a as object)) as { message: string; detail: string; buttons: string[] };
      g.checkDialogs.push({ message: o.message, detail: o.detail, buttons: o.buttons });
      return { response: answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    shell.openExternal = (async (url: string) => {
      g.opened.push(url);
    }) as typeof shell.openExternal;
  }, answer);
}
const dialogs = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { checkDialogs: { message: string; detail: string; buttons: string[] }[] }).checkDialogs);
const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
const hook = <T = unknown>(app: ElectronApplication, name: string, ...args: unknown[]): Promise<T> =>
  app.evaluate(async (_e, [n, a]) => (globalThis as unknown as { __liminaliaStudioDesktop: Record<string, (...x: unknown[]) => unknown> }).__liminaliaStudioDesktop[n]!(...a), [name, args] as [string, unknown[]]) as Promise<T>;
const menuItem = (app: ElectronApplication, top: string, label: string) =>
  app.evaluate(({ Menu }, [t, l]) => {
    const item = Menu.getApplicationMenu()?.items.find((i) => i.label === t)?.submenu?.items.find((i) => i.label === l);
    return item ? { enabled: item.enabled } : null;
  }, [top, label] as [string, string]);
const studioWindow = (app: ElectronApplication) => app.windows().find((p) => p.url().includes(STUDIO_PAGE) && !p.isClosed());
const ran = () => {
  try {
    return readFileSync(join(project, "ran.txt"), "utf8");
  } catch {
    return null;
  }
};

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const env = appEnv({ LIMINALIA_STUDIO_USER_DATA: userData, LIMINALIA_STUDIO_BACKGROUND_CHECK: "1", LIMINALIA_STUDIO_MUTE: "1", LIMINALIA_STUDIO_REPORT_URL: "", LIMINALIA_RESTRICTED: "" });
const launch = (args: string[]) => _electron.launch({ executablePath: electron, args: [PACKAGE_DIR, ...args, "--mute-audio"], env, timeout: 60_000 });

const app = await launch([]);
try {
  await poll("はじめの画面が開きません", async () => app.windows().find((p) => p.url().includes("welcome.html")));
  // プラグインの読み込みを許可するまで実行されないことを確認
  await stubDialogs(app, 1);
  await hook(app, "openProject", project);
  const editor = await poll("制作画面が出ません", async () => studioWindow(app));
  const load = editor.locator(".app-banner").getByRole("button", { name: "プラグインを読み込む", exact: true });
  await load.waitFor({ state: "visible", timeout: 60_000 });
  ok("読み込みを許可する前はプラグインを実行しない", ran() === null && (await dialogs(app)).length === 0);
  await editor.addLocatorHandler(editor.locator(".tour"), () => editor.keyboard.press("Escape"), { times: 1 });
  await load.click();
  await poll("プラグインが動きません", async () => ran(), 120_000);
  await poll("制作画面が再表示されません", async () => studioWindow(app));
  const asks = await dialogs(app);
  ok("読み込みの確認後にプラグインが動く", asks.length === 1 && asks[0]?.buttons[1] === "読み込む" && ran() !== null, JSON.stringify(asks));
  ok("メニューに「このプロジェクトを信頼する…」が無い", !(await menuItem(app, "プロジェクト", "このプロジェクトを信頼する…")));

  // 問題を報告: 直前のプロジェクト情報の抜粋とログを表示し、チェックした項目のみをレポート本文に含める
  ok("ヘルプに「問題を報告…」がある", !!(await menuItem(app, "ヘルプ", "問題を報告…")));
  await hook(app, "report", project);
  const welcome = await poll("はじめの画面が開きません", async () => app.windows().find((p) => p.url().includes("welcome.html") && !p.isClosed()));
  await welcome.locator("#panel-report").waitFor({ state: "visible", timeout: 30_000 });
  await welcome.locator("#report-destination").waitFor({ state: "visible" });
  await welcome.fill("#report-what", "書き出しの途中で止まる");
  await welcome.waitForTimeout(300);
  const preview = await welcome.locator("#report-preview").textContent();
  ok("報告に、書いた文、アプリと OS、プロジェクトの抜粋、ログを入れて見せる", !!preview && preview.includes("書き出しの途中で止まる") && preview.includes("Liminalia Studio") && preview.includes('"plugins"') && preview.includes("## ログ（最後の") && !preview.includes(homedir()), preview?.slice(0, 400));
  await welcome.screenshot({ path: join(shots, "report-ja.png") });
  await welcome.uncheck("#report-log");
  await welcome.uncheck("#report-project");
  const fewer = (await welcome.locator("#report-preview").textContent()) ?? "";
  ok("外したものは入れない", !fewer.includes("## ログ") && !fewer.includes('"plugins"') && fewer.includes("## アプリと OS"), fewer.slice(0, 300));
  ok("報告先の設定が無くても GitHub の報告先と公開の案内を出す",
    (await welcome.locator("#report-destination").innerText()).includes("Liminalia 公式の不具合報告ページ（GitHub）")
    && (await welcome.locator("#report-public").isVisible())
    && (await welcome.locator("#report-send").innerText()) === "コピーして GitHub を開く");
  await welcome.click("#report-send");
  const url = new URL(await poll("報告ページを開きません", async () => (await opened(app))[0]));
  ok("件名も本文も URL に載せず選んだ項目のみコピーして開く", url.href === "https://github.com/skyt-a/Liminalia/issues/new"
    && (await app.evaluate(() => (globalThis as unknown as { copied: string }).copied)) === fewer);
  await welcome.locator("#report-status").waitFor({ state: "visible" });
  await welcome.screenshot({ path: join(shots, "report-sent-ja.png") });

  await welcome.fill("#report-what", "長い報告\n" + "あ".repeat(1000));
  const longReport = await welcome.locator("#report-preview").textContent();
  await welcome.click("#report-send");
  const longUrl = new URL(await poll("長い報告のページを開きません", async () => (await opened(app))[1]));
  ok("長い本文もコピーして同じ URL を開く", longUrl.href === url.href
    && (await app.evaluate(() => (globalThis as unknown as { copied: string }).copied)) === longReport);

  await app.evaluate(() => { process.env.LIMINALIA_STUDIO_REPORT_URL = "https://example.com/issues/new?title={title}&body={body}"; });
  await hook(app, "report", project);
  const destination = welcome.locator("#report-destination-name");
  await poll("指定した報告先が表示されません", async () => (await destination.textContent()) === "example.com/issues/new");
  await welcome.fill("#report-what", "指定の報告先");
  await welcome.click("#report-send");
  const override = new URL(await poll("指定した報告先を開きません", async () => (await opened(app))[2]));
  ok("指定した報告先を表示して開く", override.host === "example.com" && override.searchParams.get("title") === "" && override.searchParams.get("body") === ""
    && !(await welcome.locator("#report-public").isVisible()));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await app.close().catch(() => undefined);
}

console.log(results.join("\n"));
console.log(`スクリーンショット: ${shots}`);
process.exit(results.some((r) => r.startsWith("NG")) ? 1 : 0);
