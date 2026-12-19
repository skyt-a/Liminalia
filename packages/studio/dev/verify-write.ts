/**
 * 執筆支援機能（⌘K クイック検索とコマンド実行、顔サムネイル一覧からの表情選択、ルビ一括・選択付与、シーン本文テキストのコピー、
 * プロジェクト単位のお気に入りパーツ、目標文字数と進捗、行ブックマーク、分割エディタ表示、複数ファイルタブ）を lim studio 実画面で検証する。
 *   npx tsx packages/studio/dev/verify-write.ts <スクリーンショット保存先> [ポート（既定 5341）]
 * デフォルトテンプレートを一時ディレクトリにコピーし、用語集（extra.glossary）を追加して起動する。
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";

const shots = resolve(process.argv[2] ?? join(tmpdir(), "liminalia-verify-write"));
mkdirSync(shots, { recursive: true });
const port = Number(process.argv[3] ?? 5341);
const base = `http://localhost:${port}`;
const url = `${base}${STUDIO_PAGE}`;

const project = mkdtempSync(join(tmpdir(), "liminalia-verify-write-"));
cpSync(resolve(import.meta.dirname, "../../../templates/default"), project, { recursive: true });
const scenario = join(project, "scenario");
{
  const configPath = join(project, "liminalia.json");
  const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
  config.extra = { glossary: [{ id: "meteor", term: "流星群", reading: "りゅうせいぐん", description: "流れ星の群れ" }, { id: "tenmon", term: "天文台", reading: "てんもんだい", description: "星を見る建物" }] };
  writeFileSync(configPath, JSON.stringify(config, null, 2));
}
const disk = (file: string) => readFileSync(join(scenario, `${file}.lim`), "utf8");
const studioState = () => {
  const path = join(project, ".liminalia/studio.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
};

if (await fetch(url).then((r) => r.ok).catch(() => false)) throw new Error(`ポート ${port} はほかで使われています。止めてから流してください`);
const server = spawn(process.execPath, [resolve(import.meta.dirname, "../../cli/bin/lim.mjs"), "studio", project, "--port", String(port)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
const stop = () => {
  server.kill();
  rmSync(project, { recursive: true, force: true });
};
process.on("exit", stop);
for (let i = 0; ; i++) {
  const up = await fetch(url).then((r) => r.ok).catch(() => false);
  if (up) break;
  if (i > 120) throw new Error("lim studio が起動しません");
  await new Promise((r) => setTimeout(r, 500));
}

const results: string[] = [];
const ok = (name: string, cond: boolean, detail: unknown = "") => {
  const line = `${cond ? "OK  " : "NG  "} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`;
  results.push(line);
  console.log(line);
};
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function open(init = ""): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  await context.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1"); ${init}`);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/favicon|404|409|autoplay|ERR_FAILED/i.test(m.text()) && errors.push(m.text()));
  await page.goto(url);
  await page.waitForSelector(".cm-content", { state: "attached" });
  await page.waitForTimeout(1500);
  return { context, page };
}
const app = <T>(page: Page, code: string) => page.evaluate(`(() => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`) as Promise<T>;
const goto = async (page: Page, line: number) => {
  await app(page, `ed.gotoLine(${line})`);
  await page.waitForTimeout(500);
};
const where = (page: Page) => app<{ file: string | null; line: number }>(page, "return { file: s.debug.file, line: ed.cursorLine() }");
const text = (page: Page) => app<string>(page, "return ed.text()");
const lineOf = async (page: Page, needle: string) => (await text(page)).split("\n").findIndex((l) => l.includes(needle)) + 1;
/** 指定行番号のガターを右クリックして行コンテキストメニューを開く（あらかじめ対象行へ移動してから呼び出す）。 */
const lineMenu = async (page: Page, line: number) => {
  await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${line}$`) }).click({ button: "right" });
  await page.locator(".ctx-menu").waitFor();
};
const pick = async (page: Page, label: string) => {
  await page.locator(".ctx-menu .ctx-item", { hasText: label }).first().click();
};
const quick = async (page: Page, query: string) => {
  await page.keyboard.press(`${MOD}+KeyK`);
  await page.locator(".quick-input").fill(query);
  await page.waitForTimeout(200);
};

// ---- ⌘K クイックパレット: シーン・テキスト検索とコマンド実行 ----
{
  const { context, page } = await open();
  await quick(page, "あかり");
  const kinds = await page.locator(".quick-list li .quick-kind").allTextContents();
  ok("⌘K: ひらがなでキャラクター（アカリ）が見つかる", kinds.includes("キャラクター"), kinds);
  await page.screenshot({ path: join(shots, "palette-cast.png") });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  ok("⌘K: キャラクターを選ぶとキャラクターの画面を開く", (await page.locator(".tab.on, .proj.on").first().textContent())?.includes("キャラクター") ?? false);
  await quick(page, "hill_night");
  await page.screenshot({ path: join(shots, "palette-asset.png") });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1200);
  ok("⌘K: 素材を選ぶと素材の画面でその素材を選ぶ", (await page.locator(".asset-tile.on, .asset-tile[aria-selected=true], .asset-tile.is-selected").count()) > 0 || (await page.locator(".assets-detail").textContent())?.includes("hill_night") === true);
  await quick(page, "looked");
  await page.waitForTimeout(800);
  const vars = await page.locator(".quick-list li .quick-label").allTextContents();
  ok("⌘K: 変数が見つかる", vars.includes("game.looked"), vars);
  await page.keyboard.press("Escape");
  await quick(page, "このファイルの中を検索");
  const action = await page.locator(".quick-list li.on .quick-label").textContent();
  ok("⌘K: 操作が見つかる（このファイルの中を検索）", action === "このファイルの中を検索", action);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  ok("⌘K: 操作を選ぶと動く", await page.locator(".script .cm-panel.cm-search").isVisible());
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await quick(page, "# night");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  ok("⌘K: シーンを開く", (await where(page)).line === (await lineOf(page, "# night")));
  await context.close();
}

// ---- 顔サムネイル一覧からの表情差分選択 ----
{
  const { context, page } = await open();
  const say = await lineOf(page, "アカリ「着いた");
  // コマンドインスペクタの表情差分グリッド（コードエディタ上のコマンドチップをクリックして開く）
  await goto(page, say - 1);
  await page.locator(".cm-activeLine .lim-chip").first().click();
  await page.waitForSelector(".inspector:not([hidden]) .face-grid");
  await page.screenshot({ path: join(shots, "faces-inspector.png") });
  await page.locator('.inspector .face-choice[data-variant="surprised"]').click();
  await page.waitForTimeout(400);
  ok("表情: コマンドの編集の差分を顔の一覧から選ぶ", (await text(page)).split("\n")[say - 2] === "@chara アカリ surprised at=center time=400ms", (await text(page)).split("\n")[say - 2]);
  // オートコンプリート候補の先頭にも表情サムネイルが表示されることを確認する
  await goto(page, say - 1);
  await app(page, `const l = ed.state.doc.line(${say - 1}); ed.view.dispatch({ changes: { from: l.from, to: l.to, insert: "@chara アカリ " }, selection: { anchor: l.from + 11 } }); ed.view.focus();`);
  await page.keyboard.press("Control+Space");
  await page.waitForTimeout(500);
  ok("表情: 補完の差分の候補に顔が出る", (await page.locator(".cm-tooltip-autocomplete .cm-face").count()) >= 3);
  await page.screenshot({ path: join(shots, "faces-complete.png") });
  await page.keyboard.press("Escape");
  await context.close();
}

// ---- ルビ付与 ----
{
  const { context, page } = await open();
  // シナリオヘッダーメニューから用語集の読みを使ってシーンごとの初出語に一括でルビを振る
  await page.locator(".ed-title").click();
  await pick(page, "用語集の読みでルビを振る");
  await page.waitForTimeout(800);
  const all = await text(page);
  ok("ルビ: 用語集の読みでシーンごとの最初の一つに振る", all.includes("小さな{r 天文台|てんもんだい}がある") && !all.includes("古い{r 天文台"), all.split("\n").filter((l) => l.includes("天文台")).slice(0, 3));
  // コードエディタ上で選択した文字列に対するショートカット（⌘⌥R）でのルビ付与
  const l = await lineOf(page, "息を整えながら");
  await app(page, `const line = ed.state.doc.line(${l}); const at = line.text.indexOf("鞄"); ed.view.dispatch({ selection: { anchor: line.from + at, head: line.from + at + 1 } }); ed.view.focus();`);
  await page.keyboard.press(`${MOD}+Alt+KeyR`);
  await page.keyboard.type("かばん");
  await page.waitForTimeout(300);
  ok("ルビ: コード表示で選んだ文字に {r 親|} を付け、読みを書ける", (await text(page)).split("\n")[l - 1]!.includes("{r 鞄|かばん}"), (await text(page)).split("\n")[l - 1]);
  await context.close();
}

// ---- シーン本文（セリフと地の文のみ）のクリップボードコピー ----
{
  const { context, page } = await open();
  const label = await lineOf(page, "# telescope");
  await goto(page, label + 1);
  await page.waitForTimeout(500);
  await page.locator(".ed-title").click();
  await pick(page, "シーンの本文をコピー");
  await page.waitForTimeout(500);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  ok("本文を写す: シナリオの見出しのメニューから、カーソルのシーンの台詞と地の文だけを写す", copied.startsWith("ソウ「この望遠鏡は古いけど") && !copied.includes("@") && !copied.includes("#"), copied.slice(0, 80));
  // シーン一覧の右クリックメニューから、開いていないファイル内のシーン本文をコピーする
  await page.locator(".toc-file", { hasText: "epilogue.lim" }).locator(".toc-file-fold").click();
  await page.waitForTimeout(500);
  await page.locator(".scene-row").filter({ has: page.locator(".scene-name", { hasText: "dawn" }) }).first().click({ button: "right" });
  await pick(page, "シーンの本文をコピー");
  await page.waitForTimeout(800);
  const other = await page.evaluate(() => navigator.clipboard.readText());
  ok("本文を写す: シーン一覧から開いていないファイルのシーンを写す", other.length > 0 && !other.includes("@"), other.slice(0, 80));
  await context.close();
}

// ---- お気に入りパーツのプロジェクト共有データへの移行・保存 ----
{
  const old = JSON.stringify([{ label: "前のお気に入り", lines: ["@quake time=300ms"] }]);
  const { context, page } = await open(`if (!sessionStorage.getItem("seeded")) { localStorage.setItem("liminalia.studio.favorites", ${JSON.stringify(old)}); sessionStorage.setItem("seeded", "1"); }`);
  await page.waitForTimeout(800);
  const moved = studioState().favorites as { label: string }[] | undefined;
  ok("お気に入り: 前の localStorage の分を作品の .liminalia/studio.json へ写す", moved?.some((f) => f.label === "前のお気に入り") === true, moved);
  if (await page.locator(".blk-palette").evaluate((el) => el.closest(".parts-closed") !== null).catch(() => true)) await page.locator('.panel-rail[data-panel="parts"]').click();
  await page.waitForTimeout(300);
  ok("お気に入り: パーツの欄に出る", (await page.locator(".blk-part", { hasText: "前のお気に入り" }).count()) > 0);
  const say = await lineOf(page, "アカリ「着いた");
  await goto(page, say);
  await lineMenu(page, say);
  await pick(page, "お気に入りに追加");
  await page.waitForTimeout(800);
  const after = studioState().favorites as { lines: string[] }[] | undefined;
  ok("お気に入り: 追加したものを作品に書く", after?.length === 2 && after[1]!.lines[0]!.startsWith("アカリ「着いた"), after);
  await page.reload();
  await page.waitForSelector(".cm-content", { state: "attached" });
  await page.waitForTimeout(1500);
  ok("お気に入り: 開き直しても二重に写さない", (studioState().favorites as unknown[]).length === 2);
  await page.screenshot({ path: join(shots, "favorites.png") });
  await context.close();
}

// ---- 目標文字数の設定と達成率表示 ----
{
  const { context, page } = await open();
  await page.locator(".topbar .tab", { hasText: "チェック" }).click();
  await page.waitForSelector(".progress-card");
  await page.waitForTimeout(1500);
  const today = new Date();
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const daily = studioState().textDaily as Record<string, [number, number]> | undefined;
  ok("進み具合: 数えた字数を今日の分として作品に書く", Array.isArray(daily?.[date]) && daily![date]![1] > 0, daily);
  await page.locator(".progress-goal").click();
  await page.locator(".progress-goal-input").fill("20000");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  ok("進み具合: 目標の字数を決める", studioState().textGoal === 20000 && ((await page.locator(".progress-goal").textContent()) ?? "").includes("20,000"), studioState().textGoal);
  ok("進み具合: 想定プレイ時間を出す", ((await page.locator(".progress-card").textContent()) ?? "").includes("想定プレイ時間"));
  await page.locator(".progress-card").screenshot({ path: join(shots, "progress-card.png") });
  await page.screenshot({ path: join(shots, "progress.png") });
  await context.close();
}

// ---- 行ブックマーク ----
{
  const { context, page } = await open();
  const a = await lineOf(page, "# night");
  const b = await lineOf(page, "# telescope");
  await goto(page, a);
  await page.keyboard.press(`${MOD}+Alt+KeyK`);
  await goto(page, b);
  await page.keyboard.press(`${MOD}+Alt+KeyK`);
  await page.waitForTimeout(1000);
  const saved = studioState().bookmarks as Record<string, { line: number; text: string }[]> | undefined;
  ok("ブックマーク: ⌘⌥K で付け、作品に書く", saved?.start?.map((x) => x.line).join(",") === `${a},${b}` && saved.start[0]!.text === "# night", saved);
  ok("ブックマーク: コード表示の行に印", (await page.locator(".cm-line.cm-bookmarked").count()) >= 1);
  ok("ブックマーク: シーン一覧に一覧を出す", (await page.locator(".toc-bookmark").count()) === 2);
  await goto(page, 1);
  await page.keyboard.press("F2");
  await page.waitForTimeout(300);
  ok("ブックマーク: F2 で次のブックマークへ", (await where(page)).line === a, await where(page));
  // 先頭に行を挿入するとブックマークの行番号も自動追従することを確認する
  await app(page, `ed.view.dispatch({ changes: { from: 0, insert: "// 足した行\\n" } })`);
  await page.waitForTimeout(1000);
  ok("ブックマーク: 上に行を足すと印も動く", (studioState().bookmarks as Record<string, { line: number }[]>).start?.[0]?.line === a + 1, studioState().bookmarks);
  await page.locator(".toc-bookmark").nth(1).click();
  await page.waitForTimeout(400);
  ok("ブックマーク: 一覧を押すとその行へ", (await where(page)).line === b + 1, await where(page));
  await page.screenshot({ path: join(shots, "bookmarks.png") });
  // 行番号ガターの右クリックメニューからブックマークを解除する
  await goto(page, b + 1);
  await lineMenu(page, b + 1);
  await pick(page, "ブックマーク");
  await page.waitForTimeout(1000);
  ok("ブックマーク: 行の右クリックで外す", (studioState().bookmarks as Record<string, unknown[]>).start?.length === 1);
  // ⌘K クイックパレットの候補にブックマークが表示されることを確認する
  await quick(page, "night");
  ok("ブックマーク: ⌘K に出る", (await page.locator(".quick-list li .quick-kind", { hasText: "ブックマーク" }).count()) === 1);
  await page.keyboard.press("Escape");
  // エディタで開いていないファイルが外部更新された場合でも、行テキスト照合によりブックマーク位置が追従することを確認する
  await page.locator(".toc-file-name", { hasText: "epilogue.lim" }).click();
  await page.waitForTimeout(800);
  const dawn = await lineOf(page, "空の端が白みはじめていた");
  await goto(page, dawn);
  await page.keyboard.press(`${MOD}+Alt+KeyK`);
  await page.locator(".toc-file-name", { hasText: "start.lim" }).click();
  await page.waitForTimeout(1500);
  writeFileSync(join(scenario, "epilogue.lim"), `// ほかで足した一行目\n// ほかで足した二行目\n${disk("epilogue")}`);
  let moved: { line: number; text: string }[] | undefined;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(400);
    moved = (studioState().bookmarks as Record<string, { line: number; text: string }[]> | undefined)?.epilogue;
    if (moved?.[0]?.line === dawn + 2) break;
  }
  ok("ブックマーク: 開いていないファイルをほかで書き換えても、付いた行に付いたまま動く", moved?.[0]?.line === dawn + 2 && moved[0]!.text.includes("空の端が白みはじめていた"), moved);
  await page.locator(".toc-bookmark", { hasText: "空の端" }).click();
  await page.waitForTimeout(800);
  ok("ブックマーク: 動いた行を一覧から開く", (await where(page)).file === "epilogue" && (await where(page)).line === dawn + 2, await where(page));
  // 最終オープンファイルはプロジェクト状態に記憶されるため、後続テスト向けに start.lim を開き直しておく
  await page.locator(".toc-file-name", { hasText: "start.lim" }).click();
  await page.waitForTimeout(2000);
  await context.close();
}

