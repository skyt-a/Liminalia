/**
 * トップページ掲載用の紹介動画生成スクリプト。
 * Studio でのシナリオ編集、プレビュー確認、テストプレイ、Web 版のビルド・起動までの一連の流れを Playwright で録画し、
 * ffmpeg で結合・エンコードして public/video/ に出力する（無音）。
 *
 *   npx tsx site/scripts/video.ts [--keep] [--lang en]
 *
 * --lang en 指定時は英語版トップページ向けとして、英語 UI の Studio と英語版のベースプロジェクト（baseProject("en")）で録画し、
 * public/video/en/ に同名で出力する。
 *
 * 出力ファイル（public/video/）:
 * - studio-tour.mp4: H.264、1280×720、無音
 * - studio-tour.webm: VP9、1280×720、無音
 * - studio-tour-poster.webp: 先頭フレームのポスター画像
 *
 * 撮影フロー:
 * 1. チュートリアル完成版（tutorial/）の素材とキャラクター定義を使い、冒頭の地の文2行のみのプロジェクトを作成する
 * 2. デスクトップ版モード（?desktop=1）で Studio を開き、立ち絵と台詞の追加、表情変更、行選択によるプレビュー連動を録画する
 *    （「テストプレイ」「書き出し」の遷移リクエストはフックして別ページとして開く）
 * 3. テストプレイ画面での操作を録画する
 * 4. 書き出しウィンドウ（studio-desktop の export.html にモックを注入しつつ実際に lim build browser を実行）を録画する
 * 5. 出力された Web 版ゲームをブラウザで開いて録画する
 * 各ページの録画から必要な区間を切り出して1本に結合する（書き出しウィンドウは暗くぼかした Studio 画面の上にオーバーレイ合成する）。
 *
 * 他の撮影と競合しないようポート 5980〜5999 を使用する。生録画データは一時フォルダに保存し、終了時に削除する（--keep で保持）。
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { findChromium } from "../../packages/cli/src/chromium.ts";
import { runNew } from "../../packages/cli/src/commands/new.ts";
import { startPlayerServer } from "../../packages/cli/src/web.ts";
import { baseProject } from "./shots/howto.ts";
import { ENGINE, SITE, Studio } from "./shots/lib.ts";
import { story, type Lang } from "./shots/story.ts";

const LANG: Lang = process.argv.includes("--lang") && process.argv[process.argv.indexOf("--lang") + 1] === "en" ? "en" : "ja";
const EN = LANG === "en";
const ST = story(LANG);
const OUT = join(SITE, EN ? "public/video/en" : "public/video");
const NAME = "studio-tour";
const STUDIO_PORT = 5980;
const GAME_PORT = 5981;
const SIZE = { width: 1280, height: 720 };
/** 書き出しウィンドウの録画サイズ（デスクトップ版 Studio の実ウィンドウに近い幅）。 */
const EXPORT_SIZE = { width: 560, height: 720 };
const LIM = join(ENGINE, "packages/cli/bin/lim.mjs");
const keep = process.argv.includes("--keep");

const now = () => Date.now() / 1000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------- プロジェクト準備

