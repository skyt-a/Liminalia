// キャラクター画面の追加フォーム・ID リネーム欄・立ち絵セット追加欄・表情差分名入力・顔枠座標編集における Enter / Esc / フォーカスアウト動作を検証するスクリプト。
//   npx tsx packages/studio/dev/verify-cast-edit.ts <結果出力先> [ポート（既定 5624）]
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// リポジトリルートはこのファイルのパスから解決する
const root = resolve(import.meta.dirname, "../../..");
// 他の verify スクリプトと同様、コマンドライン引数は <出力ディレクトリ> <ポート番号>
const port = Number(process.argv[3] ?? 5624);
const { chromium } = (await import(join(root, "node_modules/playwright-core/index.mjs"))) as typeof import("playwright-core");
const { findChromium } = (await import(join(root, "packages/cli/src/chromium.ts"))) as { findChromium(): string };
const url = `http://localhost:${port}/__liminalia/studio`;

const project = mkdtempSync(join(tmpdir(), "liminalia-check-cast-"));
cpSync(join(root, "templates/default"), project, { recursive: true });
const castPath = join(project, "cast.json");
{
  // 口パク用のフレーム配列を設定する（同一画像を2フレーム登録）
  const raw = JSON.parse(readFileSync(castPath, "utf8"));
  const normal = raw.cast["アカリ"].appearances["default"].variants["normal"];
  normal.lip = [normal.image, normal.image];
  writeFileSync(castPath, JSON.stringify(raw, null, 2));
}
const cast = () => JSON.parse(readFileSync(castPath, "utf8")) as { speakers: string[]; cast: Record<string, { speaker?: string; appearances: Record<string, { variants: Record<string, unknown> }> }> };

const server = spawn(process.execPath, [join(root, "packages/cli/bin/lim.mjs"), "studio", project, "--port", String(port)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
for (let i = 0; ; i++) {
  if (await fetch(url).then((r) => r.ok).catch(() => false)) break;
  if (i > 120) throw new Error("lim studio が起動しません");
  await new Promise((r) => setTimeout(r, 500));
}
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
const failures: string[] = [];
const errors: string[] = [];
const expect = (label: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(label);
};
async function until(cond: () => boolean | Promise<boolean>, ms = 8000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await cond()) return true;
  return cond();
}
const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
await context.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => (m.type() === "error" || /\[[A-Z_]{6,}\]/.test(m.text())) && !/favicon|404|409|autoplay/i.test(m.text()) && errors.push(m.text()));
await page.goto(url);
await page.waitForSelector(".cm-content", { state: "attached" });
await page.waitForTimeout(1500);
await page.keyboard.press("Control+4");
await page.waitForSelector(".chars-variant");

// キャラクター追加フォーム: Esc で閉じる、キャンセルボタンで閉じる、追加後に自動選択される
await page.locator(".chars-add").click();
expect("足す欄が開き、表示名の欄にフォーカス", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "表示名" || document.activeElement?.closest(".chars-add-form") !== null));
await page.keyboard.press("Escape");
expect("Esc で足す欄を閉じる", (await page.locator(".chars-add-form").count()) === 0 && (await page.locator(".chars-add").count()) === 1);
await page.locator(".chars-add").click();
await page.locator(".chars-add-form footer .ghost").click();
expect("取りやめで足す欄を閉じる", (await page.locator(".chars-add-form").count()) === 0);
await page.locator(".chars-add").click();
await page.locator(".chars-add-form input").first().fill("ミナ");
const hint = await page.locator(".chars-add-form input").nth(1).getAttribute("placeholder");
expect("ID の見本が出る", !!hint, hint);
await page.locator(".chars-add-form button[type=submit]").click();
expect("足したキャラクターを選ぶ", await until(async () => ((await page.locator(".chars-item.on .chars-name").textContent().catch(() => "")) ?? "") === hint));
expect("cast.json に足す", !!cast().cast[hint!]);
expect("足したら足す欄を閉じる", (await page.locator(".chars-add-form").count()) === 0);

// キャラクター ID リネーム欄: Esc・フォーカスアウトでキャンセル、Enter で確定
const castName = page.locator(".chars-field", { hasText: "キャラクター ID" }).first();
const renameCast = async () => castName.locator(".chars-rename").click();
await renameCast();
expect("名前を変える欄が出て、選ばれている", await page.evaluate(() => { const a = document.activeElement as HTMLInputElement | null; return a?.tagName === "INPUT" && a.selectionEnd! - a.selectionStart! === a.value.length && a.value.length > 0; }));
await page.keyboard.press("Escape");
await page.waitForTimeout(100);
expect("Esc で名前を変える欄を閉じる", (await castName.locator(".chars-rename").count()) === 1 && (await castName.locator("input").count()) === 0);
await renameCast();
await page.locator(".chars-who").click();
await page.waitForTimeout(100);
expect("欄の外で名前を変える欄を閉じる", (await castName.locator(".chars-rename").count()) === 1);
await renameCast();
await page.keyboard.type("mina2");
await page.keyboard.press("Enter");
expect("Enter で名前を変える", await until(() => !!cast().cast["mina2"]));
expect("変えた名前を選んだまま", await until(async () => ((await page.locator(".chars-item.on .chars-name").textContent().catch(() => "")) ?? "") === "mina2"));

