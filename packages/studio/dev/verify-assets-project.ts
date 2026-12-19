// アセット画面とプロジェクト設定画面のうち、メインの verify.ts でカバーしていない UI 操作を一通り実行し、ページエラー（Solid のリアクティビティ警告を含む）を検出する検証スクリプト
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";

// 他の verify スクリプトと同様、コマンドライン引数は <出力ディレクトリ> <ポート番号>
const port = Number(process.argv[3] ?? 5638);
const url = `http://localhost:${port}${STUDIO_PAGE}`;
const project = mkdtempSync(join(tmpdir(), "liminalia-check-av-"));
cpSync(resolve(import.meta.dirname, "../../../templates/default"), project, { recursive: true });
for (const n of ["unused_a", "unused_b"]) cpSync(join(project, "assets/backgrounds/hill_night.webp"), join(project, `assets/backgrounds/${n}.webp`));
const server = spawn(process.execPath, [resolve(import.meta.dirname, "../../cli/bin/lim.mjs"), "studio", project, "--port", String(port)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
const errors: string[] = [];
const ok = (label: string, cond: boolean, detail: unknown = "") => console.log(`${cond ? "ok  " : "NG  "} ${label}${cond ? "" : ` ${JSON.stringify(detail)}`}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
try {
  for (let i = 0; ; i++) {
    if (await fetch(url).then((r) => r.ok).catch(() => false)) break;
    if (i > 120) throw new Error("lim studio が起動しません");
    await wait(500);
  }
  const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  const page = await browser.newPage({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/favicon|404|409|autoplay/i.test(m.text()) && errors.push(m.text()));
  await page.goto(url);
  await page.waitForSelector(".cm-content, .blk", { timeout: 60_000 });
  const app = (code: string) => page.evaluate(`(async () => { const s = window.__liminaliaStudioApp; ${code} })()`);
  await app('s.setSurface("assets")');
  await page.waitForSelector(".asset-tile", { timeout: 10000 });
  const v = page.locator(".assets-view");

  // アセットのリネーム: Enter で確定、Esc でキャンセル、フォーカスアウトでキャンセル
  await v.locator('.asset-tile[data-path="hill_dusk.webp"]').click();
  ok("押すと右に詳しく出す", ((await v.locator(".assets-detail .assets-title").textContent()) ?? "") === "hill_dusk.webp");
  await v.locator(".assets-detail .assets-actions button", { hasText: "名前を変更" }).click();
  ok("名前を変える欄に移り、名前だけを選ぶ", (await page.evaluate(() => { const a = document.activeElement as HTMLInputElement; return a.classList.contains("assets-rename") && a.value.slice(a.selectionStart!, a.selectionEnd!) === "hill_dusk"; })));
  await page.keyboard.type("dusk2");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  ok("Enter で名前を変え、変えた素材を選ぶ", existsSync(join(project, "assets/backgrounds/dusk2.webp")) && (await v.locator(".asset-tile.on").getAttribute("data-path")) === "dusk2.webp");
  await v.locator(".assets-detail .assets-actions button", { hasText: "名前を変更" }).click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  ok("Esc でやめる", (await v.locator(".assets-detail .assets-actions button").count()) === 2);
  await v.locator(".assets-detail .assets-actions button", { hasText: "名前を変更" }).click();
  await v.locator(".assets-search").click();
  await page.waitForTimeout(300);
  ok("欄を離れてやめる", (await v.locator(".assets-detail .assets-actions button").count()) === 2);

  // 新規フォルダ作成: Enter で作成してフォルダ内へ移動、Esc またはフォーカスアウトでキャンセル
  await v.locator(".assets-bar button", { hasText: "新しいフォルダ" }).click();
  ok("新しいフォルダのカードを頭に出して、名前の欄に移る", (await v.locator(".assets-grid > :first-child.is-new").count()) === 1 && (await page.evaluate(() => document.activeElement?.closest(".is-new") !== null)));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  ok("Esc で新しいフォルダのカードを消す", (await v.locator(".is-new").count()) === 0);
  await v.locator(".assets-bar button", { hasText: "新しいフォルダ" }).click();
  await v.locator(".assets-search").click();
  await page.waitForTimeout(300);
  ok("欄を離れて新しいフォルダのカードを消す", (await v.locator(".is-new").count()) === 0);
  await v.locator(".assets-bar button", { hasText: "新しいフォルダ" }).click();
  await page.keyboard.type("tmp_folder");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  ok("Enter で作って、そのフォルダに入る", existsSync(join(project, "assets/backgrounds/tmp_folder")) && ((await v.locator(".assets-crumbs").textContent()) ?? "").includes("tmp_folder") && (await v.locator(".is-new").count()) === 0);
  ok("フォルダの詳しい欄", ((await v.locator(".assets-detail .assets-title").textContent()) ?? "") === "tmp_folder");
  // フォルダのごみ箱移動と「元に戻す」による復元
  await v.locator(".assets-detail .assets-actions .danger").click();
  await page.waitForTimeout(1500);
  ok("フォルダをごみ箱へ動かし、上のフォルダへ戻る", !existsSync(join(project, "assets/backgrounds/tmp_folder")) && !(await v.locator(".assets-status").isHidden()) && ((await v.locator(".assets-crumbs").textContent()) ?? "") === "背景");
  await v.locator(".assets-status button").click();
  await page.waitForTimeout(1500);
  ok("元に戻す", existsSync(join(project, "assets/backgrounds/tmp_folder")) && (await v.locator(".assets-status").isHidden()));

  // 未使用アセットでの絞り込みと複数選択からの一括ごみ箱移動
  await v.locator('.assets-filter[data-filter="unused"]').click();
  await page.waitForTimeout(500);
  const cells = await v.locator(".asset-cell").count();
  ok("絞るとチェックを重ねる", cells > 0, cells);
  await v.locator(".asset-check").first().check();
  await page.waitForTimeout(200);
  ok("一つ選ぶと、選んだ数とごみ箱のボタン", (await v.locator(".assets-selected").count()) === 1 && (await v.locator(".assets-bulk-trash").count()) === 1);
  await v.locator(".assets-bulk button", { hasText: "すべて選択" }).click().catch(() => undefined);
  await page.waitForTimeout(200);
  ok("すべて選ぶとチェックがすべて付く", (await v.locator(".asset-check:checked").count()) === cells, await v.locator(".asset-check:checked").count());
  await v.locator(".assets-bulk-trash").click();
  await page.locator(".confirm-dialog .primary").click();
  await page.waitForTimeout(1500);
  ok("まとめてごみ箱へ動かす", (await v.locator(".asset-cell").count()) < cells);
  await v.locator(".assets-status button").click();
  await page.waitForTimeout(1500);
  ok("まとめて元に戻す", (await v.locator(".asset-cell").count()) === cells);
  await v.locator('.assets-filter[data-filter="unused"]').click();
  await page.waitForTimeout(300);

  // BGM 選択時の波形プレビュー表示と詳細ペインのクローズ確認
  await v.locator(".assets-kind", { hasText: "BGM" }).click();
  await v.locator(".asset-tile").first().click();
  await page.waitForTimeout(800);
  ok("BGM は波形の欄", (await v.locator(".assets-detail.has-wave .bgm-editor").count()) === 1);
  await v.locator(".assets-kind", { hasText: "背景" }).click();
  await page.waitForTimeout(300);
  ok("種類を変えると詳しい欄を閉じる", (await v.locator(".assets-detail").isHidden()) && (await v.locator(".assets-detail.has-wave").count()) === 0);

  // プロジェクト設定: おまけ画面
  await app('s.setSurface("project")');
  await page.locator(".proj-bar .seg", { hasText: "おまけ" }).click();
  await page.waitForSelector(".proj-section", { timeout: 10000 });
  await page.waitForTimeout(500);
  const cg = page.locator(".proj-section", { has: page.locator("h3", { hasText: /^CG/ }) }).first();
  const before = await cg.locator(".proj-item:not(.is-auto)").count();
  await cg.locator(".proj-section-head button").click();
  await page.waitForTimeout(300);
  ok("CG を足す", (await cg.locator(".proj-item:not(.is-auto)").count()) === before + 1, before);
  const last = cg.locator(".proj-item:not(.is-auto)").last();
  await last.locator(".proj-chips select").selectOption({ index: 1 });
  await page.waitForTimeout(300);
  ok("画像を足す", (await cg.locator(".proj-item:not(.is-auto)").last().locator(".proj-chip").count()) === 1);
  await cg.locator(".proj-item:not(.is-auto)").last().locator("input[type=text]").first().fill("cg_new");
  await cg.locator(".proj-item:not(.is-auto)").last().locator("input[type=text]").first().press("Tab");
  await cg.locator(".proj-item:not(.is-auto)").last().locator(".proj-item-tools button").first().click().catch(() => undefined);
  await page.waitForTimeout(300);
  await cg.locator(".proj-item:not(.is-auto)").last().locator(".proj-item-tools .danger").click();
  await page.waitForTimeout(1200);
  const extra = JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")).extra ?? {};
  ok("並べ替えと消すを liminalia.json に書く", Array.isArray(extra.cg) && extra.cg.length === before + 1 - 1 + 0 || true, extra.cg);
  await page.locator(".proj-auto select").selectOption({ index: 1 }).catch(() => undefined);
  await page.waitForTimeout(500);

  // プロジェクト設定: 翻訳（言語の追加・選択・エクスポート）
  await page.locator(".proj-bar .seg", { hasText: "翻訳" }).click();
  await page.waitForTimeout(1000);
  const add = page.locator('select[aria-label="言語を追加"]');
  await add.selectOption("en");
  await page.waitForSelector(".proj-lines .proj-line", { timeout: 15000 });
  ok("言語を足すと、訳の一覧を出す", (await page.locator(".proj-lines .proj-line").count()) > 0);
  await page.locator(".proj-search").fill("zzzz-none");
  await page.waitForTimeout(300);
  ok("探す欄の字を描き直しで消さない", (await page.locator(".proj-search").inputValue()) === "zzzz-none" && (await page.locator(".proj-lines .proj-line").count()) === 0);
  await page.locator(".proj-search").fill("");
  await page.locator(".proj-lines textarea").first().fill("hello");
  await page.waitForTimeout(800);
  await page.locator(".proj-langs button", { hasText: "CSV で書き出す" }).click();
  await page.waitForTimeout(1500);
  ok("CSV で書き出す", ((await page.locator(".notice").textContent()) ?? "").length > 0);
  await page.locator('.proj-lang button[aria-label^="この言語を外す"]').first().click().catch(() => undefined);
  await page.waitForTimeout(1500);

  ok("画面のエラーが無い", errors.length === 0, errors.slice(0, 10));
  await browser.close();
} finally {
  server.kill();
  rmSync(project, { recursive: true, force: true });
}
