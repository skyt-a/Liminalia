import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { updateModule as u, type UpdateManifest } from "../../cli/src/update.ts";
import { withAcceptedTerms } from "../src/shared/terms.ts";
import { PACKAGE_DIR } from "./build.ts";
import { localSigningIdentity, packageStudio } from "./package.ts";
import { runSmoke } from "./smoke.ts";
import { makeStudioManifest } from "./update-manifest.ts";
import { appEnv } from "./app-env.ts";

/**
 * パッケージビルド済みの実アプリを用いて自動アップデート機能を一通り検証する E2E スクリプト（macOS 専用、Playwright _electron）。
 *
 *   tsx packages/studio-desktop/scripts/update-check.ts [--shots フォルダ] [--keep]
 *
 * 旧バージョン（0.0.9）と新バージョン（0.2.0）の .app を out/ にビルドし、127.0.0.1 のローカル HTTP サーバーから update.json と zip を配信して以下を検証する:
 * - 更新 URL 未設定ビルドでの無効化、不正リダイレクト拒否、SHA-256 ハッシュ不一致検出、読み取り専用ボリューム上のエラー案内
 * - ゲームエクスポート実行中の更新抑止、ダウンロード途中キャンセル、クローズ拒否時の更新中断
 * - 起動後の自動更新通知からのダウンロード・アプリ置換・再起動（リダイレクト経由配信を含む）
 * - 起動直後にクラッシュする破損ビルド（0.3.0）を配信した際の旧バージョンへの自動ロールバックと失敗通知
 * - 更新完了後のアプリに対する scripts/smoke.ts の通過確認（--keep 未指定時は終了後に生成物を削除）
 */

const PORT = 47931;
const UPDATE_URL = `http://127.0.0.1:${PORT}/update.json`;
const OLD = "0.0.9";
const NEW = "0.2.0";
/** ロールバック検証用の起動直後にクラッシュするバージョン番号（NEW ビルドを複製して起動時異常終了するよう改変）。 */
const BROKEN = "0.3.0";
const APP = "Liminalia Studio.app";
const OUT = join(PACKAGE_DIR, "out");
const suffix = `mac-${process.arch}`;

const argv = process.argv.slice(2);
const shotsAt = argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? argv[shotsAt + 1]! : join(tmpdir(), "liminalia-update-check-shots"));
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-update-check-"));
const installed = join(OUT, "update-check");

const step = (m: string) => console.log(`\n● ${m}`);
const ok = (m: string) => console.log(`  ok: ${m}`);
const check = (cond: unknown, m: string) => {
  if (!cond) throw new Error(m);
  ok(m);
};

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const versionOf = (app: string) => execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", join(app, "Contents/Info.plist")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const exeOf = (app: string) => join(app, "Contents/MacOS/Liminalia Studio");
const leftovers = (parent: string) => [".liminalia-studio-update", ".Liminalia Studio.old.app"].filter((n) => existsSync(join(parent, n)));

/** バージョン番号を BROKEN に書き換え、起動直後に異常終了する .app の zip を生成する（コード署名はローカルビルドと同じ証明書で再署名）。 */
function makeBrokenZip(): string {
  const dir = join(work, "broken");
  mkdirSync(dir, { recursive: true });
  const app = join(dir, APP);
  execFileSync("ditto", [join(OUT, NEW, suffix, APP), app]);
  execFileSync("plutil", ["-replace", "CFBundleShortVersionString", "-string", BROKEN, join(app, "Contents/Info.plist")]);
  const appDir = join(app, "Contents/Resources/app");
  const pkgPath = join(appDir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string; main: string };
  writeFileSync(pkgPath, JSON.stringify({ ...pkg, version: BROKEN }));
  const main = join(appDir, pkg.main);
  writeFileSync(main, `process.exit(3);\n${readFileSync(main, "utf8")}`);
  // アップデータが現アプリと署名者を照合するため、パッケージビルドと同じローカル証明書（未設定時は ad-hoc）で再署名する
  execFileSync("codesign", ["--force", "--deep", "--sign", localSigningIdentity()?.hash ?? "-", app], { stdio: "ignore" });
  const zip = join(OUT, NEW, "update", `Liminalia-Studio-${BROKEN}-${suffix}.zip`);
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
  return zip;
}