// 立ち絵セット追加フォーム
await page.locator(".chars-sets .icon-btn").click();
expect("立ち絵セットの名前の欄にフォーカス", await page.evaluate(() => document.activeElement?.closest(".chars-sets") !== null && document.activeElement?.tagName === "INPUT"));
await page.keyboard.press("Escape");
await page.waitForTimeout(100);
expect("Esc で立ち絵セットの欄を閉じる", (await page.locator(".chars-sets .icon-btn").count()) === 1);
await page.locator(".chars-sets .icon-btn").click();
await page.keyboard.type("winter");
await page.keyboard.press("Enter");
expect("立ち絵セットを足して選ぶ", await until(async () => !!cast().cast["mina2"]?.appearances["winter"] && ((await page.locator(".chars-set[aria-selected=true]").textContent().catch(() => "")) ?? "") === "winter"));

// アカリの差分編集: 選択切替、差分名変更、口パク設定、顔枠の位置調整
await page.locator(".chars-list button", { hasText: "アカリ" }).first().click();
await page.waitForTimeout(300);
expect("人物を選び直すと、選んだ人物の印だけが付く", (await page.locator(".chars-item.on").count()) === 1 && ((await page.locator(".chars-item.on .chars-name").textContent()) ?? "") === "アカリ");
const tile = (name: string) => page.locator(".chars-variant", { has: page.locator(".chars-variant-name", { hasText: new RegExp(`^${name}$`) }) });
await tile("smile").click();
expect("差分を選ぶと印と口パクの欄", (await page.locator(".chars-variant.on").count()) === 1 && (await tile("smile").getAttribute("class"))!.includes("on") && (await page.locator(".chars-detail").count()) >= 1);
await tile("normal").click();
expect("ほかの差分へ印が移る", (await page.locator(".chars-variant.on").count()) === 1 && (await tile("normal").getAttribute("class"))!.includes("on"));
const detail = page.locator(".chars-detail").first();
await detail.locator(".chars-rename").click();
await page.keyboard.press("Escape");
await page.waitForTimeout(100);
expect("Esc で差分の名前の欄を閉じる", (await detail.locator(".chars-rename").count()) === 1);
await detail.locator(".chars-rename").click();
await page.locator(".chars-who").click();
await page.waitForTimeout(100);
expect("欄の外で差分の名前の欄を閉じる", (await detail.locator(".chars-rename").count()) === 1);
await tile("normal").click();
expect("同じ差分をもう一度押すと選びを外す", (await page.locator(".chars-variant.on").count()) === 0 && (await page.locator(".chars-detail").count()) === 0);
await page.locator(".chars-actions button", { hasText: "口パク" }).first().click();
expect("口パク・まばたきのボタンで基準の差分の欄", (await page.locator(".chars-detail").count()) >= 1);
expect("口パクのコマが二つ（同じ画像）", (await page.locator(".chars-detail .chars-frame").count()) === 2);
await page.locator(".chars-detail .chars-frame").nth(1).hover();
await page.locator(".chars-detail .chars-frame-del").nth(1).click();
const lipNow = () => ((cast().cast["アカリ"]!.appearances["default"]!.variants["normal"] as { lip?: string[] }).lip ?? []).length;
expect("コマを消す", await until(() => lipNow() === 1), lipNow());
expect("消したあとコマが一つ", await until(async () => (await page.locator(".chars-detail .chars-frame").count()) === 1));

const face = page.locator(".chars-face-edit");
await face.scrollIntoViewIfNeeded();
const before = await face.evaluate((el) => (el as HTMLElement).style.background);
const box = (await face.boundingBox())!;
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10, { steps: 5 });
await page.mouse.up();
const after = await face.evaluate((el) => (el as HTMLElement).style.background);
expect("顔の見本をドラッグで動かす", before !== after, { before, after });
const shared = join(project, ".liminalia/studio.json");
const shared2 = join(project, ".liminalia/shared.json");
expect("顔の位置を覚える", await until(() => [shared, shared2].some((p) => existsSync(p) && (JSON.parse(readFileSync(p, "utf8")) as { faces?: Record<string, unknown> }).faces?.["アカリ"] !== undefined)));
await page.waitForTimeout(500);
expect("覚えたら元に戻すを押せる", !(await page.locator(".chars-face-tools .ghost").isDisabled()));

// 並び順の切り替え、セリフ一覧タブ、立ち位置調整タブの確認
await page.locator(".chars-sort").selectOption("nameDesc");
await page.waitForTimeout(200);
const names = await page.locator(".chars-item .chars-name").allTextContents();
expect("名前の逆順に並べ替える", JSON.stringify(names) === JSON.stringify([...names].sort((a, b) => b.localeCompare(a, "ja"))), names);
await page.locator(".chars-bar .seg", { hasText: "台詞" }).click();
await page.waitForSelector(".says-row");
expect("台詞の欄", (await page.locator(".chars-body .says").count()) === 1);
await page.locator(".chars-bar .seg", { hasText: "位置" }).click();
expect("位置の欄に位置調整画面", await until(async () => (await page.locator(".chars-position .cast-frame").count()) === 1 && (await page.locator(".chars-body").isHidden())));
await page.locator(".chars-bar .seg", { hasText: "設定" }).click();
expect("設定に戻る", await until(async () => (await page.locator(".chars-body").isVisible()) && (await page.locator(".chars-box").count()) === 1));
await page.locator(".chars-bar .seg", { hasText: "位置" }).click();
await page.waitForTimeout(300);
expect("位置調整画面は一つのまま", (await page.locator(".cast-frame").count()) === 1);
await page.locator(".chars-bar .seg", { hasText: "設定" }).click();
await page.waitForTimeout(500);

expect("画面の誤りが無い", errors.length === 0, errors);
await browser.close();
server.kill();
rmSync(project, { recursive: true, force: true });
console.log(failures.length === 0 ? "\nすべて ok" : `\n失敗 ${failures.length} 件: ${failures.join(" / ")}`);
process.exit(0);