/** チュートリアル完成版の素材・キャラクター・タイトル設定を引き継ぎ、シナリオが冒頭の地の文2行だけのプロジェクトを作成する。 */
function makeProject(work: string): string {
  const dir = join(work, "library_shiori");
  if (EN) {
    // 英語版は英語原文のベースプロジェクトをコピーし、シナリオを地の文2行目までに切り詰める
    cpSync(baseProject("en"), dir, { recursive: true });
    const file = join(dir, "scenario/start.lim");
    const lines = readFileSync(file, "utf8").split("\n");
    const end = lines.findIndex((l) => l.startsWith(ST.girl.slice(0, 20)));
    if (end < 0) throw new Error("英語の完成版のシナリオに、返却の棚の行がありません");
    writeFileSync(file, `${lines.slice(0, end + 1).join("\n")}\n`);
    return dir;
  }
  const tutorial = join(SITE, "tutorial");
  runNew(dir, { title: "図書室の栞", id: "library_shiori", blank: true });
  for (const kind of ["backgrounds", "characters", "bgm", "sound"]) cpSync(join(tutorial, "assets", kind), join(dir, "assets", kind), { recursive: true });
  cpSync(join(tutorial, "cast.json"), join(dir, "cast.json"));
  // 動画内では言語切り替え UI を表示しないよう、公開用完成版に入っている languages 設定を除去する
  const config = JSON.parse(readFileSync(join(tutorial, "liminalia.json"), "utf8")) as Record<string, unknown>;
  delete config.languages;
  writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify(config, null, 2)}\n`);
  // 完成版シナリオの先頭から地の文2行目まで（BGM、背景、地の文2行）を切り出す
  const lines = readFileSync(join(tutorial, "scenario/start.lim"), "utf8").split("\n");
  const end = lines.findIndex((l) => l.startsWith("　返却の棚"));
  if (end < 0) throw new Error("チュートリアルの完成版のシナリオに「返却の棚」の行がありません");
  writeFileSync(join(dir, "scenario/start.lim"), `${lines.slice(0, end + 1).join("\n")}\n`);
  return dir;
}

/** ビルドした Web 版ゲームの出力ディレクトリを配信する簡易静的ファイルサーバー。 */
function serveFolder(root: string, port: number): Promise<Server> {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".webp": "image/webp",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".woff2": "font/woff2",
  };
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    let file = normalize(join(root, path));
    if (!file.startsWith(root)) return void res.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(port, () => done(server)));
}

// ---------------------------------------------------------------- 擬似マウスカーソル

/**
 * Playwright の録画には OS のマウスカーソルが映らないため、ページの最前面に SVG の矢印カーソルを描画する。
 * プレビュー iframe 上でも同じカーソルを動かせるようトップフレームに配置し、クリック時は波紋エフェクトを表示する。
 */
const CURSOR = `(() => {
  if (window.top !== window) return;
  const make = () => {
    if (document.getElementById("__vcursor") || !document.documentElement) return;
    const c = document.createElement("div");
    c.id = "__vcursor";
    Object.assign(c.style, { position: "fixed", left: "0", top: "0", width: "24px", height: "24px", zIndex: "2147483647", pointerEvents: "none", transform: "translate(-60px, -60px)" });
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M3 2 L3 19 L7.4 15 L10.4 21.6 L13.4 20.3 L10.5 13.8 L16.6 13.8 Z");
    path.setAttribute("fill", "#18181b");
    path.setAttribute("stroke", "#ffffff");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    c.append(svg);
    document.documentElement.append(c);
  };
  window.__vc = (x, y, ms) => {
    make();
    const c = document.getElementById("__vcursor");
    if (!c) return;
    c.style.transition = ms ? "transform " + ms + "ms cubic-bezier(0.4, 0, 0.2, 1)" : "none";
    c.style.transform = "translate(" + x + "px, " + y + "px)";
  };
  window.__vcClick = (x, y) => {
    const r = document.createElement("div");
    Object.assign(r.style, { position: "fixed", left: x - 16 + "px", top: y - 16 + "px", width: "32px", height: "32px", borderRadius: "50%", border: "2px solid rgba(110, 86, 207, 0.9)", zIndex: "2147483646", pointerEvents: "none" });
    document.documentElement.append(r);
    r.animate([{ transform: "scale(0.3)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 500, easing: "ease-out" }).onfinish = () => r.remove();
  };
  document.addEventListener("DOMContentLoaded", make);
})();`;

declare global {
  interface Window {
    __vc?: (x: number, y: number, ms: number) => void;
    __vcClick?: (x: number, y: number) => void;
  }
}

/** 擬似カーソルと Playwright の実マウス座標を指定位置まで滑らかに移動する。 */
async function glide(p: Page, x: number, y: number, ms = 650): Promise<void> {
  await p.evaluate(([x, y, ms]) => window.__vc?.(x!, y!, ms!), [x, y, ms]);
  await Promise.all([p.mouse.move(x, y, { steps: 8 }), pause(ms + 80)]);
}

/** 対象要素までカーソルを移動してクリックする。press を渡した場合は実クリックの代わりにその処理を実行する（select 要素の選択など）。 */
async function tap(p: Page, target: Locator, o: { double?: boolean; at?: { x: number; y: number }; ms?: number; press?: () => Promise<void> } = {}): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error(`押す場所が見つかりません: ${target}`);
  const x = box.x + (o.at?.x ?? box.width / 2);
  const y = box.y + (o.at?.y ?? box.height / 2);
  await glide(p, x, y, o.ms);
  await p.evaluate(([x, y]) => window.__vcClick?.(x!, y!), [x, y]);
  if (o.press) await o.press();
  else if (o.double) await p.mouse.dblclick(x, y);
  else await p.mouse.click(x, y);
}

/** 条件関数が true を返すまで最大 10 秒間ポーリング待機する。 */
async function waitFor(test: () => boolean, message: string): Promise<void> {
  for (let i = 0; i < 100 && !test(); i++) await pause(100);
  if (!test()) throw new Error(message);
}

/** 各ページの録画開始時刻（ページ生成時のタイムスタンプ）を記録するマップ。 */
const started = new WeakMap<Page, number>();
async function newPage(ctx: BrowserContext): Promise<Page> {
  const p = await ctx.newPage();
  started.set(p, now());
  return p;
}
/** 指定ページの録画開始からの経過秒数を返す。 */
const at = (p: Page) => now() - started.get(p)!;

// ---------------------------------------------------------------- シーン録画

interface Cut {
  page: Page;
  from: number;
  to: number;
}

async function record(work: string, dir: string): Promise<{ cuts: Record<string, Cut>; build: { start: number; end: number }; videos: Map<Page, string> }> {
  const { server, url } = await startPlayerServer(loadProject(dir), STUDIO_PORT, true);
  const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  const raw = join(work, "raw");
  const locale = EN ? "en-US" : "ja-JP";
  const main = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1, locale, recordVideo: { dir: raw, size: SIZE } });
  const side = await browser.newContext({ viewport: EXPORT_SIZE, deviceScaleFactor: 1, locale, recordVideo: { dir: raw, size: EXPORT_SIZE } });
  for (const ctx of [main, side]) await ctx.addInitScript({ content: CURSOR });
  // 初回ツアーを非表示にし、Studio の UI 言語を固定する
  await main.addInitScript((l) => {
    localStorage.setItem("liminalia.studio.tourDone", "1");
    localStorage.setItem("liminalia.studio.language", l);
  }, LANG);

  const cuts: Record<string, Cut> = {};
  const build = { start: 0, end: 0 };
  const videos = new Map<Page, string>();
  let game: Server | null = null;
  try {
    // ---- Studio を起動して操作開始前の状態に整える（この準備区間は最終動画には含めない）
    const page = await newPage(main);
    page.setDefaultTimeout(60_000);
    // デスクトップ版モードの「テストプレイ」「書き出し」ボタンはこのパスへ遷移してホストアプリに通知するため、ルーティングを捕捉する
    const asked: string[] = [];
    await page.route(/\/__liminalia\/studio\/(play|export)(\?.*)?$/, (route) => {
      asked.push(new URL(route.request().url()).pathname.split("/").pop()!);
      // ページ遷移をキャンセルして Studio 画面をそのまま維持する（デスクトップアプリ側で処理した場合と同じ挙動）
      return route.abort("aborted");
    });
    // lib.ts の Studio ヘルパー（行・パーツ・インスペクタ欄のロケータ操作）を録画対象ページ上で利用するため、
    // 録画なしページを開く Studio.launch は使わずインスタンスを直接構築する（クローズ処理もこの関数側で行う）
    const s = Reflect.construct(Studio as unknown as new (...a: unknown[]) => Studio, [dir, url, browser, page, LANG, async () => {}]);
    // 撮影中に操作・入力する日英テキスト定義
    const T = EN
      ? { girl: "By the returns shelf", quiet: "After school", hello: ST.hello, intro: ST.intro, helloRow: "Hello. Is this", introRow: "I'm Shiori" }
      : { girl: "返却の棚", quiet: "放課後の図書室", hello: ST.hello, intro: ST.intro, helloRow: "こんにちは。この図書室", introRow: "わたしは栞" };
    await page.goto(new URL("__liminalia/studio?desktop=1", url).href, { waitUntil: "load", timeout: 120_000 });
    await page.locator("header .tab").first().waitFor({ timeout: 120_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await s.blocks();
    // 1280×720 では横幅がタイトなため、シーン一覧パネルは閉じておく
    await page.getByRole("button", { name: s.words.f("panelClose")(s.t("シーン", "panelNames.toc")) }).first().click().catch(() => {});
    await page.mouse.move(900, 700);
    await page.evaluate(() => window.__vc?.(900, 700, 0));
    await s.select(T.girl);
    await pause(3000);

    // ---- 1. シナリオを編集し、プレビューで確認する
    const studioFrom = at(page);
    await pause(1200);
    await tap(page, s.row(T.quiet), { at: { x: 60, y: 10 } });
    await pause(1600);
    await tap(page, s.row(T.girl), { at: { x: 60, y: 10 } });
    await pause(1200);
    // 立ち絵
    await tap(page, s.part("立ち絵"), { double: true });
    await pause(1000);
    const who = s.fields.locator("label.field", { hasText: /^who/ }).locator("select");
    // OS ネイティブの select ドロップダウンは録画に映らないため、クリック演出と同時に selectOption で値を選択する
    await tap(page, who, { press: async () => void (await who.selectOption(ST.shiori)) });
    await pause(700);
    await tap(page, s.fields.locator(".field", { hasText: /^variant/ }).locator('.face-choice[data-variant="normal"]'));
    await pause(1200);
    // インスペクタを閉じて右ペインをプレビュー表示に戻す
    await tap(page, page.locator("section.pane.inspector > header button").first());
    await pause(1800);
    // 台詞を二つ
    for (const line of [T.hello, T.intro]) {
      await tap(page, s.part("台詞"), { double: true });
      await pause(500);
      await page.keyboard.type(line, { delay: 85 });
      await pause(400);
      await page.keyboard.press("Meta+Enter");
      await pause(1400);
    }
    // 立ち絵の表情を変更する（台詞行の顔アイコンをクリックして差分一覧から選択）
    const second = s.row(T.introRow);
    await tap(page, second.locator(".blk-face-btn"));
    await pause(800);
    await tap(page, page.locator('.face-pop .face-choice[data-variant="smile"]'));
    await pause(600);
    await page.keyboard.press("Meta+s");
    await pause(500);
    // 前の行を選択し直してプレビュー表示が切り替わることを確認する
    await tap(page, s.row(T.helloRow).locator(".blk-text").first());
    if (await page.locator(".blk-line-row.is-editing, .speaker-list").count()) await page.keyboard.press("Escape");
    await pause(1800);
    await tap(page, s.row(T.introRow).locator(".blk-text").first());
    if (await page.locator(".blk-line-row.is-editing, .speaker-list").count()) await page.keyboard.press("Escape");
    await pause(2200);
    await tap(page, page.getByRole("button", { name: s.t("テストプレイ", "top.play") }).first());
    cuts.studio = { page, from: studioFrom, to: at(page) + 0.4 };
    await waitFor(() => asked.includes("play"), "「テストプレイ」を押しても、アプリへの頼みが来ませんでした");

    // ---- 2. テストプレイ
    const play = await newPage(main);
    await play.goto(url, { waitUntil: "networkidle" });
    const gate = play.getByText(s.t("クリックで開始", "web.gate")).first();
    await gate.waitFor();
    await play.evaluate(() => window.__vc?.(900, 560, 0));
    await pause(300);
    const playFrom = at(play);
    await pause(700);
    await tap(play, gate);
    const newGame = s.t("はじめから", "web.title.start");
    await play.getByText(newGame).first().waitFor();
    await pause(2200);
    await tap(play, play.getByText(newGame).first());
    await pause(3200);
    for (let i = 0; i < 5; i++) {
      await tap(play, play.locator("body"), { at: { x: 980, y: 600 }, ms: 300 });
      await pause(2300);
    }
    cuts.play = { page: play, from: playFrom, to: at(play) };

    // ---- 3. Studio に戻って書き出しを押す
    await page.bringToFront();
    await pause(500);
    const backFrom = at(page);
    await pause(700);
    await tap(page, page.getByRole("button", { name: s.t("書き出し", "top.export"), exact: true }).first());
    await pause(300);
    cuts.back = { page, from: backFrom, to: at(page) };
    await waitFor(() => asked.includes("export"), "「書き出し」を押しても、アプリへの頼みが来ませんでした");

    // ---- 4. 書き出しウィンドウ（実際に lim build browser を実行する）
    const exp = await newPage(side);
    await exp.addInitScript({
      content: `window.liminaliaExport = {
        state: async () => ({ title: ${JSON.stringify(ST.title)}, outDir: ${JSON.stringify(`/Users/you/Documents/Liminalia/${ST.title}/dist`)}, running: false, host: "mac",
          names: { id: "library_shiori", title: ${JSON.stringify(ST.title)} },
          targets: [{ id: "browser", available: true }, { id: "mac", available: true }, { id: "windows", available: true }, { id: "linux", available: true },
            { id: "android", available: false, note: ${JSON.stringify(EN ? "Requires the Android SDK" : "Android SDK が必要です")} }, { id: "ios", available: false, note: ${JSON.stringify(EN ? "Requires Xcode" : "Xcode が必要です")} }],
          editions: [], settings: { encrypt: false, savesLocation: "user", savesProtect: false },
          packaging: { macZip: true, macDmg: false, browserZip: false } }),
        start: async () => { await window.__videoExport(); },
        cancel: async () => {}, setName: async () => null, setPackaging: async () => {},
        onEvent: (listener) => { window.__exportListener = listener; },
        reveal: async () => {}, openSetting: async () => {}, patch: async () => {},
      };`,
    });
    await exp.exposeFunction("__videoExport", async () => {
      const child = spawn(process.execPath, [LIM, "build", dir, "browser", "--no-verify"], { cwd: dir, env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } });
      let rest = "";
      const send = async (text: string) => {
        if (text.trim() !== "") await exp.evaluate((t) => (window as unknown as { __exportListener: (e: unknown) => void }).__exportListener({ type: "line", text: t }), text);
      };
      const lines: Promise<void>[] = [];
      child.stdout.on("data", (b: Buffer) => {
        const all = rest + b.toString();
        const parts = all.split("\n");
        rest = parts.pop() ?? "";
        for (const l of parts) lines.push(send(l));
      });
      child.stderr.on("data", (b: Buffer) => process.stderr.write(b));
      const code = await new Promise<number | null>((done) => child.on("close", done));
      await Promise.all(lines);
      await send(rest);
      await exp.evaluate(
        (o) => (window as unknown as { __exportListener: (e: unknown) => void }).__exportListener({ type: "done", ok: o.ok, outputs: [o.out] }),
        { ok: code === 0, out: `/Users/you/Documents/Liminalia/${ST.title}/dist/browser/library_shiori` },
      );
      if (code !== 0) throw new Error("lim build が失敗しました");
    });
    await exp.goto(`file://${join(ENGINE, "packages/studio-desktop/dist/pages/export.html")}${EN ? "?lang=en" : ""}`);
    await exp.locator("#start").waitFor();
    await exp.evaluate(() => window.__vc?.(300, 560, 0));
    await pause(300);
    const exportFrom = at(exp);
    await pause(1500);
    await tap(exp, exp.locator("#start"));
    // 進捗ログと出力結果リンクは「書き出す」ボタンの下に追加されるため、ページ末尾へスクロールする
    const toBottom = () => exp.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" }));
    await pause(300);
    await toBottom();
    build.start = at(exp) + 1.2;
    await exp.locator("#outputs li button").first().waitFor({ timeout: 10 * 60_000 });
    build.end = at(exp) - 0.3;
    await toBottom();
    await pause(2200);
    await tap(exp, exp.locator("#outputs li button").first());
    await pause(400);
    cuts.export = { page: exp, from: exportFrom, to: at(exp) };

    // ---- 5. ビルドされた Web 版ゲームをブラウザで開く
    game = await serveFolder(join(dir, "dist/browser/library_shiori"), GAME_PORT);
    const built = await newPage(main);
    await built.goto(`http://localhost:${GAME_PORT}/`, { waitUntil: "networkidle" });
    const gate2 = built.getByText(s.t("クリックで開始", "web.gate")).first();
    await gate2.waitFor();
    await built.evaluate(() => window.__vc?.(900, 560, 0));
    await pause(300);
    const builtFrom = at(built);
    await pause(700);
    await tap(built, gate2);
    await built.getByText(newGame).first().waitFor();
    await pause(2000);
    await tap(built, built.getByText(newGame).first());
    await pause(3000);
    for (let i = 0; i < 2; i++) {
      await tap(built, built.locator("body"), { at: { x: 980, y: 600 }, ms: 300 });
      await pause(2300);
    }
    cuts.built = { page: built, from: builtFrom, to: at(built) + 0.5 };
    await pause(800);
  } finally {
    // Playwright の録画ファイルは BrowserContext をクローズした時点で書き出しが完了する
    const pages = [...main.pages(), ...side.pages()];
    await main.close();
    await side.close();
    await browser.close();
    await server.close();
    game?.close();
    for (const p of pages) {
      const v = p.video();
      if (v) videos.set(p, await v.path());
    }
  }
  return { cuts, build, videos };
}

// ---------------------------------------------------------------- 動画結合・エンコード

function ffmpeg(args: string[]): void {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
}

function assemble(work: string, cuts: Record<string, Cut>, build: { start: number; end: number }, videos: Map<Page, string>): void {
  const file = (c: Cut) => videos.get(c.page)!;
  const order = ["studio", "play", "back", "export", "built"] as const;
  for (const k of order) if (!cuts[k]) throw new Error(`区間 ${k} がありません`);
  const c = cuts as Record<(typeof order)[number], Cut>;

  // 書き出しウィンドウの背後に敷く背景画像（書き出しボタンを押した直後の Studio 画面を暗くぼかした静止画）を切り出す
  const backdrop = join(work, "backdrop.png");
  ffmpeg(["-ss", (c.back.to - 0.2).toFixed(2), "-i", file(c.back), "-frames:v", "1", "-vf", "gblur=sigma=3,eq=brightness=-0.32:saturation=0.6", backdrop]);

  // ビルド待機区間は最大 3 秒に早送りする
  const wait = Math.max(0.1, build.end - build.start);
  const speed = Math.max(1, wait / 3);
  const fit = `scale=${SIZE.width}:${SIZE.height}:flags=lanczos,fps=25,format=yuv420p`;
  const trim = (i: number, from: number, to: number, label: string) => `[${i}:v]trim=start=${from.toFixed(3)}:end=${to.toFixed(3)},setpts=PTS-STARTPTS[${label}]`;
  const graph = [
    `${trim(0, c.studio.from, c.studio.to, "s1r")};[s1r]${fit}[s1]`,
    `${trim(1, c.play.from, c.play.to, "s2r")};[s2r]${fit}[s2]`,
    `${trim(2, c.back.from, c.back.to, "s3r")};[s3r]${fit}[s3]`,
    `[3:v]trim=start=${c.export.from.toFixed(3)}:end=${build.start.toFixed(3)},setpts=PTS-STARTPTS[e1]`,
    `[3:v]trim=start=${build.start.toFixed(3)}:end=${build.end.toFixed(3)},setpts=(PTS-STARTPTS)/${speed.toFixed(3)}[e2]`,
    `[3:v]trim=start=${build.end.toFixed(3)}:end=${c.export.to.toFixed(3)},setpts=PTS-STARTPTS[e3]`,
    `[e1][e2][e3]concat=n=3:v=1,fps=25[ew]`,
    `[4:v]scale=${SIZE.width}:${SIZE.height},format=yuv420p[bg]`,
    `[bg][ew]overlay=(W-w)/2:(H-h)/2:shortest=1,format=yuv420p[s4]`,
    `${trim(5, c.built.from, c.built.to, "s5r")};[s5r]${fit}[s5]`,
    `[s1][s2][s3][s4][s5]concat=n=5:v=1[out]`,
  ].join(";");
  const inputs = ["-i", file(c.studio), "-i", file(c.play), "-i", file(c.back), "-i", file(c.export), "-loop", "1", "-framerate", "25", "-i", backdrop, "-i", file(c.built)];
  const master = join(work, "master.mkv");
  // 各カットを結合した中間マスター動画を高画質（CRF 10）で一度書き出し、そこから MP4 と WebM にエンコードする
  ffmpeg([...inputs, "-filter_complex", graph, "-map", "[out]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-an", master]);

  mkdirSync(OUT, { recursive: true });
  const mp4 = join(OUT, `${NAME}.mp4`);
  const webm = join(OUT, `${NAME}.webm`);
  // 元録画はフルレンジ（JPEG 色空間）のため一般的な動画向けの TV レンジ（yuv420p）へ変換し、モバイル互換性の高い H.264 Level 4.0 で出力する
  const tv = ["-vf", "scale=out_range=tv,format=yuv420p", "-color_range", "tv"];
  ffmpeg(["-i", master, ...tv, "-c:v", "libx264", "-preset", "slow", "-crf", "28", "-tune", "animation", "-profile:v", "high", "-level:v", "4.0", "-movflags", "+faststart", "-an", mp4]);
  ffmpeg(["-i", master, ...tv, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "42", "-deadline", "good", "-cpu-used", "2", "-row-mt", "1", "-an", webm]);
  const poster = join(work, "poster.png");
  ffmpeg(["-i", master, "-frames:v", "1", poster]);
  execFileSync("cwebp", ["-quiet", "-q", "82", poster, "-o", join(OUT, `${NAME}-poster.webp`)]);
  for (const f of [mp4, webm, join(OUT, `${NAME}-poster.webp`)]) console.log(`  ${f.replace(`${SITE}/`, "")}（${(statSync(f).size / 1024 / 1024).toFixed(2)} MB）`);
}

// ----------------------------------------------------------------

/**
 * Playwright のビデオ録画機能は Playwright 管理下の ffmpeg（ms-playwright/ffmpeg-<revision>）を要求する。
 * 未インストールの場合はシステムの ffmpeg へのシンボリックリンクを一時フォルダ内に作成し、
 * PLAYWRIGHT_BROWSERS_PATH をそこへ向けてこのスクリプト自身を子プロセスとして再実行する（Chromium は findChromium が既存パスから検出する）。
 */
function ensureRecorder(): boolean {
  if (process.env.LIMINALIA_VIDEO_CHILD) return true;
  // browsers.json は package.json の exports に公開されていないため、パッケージディレクトリから直接読み込む
  const require = createRequire(import.meta.url);
  const pkg = dirname(require.resolve("playwright-core/package.json"));
  const browsers = JSON.parse(readFileSync(join(pkg, "browsers.json"), "utf8")) as { browsers: { name: string; revision: string }[] };
  const revision = browsers.browsers.find((b) => b.name === "ffmpeg")?.revision;
  const exe = process.platform === "darwin" ? "ffmpeg-mac" : process.platform === "win32" ? "ffmpeg-win64.exe" : "ffmpeg-linux";
  const caches = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright"), join(homedir(), "AppData/Local/ms-playwright")];
  if (!revision || caches.some((c) => c && existsSync(join(c, `ffmpeg-${revision}`, exe)))) return true;
  const system = execFileSync(process.platform === "win32" ? "where" : "which", ["ffmpeg"], { encoding: "utf8" }).split(/\r?\n/)[0]!.trim();
  const shim = mkdtempSync(join(tmpdir(), "liminalia-video-ffmpeg-"));
  mkdirSync(join(shim, `ffmpeg-${revision}`));
  symlinkSync(system, join(shim, `ffmpeg-${revision}`, exe));
  const r = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: shim, LIMINALIA_VIDEO_CHILD: "1" } });
  rmSync(shim, { recursive: true, force: true });
  process.exitCode = r.status ?? 1;
  return false;
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "liminalia-video-"));
  try {
    const dir = makeProject(work);
    console.log("● 録画");
    const { cuts, build, videos } = await record(work, dir);
    for (const [k, c] of Object.entries(cuts)) console.log(`  ${k}: ${c.from.toFixed(1)}〜${c.to.toFixed(1)} 秒`);
    console.log(`  書き出しの待ち: ${(build.end - build.start).toFixed(1)} 秒`);
    console.log("● つなぐ");
    assemble(work, cuts, build, videos);
  } finally {
    if (keep) console.log(`録画の元: ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
}

if (ensureRecorder()) await main();
