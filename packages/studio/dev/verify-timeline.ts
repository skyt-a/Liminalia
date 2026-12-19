/** プレビューペインのポップアウト・端末プレビュー切替・スクリーンショット状態表示、およびタイムライン画面のドラッグ編集・キーボード操作・再生プレビューを検証するスクリプト。 */
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";

// 他の verify スクリプトと同様、コマンドライン引数は <出力ディレクトリ> <ポート番号>
const port = Number(process.argv[3] ?? 5629);
const url = `http://localhost:${port}${STUDIO_PAGE}`;
const project = mkdtempSync(join(tmpdir(), "liminalia-k-"));
cpSync(resolve(import.meta.dirname, "../../../templates/default"), project, { recursive: true });
const server = spawn(process.execPath, [resolve(import.meta.dirname, "../../cli/bin/lim.mjs"), "studio", project, "--port", String(port)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
process.on("exit", () => {
  server.kill();
  rmSync(project, { recursive: true, force: true });
});
for (let i = 0; ; i++) {
  if (await fetch(url).then((r) => r.ok).catch(() => false)) break;
  if (i > 120) throw new Error("起動しない");
  await new Promise((r) => setTimeout(r, 500));
}
const ok = (name: string, cond: boolean, detail: unknown = "") => console.log(`${cond ? "OK  " : "NG  "} ${name}${!cond && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
await context.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1")`);
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/favicon|404|409|autoplay|ERR_FAILED/i.test(m.text()) && errors.push(m.text()));
await page.goto(url);
await page.waitForSelector(".cm-content", { state: "attached" });
await page.waitForTimeout(1500);
const app = <T>(code: string) => page.evaluate(`(() => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`) as Promise<T>;
const text = () => app<string>("return ed.text()");
const line = async (n: number) => (await text()).split("\n")[n - 1];

// ---- シナリオ画面右ペインのプレビューコントロール ----
await app("return s.open('start', 23)");
await page.waitForTimeout(1500);
const btn = (a: string) => page.locator(`.right .stage .stage-btn.stage-${a}`);
ok("舞台: 一時停止のボタンに名前と吹き出し", (await btn("pause").getAttribute("aria-label")) === "一時停止" && ((await btn("pause").getAttribute("data-tooltip")) ?? "").startsWith("一時停止\n"), await btn("pause").evaluate((e) => e.outerHTML));
ok("舞台: 追従のボタンに中身", (await btn("follow").locator("svg.icon-cursorSync").count()) === 1);
ok("舞台: 大きくするボタンは見出しにあり、panel-tool が付く", (await page.locator(".stage-btn.stage-large.panel-tool").count()) === 1 && ((await page.locator(".stage-btn.stage-large").textContent()) ?? "").length > 0);
ok("舞台: 画面写真のボタン", (await btn("shot").getAttribute("aria-label")) !== null && (await btn("shot").getAttribute("aria-busy")) === null);
ok("舞台: 操作の行の入れ物に画面の部品が入る", (await page.locator(".stage-controls-slot .stage-lang").count()) === 1);
console.log("controls:", await page.locator(".right .stage .stage-controls").evaluate((e) => [...e.children].map((c) => c.className).join(" | ")));
console.log("box:", await page.locator(".right .stage .stage-box").evaluate((e) => [...e.children].map((c) => `${c.tagName}.${c.className}${(c as HTMLElement).hidden ? "[hidden]" : ""}`).join(" | ")));
// 別ウィンドウ（ポップアウト）表示と元のペインへの復帰
const [popup] = await Promise.all([context.waitForEvent("page"), btn("popout").click()]);
await page.waitForTimeout(800);
ok("別ウィンドウ: 断り書きが出て、全画面のボタンが隠れる", (await page.locator(".right .stage-away").isVisible()) && (await btn("fullscreen").isHidden()) && (await btn("popout").getAttribute("aria-pressed")) === "true");
await page.locator(".right .stage-away").getByRole("button", { name: "ここに戻す" }).click();
await page.waitForTimeout(800);
ok("別ウィンドウ: 戻すと閉じて欄に戻る", popup.isClosed() && (await page.locator(".right .stage-away").isHidden()) && (await btn("fullscreen").isVisible()) && (await btn("popout").getAttribute("aria-pressed")) === "false");
// 端末サイズ（画面比率・向き）の切り替え
await page.locator(".right .stage-device").selectOption("phone-portrait");
await page.waitForTimeout(1500);
ok("端末: スマホ縦に替わる", (await page.locator(".right .stage-box").getAttribute("data-device")) === "phone-portrait" && (await page.locator(".right .stage-device").inputValue()) === "phone-portrait");
await page.locator(".right .stage-device").selectOption("pc-landscape");
await page.waitForTimeout(1500);
ok("端末: 戻す", (await page.locator(".right .stage-box").getAttribute("data-device")) === "pc-landscape");
// スクリーンショット撮影中のビジー状態（ボタン無効化と aria-busy）
await app("s.stage.setShotBusy(true)");
ok("画面写真: 撮っている間は押せない", (await btn("shot").isDisabled()) && (await btn("shot").getAttribute("aria-busy")) === "true");
await app("s.stage.setShotBusy(false)");
ok("画面写真: 戻る", !(await btn("shot").isDisabled()) && (await btn("shot").getAttribute("aria-busy")) === "false");

// ---- タイムライン画面 ----
await app("s.setSurface('timeline')");
await page.waitForTimeout(2000);
ok("タイムライン: 帯が出る", (await page.locator(".tl-blk.is-editable[data-line=\"21\"]").count()) === 1);
ok("タイムライン: 場所の表示", ((await page.locator(".tl-where .tl-where-at").textContent()) ?? "").includes("start.lim"));
ok("タイムライン: プレビューの欄が入る", (await page.locator(".tl-stage .stage .stage-frame").count()) === 1);
ok("タイムライン: 追従と大きくのボタンは中身が無い", (await page.locator(".tl-stage .stage-follow").evaluate((e) => e.childNodes.length === 0 && !e.hasAttribute("aria-label"))));
const blk = page.locator(".tl-blk.is-editable[data-line=\"21\"]");
await blk.click();
await page.waitForTimeout(300);
ok("タイムライン: 選ぶと印と詳細", (await blk.evaluate((e) => e.classList.contains("on"))) && (await page.locator(".tl-details .tl-detail-head").count()) === 1 && (await page.locator(".tl-details .tl-length").inputValue()) === "1500ms");
// クリップ右端のハンドルをドラッグして再生時間（time=）を変更する
const before21 = await line(21);
const h = (await blk.locator(".tl-handle").boundingBox())!;
await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
await page.mouse.down();
for (let i = 1; i <= 10; i++) {
  await page.mouse.move(h.x + h.width / 2 + i * 8, h.y + h.height / 2);
  await page.waitForTimeout(16);
}
ok("引く: 読み値と引いている印", (await page.locator(".tl-blk.is-dragging .tl-readout").count()) === 1);
await page.mouse.up();
await page.waitForTimeout(600);
const after21 = await line(21);
ok("引く: 長さを書き換える", before21 !== after21 && /@mask-off time=/.test(after21!), { before21, after21 });
ok("引く: 離すと描き直す（引いている印が残らない）", (await page.locator(".tl-blk.is-dragging, .tl-readout").count()) === 0);
// クリップ本体をドラッグして開始タイミングを遅らせる（直前に @wait 行が自動挿入される）
const blk22 = page.locator(".tl-blk.is-editable[data-line=\"22\"]");
const b = (await blk22.boundingBox())!;
const linesBefore = (await text()).split("\n").length;
await page.mouse.move(b.x + 4, b.y + b.height / 2);
await page.mouse.down();
for (let i = 1; i <= 10; i++) {
  await page.mouse.move(b.x + 4 + i * 6, b.y + b.height / 2);
  await page.waitForTimeout(16);
}
await page.mouse.up();
await page.waitForTimeout(600);
ok("引く: 開始を動かすと @wait が増える", (await text()).split("\n").length === linesBefore + 1 && /@wait/.test(await text()), (await text()).split("\n").slice(18, 26));
// 矢印キーによる開始タイミング調整
const sel = page.locator(".tl-blk.on");
ok("矢印: 動かした帯が選ばれたまま", (await sel.count()) === 1, await sel.count());
const t0 = await text();
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(400);
ok("矢印: → で開始を遅らせる", (await text()) !== t0);
// 詳細パネルの長さ入力欄からの直接編集
const blk21 = page.locator(".tl-blk.is-editable[data-line=\"21\"]");
await blk21.click();
await page.waitForTimeout(300);
await page.locator(".tl-details .tl-length").fill("2s");
await page.locator(".tl-details .tl-length").press("Enter");
await page.waitForTimeout(500);
ok("長さの欄: 2s を書く", /@mask-off time=2s/.test((await line(21)) ?? ""), await line(21));
ok("長さの欄: 描き直したあとも 2s", (await page.locator(".tl-details .tl-length").inputValue()) === "2s");
// 「完了を待つ」（wait）チェックボックスの切り替え
const blkWin = page.locator(".tl-blk.is-editable[data-line=\"22\"], .tl-blk.is-editable[data-line=\"23\"]").first();
await blkWin.click();
await page.waitForTimeout(300);
const check = page.locator(".tl-details .tl-check input");
if ((await check.count()) === 1) {
  const t1 = await text();
  await check.click();
  await page.waitForTimeout(400);
  ok("待つ: チェックで書き換える", (await text()) !== t1);
} else console.log("待つのチェックが無い帯");
// タイムラインの時間軸ズーム（拡大）
const w0 = await page.locator(".tl-lanes").evaluate((e) => e.getBoundingClientRect().width);
await page.locator(".tl-bar button", { hasText: "拡大" }).click().catch(() => undefined);
await page.waitForTimeout(300);
const w1 = await page.locator(".tl-lanes").evaluate((e) => e.getBoundingClientRect().width);
ok("拡大: 帯が広くなる", w1 > w0, { w0, w1 });
// 再生プレビューとプレイヘッド表示
await page.locator(".tl-play").click();
await page.waitForTimeout(500);
ok("再生: 印が出る", await page.locator(".tl-playhead").isVisible());
await page.waitForTimeout(5000);
ok("再生: 終わると印が隠れる", await page.locator(".tl-playhead").isHidden());
// 「次のページ」への移動ボタン
const at0 = await page.locator(".tl-where-at").textContent();
await page.locator(".tl-next").click();
await page.waitForTimeout(500);
ok("次のページ", (await page.locator(".tl-where-at").textContent()) !== at0);
await page.screenshot({ path: join(process.argv[2] ?? tmpdir(), "k-timeline.png") });
ok("画面にエラーが出ない", errors.length === 0, errors);
await browser.close();
void readFileSync;
process.exit(0);