/** 検証用インストール先ディレクトリを初期化し、旧バージョン（OLD）の .app を配置し直す。 */
function installOld(): string {
  rmSync(installed, { recursive: true, force: true });
  mkdirSync(installed, { recursive: true });
  const app = join(installed, APP);
  execFileSync("ditto", [join(OUT, OLD, suffix, APP), app]);
  return app;
}

/** ローカル更新配信サーバーで現在返却するマニフェスト（zip は進捗表示を確認できるようチャンク分割でストリーム送信する）。 */
let served: UpdateManifest | null = null;
/** リダイレクト動作モード（good: /moved/ 配下への正常転送 / bad: 非許可ホスト localhost への転送 / loop: 自己ループ）。 */
let redirects: "none" | "good" | "bad" | "loop" = "none";
const hostsSeen = new Set<string>();
const server = createServer((req, res) => {
  hostsSeen.add(req.headers.host ?? "");
  const url = decodeURIComponent((req.url ?? "/").slice(1));
  const moved = url.startsWith("moved/");
  const name = moved ? url.slice("moved/".length) : url;
  if (!moved && redirects !== "none") {
    res.statusCode = 302;
    res.setHeader("location", redirects === "good" ? `/moved/${encodeURIComponent(name)}` : redirects === "bad" ? `http://localhost:${PORT}/${encodeURIComponent(name)}` : `/${encodeURIComponent(name)}`);
    res.end();
    return;
  }
  if (name === "update.json") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(served));
    return;
  }
  const file = join(OUT, NEW, "update", basename(name));
  if (!existsSync(file)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader("content-length", statSync(file).size);
  const stream = createReadStream(file, { highWaterMark: 4 * 1024 * 1024 });
  stream.on("data", (chunk) => {
    res.write(chunk);
    stream.pause();
    setTimeout(() => stream.resume(), 40);
  });
  stream.on("end", () => res.end());
});

async function launch(executable: string, userData: string, args: string[] = []): Promise<ElectronApplication> {
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "language.json"), '{"language":"ja"}\n');
  // 利用規約同意フローの検証は smoke.ts と nav-check.ts で実施済みのため、ここでは同意済みプロファイルで起動する
  writeFileSync(join(userData, "terms.json"), JSON.stringify(withAcceptedTerms(undefined, new Date())));
  const app = await _electron.launch({ executablePath: executable, args: [...args, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: userData }), timeout: 60_000 });
  // ネイティブ確認ダイアログをスタブ化し、メッセージを配列に記録してキャンセル側で自動応答する
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { checkMessages: string[] };
    g.checkMessages = [];
    dialog.showMessageBox = (async (...a: unknown[]) => {
      const options = (a.length > 1 ? a[1] : a[0]) as Electron.MessageBoxOptions;
      g.checkMessages.push(`${options.message}\n${options.detail ?? ""}`);
      return { response: options.cancelId ?? 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  return app;
}
const messages = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { checkMessages: string[] }).checkMessages.join("\n"));

const menuLabels = (app: ElectronApplication) => app.evaluate(({ Menu }) => (Menu.getApplicationMenu()?.items ?? []).flatMap((i) => i.submenu?.items.map((s) => s.label) ?? []));
const clickCheck = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    for (const top of Menu.getApplicationMenu()?.items ?? []) for (const item of top.submenu?.items ?? []) if (item.label === "更新を確認…") return void item.click();
    throw new Error("メニューに「更新を確認…」がありません");
  });
const updatePage = (app: ElectronApplication): Promise<Page> => poll("更新の画面が開きません", () => app.windows().find((p) => p.url().includes("update.html")));
const heading = (page: Page, text: string) => page.locator("#heading", { hasText: text }).waitFor({ timeout: 120_000 });