// ---- 複数ファイルタブ ----
{
  const { context, page } = await open();
  ok("タブ: 一つだけのときは出さない", await page.locator(".file-tabs").isHidden());
  await page.locator(".toc-file-name", { hasText: "epilogue.lim" }).click();
  await page.waitForTimeout(600);
  const names = await page.locator(".file-tab .file-tab-name").allTextContents();
  ok("タブ: 二つ目を開くとタブを出す", names.join(",") === "start,epilogue", names);
  await page.locator(".file-tab .file-tab-name", { hasText: "start" }).click();
  await page.waitForTimeout(600);
  ok("タブ: 押すとそのファイルへ", (await where(page)).file === "start");
  await page.screenshot({ path: join(shots, "tabs.png") });
  await page.locator(".file-tab.on .file-tab-close").click();
  await page.waitForTimeout(800);
  ok("タブ: 今のタブを閉じると隣のファイルを開き、一つになれば隠す", (await where(page)).file === "epilogue" && (await page.locator(".file-tabs").isHidden()), await where(page));
  await context.close();
}

// ---- 分割エディタ表示（右ペイン並列編集） ----
{
  const { context, page } = await open();
  if ((await where(page)).file !== "start") {
    await page.locator(".toc-file-name", { hasText: "start.lim" }).click();
    await page.waitForTimeout(800);
  }
  await page.locator(".toc-file", { hasText: "epilogue.lim" }).click({ button: "right" });
  await pick(page, "右に並べて表示");
  await page.waitForSelector(".split-pane:not([hidden]) .cm-content");
  await page.waitForTimeout(500);
  ok("分割表示: シーン一覧のファイルのメニューから右に並べる", ((await page.locator(".split-name").textContent()) ?? "") === "epilogue.lim" && (await where(page)).file === "start");
  // 分割表示側のエディタで編集した内容が自動保存されることを確認する
  {
    const box = (await page.locator(".split-pane .split-editor").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + 120);
  }
  ok("分割表示: 並べたファイルを押すと入力がそちらへ移る", await page.evaluate(() => !!document.activeElement?.closest(".split-pane")));
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.type("\n// 分割表示で足した行");
  await page.waitForTimeout(2000);
  ok("分割表示: 並べたファイルを書いて保存する", disk("epilogue").includes("// 分割表示で足した行"));
  // 分割境界のドラッグリサイズと幅の永続化を確認する
  {
    const pane = page.locator(".split-pane");
    const before = (await pane.boundingBox())!.width;
    const bar = (await page.locator(".editor-row > .splitter-right").boundingBox())!;
    await page.mouse.move(bar.x + 4, bar.y + 200);
    await page.mouse.down();
    await page.mouse.move(bar.x - 116, bar.y + 200, { steps: 6 });
    await page.mouse.up();
    const after = (await pane.boundingBox())!.width;
    const stored = await page.evaluate(() => localStorage.getItem("liminalia.studio.width--split-w"));
    ok("分割表示: 境目を引いて幅を変え、覚える", after - before > 100 && Number(stored) === Math.round(after), { before, after, stored });
  }
  // 分割表示側エディタのカーソル移動に連動してプレビュー画面が該当行を表示することを確認する
  const splitLine = async (needle: string) => (await page.evaluate((n) => [...document.querySelectorAll(".split-pane .cm-line")].findIndex((l) => l.textContent?.includes(n)), needle)) + 1;
  {
    const target = page.locator(".split-pane .cm-line", { hasText: "空の端が白みはじめていた" });
    await target.scrollIntoViewIfNeeded();
    await target.click();
    const frame = page.frameLocator(".stage-frame");
    let shown = "";
    for (let i = 0; i < 30 && !shown.includes("空の端が白みはじめていた"); i++) {
      await page.waitForTimeout(300);
      shown = (await frame.locator("body").innerText().catch(() => "")) ?? "";
    }
    ok("分割表示: 並べたファイルの行をプレビューに出す", shown.includes("空の端が白みはじめていた"), shown.slice(0, 120));
  }
  // 分割表示側エディタの行番号右クリックからブレークポイント・レビューコメント・ここからテストプレイを実行する
  {
    const row = await splitLine("空の端が白みはじめていた");
    const gutter = page.locator(".split-pane .cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${row}$`) });
    await gutter.click({ button: "right" });
    const items = await page.locator(".ctx-menu .ctx-item").allTextContents();
    await pick(page, "ブレークポイント");
    await page.waitForTimeout(1200);
    const bps = (studioState().breakpoints as { file: string; line: number }[] | undefined) ?? [];
    ok("分割表示: 行のメニューからブレークポイントを付け、印を出す", bps.some((b) => b.file === "epilogue" && b.line === row) && (await page.locator(".split-pane .cm-breakpoint").count()) === 1, { bps, items });
    await page.locator(".split-pane .cm-breakpoint").first().click();
    await page.waitForTimeout(1200);
    ok("分割表示: 印を押すとブレークポイントを外す", !((studioState().breakpoints as { file: string }[] | undefined) ?? []).some((b) => b.file === "epilogue"));
    await gutter.click({ button: "right" });
    await pick(page, "コメントを付ける");
    await page.locator(".review-new textarea").fill("分割表示から付けたコメント");
    await page.locator(".review-new button.primary").click();
    await page.waitForTimeout(1500);
    const reviews = existsSync(join(project, "reviews")) ? readdirSync(join(project, "reviews")).map((f) => JSON.parse(readFileSync(join(project, "reviews", f), "utf8")) as { file: string; line: number }) : [];
    ok("分割表示: 行のメニューからコメントを付け、印を出す", reviews.some((r) => r.file === "epilogue" && r.line === row) && (await page.locator(".split-pane .cm-review").count()) >= 1, reviews);
    await page.screenshot({ path: join(shots, "split-marks.png") });
  }
  // メインエディタと分割エディタの表示ファイル入れ替え
  await page.locator(".split-head button", { hasText: "" }).first().click();
  await page.waitForTimeout(1200);
  ok("分割表示: シナリオと入れ替える", (await where(page)).file === "epilogue" && ((await page.locator(".split-name").textContent()) ?? "") === "start.lim", { main: (await where(page)).file, split: await page.locator(".split-name").textContent() });
  // 分割表示中のファイルと同じファイルをメインエディタ側で開くと分割ペインが自動で閉じることを確認する
  await page.locator(".toc-file-name", { hasText: "start.lim" }).click();
  await page.waitForTimeout(1000);
  ok("分割表示: 並べているファイルをシナリオで開くと閉じる", (await where(page)).file === "start" && (await page.locator(".split-pane").isHidden()));
  await context.close();
}

console.log("");
for (const e of errors) console.log(`NG   画面のエラー — ${e}`);
await browser.close();
stop();
writeFileSync(join(shots, "results.txt"), `${[...results, ...errors.map((e) => `NG   画面のエラー — ${e}`)].join("\n")}\n`);
