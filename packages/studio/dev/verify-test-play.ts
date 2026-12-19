/**
 * テストプレイ画面と Studio 画面の双方向連携を lim studio 開発サーバー上で検証するスクリプト（デスクトップ版 IPC は packages/studio-desktop 側で単体テスト）。
 *   npx tsx packages/studio/dev/verify-test-play.ts [スクリーンショット保存先]
 * - シナリオ編集時にテストプレイ画面へ「シナリオが変わりました」「この場所から読み直す」バナーが表示され、⇧R またはボタン押下で現在ページからホットリロードされること
 * - ⇧E またはメニューの「このページをシナリオで開く」で Studio 側が該当行へジャンプし（WebSocket 経由）、Studio 未起動時はその旨を通知すること
 * - ランタイム警告がテストプレイ右上のバッジと Studio チェック画面の「テストプレイで出たもの」双方に表示されること
 * - タイトル画面待機中はシナリオ変更バナーを表示しないこと
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProject } from "@liminalia/project";
import { chromium, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { startPlayerServer } from "../../cli/src/web.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";

const shots = resolve(process.argv[2] ?? join(tmpdir(), "liminalia-verify-test-play"));
mkdirSync(shots, { recursive: true });
const project = mkdtempSync(join(tmpdir(), "liminalia-verify-test-play-"));
cpSync(resolve(import.meta.dirname, "../../../templates/default"), project, { recursive: true });
const tp = join(project, "scenario", "tp.lim");
const SCRIPT = ["# tp", "@bg hill_dusk.webp", "　一ページ目。", "@open-screen nowhere_screen", "　二ページ目。もとの文。", "　三ページ目。"].join("\n");
writeFileSync(tp, SCRIPT);

const { server, url: playerUrl } = await startPlayerServer(loadProject(project), 0, true);
const base = playerUrl.replace(/\/$/, "");
const results: string[] = [];
const ok = (name: string, cond: boolean, detail: unknown = "") => {
  const line = `${cond ? "OK  " : "NG  "} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`;
  results.push(line);
  console.log(line);
};
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });

const watch = (page: Page) => {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/favicon|404|409|autoplay|ERR_FAILED/i.test(m.text()) && errors.push(m.text()));
};
const shown = (page: Page) => page.evaluate(() => document.querySelector(".message .text")?.textContent ?? "");
/** メッセージ欄に needle が表示されるまでクリック送りする（タイプライター表示途中の場合は1回目のクリックで全文即時表示になる）。 */
const advanceTo = async (page: Page, needle: string) => {
  for (let i = 0; i < 6; i++) {
    if ((await shown(page)).includes(needle)) return true;
    await page.keyboard.press("Enter");
    await page.waitForTimeout(600);
  }
  return (await shown(page)).includes(needle);
};
const waitText = async (page: Page, needle: string, ms = 15_000) => {
  try {
    await page.waitForFunction((n) => (document.querySelector(".message .text")?.textContent ?? "").includes(n), needle, { timeout: ms });
    return true;
  } catch {
    return false;
  }
};