/** 指定プロジェクトを開き、開発サーバーの起動と Studio 画面の読み込み完了まで待機する。 */
async function openProject(app: ElectronApplication, root: string): Promise<Page> {
  await app.evaluate((_e, r) => (globalThis as unknown as { __liminaliaStudioDesktop: { openProject(p: string): Promise<boolean> } }).__liminaliaStudioDesktop.openProject(r), root);
  const url = await poll("作品の開発サーバーが立ちません", () => app.evaluate(() => (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): { url: string | null }[] } }).__liminaliaStudioDesktop.projects().find((p) => p.url)?.url));
  const studio = await poll("制作画面が開きません", () => app.windows().find((p) => p.url().startsWith(url)));
  await studio.waitForFunction("typeof window.__liminaliaStudio?.flush === 'function'", null, { timeout: 60_000 });
  return studio;
}
/** エクスポート実行中フラグをテスト用フック経由で切り替える。 */
const holdExport = (app: ElectronApplication, hold: boolean) => app.evaluate((_e, h) => (globalThis as unknown as { __liminaliaStudioDesktop: { holdExport(hold: boolean): void } }).__liminaliaStudioDesktop.holdExport(h), hold);
const projectCount = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): unknown[] } }).__liminaliaStudioDesktop.projects().length);

async function main(): Promise<void> {
  if (process.platform !== "darwin") throw new Error("この確かめは Mac でだけ動きます");
  process.env.LIMINALIA_STUDIO_UPDATE_URL = UPDATE_URL;
  step(`パッケージにする（${OLD} と ${NEW}、配信先 ${UPDATE_URL}）`);
  if (existsSync(join(OUT, OLD, suffix, APP)) && existsSync(join(OUT, NEW, suffix, APP))) console.log("  前に作ったものを使います");
  else for (const version of [OLD, NEW]) await packageStudio(["mac"], { verify: false, macArchs: [process.arch as "arm64" | "x64"], version });
  const notes = { ja: "プロジェクトを開く速さを上げました。\n書き出しの不具合を直しました。", en: "Projects open faster.\nFixed an export bug." };
  const good = makeStudioManifest({ version: NEW, from: join(OUT, NEW), out: join(OUT, NEW, "update"), notes });
  const key = suffix as "mac-arm64" | "mac-x64";
  const bad: UpdateManifest = { ...good, app: { ...good.app!, files: { [key]: { ...good.app!.files![key]!, sha256: "0".repeat(64) } } } };
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  const project = join(work, "作品");
  cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });

  step("配信先の無いアプリ（開発時の起動。package.json に配信先が無い）");
  {
    const app = await launch(createRequire(import.meta.url)("electron") as string, join(work, "ud-dev"), [PACKAGE_DIR]);
    await poll("はじめの画面が開きません", () => app.windows().find((p) => p.url().includes("welcome.html")));
    const labels = await menuLabels(app);
    check(labels.length > 0 && !labels.some((l) => l.includes("更新を確認")), "メニューに更新の項目はありません");
    await app.close();
  }

  step("リダイレクトの各段に制限をかける");
  {
    served = good;
    const app = await launch(exeOf(installOld()), join(work, "ud-redirect"));
    await poll("はじめの画面が開きません", () => app.windows().find((p) => p.url().includes("welcome.html")));
    redirects = "bad";
    await clickCheck(app);
    await poll("http の先へのリダイレクトを断りません", async () => (await messages(app)).includes("https でない URL へリダイレクトされた"));
    check(!hostsSeen.has(`localhost:${PORT}`), "http の別の名前へのリダイレクトは取りに行きませんでした");
    redirects = "loop";
    await clickCheck(app);
    await poll("回り続けるリダイレクトを断りません", async () => (await messages(app)).includes("リダイレクトが多すぎる"));
    ok("回り続けるリダイレクトは上限で止めました");
    redirects = "good";
    await clickCheck(app);
    await heading(await updatePage(app), "新しいバージョンがあります");
    ok("許す先へのリダイレクトは追って、マニフェストを読みました");
    redirects = "none";
    await app.close();
  }

  step("ハッシュが合わないとき、元のアプリが残る");
  {
    served = bad;
    const installedApp = installOld();
    const app = await launch(exeOf(installedApp), join(work, "ud-hash"));
    await poll("はじめの画面が開きません", () => app.windows().find((p) => p.url().includes("welcome.html")));
    await clickCheck(app);
    const page = await updatePage(app);
    await heading(page, "新しいバージョンがあります");
    await page.waitForLoadState("load");
    await page.screenshot({ path: join(shots, "1-available.png") });
    const text = await page.locator("body").innerText();
    check(text.includes(`現在のバージョン ${OLD} → 新しいバージョン ${NEW}`) && text.includes("プロジェクトを開く速さを上げました"), "版と変更点を知らせました");
    check((await page.locator("#start").textContent()) === "更新して起動し直す", "入れ替えられる場所なので「更新して起動し直す」を出しました");
    await page.click("#start");
    await heading(page, "ダウンロードしています");
    await page.screenshot({ path: join(shots, "2-downloading.png") });
    await heading(page, "更新できませんでした");
    await page.screenshot({ path: join(shots, "3-hash-mismatch.png") });
    check((await page.locator("#error").innerText()).includes("sha256"), "ハッシュの不一致を理由に出しました");
    check(versionOf(installedApp) === OLD && existsSync(exeOf(installedApp)), `アプリは ${OLD} のままです`);
    check(leftovers(installed).length === 0, "展開のフォルダは残っていません");
    check(!existsSync(join(work, "ud-hash/updates", `Liminalia-Studio-${NEW}.zip`)) && !existsSync(join(work, "ud-hash/updates", `Liminalia-Studio-${NEW}.zip.part`)), "取り寄せたものは残していません");
    await app.close();
    execFileSync("codesign", ["--verify", "--deep", "--strict", installedApp]);
    ok("元のアプリの署名も崩れていません");
  }

  step("読み取り専用のボリュームでは、入れ替えずにダウンロード先を示す");
  {
    served = good;
    const mount = join(work, "dmg");
    mkdirSync(mount);
    execFileSync("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, join(OUT, OLD, `Liminalia-Studio-${OLD}-${suffix}.dmg`)], { stdio: "ignore" });
    try {
      const app = await launch(exeOf(join(mount, APP)), join(work, "ud-dmg"));
      await poll("はじめの画面が開きません", () => app.windows().find((p) => p.url().includes("welcome.html")));
      await clickCheck(app);
      const page = await updatePage(app);
      await heading(page, "新しいバージョンがあります");
      check((await page.locator("#start").textContent()) === "ダウンロード", "書き込めない場所なので「ダウンロード」を出しました");
      await page.screenshot({ path: join(shots, "4-readonly-available.png") });
      await page.click("#start");
      await heading(page, "ダウンロードしました");
      await page.screenshot({ path: join(shots, "5-readonly-downloaded.png") });
      const zip = join(work, "ud-dmg/updates", `Liminalia-Studio-${NEW}.zip`);
      const shown = (await page.locator("#where").innerText()).replace(/\s+/g, "");
      check(shown.includes(zip.replace(/\s+/g, "")) && existsSync(zip), "ダウンロード先を示し、そこに zip があります");
      check(u.sha256File(zip) === good.app!.files![key]!.sha256, "zip のハッシュは配ったものと同じです");
      check(versionOf(join(mount, APP)) === OLD && (await page.locator("#reveal").isVisible()), `アプリは ${OLD} のままで、「Finder で表示」を出しました`);
      await app.close();
    } finally {
      await poll("ボリュームを外せません", () => spawnSync("hdiutil", ["detach", mount, "-force"], { stdio: "ignore" }).status === 0, 30_000);
    }
  }

  step("書き出しの途中ならやめる。閉じるのをやめたら、更新を取りやめる");
  {
    const installedApp = installOld();
    const app = await launch(exeOf(installedApp), join(work, "ud-cancel"));
    const studio = await openProject(app, project);
    await studio.evaluate("window.__liminaliaStudio = { ...window.__liminaliaStudio, flush: () => Promise.reject('合わせ直しが終わっていない変更があります。') }");
    await clickCheck(app);
    const page = await updatePage(app);
    await heading(page, "新しいバージョンがあります");
    await holdExport(app, true);
    await page.click("#start");
    await page.locator("#error", { hasText: "書き出しの途中です" }).waitFor({ timeout: 30_000 });
    check(!readFileSync(join(work, "ud-cancel/logs/studio.log"), "utf8").includes("ダウンロードします:"), "書き出しの途中は取り寄せも始めません");
    await holdExport(app, false);
    // ダウンロード途中でキャンセル操作を行えることを確認
    await page.click("#start");
    await heading(page, "ダウンロードしています");
    await page.click("#cancel");
    await heading(page, "新しいバージョンがあります");
    check(!(await page.locator("#error").isVisible()) && !existsSync(join(work, "ud-cancel/updates", `Liminalia-Studio-${NEW}.zip`)), "取り寄せをやめたら、理由を出さずに元の画面へ戻り、途中のものを残しません");
    await page.click("#start");
    // ダウンロード開始後にゲームエクスポートが開始された場合、アプリ置換の直前で安全に中断されることを確認
    await heading(page, "ダウンロードしています");
    await holdExport(app, true);
    await page.locator("#error", { hasText: "入れ替えをやめました" }).waitFor({ timeout: 180_000 });
    await page.screenshot({ path: join(shots, "6-export-running.png") });
    check((await projectCount(app)) === 1, "作品は開いたままです");
    check(versionOf(installedApp) === OLD && leftovers(installed).length === 0, `アプリは ${OLD} のままで、展開のフォルダは残っていません`);
    check(existsSync(join(work, "ud-cancel/updates", `Liminalia-Studio-${NEW}.zip`)), "取り寄せたものは残しています");
    await holdExport(app, false);
    await page.click("#start");
    await page.locator("#error", { hasText: "取りやめました" }).waitFor({ timeout: 180_000 });
    await page.screenshot({ path: join(shots, "6-close-cancelled.png") });
    check((await messages(app)).includes("合わせ直しが終わっていない"), "保存できない理由を出して尋ねました");
    check((await projectCount(app)) === 1, "作品は開いたままです");
    check(versionOf(installedApp) === OLD && leftovers(installed).length === 0, `アプリは ${OLD} のままで、展開のフォルダは残っていません`);
    await page.click("#start");
    await poll("もう一度閉じようとしません", async () => (await messages(app)).split("合わせ直しが終わっていない").length > 2, 120_000);
    await page.locator("#error", { hasText: "取りやめました" }).waitFor({ timeout: 30_000 });
    const log = readFileSync(join(work, "ud-cancel/logs/studio.log"), "utf8");
    check(log.split("ダウンロードします:").length === 3, "やり直しでは取り寄せ直しません（取り寄せは、やめた分と次の分の 2 回だけ）");
    await studio.evaluate("window.__liminaliaStudio = { ...window.__liminaliaStudio, flush: () => Promise.resolve() }");
    await app.close();
  }

  step("起動の少し後に知らせ、保存を済ませて入れ替え、起動し直す");
  const updated = installOld();
  const userData = join(work, "ud-update");
  let pid = "";
  {
    const app = await launch(exeOf(updated), userData);
    const studio = await openProject(app, project);
    let flushed = false;
    studio.on("console", (m) => {
      if (m.text() === "flush-called") flushed = true;
    });
    await studio.evaluate("{ const before = window.__liminaliaStudio.flush; window.__liminaliaStudio = { ...window.__liminaliaStudio, flush: () => { console.log('flush-called'); return before(); } }; }");
    const page = await updatePage(app);
    await heading(page, "新しいバージョンがあります");
    ok("メニューを押さなくても、起動の少し後に知らせました");
    redirects = "good"; // マニフェストと zip を正常リダイレクト経由で配信する
    const closed = new Promise<number | null>((r) => app.process().once("exit", (code) => r(code)));
    await page.click("#start");
    await closed;
    check(flushed, "閉じる前に制作画面の保存待ち（flush）を済ませました");
    await poll("新しい版に入れ替わりません", () => existsSync(exeOf(updated)) && versionOf(updated) === NEW);
    ok(`${updated} は ${NEW} になりました`);
    const log = join(userData, "logs/studio.log");
    await poll("起動し直したアプリの記録がありません", () => readFileSync(log, "utf8").includes(`Liminalia Studio ${NEW} を起動しました`), 60_000);
    ok(`起動し直しました（記録: Liminalia Studio ${NEW} を起動しました）`);
    await poll("入れ替えの結果を片づけません", () => readFileSync(log, "utf8").includes(`更新しました: ${OLD} → ${NEW}`) && !existsSync(join(userData, "updates")), 60_000);
    ok("入れ替えの結果を確かめて、取り寄せたものを片づけました");
    await poll("前のアプリと展開のフォルダが残っています", () => leftovers(installed).length === 0, 30_000);
    ok("前のアプリと展開のフォルダは残っていません");
    pid = await poll("起動し直したアプリのプロセスが見つかりません", () => spawnSync("pgrep", ["-f", exeOf(updated)], { encoding: "utf8" }).stdout.trim().split("\n")[0]);
    process.kill(Number(pid));
    await poll("起動し直したアプリが終わりません", () => spawnSync("pgrep", ["-f", exeOf(updated)], { encoding: "utf8" }).status !== 0, 30_000);
    execFileSync("codesign", ["--verify", "--deep", "--strict", updated]);
    ok("入れ替わったアプリの署名は崩れていません");
    redirects = "none";
  }

  step("入れ替わったアプリ（版の表示、最新の知らせ）");
  {
    // 更新再起動後のアプリは直前のプロジェクトセッションを記憶しているため、スタート画面でバージョン表記を確認できるよう session.json を削除してから起動する
    rmSync(join(userData, "session.json"), { force: true });
    const app = await launch(exeOf(updated), userData);
    const welcome = await poll("はじめの画面が開きません", () => app.windows().find((p) => p.url().includes("welcome.html")));
    await welcome.locator("#version", { hasText: NEW }).waitFor();
    await welcome.waitForTimeout(800);
    await welcome.screenshot({ path: join(shots, "7-updated-welcome.png") });
    ok(`はじめの画面の版は ${(await welcome.locator("#version").textContent()) ?? ""} です`);
    check(!(await welcome.evaluate("!!document.getElementById('help-mac').hidden")), "公証していない版なので、はじめて開くときの案内を残しています");
    await clickCheck(app);
    await poll("最新の知らせが出ません", async () => (await messages(app)).includes("最新バージョンです"));
    ok("「更新を確認」で最新の版だと知らせました");
    await app.close();
  }

  step("起動時に落ちる版を配っても、前の版へ戻る");
  {
    const zip = makeBrokenZip();
    served = { ...good, app: { ...good.app!, version: BROKEN, files: { [key]: { url: encodeURIComponent(basename(zip)), sha256: u.sha256File(zip), size: statSync(zip).size } } } };
    const installedApp = installOld();
    const ud = join(work, "ud-broken");
    const app = await launch(exeOf(installedApp), ud);
    await poll("はじめの画面が開きません", () => app.windows().find((p) => p.url().includes("welcome.html")));
    await clickCheck(app);
    const page = await updatePage(app);
    await heading(page, "新しいバージョンがあります");
    const closed = new Promise<void>((r) => app.process().once("exit", () => r()));
    await page.click("#start");
    await closed;
    await poll("壊れた版に入れ替わりません", () => existsSync(exeOf(installedApp)) && versionOf(installedApp) === BROKEN, 60_000);
    check(existsSync(join(installed, ".Liminalia Studio.old.app")), `${BROKEN} が起動するまで、前のアプリを残しています`);
    await poll("前の版へ戻りません", () => existsSync(exeOf(installedApp)) && versionOf(installedApp) === OLD, 120_000);
    ok(`目印が来ないので ${OLD} へ戻しました`);
    const log = join(ud, "logs/studio.log");
    await poll("前の版が起動し直して知らせません", () => readFileSync(log, "utf8").includes("入れ替えられませんでした（no-start"), 60_000);
    ok("戻した前の版が、起動できなかったことを知らせました");
    check(JSON.parse(readFileSync(join(ud, "updates/result.json"), "utf8")).code === "no-start", "結果は no-start です");
    check(leftovers(installed).length === 0, "前のアプリと展開のフォルダは残っていません");
    check(!existsSync(join(ud, "updates/pending.json")), "控えを片づけました");
    const again = await poll("戻した前の版のプロセスが見つかりません", () => spawnSync("pgrep", ["-f", exeOf(installedApp)], { encoding: "utf8" }).stdout.trim().split("\n")[0]);
    process.kill(Number(again));
    await poll("戻した前の版が終わりません", () => spawnSync("pgrep", ["-f", exeOf(installedApp)], { encoding: "utf8" }).status !== 0, 30_000);
    execFileSync("codesign", ["--verify", "--deep", "--strict", installedApp]);
    ok("戻した前のアプリの署名は崩れていません");
    rmSync(zip, { force: true });
    served = good;
  }

  step("入れ替えられなかったとき、次の起動で知らせる");
  {
    const installedApp = installOld();
    const ud = join(work, "ud-failed");
    const updates = join(ud, "updates");
    mkdirSync(updates, { recursive: true });
    const zip = join(updates, `Liminalia-Studio-${NEW}.zip`);
    writeFileSync(zip, "zip");
    writeFileSync(join(updates, "result.json"), '{"ok":false,"code":"replace"}\n');
    writeFileSync(join(updates, "pending.json"), JSON.stringify({ from: OLD, to: NEW, zip, staging: join(installed, ".liminalia-studio-update"), result: join(updates, "result.json") }));
    const app = await launch(exeOf(installedApp), ud);
    const text = await poll("入れ替えられなかった知らせが出ません", async () => {
      const m = await messages(app);
      return m.includes("更新できませんでした") ? m : null;
    }, 15_000);
    check(text.includes(`${OLD} のままです（replace）`) && text.includes(zip), "前の版のままであることと、取り寄せたファイルの場所を知らせました");
    await poll("控えが残っています", () => !existsSync(join(updates, "pending.json")), 5000);
    await app.close();

    // 新バージョンが起動失敗してロールバックされた場合、次回起動時にその旨がユーザーへ通知されることを確認
    writeFileSync(join(updates, "result.json"), '{"ok":false,"code":"no-start"}\n');
    writeFileSync(join(updates, "pending.json"), JSON.stringify({ from: OLD, to: BROKEN, zip, staging: join(installed, ".liminalia-studio-update"), result: join(updates, "result.json") }));
    const reopened = await launch(exeOf(installedApp), ud);
    const told = await poll("戻した知らせが出ません", async () => {
      const m = await messages(reopened);
      return m.includes("更新できませんでした") ? m : null;
    }, 15_000);
    check(told.includes(`${BROKEN} を起動できなかったので、前のバージョン ${OLD} に戻しました`), "起動できなかったので前の版に戻したことを知らせました");
    await reopened.close();
  }

  step("入れ替わったアプリで scripts/smoke.ts");
  served = good;
  await runSmoke({ executable: exeOf(updated), shots: join(shots, "smoke") });
}

let failed = false;
try {
  await main();
  console.log(`\n確かめ終わりました（画面写真: ${shots}）`);
} catch (e) {
  failed = true;
  console.error(`\n確かめに失敗しました: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(work, { recursive: true, force: true });
  if (!argv.includes("--keep") && !failed) for (const d of [OLD, NEW, "update-check"]) rmSync(join(OUT, d), { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