try {
  const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem("liminalia.studio.tourDone", "1");
  });
  // Studio 画面タブを開く
  const studio = await context.newPage();
  watch(studio);
  await studio.goto(`${base}${STUDIO_PAGE}`);
  await studio.waitForSelector(".cm-content", { state: "attached" });
  await studio.waitForTimeout(1500);
  const studioApp = <T>(code: string) => studio.evaluate(`(() => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`) as Promise<T>;

  // テストプレイ画面タブを開く（Studio の「テストプレイ」ボタンと同じ ?play=1 に開始位置を指定）
  const play = await context.newPage();
  await play.setViewportSize({ width: 1280, height: 720 });
  watch(play);
  await play.goto(`${base}/?play=1&start=tp`);
  await play.locator(".layer.start").click();
  ok("テストプレイ: 一ページ目が出る", await waitText(play, "一ページ目"));
  ok("テストプレイ: 二ページ目へ進む", await advanceTo(play, "もとの文"));

  // ランタイム警告（未定義画面への @open-screen）がテストプレイ右上バッジと Studio のチェック画面に反映されることを確認する
  await play.waitForTimeout(500);
  const entry = (await play.locator(".lm-play-dev-count").textContent()) ?? "";
  ok("実行時の問題をテストプレイの右上に数で出す", entry === "警告 1", entry);
  await play.screenshot({ path: join(shots, "play-warning.png") });
  await studio.locator(".tabs-main .tab", { hasText: "チェック" }).first().click();
  await studio.waitForTimeout(800);
  const pill = studio.locator('.check-pill[data-category="testplay"]');
  ok("制作画面のチェックに「テストプレイで出たもの」の分類が出る", (await pill.count()) === 1 && ((await pill.textContent()) ?? "").includes("テストプレイで出たもの"), (await pill.textContent().catch(() => "")) ?? "");
  await pill.click();
  await studio.waitForTimeout(300);
  const rows = await studio.locator(".check-problems .diag").allTextContents();
  ok("分類で絞ると、テストプレイで出た問題だけが並ぶ", rows.length === 1 && rows[0]!.includes("nowhere_screen") && rows[0]!.includes("tp.lim 4"), rows);
  await studio.screenshot({ path: join(shots, "studio-check-testplay.png") });
  // チェックタブの件数バッジを取得する（メインタブ群にはフローチャートや AI タブにもバッジがあるためテキストで特定）
  const badge = (await studio.locator(".tabs-main .tab", { hasText: "チェック" }).locator(".badge").textContent()) ?? "";
  ok("点検のタブの数にも入る", Number(badge) >= 1, badge);
  await pill.click();

  // シナリオを更新 → 変更通知バナー表示 → ⇧R で現在ページから再読み込み
  writeFileSync(tp, SCRIPT.replace("もとの文", "直した文"));
  let banner = false;
  try {
    await play.waitForSelector(".lm-play-dev-banner", { timeout: 10_000 });
    banner = true;
  } catch {
    // タイムアウト時は banner = false のまま後続のアサーションで失敗として記録する
  }
  ok("シナリオを直すと、テストプレイに「シナリオが変わりました」と「この場所から読み直す」が出る", banner && ((await play.locator(".lm-play-dev-banner").textContent()) ?? "").includes("この場所から読み直す"));
  await play.screenshot({ path: join(shots, "play-changed.png") });
  ok("読み直す前は、前の台本のまま", (await shown(play)).includes("もとの文"));
  const logBefore = await play.evaluate(() => window.__liminalia!.system.backlog?.length ?? 0);
  await play.keyboard.press("Shift+R");
  ok("⇧R で今のページから読み直し、直した文が出る", await waitText(play, "直した文"));
  ok("読み直したあとは知らせを閉じる", (await play.locator(".lm-play-dev-banner").count()) === 0);
  const logAfter = await play.evaluate(() => window.__liminalia!.system.backlog?.length ?? 0);
  ok("履歴（バックログ）は引き継ぐ", logAfter >= logBefore && logAfter >= 1, { logBefore, logAfter });
  await play.screenshot({ path: join(shots, "play-reloaded.png") });

  // バナー内の「この場所から読み直す」ボタンクリックによる再読み込み
  writeFileSync(tp, SCRIPT.replace("もとの文", "二度目に直した文"));
  await play.waitForSelector(".lm-play-dev-banner", { timeout: 10_000 }).catch(() => undefined);
  await play.locator(".lm-play-dev-banner button.is-primary").click();
  ok("知らせの「この場所から読み直す」でも読み直す", await waitText(play, "二度目に直した文"));

  // ⇧E ショートカットで現在表示中のページに対応するシナリオ行を Studio 側で開く
  await studio.locator(".tab", { hasText: "シナリオ" }).first().click();
  await studio.waitForTimeout(500);
  await play.bringToFront();
  await play.keyboard.press("Shift+E");
  await studio.waitForTimeout(1500);
  const at = await studioApp<{ file: string | null; line: number }>("return { file: s.debug.file, line: ed.cursorLine() }");
  ok("⇧E で今のページの行を制作画面で開く", at.file === "tp" && at.line === 5, at);
  await studio.screenshot({ path: join(shots, "studio-opened.png") });

  // 右上の開発メニューからシナリオ該当行およびランタイム警告発生行を Studio で開く
  await studioApp("ed.gotoLine(1)");
  await play.locator(".lm-play-dev-entry").click();
  await play.waitForTimeout(200);
  await play.screenshot({ path: join(shots, "play-menu.png") });
  const items = await play.locator(".lm-play-dev-menu > button").allTextContents();
  ok("右上のメニューに「コメントを追加」「この場所から読み直す」「このページをシナリオで開く」「コメントの一覧を Studio で開く」と問題の一覧", items.join("|") === "コメントを追加M|この場所から読み直す⇧R|このページをシナリオで開く⇧E|コメントの一覧を Studio で開く" && (await play.locator(".lm-play-dev-problems button").count()) === 1, items);
  await play.locator(".lm-play-dev-menu > button", { hasText: "このページをシナリオで開く" }).click();
  await studio.waitForTimeout(1200);
  ok("メニューの「このページをシナリオで開く」でも開く", (await studioApp<number>("return ed.cursorLine()")) === 5);
  await play.locator(".lm-play-dev-entry").click();
  await play.locator(".lm-play-dev-problems button").click();
  await studio.waitForTimeout(1200);
  ok("問題の行を押すと、その行を制作画面で開く", (await studioApp<number>("return ed.cursorLine()")) === 4);

  // Studio タブを閉じた状態で ⇧E を押すと、Studio が開いていない旨の案内バナーを表示する
  await studio.close();
  await play.keyboard.press("Shift+E");
  let missing = "";
  try {
    await play.waitForSelector(".lm-play-dev-banner", { timeout: 4000 });
    missing = (await play.locator(".lm-play-dev-banner").textContent()) ?? "";
  } catch {
    // タイムアウト時は空文字列のまま後続のアサーションで失敗として記録する
  }
  ok("制作画面が開いていなければ、テストプレイにそう知らせる", missing.includes("Studio が開いていません"), missing);

  // タイトル画面表示中はシナリオ変更バナーを出さない（新規プレイ開始時に最新シナリオが読み込まれるため）
  const title = await context.newPage();
  watch(title);
  await title.goto(`${base}/?play=1`);
  await title.locator(".layer.start").click().catch(() => undefined);
  await title.waitForTimeout(1500);
  writeFileSync(tp, SCRIPT);
  await title.waitForTimeout(2500);
  ok("タイトルではシナリオが変わっても知らせない", (await title.locator(".lm-play-dev-banner").count()) === 0);

  // テストプレイ開発用オーバーレイ（play-dev.ts）が開発サーバー接続時のみ動的 import され、配布ビルドに含まれないことを確認する
  const main = readFileSync(resolve(import.meta.dirname, "../../web/src/main.ts"), "utf8");
  ok("テストプレイの道具は開発サーバーのときだけ読む", /if \(import\.meta\.hot && !studio && !uiPreview\) \{\s*const hot = import\.meta\.hot;\s*void import\("\.\/play-dev\.ts"\)/.test(main));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
  console.log(results.at(-1));
} finally {
  await browser.close();
  await server.close();
  rmSync(project, { recursive: true, force: true });
}
if (errors.length) console.log(`画面のエラー:\n${errors.join("\n")}`);
console.log(`スクリーンショット: ${shots}`);
process.exit(0);
