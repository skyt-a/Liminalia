/**
 * Studio 画面を lim studio と同じ開発サーバーで起動し、Playwright で主要機能を一通り操作して検証する統合 E2E スクリプト。
 *   npx tsx packages/studio/dev/verify.ts [スクリーンショット保存先]
 * デフォルトテンプレートを一時ディレクトリにコピーし、8,000行規模のシナリオファイルを追加して起動する（元テンプレートは変更しない）。
 * 持続状態トラック（ファイル全体への描画、折り返し行での横位置・幅の一貫性）、アセット補完候補、診断のカテゴリ絞り込み、
 * プレビューのフォーカス維持、変更履歴からの復元、コマンド行での直後プレビュー、ホバープレビュー（画像サイズと画面端クランプ）、
 * プレビュー操作（一時停止・ミュート・拡大・全画面）とエディタカーソル追従、標準タブ群およびプロジェクトプラグイン画面を検証する。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProject } from "@liminalia/project";
import { chromium, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { startPlayerServer } from "../../cli/src/web.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";
import { openGameSection } from "../test/game-section.ts";

const shots = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../../studio-next-shots"));
const project = mkdtempSync(join(tmpdir(), "liminalia-studio-verify-"));
cpSync(resolve(import.meta.dirname, "../../../templates/default"), project, { recursive: true });
const scenario = join(project, "scenario");
// プロジェクトプラグインのカスタム画面（サンプルの「スタンプ帳」）も検証対象として有効化する
{
  const configPath = join(project, "liminalia.json");
  const config = JSON.parse(readFileSync(configPath, "utf8")) as { plugins?: string[] };
  config.plugins = [resolve(import.meta.dirname, "../../../examples/stamp-plugin")];
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  mkdirSync(join(project, "assets/images/stamps"), { recursive: true });
  cpSync(join(project, "assets/backgrounds/hill_night.webp"), join(project, "assets/images/stamps/star.png"));
}

// 8,000行規模のシナリオファイルを生成する。テンプレート本文のラベルとジャンプ先に連番を振って複製する（先頭ラベルより前のコメントは1回のみ出力）。
{
  const src = readFileSync(join(scenario, "start.lim"), "utf8").split("\n");
  const first = src.findIndex((l) => /^# /.test(l));
  const body = src.slice(first).filter((l) => !l.startsWith("@jump epilogue"));
  const out = src.slice(0, first);
  for (let k = 0; out.length < 8000; k++) {
    for (const l of body) out.push(l.replace(/^# (\S+)/, `# $1_${k}`).replace(/(-> |@jump |@call )#([a-z_]+)/g, (_m, p: string, n: string) => `${p}#${n}_${k}`));
  }
  writeFileSync(join(scenario, "big.lim"), out.join("\n"));
}

// 持続状態トラックの列配置を検証するためのシナリオファイル。左列（BGM・ループ SE）が途中で出入りし、右列（立ち絵）が継続し、本文行が折り返す構成。
writeFileSync(
  join(scenario, "bands.lim"),
  [
    "# bands",
    "@bg hill_dusk.webp",
    "@bgm quiet_night.wav",
    "@chara アカリ normal at=left",
    "一行目。",
    "@se radio.wav loop=true channel=1",
    `二行目。${"とても長い本文の行が、画面の幅で折り返して二行にわたる。".repeat(4)}`,
    "@stop-se channel=1",
    "三行目。",
    "@stop-bgm",
    `四行目。${"これも長い本文の行で、折り返す。".repeat(6)}`,
    "@bgm quiet_night.wav",
    "五行目。",
    "@chara-hide アカリ",
    "六行目。",
  ].join("\n"),
);

const { server, url: playerUrl } = await startPlayerServer(loadProject(project), 0, true);
const base = playerUrl.replace(/\/$/, "");
const url = `${base}${STUDIO_PAGE}`;
const results: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => results.push(`${cond ? "OK  " : "NG  "} ${name}${detail ? ` — ${detail}` : ""}`);

// ユーザー操作なしでもプレビュー内の AudioContext が再生状態になれるよう autoplay ポリシーを緩和して起動する
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
const errors: string[] = [];
// 新規ページ作成時に初回ツアーガイドを既読状態に設定する
{
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage(options);
    await page.addInitScript(() => {
      localStorage.setItem("liminalia.studio.tourDone", "1");
    });
    return page;
  };
}

/** 初回ツアー完了状態の新しいページを開く。 */
async function newPage(options: Parameters<typeof browser.newPage>[0]): Promise<Page> {
  const page = await browser.newPage(options);
  await page.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
  return page;
}

async function open(scheme: "light" | "dark"): Promise<Page> {
  const page = await newPage({ locale: "ja-JP", viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url);
  await page.waitForSelector(".cm-content");
  await page.waitForTimeout(1500);
  return page;
}
const app = (page: Page, code: string) => page.evaluate(`(() => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`);
const goto = async (page: Page, line: number) => {
  await app(page, `ed.gotoLine(${line})`);
  await page.waitForTimeout(600);
};
const lineText = (page: Page, line: number) => app(page, `return ed.state.doc.line(${line}).text`) as Promise<string>;
const disk = (file: string) => readFileSync(join(scenario, `${file}.lim`), "utf8");
const status = (page: Page) => page.locator(".save-status").textContent();
/** エディタの可視領域内にある指定クラス cls の持続状態トラックのうち、最上部または最下部要素の中心座標（ホバー位置）を返す。 */
const visibleBand = (page: Page, cls: string, which: "top" | "bottom") =>
  page.evaluate(
    ([cls, which]) => {
      // シナリオエディタの可視スクロール領域（上部ヘッダーや下部パネルに隠れていない範囲）
      const view = document.querySelector(".cm-scroller")!.getBoundingClientRect();
      const floor = view.bottom;
      const ceil = Math.max(0, view.top);
      const rects = [...document.querySelectorAll(`.lim-band.${cls}`)].map((b) => b.getBoundingClientRect()).filter((r) => r.height > 0 && r.bottom > ceil + 6 && r.top < floor);
      const r = which === "top" ? rects[0] : rects[rects.length - 1];
      return r ? { x: r.left + r.width / 2, y: which === "top" ? Math.max(r.top, ceil) + 6 : Math.min(r.bottom, floor) - 3 } : null;
    },
    [cls, which] as const,
  );
/** ホバープレビュー（.lim-peek）内の画像枠サイズと、ポップオーバー全体が画面端 8px 以内に収まっているかを取得する。 */
const peekGeometry = (page: Page) =>
  page.locator(".lim-peek").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const f = el.querySelector(".lim-peek-image")?.getBoundingClientRect();
    const img = el.querySelector("img") as HTMLImageElement | null;
    return {
      frame: f ? [Math.round(f.width), Math.round(f.height)] : null,
      box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)],
      inside: r.left >= 7.5 && r.top >= 7.5 && r.right <= innerWidth - 7.5 && r.bottom <= innerHeight - 7.5,
      loaded: (img?.complete && img.naturalWidth > 0) || false,
    };
  });

try {
  // ---- アセットの絞り込み・BGM 波形とループマーカー・ボイス一覧（他セクションと独立して検証） ----
  const assetsPage = await open("light");
  await assetsPage.locator(".tab", { hasText: "素材" }).click();
  await assetsPage.waitForSelector(".asset-tile", { timeout: 10000 });
  // 未使用アセットフィルタ（動的参照の可能性を考慮した控えめな案内文が表示されることを確認）
  await assetsPage.locator('[data-filter="unused"]').click();
  ok("素材: 未使用だけで絞り、断定しない説明を出す", ((await assetsPage.locator(".assets-filter-note").textContent()) ?? "").includes("どこにも名前が出てきません"));
  await assetsPage.locator('[data-filter="unused"]').click();
  // BGM 選択時の波形描画とループ開始・終了マーカー表示
  await assetsPage.locator(".assets-kind", { hasText: "BGM" }).click();
  await assetsPage.locator('.asset-tile[data-path="quiet_night.wav"]').click();
  await assetsPage.waitForSelector(".bgm-controls:not([hidden])", { timeout: 15000 });
  const painted = await assetsPage.evaluate(() => {
    const c = document.querySelector(".bgm-canvas") as HTMLCanvasElement;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    return d.some((v, i) => i % 4 === 3 && v > 0);
  });
  ok("素材: BGM を選ぶと波形と目印を出す", painted && (await assetsPage.locator(".bgm-mark").count()) === 2);
  await assetsPage.locator(".assets-kind", { hasText: "背景" }).click();
  // ボイス画面: 「その他の画面」メニューから開いてセリフ一覧が表示されることを確認
  await assetsPage.locator(".topbar-screens").click();
  await assetsPage.locator(".ctx-item", { hasText: "ボイス" }).click();
  await assetsPage.waitForSelector(".voice-row", { timeout: 10000 });
  ok("ボイス: メニューから開き、台詞と状態を並べる", (await assetsPage.locator(".voice-status").count()) > 0);
  await assetsPage.screenshot({ path: join(shots, "voices-light.png") });
  await assetsPage.close();
} catch (e) {
  results.push(`NG  例外（素材とボイス）: ${e instanceof Error ? e.stack : String(e)}`);
}

try {
  // ---- ライトテーマ: エディタ基本表示 ----
  const page = await open("light");
  await goto(page, 113);
  await page.screenshot({ path: join(shots, "desk-light.png") });
  const flowLanes = await page.locator(".flow-lane").count();
  ok("演出の流れ（113 行: 本文・カメラ・立ち絵二人）", flowLanes === 4, `${await page.locator(".flow-name").allTextContents()}`);
  ok("事実（変数と決めた行）", (await page.locator(".facts .fact-line").count()) > 0);
  ok("今の舞台の状態（背景・立ち絵と、それを決めた行）", (await page.locator(".facts .fact.is-link").count()) >= 2, `${await page.locator(".facts .fact").allTextContents()}`);
  ok("舞台の下の行の表示", ((await page.locator(".stage-tag").textContent()) ?? "").includes("113 行目"));
  ok("道筋", ((await page.locator(".route").textContent()) ?? "").includes("はじめから"), (await page.locator(".route").textContent()) ?? "");
  ok("持続の帯（背景・BGM・立ち絵）", (await page.locator(".lim-lane-name").count()) >= 4, `${await page.locator(".lim-lane-name").allTextContents()}`);
  const bandTitle = await page.locator(".lim-band.is-start").first().getAttribute("aria-label");
  ok("帯の範囲の表示", /行から/.test(bandTitle ?? ""), bandTitle ?? "");

  // ---- コマンド行のプレビュー（当該コマンド実行直後・次ページ本文表示前の画面） ----
  {
    const stage = page.frameLocator(".stage-frame");
    const look = () =>
      stage.locator("body").evaluate(() => ({
        text: document.querySelector(".text")?.textContent ?? "",
        sprites: [...document.querySelectorAll(".sprites .sprite img")].map((i) => (i.getAttribute("src") ?? "").replace(/^.*\//, "")),
        background: (document.querySelector(".background img")?.getAttribute("src") ?? "").replace(/^.*\//, ""),
      }));
    const tag = async () => (await page.locator(".stage-tag").textContent()) ?? "";
    const settle = async (line: number) => {
      await goto(page, line);
      await page.waitForTimeout(900);
    };
    await settle(23);
    const page23 = await look();
    await settle(26);
    const show26 = await look();
    ok(
      "命令の行（26 行 @chara アカリ）: 立ち絵が出て本文は空",
      show26.sprites.length === 1 && show26.text === "" && (await tag()).includes("26 行目の直後") && (await app(page, "return s.debug.stageStill()")) === true,
      `${await tag()}・${JSON.stringify(show26)}（23 行: ${JSON.stringify(page23)}）`,
    );
    await stage.locator(".stage").click({ position: { x: 10, y: 10 } });
    await page.waitForTimeout(1200);
    const resumed = await look();
    ok("命令の行の画面を押すと、次の台詞から進む", resumed.text.includes("着いた") && resumed.sprites.length === 1, JSON.stringify(resumed));
    await settle(32);
    const show32 = await look();
    ok("命令の行（32 行 @chara ソウ）: 二人", show32.sprites.length === 2 && show32.text === "", JSON.stringify(show32));
    await page.screenshot({ path: join(shots, "stage-still-light.png") });
    await settle(44);
    const scene = await look();
    ok("命令の行（44 行 @scene・部品の呼び出し）: 呼んだ先から戻った時点で背景が替わり立ち絵は下がる", scene.background === "hill_night.webp" && scene.sprites.length === 0 && scene.text === "", JSON.stringify(scene));
    await settle(19);
    const bg19 = await look();
    ok("ファイルの頭の命令の行（19 行 @bg）も、その直後の画面", bg19.background === "hill_dusk.webp" && (await tag()).includes("19 行目の直後"), `${await tag()}・${JSON.stringify(bg19)}`);
    await settle(16);
    ok("変数: はじめはたたんでいる", (await page.locator(".facts-vars-toggle").getAttribute("aria-expanded")) === "false");
    await page.locator(".facts-vars-toggle").click();
    const facts16 = (await page.locator(".facts-vars").textContent()) ?? "";
    await settle(15);
    const facts15 = (await page.locator(".facts-vars").textContent()) ?? "";
    ok("@set の行で事実が変わる（16 行 @set game.looked）", /game\.looked\s*false\s*16/.test(facts16) && !facts15.includes("game.looked"), `${facts16.slice(0, 80)}／${facts15.slice(0, 60)}`);
    await settle(112);
    const flowNow = await page.locator(".flow-now").count();
    const later = await page.locator(".flow-blk.is-later").count();
    ok("命令の行の演出の流れ: 実行し終えた時点の印と、あとの命令・本文を薄く", flowNow === 1 && later >= 1, `印 ${flowNow}・薄い ${later}`);
    await page.screenshot({ path: join(shots, "flow-now-light.png") });
    await settle(27);
    const back = await look();
    ok(
      "本文の行に戻ると今どおり（その行のページ）",
      back.text.includes("着いた") && (await tag()).includes("27 行目") && JSON.stringify(await app(page, "return s.debug.stageShown()")) === JSON.stringify({ file: "start", line: 27 }),
      `${await tag()}・${back.text.slice(0, 20)}`,
    );
  }

  // ---- 持続状態トラック: 折り返し行でも同一レーンのトラックが同じ X 座標・同じ幅で連続すること ----
  {
    const narrow = await newPage({ locale: "ja-JP", viewport: { width: 1000, height: 900 }, colorScheme: "light" });
    narrow.on("pageerror", (e) => errors.push(e.message));
    await narrow.goto(url);
    await narrow.waitForSelector(".cm-content");
    await narrow.waitForTimeout(1500);
    await narrow.keyboard.press("Meta+k");
    await narrow.keyboard.type("bands.lim");
    await narrow.keyboard.press("Enter");
    await narrow.waitForTimeout(1500);
    await goto(narrow, 5);
    await narrow.waitForTimeout(800);
    const geometry = async () =>
      (await narrow.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>(".lim-bands-row")].filter((r) => r.parentElement!.offsetHeight > 0);
        const lanes: Record<string, string[]> = {};
        const breaks: string[] = [];
        let wrapped = 0;
        const min = Math.min(...rows.map((r) => r.parentElement!.offsetHeight));
        let prev: Map<string, { bottom: number; from: string; end: boolean }> = new Map();
        for (const row of rows) {
          if (row.parentElement!.offsetHeight > min * 1.6) wrapped++;
          const cur = new Map<string, { bottom: number; from: string; end: boolean }>();
          for (const band of row.querySelectorAll<HTMLElement>(".lim-band")) {
            const r = band.getBoundingClientRect();
            const lane = band.dataset.lane!;
            (lanes[lane] ??= []).push(`${r.left.toFixed(2)}/${r.width.toFixed(2)}`);
            const p = prev.get(lane);
            // 同一トラックが次行へ続く場合、上行トラックの下端と下行トラックの上端が隙間なく接することを確認する
            if (p && p.from === band.dataset.from && !p.end && Math.abs(p.bottom - r.top) > 0.5) breaks.push(`列 ${lane}: ${p.bottom.toFixed(1)}→${r.top.toFixed(1)}`);
            cur.set(lane, { bottom: r.bottom, from: band.dataset.from ?? "", end: band.classList.contains("is-end") });
          }
          prev = cur;
        }
        const head = document.querySelector<HTMLElement>(".lim-lane-head");
        const headShown = !!head && head.getBoundingClientRect().height > 0;
        const widths = [...new Set([...document.querySelectorAll<HTMLElement>(".lim-band")].map((e) => e.getBoundingClientRect().width.toFixed(1)))];
        return { rows: rows.length, wrapped, lanes: Object.fromEntries(Object.entries(lanes).map(([k, v]) => [k, [...new Set(v)]])), breaks, headShown, widths };
      })) as { rows: number; wrapped: number; lanes: Record<string, string[]>; breaks: string[]; headShown: boolean; widths: string[] };
    let g = await geometry();
    const same = (x: typeof g) => Object.values(x.lanes).every((v) => v.length === 1);
    ok(
      "帯: 左の列の帯が出入りしても、折り返した行でも、同じ列は同じ left・width",
      g.wrapped > 0 && Object.keys(g.lanes).length === 4 && same(g),
      `${g.rows} 行（折り返し ${g.wrapped}）・${Object.entries(g.lanes).map(([k, v]) => `列${k} ${v.join(",")}`).join("・")}`,
    );
    ok("帯: 同じ帯は行の境目で途切れない", g.breaks.length === 0, g.breaks.slice(0, 5).join("／"));
    ok("帯: 列の見出しは出さず、帯は 3px の縦線", !g.headShown && g.widths.length === 1 && g.widths[0] === "3.0", `見出し ${g.headShown}／幅 ${g.widths.join(",")}`);
    await narrow.screenshot({ path: join(shots, "bands-wrap-light.png") });
    // デフォルトテンプレートの立ち絵出入り箇所でフォントを拡大して折り返しを発生させても列が揃うことを確認する
    await narrow.keyboard.press("Meta+k");
    await narrow.keyboard.type("start.lim");
    await narrow.keyboard.press("Enter");
    await narrow.waitForTimeout(1500);
    for (let i = 0; i < 4; i++) await narrow.keyboard.press("Meta+=");
    await goto(narrow, 100);
    await narrow.waitForTimeout(800);
    g = await geometry();
    ok("帯: 文字を大きくして折り返させても同じ列は同じ left・width", g.wrapped > 0 && same(g) && g.breaks.length === 0, `${g.rows} 行（折り返し ${g.wrapped}）・${Object.entries(g.lanes).map(([k, v]) => `列${k} ${v.join(",")}`).join("・")}`);
    await narrow.screenshot({ path: join(shots, "bands-wrap-2-light.png") });
    await narrow.keyboard.press("Meta+0");
    await narrow.close();
  }

  // ---- ホバープレビュー（.lim-peek）: トラック・ミニマップ・コマンドチップ上の背景 / 立ち絵プレビュー ----
  {
    await goto(page, 33);
    await page.waitForTimeout(400);
    const hoverBand = async (cls: string) => {
      // DOM 上に存在してもスクロール領域外へ出ているトラックがあるため、可視範囲内のトラックを選んでホバーする
      const at = (await visibleBand(page, cls, "top"))!;
      await page.mouse.move(at.x, at.y);
      await page.waitForTimeout(700);
      return page.locator(".lim-peek").evaluate((el) => ({
        visible: !(el as HTMLElement).hidden,
        text: el.textContent ?? "",
        img: (el.querySelector("img")?.getAttribute("src") ?? "").replace(/^.*\/assets\//, ""),
        loaded: (el.querySelector("img") as HTMLImageElement | null)?.naturalWidth ?? 0,
      }));
    };
    const bg = await hoverBand("lim-band-bg");
    ok("覗き窓: 背景の帯は範囲と背景の画像", bg.visible && bg.img.startsWith("backgrounds/") && bg.loaded > 0 && bg.text.includes("行から"), JSON.stringify(bg));
    const bgGeo = await peekGeometry(page);
    ok("覗き窓: 背景の画像は 16:9 で幅 480px・画面の内", JSON.stringify(bgGeo.frame) === "[480,270]" && bgGeo.inside, JSON.stringify(bgGeo));
    await page.screenshot({ path: join(shots, "peek-bg-light.png") });
    const ch = await hoverBand("lim-band-ch");
    ok("覗き窓: 立ち絵の帯はその時点の差分の画像", ch.visible && ch.img.startsWith("characters/") && ch.loaded > 0, JSON.stringify(ch));
    const chGeo = await peekGeometry(page);
    ok("覗き窓: 立ち絵の画像は高さ 420px・画面の内", chGeo.frame?.[1] === 420 && chGeo.inside, JSON.stringify(chGeo));
    await page.screenshot({ path: join(shots, "peek-ch-light.png") });
    const bgm = await hoverBand("lim-band-bgm");
    ok("覗き窓: BGM は名前と範囲だけ", bgm.visible && bgm.img === "" && bgm.text.includes("BGM"), JSON.stringify(bgm));
    // ミニマップ上のホバープレビュー
    const map = (await page.locator(".lim-minimap").boundingBox())!;
    await page.mouse.move(map.x + 3, map.y + map.height * 0.3);
    await page.waitForTimeout(700);
    const mapPeek = await page.locator(".lim-peek").evaluate((el) => ({ visible: !(el as HTMLElement).hidden, text: el.textContent ?? "", img: el.querySelector("img")?.getAttribute("src") ?? "" }));
    ok("覗き窓: 縮図の上でも", mapPeek.visible && mapPeek.img.includes("/assets/backgrounds/"), JSON.stringify(mapPeek));
    // ミニマップは画面右端にあるため、ポップオーバーがポインタの左側へ展開されて画面外にはみ出さないことを確認する
    const mapGeo = await peekGeometry(page);
    ok("覗き窓: 右端（縮図）でも画面の内（ポインタの左へ）", mapGeo.inside && mapGeo.box[2]! <= map.x, JSON.stringify(mapGeo));
    // 画面下端付近のトラックにホバーした場合も、上方向へ展開されて画面内に収まることを確認する
    {
      const low = (await visibleBand(page, "lim-band-bg", "bottom"))!;
      await page.mouse.move(low.x, low.y);
      await page.waitForTimeout(700);
      const lowGeo = await peekGeometry(page);
      ok("覗き窓: 下の端の近くでも画面の内（ポインタの上へ）", lowGeo.inside && lowGeo.box[3]! <= low.y, `ポインタ y=${Math.round(low.y)}・${JSON.stringify(lowGeo)}`);
    }
    // コマンドチップ（立ち絵）上のホバープレビュー
    await goto(page, 26);
    await page.waitForTimeout(300);
    const chipBox = (await page.locator(".lim-chip-ch").first().boundingBox())!;
    await page.mouse.move(chipBox.x + 5, chipBox.y + 5);
    await page.mouse.move(chipBox.x + 8, chipBox.y + 6);
    await page.waitForTimeout(700);
    const chip = await page.locator(".lim-peek").evaluate((el) => ({ visible: !(el as HTMLElement).hidden, img: el.querySelector("img")?.getAttribute("src") ?? "", loaded: (el.querySelector("img") as HTMLImageElement | null)?.naturalWidth ?? 0 }));
    ok("覗き窓: 立ち絵の札は差分の画像", chip.visible && chip.img.includes("/assets/characters/") && chip.loaded > 0, JSON.stringify(chip));
    const chipGeo = await peekGeometry(page);
    ok("覗き窓: 札の立ち絵も高さ 420px・画面の内", chipGeo.frame?.[1] === 420 && chipGeo.inside, JSON.stringify(chipGeo));
    await page.screenshot({ path: join(shots, "peek-chip-light.png") });
    await page.mouse.move(700, 600);
    await page.waitForTimeout(200);
    ok("覗き窓: 離れると畳む", await page.locator(".lim-peek").evaluate((el) => Boolean((el as HTMLElement).hidden)));

    // 画像ロード完了前のプレースホルダ枠検証: 画像レスポンスを遅延させてもロード前後でポップオーバー寸法が変わらないことを確認する
    {
      const slow = await newPage({ locale: "ja-JP", viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      await slow.route("**/assets/backgrounds/hill_dusk.webp", async (route) => {
        await new Promise((r) => setTimeout(r, 2000));
        await route.continue().catch(() => {});
      });
      await slow.goto(url);
      await slow.waitForSelector(".cm-content");
      await slow.waitForTimeout(1500);
      await app(slow, "ed.gotoLine(21)");
      await slow.waitForTimeout(800);
      // Studio 側で読み込み済みのキャッシュ画像が再利用されないよう CDP でネットワークキャッシュを無効化して未ロード状態を検証する
      await (await slow.context().newCDPSession(slow)).send("Network.setCacheDisabled", { cacheDisabled: true });
      const sb = (await slow.locator(".lim-chip-bg", { hasText: "hill_dusk" }).first().boundingBox())!;
      await slow.mouse.move(sb.x + 5, sb.y + 5);
      await slow.mouse.move(sb.x + 8, sb.y + 6);
      await slow.waitForTimeout(250);
      const before = await peekGeometry(slow);
      await slow.waitForTimeout(2500);
      const after = await peekGeometry(slow);
      ok(
        "覗き窓: 読める前から同じ大きさの枠（窓が跳ねない）",
        !before.loaded && after.loaded && JSON.stringify(before.frame) === "[480,270]" && JSON.stringify(before.box) === JSON.stringify(after.box),
        `前 ${JSON.stringify(before)}・後 ${JSON.stringify(after)}`,
      );
      await slow.close();
    }

    // 高さの低いビューポートでは画面サイズに合わせてプレビュー枠が縮小されることを確認する
    const small = await newPage({ locale: "ja-JP", viewport: { width: 1200, height: 360 }, colorScheme: "light" });
    await small.goto(url);
    await small.waitForSelector(".cm-content");
    await small.waitForTimeout(1500);
    await app(small, "ed.gotoLine(33)");
    await small.waitForTimeout(1200);
    for (const cls of ["lim-band-bg", "lim-band-ch"]) {
      const b = (await visibleBand(small, cls, "top"))!;
      await small.mouse.move(b.x, b.y);
      await small.waitForTimeout(700);
      const g = await peekGeometry(small);
      const [w, hgt] = g.frame ?? [0, 0];
      const ratio = cls === "lim-band-bg" ? 16 / 9 : 315 / 420;
      ok(`覗き窓: 低い画面（1200×360）では縮めて画面の内（${cls === "lim-band-bg" ? "背景" : "立ち絵"}）`, g.inside && hgt! < (cls === "lim-band-bg" ? 270 : 420) && Math.abs(w! / hgt! - ratio) < 0.03, JSON.stringify(g));
      await small.screenshot({ path: join(shots, `peek-small-${cls === "lim-band-bg" ? "bg" : "ch"}-light.png`) });
    }
    await small.close();
  }

  // 持続状態トラックをクリックするとその演出の開始行へジャンプする
  await goto(page, 60);
  await page.locator(".lim-band-bg").first().click();
  await page.waitForTimeout(300);
  ok("帯を押すと始まりの行へ", (await app(page, "return s.debug.editor.cursorLine()")) !== 60, `→ ${await app(page, "return s.debug.editor.cursorLine()")} 行`);

  // ---- プレビュー更新時もエディタフォーカスを奪わないこと・表示位置応答の確認 ----
  {
    await goto(page, 52);
    await page.waitForTimeout(1200);
    const stage = page.frameLocator(".stage-frame");
    const buttons = await stage.locator(".choices button").count();
    const inEditor = (await page.evaluate("document.activeElement?.closest('.cm-editor') !== null && document.activeElement?.tagName !== 'IFRAME'")) === true;
    const frameActive = await stage.locator("body").evaluate(() => document.activeElement?.tagName ?? "");
    ok("選択肢を出しても舞台に入力が移らない", buttons === 3 && inEditor && frameActive !== "BUTTON", `ボタン ${buttons}・舞台の中の入力 ${frameActive}`);
    await page.keyboard.press("End");
    await page.keyboard.type("あ");
    ok("打った文字は台本に入る", (await lineText(page, 52)) === "@choiceあ", await lineText(page, 52));
    await page.keyboard.press("Backspace");
    ok("舞台が出した位置を返す（選択肢）", JSON.stringify(await app(page, "return s.debug.stageShown()")) === JSON.stringify({ file: "start", line: 52 }), JSON.stringify(await app(page, "return s.debug.stageShown()")));
    await page.screenshot({ path: join(shots, "stage-choice-focus-light.png") });
    await goto(page, 113);
    await page.waitForTimeout(1200);
    ok("舞台が出した位置を返す（ページ）", JSON.stringify(await app(page, "return s.debug.stageShown()")) === JSON.stringify({ file: "start", line: 113 }), JSON.stringify(await app(page, "return s.debug.stageShown()")));
    await page.waitForTimeout(1200);
  }

  // ---- プレビュー操作: 一時停止・ミュート・拡大表示・全画面表示 ----
  {
    const stage = page.frameLocator(".stage-frame");
    const tag = async () => (await page.locator(".stage-tag").textContent()) ?? "";
    const controls = () => app(page, "return s.debug.stageControls()") as Promise<{ paused: boolean; muted: boolean; large: boolean; fullscreen: boolean; player: { paused: boolean; muted: boolean } | null }>;
    /** プレビュー iframe 内のランタイム状態（表示テキスト・表示済み文字数・実行中アニメーション数・AudioContext と追加 <audio> の再生状態）を取得する。 */
    const player = () =>
      stage.locator("body").evaluate(() => {
        const w = window as unknown as { __liminalia: { host: { audio: { context: AudioContext; isMuted: boolean; bgm: unknown } } } };
        const audio = w.__liminalia.host.audio;
        const el = document.querySelector<HTMLAudioElement>("audio.verify-audio");
        const anims = document.getAnimations();
        return {
          text: document.querySelector(".text")?.textContent ?? "",
          shownChars: document.querySelectorAll(".text .ch.shown").length,
          chars: document.querySelectorAll(".text .ch").length,
          running: anims.filter((a) => a.playState === "running").length,
          pausedAnims: anims.filter((a) => a.playState === "paused").length,
          context: audio.context.state,
          bgm: !!audio.bgm,
          muted: audio.isMuted,
          element: el ? { paused: el.paused, muted: el.muted, time: Math.round(el.currentTime * 10) / 10 } : null,
        };
      });
    /** プレビュー内に連続再生中の <audio> 要素と長時間 Web Animation を追加する（動画やプラグイン演出の代替）。 */
    const addMedia = () =>
      stage.locator("body").evaluate(async () => {
        const a = document.createElement("audio");
        a.className = "verify-audio";
        a.src = "assets/se/radio.wav";
        a.loop = true;
        document.body.append(a);
        await a.play().catch(() => undefined);
        document.querySelector(".stage")!.animate([{ filter: "brightness(1)" }, { filter: "brightness(0.98)" }], { duration: 60_000 });
      });
    const key = (k: string) => page.keyboard.press(`Meta+Shift+${k}`);

    // 本文のタイプライター文字送り途中で一時停止する
    await app(page, "ed.gotoLine(27)");
    for (let i = 0; i < 100; i++) {
      const p = await player();
      if (p.chars > 0 && p.text.includes("着いた")) break;
      await page.waitForTimeout(30);
    }
    await addMedia();
    await page.waitForTimeout(150);
    const running = await player();
    await page.locator(".stage-btn.stage-pause").click();
    await page.waitForTimeout(300);
    const paused = await player();
    const pausedTag = await tag();
    await page.waitForTimeout(1500);
    const later = await player();
    ok(
      "止める: 音のノード（AudioContext）と <audio> が止まる",
      running.context === "running" && running.bgm && paused.context === "suspended" && !!paused.element?.paused,
      `前 ${running.context}・後 ${paused.context}・audio ${JSON.stringify(paused.element)}`,
    );
    ok(
      "止める: 動いている演出（文字送り・Web Animations）が止まり、時間がたっても進まない",
      paused.running === 0 && paused.pausedAnims > 0 && later.shownChars === paused.shownChars && later.running === 0 && paused.shownChars < paused.chars,
      `動いている ${running.running} → ${paused.running}・止めた ${paused.pausedAnims}・出し終えた文字 ${paused.shownChars}/${paused.chars} → ${later.shownChars}`,
    );
    ok("止める: 「止めています」の印とボタン", (await page.locator(".stage-paused").isVisible()) && (await page.locator(".stage-btn.stage-pause").getAttribute("aria-pressed")) === "true" && (await controls()).player?.paused === true);
    await page.screenshot({ path: join(shots, "stage-paused-light.png") });
    // 一時停止中にエディタのカーソルを別行（コマンド行・選択肢行・別本文行）へ移動してもプレビュー画面が再構築されないことを確認する
    for (const line of [26, 52, 113]) await goto(page, line);
    await page.waitForTimeout(800);
    const moved = await player();
    ok(
      "止める: カーソルを動かしても舞台が変わらない",
      moved.text === paused.text && moved.shownChars === paused.shownChars && (await tag()) === pausedTag && JSON.stringify(await app(page, "return s.debug.stageShown()")) === JSON.stringify({ file: "start", line: 27 }),
      `${await tag()}・${moved.text.slice(0, 16)}`,
    );
    ok("止める: 事実・演出の流れはカーソルの行に付いてくる", ((await page.locator(".flow-name").allTextContents()).length > 0), `${await page.locator(".flow-name").allTextContents()}`);
    // 一時停止中はプレビュー画面をクリックしても文字送りやページ進行が行われないことを確認する
    const frameBox = (await page.locator(".stage-frame").boundingBox())!;
    await page.mouse.click(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
    await page.waitForTimeout(400);
    const clicked = await player();
    ok("止める: 舞台を押しても進まない", clicked.text === paused.text && clicked.shownChars === paused.shownChars, `${clicked.shownChars}/${clicked.chars}`);
    // プレビュー iframe 側にフォーカスがある状態でもプレビュー操作ショートカット（⌘⇧P で再開）が機能することを確認する
    await key("P");
    await page.waitForTimeout(1500);
    const resumed = await player();
    ok(
      "再開（⌘⇧P・舞台が入力を持っていても）: そのときのカーソルの行（113 行）を映し直し、音が戻る",
      (await tag()).includes("113 行目") && JSON.stringify(await app(page, "return s.debug.stageShown()")) === JSON.stringify({ file: "start", line: 113 }) && resumed.context === "running" && !(await page.locator(".stage-paused").isVisible()),
      `${await tag()}・${resumed.context}・${resumed.text.slice(0, 16)}`,
    );
    ok("再開: <audio> と演出も続きから動く", resumed.element?.paused === false && resumed.pausedAnims === 0, `${JSON.stringify(resumed.element)}・止めたまま ${resumed.pausedAnims}`);
    await app(page, "ed.view.focus()");
    await key("P");
    await page.waitForTimeout(300);
    ok("止める（⌘⇧P・台本で打っているとき）", (await controls()).paused && (await player()).context === "suspended");
    await key("P");
    await page.waitForTimeout(800);

    // ミュート切り替え
    await page.locator(".stage-btn.stage-mute").click();
    await page.waitForTimeout(300);
    const muted = await player();
    ok(
      "音を消す: プレイヤーの音量が 0（止めずに）・<audio> も muted",
      muted.muted && muted.context === "running" && muted.element?.muted === true && muted.element.paused === false && (await controls()).player?.muted === true,
      JSON.stringify(muted),
    );
    await goto(page, 26);
    await page.waitForTimeout(900);
    await goto(page, 113);
    await page.waitForTimeout(1200);
    ok("音を消す: 舞台を作り直しても保つ", (await player()).muted, JSON.stringify(await controls()));
    await page.reload();
    await page.waitForSelector(".cm-content");
    await page.waitForTimeout(2500);
    ok(
      "音を消す: 開き直しても保つ（覚えておく）",
      (await player()).muted && (await page.locator(".stage-btn.stage-mute").getAttribute("aria-pressed")) === "true",
      JSON.stringify(await controls()),
    );
    await key("M");
    await page.waitForTimeout(300);
    ok("音を出す（⌘⇧M）", !(await player()).muted && !(await controls()).muted);
    await goto(page, 113);
    await page.waitForTimeout(1200);

    // ワークスペース内でのプレビュー拡大表示切り替え
    const boxSize = async () => {
      const b = (await page.locator(".stage-box").boundingBox())!;
      return { w: Math.round(b.width), h: Math.round(b.height), ratio: b.width / b.height };
    };
    const normal = await boxSize();
    const scriptNormal = (await page.locator(".script").boundingBox())!.width;
    await key("B");
    await page.waitForTimeout(500);
    const large = await boxSize();
    const scriptLarge = (await page.locator(".script").boundingBox())!.width;
    const flowBelow = (await page.locator(".flow").boundingBox())!.y >= (await page.locator(".stage-box").boundingBox())!.y + large.h - 1;
    ok(
      "大きく: 右の欄が広がり舞台が大きく（16:9）、台本は狭く、演出の流れは舞台の下",
      large.w > normal.w * 1.5 && Math.abs(large.ratio - 16 / 9) < 0.01 && scriptLarge < scriptNormal && flowBelow,
      `舞台 ${normal.w}×${normal.h} → ${large.w}×${large.h}・台本 ${Math.round(scriptNormal)} → ${Math.round(scriptLarge)}`,
    );
    await page.screenshot({ path: join(shots, "stage-large-light.png") });
    await key("B");
    await page.waitForTimeout(400);
    ok("大きく: ⌘⇧B で元の大きさ", (await boxSize()).w === normal.w && !(await controls()).large, JSON.stringify(await boxSize()));

    // プレビューペイン単体の全画面表示
    await page.locator(".stage-btn.stage-fullscreen").click();
    await page.waitForTimeout(800);
    const fs = await page.evaluate(() => {
      const box = document.querySelector(".stage-box")!.getBoundingClientRect();
      return { element: document.fullscreenElement?.className ?? null, w: Math.round(box.width), h: Math.round(box.height), ratio: box.width / box.height, vw: innerWidth, vh: innerHeight, bottom: box.bottom };
    });
    ok(
      "全画面: 舞台（帯ごと）だけが全画面で、16:9 のまま画面に収まる",
      // 全画面化される要素はプレビューコンテナ（.stage、ワイド時は is-wide 等のクラスが付与される）
      (fs.element ?? "").split(" ").includes("stage") && Math.abs(fs.ratio - 16 / 9) < 0.01 && fs.bottom <= fs.vh + 0.5 && (fs.w >= fs.vw - 1 || fs.h >= fs.vh - 60),
      JSON.stringify(fs),
    );
    await page.screenshot({ path: join(shots, "stage-fullscreen-light.png") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
    let exited = await page.evaluate(() => document.fullscreenElement === null);
    if (!exited) {
      // ヘッドレス Chromium ではブラウザ UI 側が処理する Esc キーで全画面解除されないため、ショートカット ⌘⇧Enter で解除する
      await key("Enter");
      await page.waitForTimeout(600);
      exited = await page.evaluate(() => document.fullscreenElement === null);
      ok("全画面: ⌘⇧Enter で戻る（Esc は頭なしの Chromium では効かないので、デスクトップ版で確かめる）", exited);
    } else ok("全画面: Esc で戻る", exited);
    await key("Enter");
    await page.waitForTimeout(600);
    ok("全画面: ⌘⇧Enter でも入る", (await controls()).fullscreen);
    await key("Enter");
    await page.waitForTimeout(600);
    ok("全画面: ボタンの名前が戻る", (await page.locator(".stage-btn.stage-fullscreen").getAttribute("aria-label")) === "全画面" && !(await controls()).fullscreen);
    await stage.locator("body").evaluate(() => document.querySelector("audio.verify-audio")?.remove());
  }

  // ---- プレビュー連動追従: プレビューをクリックして進めると再構築なしでエディタカーソルが該当行へ追従する ----
  {
    const stage = page.frameLocator(".stage-frame");
    const where = () => app(page, "return { file: s.debug.file, line: ed.cursorLine(), focused: ed.view.hasFocus }") as Promise<{ file: string; line: number; focused: boolean }>;
    const follow = async () => ((await app(page, "return s.debug.stageControls()")) as { follow: boolean }).follow;
    /** プレビュー iframe が Studio から受信した表示更新メッセージ（stage-show / stage-still）の回数を返す。 */
    const requests = () => stage.locator("body").evaluate(() => (window as unknown as { __verifyShows?: number }).__verifyShows ?? 0);
    const waitFor = async (what: string, fn: () => Promise<boolean>) => {
      for (let i = 0; i < 100; i++) {
        if (await fn().catch(() => false)) return true;
        await page.waitForTimeout(100);
      }
      ok(what, false);
      return false;
    };
    /** プレビューがクリック待ち（または選択肢表示）状態になるのを待ってからメッセージ領域をクリックする（文字送り途中のクリックは全文表示のみになるため）。 */
    const press = async () => {
      await waitFor("追従: 舞台が押し待ちになる", () =>
        stage.locator("body").evaluate(() => {
          const h = (window as unknown as { __liminalia: { host: { waiting: boolean; choosing: boolean } } }).__liminalia.host;
          return h.waiting || h.choosing;
        }),
      );
      const box = (await page.locator(".stage-frame").boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
    };
    const reached = (file: string, line: number) => waitFor(`追従: ${file} の ${line} 行へ動く`, async () => {
      const w = await where();
      return w.file === file && w.line === line;
    });
    if ((await app(page, "return s.debug.stageControls().paused")) === true) await page.locator(".stage-btn.stage-pause").click();
    await goto(page, 113);
    await waitFor("追従: 舞台が 113 行を出す", async () => JSON.stringify(await app(page, "return s.debug.stageShown()")) === JSON.stringify({ file: "start", line: 113 }));
    await stage.locator("body").evaluate(() => {
      const w = window as unknown as { __verifyShows: number };
      w.__verifyShows = 0;
      addEventListener("message", (e) => {
        if (e.data?.type === "liminalia:stage-show" || e.data?.type === "liminalia:stage-still") w.__verifyShows++;
      });
    });
    await page.locator(".stage-btn.stage-follow").click();
    ok("追従: ボタンで入る", (await follow()) && (await page.locator(".stage-btn.stage-follow").getAttribute("aria-pressed")) === "true");
    await press();
    if (await reached("start", 114)) {
      const w = await where();
      ok("追従: 舞台を押すと次のページの行へ・台本に入力を移さない", !w.focused, JSON.stringify(w));
      ok("追従: 帯の表示が追従の行（舞台の状態）", /^114 行目（プレビューの状態）$/.test((await page.locator(".stage-tag").textContent()) ?? ""));
    }
    await page.screenshot({ path: join(shots, "stage-follow-light.png") });
    // 114行目は行途中にクリック待ち（{click}）があるため、1回目のクリックでは同一行にとどまり、次のクリックで116行目へ進む
    await press();
    await page.waitForTimeout(500);
    ok("追従: ページの途中の押し待ちではカーソルは動かない", (await where()).line === 114);
    await press();
    await reached("start", 116);
    await press();
    if (await reached("start", 117)) ok("追従: 選択肢を出すとその行へ", true);
    await stage.locator(".choices button", { hasText: "黙って" }).click();
    /** 現在の状態（facts）ペインから指定変数の表示テキスト（現在値と代入元行）を取得する。 */
    const fact = (path: string) =>
      page
        .locator(".fact-var", { has: page.locator(".fact-var-name", { hasText: new RegExp(`^${path.replace(".", "\\.")}$`) }) })
        .evaluate((el) => `${el.textContent} ${el.querySelector(".fact-line")?.getAttribute("title") ?? ""}`);
    if (await reached("start", 135)) {
      ok("追従: 選ぶと選んだ先のページへ", true);
      // 現在の状態ペインとルート表示がデフォルト経路（先頭選択肢）ではなく、プレビュー上で実際に選んだ選択肢（「黙って見ている」）の状態を反映することを確認する
      await waitFor("追従: 事実の欄が舞台で遊んだ状態になる", async () => (await page.locator(".facts.played .facts-played").isVisible()) && /（プレビュー）/.test((await page.locator(".facts-played").textContent()) ?? ""));
      const wished = await fact("game.wished");
      ok("追従: 事実の欄に舞台で選んだ側の変数と、値を入れた行が出る", /false/.test(wished ?? "") && /start 133/.test(wished ?? ""), wished ?? "");
      ok("追従: 帯の表示が舞台で遊んだ状態", /^135 行目（プレビューの状態）$/.test((await page.locator(".stage-tag").textContent()) ?? ""));
      const route = await page.locator(".route").textContent();
      ok("追従: 道筋に舞台で選んだ選択肢が印付きで出る", /ルート（プレビュー）/.test(route ?? "") && (await page.locator(".route .route-played", { hasText: "黙って見ている" }).count()) === 1, route ?? "");
      await page.screenshot({ path: join(shots, "stage-follow-played.png") });
    }
    ok("追従: 舞台を作り直さない", (await requests()) === 0, `頼み ${await requests()} 回`);
    // エディタにフォーカスして入力中の間は、プレビュー進行イベントが届いてもカーソルを勝手に動かさないことを確認する
    await app(page, "ed.view.focus()");
    await stage.locator("body").evaluate(() => parent.postMessage({ type: "liminalia:stage-progress", at: { file: "start", line: 141 } }, location.origin));
    await page.waitForTimeout(400);
    ok("追従: 台本で打っている間は動かさない", (await where()).line === 135);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // @jump による別シナリオファイルへの遷移追従
    for (const line of [136, 137, 149, 150]) {
      await press();
      await reached("start", line);
    }
    await press();
    if (await reached("epilogue", 10)) {
      ok("追従: ほかのファイルへ進むと、そのファイルを開いてその行へ", (await requests()) === 0, `頼み ${await requests()} 回`);
      await waitFor("追従: ほかのファイルでも事実の欄が舞台で遊んだ状態", async () => /false/.test((await fact("game.wished")) ?? ""));
      ok("追従: ほかのファイルでも舞台で選んだ選択肢が道筋に出る", (await page.locator(".route .route-played", { hasText: "黙って見ている" }).count()) === 1);
    }
    await page.keyboard.press("Meta+Shift+J");
    ok("追従: ⌘⇧J でやめる", !(await follow()));
    await press();
    await page.waitForTimeout(800);
    ok("追従: やめると舞台が進んでもカーソルは動かない", (await where()).line === 10);
    await app(page, "s.open('start', 113)");
    await page.waitForTimeout(800);
    ok("追従: 台本からカーソルを動かすと、事実の欄は現在地の状態（道筋どおり）に戻る", (await page.locator(".facts.played").count()) === 0 && !/ルート（プレビュー）/.test((await page.locator(".route").textContent()) ?? ""));
  }

  // ---- 同一行内のカーソル移動ではプレビューを再描画せず、テキスト入力は自動保存完了前に即時プレビューへ反映する ----
  {
    const stage = page.frameLocator(".stage-frame");
    const requests = () => stage.locator("body").evaluate(() => (window as unknown as { __verifyTyped?: number }).__verifyTyped ?? 0);
    await goto(page, 113);
    await page.waitForTimeout(800);
    await stage.locator("body").evaluate(() => {
      const w = window as unknown as { __verifyTyped: number };
      w.__verifyTyped = 0;
      addEventListener("message", (e) => {
        if (e.data?.type === "liminalia:stage-show" || e.data?.type === "liminalia:stage-still") w.__verifyTyped++;
      });
    });
    await app(page, "ed.view.focus(); ed.view.dispatch({ selection: { anchor: ed.state.doc.line(113).to } })");
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(600);
    ok("打鍵: 同じ行の中でカーソルを動かしても舞台を作り直さない", (await requests()) === 0, `頼み ${await requests()} 回`);
    await page.keyboard.type("あいうえお", { delay: 150 });
    await page.waitForTimeout(300);
    ok("打鍵: 保存前にプレビューを更新する", (await requests()) > 0, `頼み ${await requests()} 回`);
    // プレイヤーを再起動せず開いたまま最後の入力文字まで反映されることを確認する
    let shown = "";
    for (let i = 0; i < 50 && !shown.includes("あいうえお"); i++) {
      await page.waitForTimeout(200);
      shown = (await stage.locator("body").textContent().catch(() => "")) ?? "";
    }
    ok("打鍵: 打った文字がすべて舞台に出る", shown.includes("あいうえお"));
    for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(2500);
  }

  // ---- プロジェクト全体置換・シーン名リネーム・行ガターメニュー（ブレークポイント）・変数値の一時変更テスト ----
  {
    const gaps = join(scenario, "gaps.lim");
    writeFileSync(gaps, ["# gaps_top", "@set game.score = 1", "　一ページ目。ほしぞら。", "　二ページ目。", "@if game.score == 99", "　九十九の道。", "@else", "　ふつうの道。", "@end", "@jump #gaps_end", "# gaps_end", "　おわり。"].join("\n"));
    writeFileSync(join(scenario, "gaps2.lim"), ["# far", "　遠くのほしぞら。", "@jump gaps#gaps_end"].join("\n"));
    await page.waitForTimeout(800);
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("gaps.lim");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    // プロジェクト全体置換
    await page.keyboard.press("Meta+Shift+f");
    await page.locator(".toc-search").first().fill("ほしぞら");
    await page.locator(".toc-replace-toggle").click();
    await page.locator(".toc-replace").fill("流星");
    await page.waitForSelector(".replace-line");
    ok("全ファイルの置換: 当たった行をファイルごとに見本つきで並べる", (await page.locator(".replace-file").count()) === 2 && (await page.locator(".replace-hit ins").first().textContent()) === "流星");
    await page.locator(".replace-run").click();
    await page.waitForFunction(() => document.querySelector(".replace-report")?.textContent?.includes("2 ファイル"));
    ok("全ファイルの置換: ほかのファイルは書き込み口で書く", disk("gaps2").includes("流星"));
    ok("全ファイルの置換: 開いているファイルはエディタの変更", ((await app(page, "return ed.text()")) as string).includes("流星"));
    await page.locator(".toc-replace-toggle").click();
    await page.locator(".toc-search").first().fill("");
    await page.waitForTimeout(400);
    await page.locator('.toc-file[data-file="gaps"] .toc-file-fold').click();
    await page.waitForTimeout(300);
    // シーン名のリネームと参照箇所の追従更新
    await page.locator(".scene-row", { hasText: "gaps_end" }).first().click({ button: "right" });
    await page.locator(".ctx-item", { hasText: "シーンの名前を変更" }).click();
    await page.locator(".scene-rename-input").fill("gaps_top");
    await page.keyboard.press("Enter");
    ok("シーンの名前: 同じファイルの重複は断る", await page.locator(".scene-rename-problem").isVisible());
    await page.locator(".scene-rename-input").fill("gaps_last");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".notice")?.textContent?.includes("シーンの名前"));
    ok("シーンの名前: 参照も書き換える", disk("gaps").includes("# gaps_last") && disk("gaps").includes("@jump #gaps_last") && disk("gaps2").includes("@jump gaps#gaps_last"));
    await page.waitForTimeout(800);
    // 行番号ガターの右クリックメニュー（ブレークポイント設定）
    const lineMenu = async (line: number) => {
      await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${line}$`) }).click({ button: "right" });
      await page.locator(".ctx-menu").waitFor();
    };
    await goto(page, 3);
    await lineMenu(4);
    await page.locator(".ctx-item", { hasText: "ブレークポイント" }).click();
    await page.waitForTimeout(300);
    ok("行の印: 行番号の右クリックでブレークポイント", (await page.locator(".cm-breakpoint").count()) === 1);
    await goto(page, 3);
    await lineMenu(3);
    await page.locator(".ctx-item", { hasText: "コメントを付ける" }).click();
    await page.locator(".review-new textarea").fill("確かめのコメント");
    await page.keyboard.press("Meta+Enter");
    await page.waitForSelector(".cm-review", { timeout: 10000 }).catch(() => undefined);
    ok("行の印: コメントを付けると行に印が付き、スレッドが出る", (await page.locator(".cm-review").count()) >= 1 && (await page.locator(".review-pane .review-body").textContent()) === "確かめのコメント");
    await goto(page, 3);
    await page.waitForTimeout(800);
    const stageFrame = page.locator(".stage-frame");
    const shownLine = async () => ((await app(page, "return s.debug.stageShown()")) as { line: number } | null)?.line;
    for (let i = 0; i < 4 && (await shownLine()) !== 4; i++) {
      await stageFrame.click();
      await page.waitForTimeout(500);
    }
    ok("行の印: ブレークポイントの行で止まる", (await shownLine()) === 4, `行 ${await shownLine()}`);
    // ブレークポイント停止中に現在値ペインから変数値を書き換え、再開後に新しい値で条件分岐することを確認する
    if ((await page.locator(".facts-vars-toggle").getAttribute("aria-expanded")) !== "true") await page.locator(".facts-vars-toggle").click();
    const score = page.locator('.fact-var[data-var="game.score"]');
    await score.locator(".fact-var-value").click();
    await page.locator(".fact-var-input").fill("99");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.fact-var[data-var="game.score"] .fact-var-changed');
    await page.keyboard.press("Meta+Shift+p");
    await page.waitForTimeout(400);
    const line = async () => ((await app(page, "return s.debug.stageShown()")) as { line: number } | null)?.line;
    for (let i = 0; i < 6 && (await line()) !== 6 && (await line()) !== 8; i++) {
      await stageFrame.click();
      await page.waitForTimeout(500);
    }
    ok("値を変えて試す: 再開するとその値で分岐が進む", (await line()) === 6, `行 ${await line()}`);
    ok("値を変えて試す: ファイルには書かない", disk("gaps").includes("@set game.score = 1") && !readFileSync(join(project, "liminalia.json"), "utf8").includes("score"));
    await goto(page, 3);
    await page.waitForTimeout(800);
    ok("値を変えて試す: 組み立て直すと現在地の値に戻る", (await score.locator(".fact-var-value").textContent()) === "1" && ((await page.locator(".fact-var-note").textContent()) ?? "").includes("戻りました"));
    await goto(page, 3);
    await lineMenu(4);
    await page.locator(".ctx-item", { hasText: "ブレークポイント" }).click();
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("start.lim");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1200);
  }

  // ---- トップバーの各機能タブ（キャラクター・アセット・フローチャート・変数・ゲーム設定・プラグイン）とペイン幅 ----
  {
    const tabs = (await page.locator(".topbar .tab").allTextContents()).map((t) => t.replace(/\d+$/, ""));
    // メインタブ群の末尾は「AI」タブ（有効時）で、画面テンプレートやカスタム CSS 等は「その他の画面」メニューに格納される
    ok("タブ: 主な画面（シナリオ、フローチャート、チェック、AI）、そのほかの画面（キャラクター、素材、変数、ゲーム設定、プラグイン）の順", tabs.join(" ") === "シナリオ フローチャート チェック AI キャラクター 素材 変数 ゲーム設定 プラグイン", tabs.join(" "));
    await goto(page, 113);
    await page.keyboard.press("Control+4");
    await page.waitForSelector(".chars-item", { timeout: 10000 });
    await page.waitForTimeout(400);
    ok("キャラクター: ⌘3 で開き、台本のカーソルの行のキャストを選ぶ", ((await page.locator(".chars-item.on .chars-name").textContent()) ?? "") === "ソウ");
    await page.screenshot({ path: join(shots, "chars-light.png") });
    await page.locator(".chars-bar .seg", { hasText: "位置" }).click();
    let caster: import("playwright-core").Frame | null = null;
    for (let i = 0; i < 50 && !caster; i++) {
      const f = page.frames().find((x) => x.url().includes("/__liminalia/cast"));
      if (f && (await f.evaluate(() => "__liminaliaCaster" in window).catch(() => false))) caster = f;
      else await page.waitForTimeout(200);
    }
    await page.waitForTimeout(600);
    ok("キャラクター: 位置で立ち絵の位置調整画面を開き、同じ立ち絵を選ぶ", (await caster?.evaluate(() => (document.getElementById("who") as HTMLSelectElement).value)) === "ソウ");
    await page.screenshot({ path: join(shots, "cast-tab-light.png") });
    await page.locator(".chars-bar .seg", { hasText: "設定" }).click();
    // アセットタブ
    await page.keyboard.press("Control+5");
    await page.waitForSelector(".asset-tile", { timeout: 10000 });
    ok("素材: ⌘4 で開き、背景を並べる", (await page.locator(".asset-tile img").count()) > 0);
    await page.screenshot({ path: join(shots, "assets-light.png") });
    // フローチャート: エディタの現在カーソルが属するシーンカードがハイライトされることを確認
    await page.keyboard.press("Control+2");
    await page.waitForSelector(".map-card", { timeout: 30000 });
    await page.waitForTimeout(1500);
    const mapInfo = await page.evaluate(() => ({
      nodes: document.querySelectorAll(".map-card").length,
      current: document.querySelector(".map-card.is-current")?.getAttribute("data-id") ?? null,
      choices: document.querySelectorAll(".map-choice").length,
      // シーンカードにはシーン名と冒頭1行のみを表示する（サムネイル画像は載せない）
      named: [...document.querySelectorAll<HTMLElement>(".map-card .map-card-name")].filter((p) => (p.textContent ?? "").trim() !== "").length,
    }));
    ok("フローチャート: ⌃2 で開き、シーンのカード（名前つき）と選択肢を並べ、カーソルのシーンを照らす", mapInfo.nodes > 5 && mapInfo.choices > 0 && mapInfo.current !== null && mapInfo.named > 5, JSON.stringify(mapInfo));
    await page.screenshot({ path: join(shots, "map-light.png") });
    await page.keyboard.press("Control+6");
    await page.waitForSelector(".vars-row:not(.vars-head)", { timeout: 10000 });
    ok("変数: ⌘6 で開き、台本の変数を並べる", (await page.locator(".vars-row:not(.vars-head)").count()) > 0);
    await page.keyboard.press("Control+7");
    // ゲーム設定フォームは展開したカテゴリのみ項目を描画するため、カテゴリ見出しとプレビューを確認したうえで対象カテゴリを開いて編集する
    await page.waitForSelector(".game-section", { timeout: 10000 });
    ok("ゲームの設定: ⌘7 で開き、項目のカテゴリと見本を出す", (await page.locator(".game-section").count()) > 5 && (await page.locator(".game-frame").count()) === 1);
    // 起動スプラッシュ演出（ui.splash）を JSON 直書きではなく個別フォーム項目から設定する
    {
      const sec = await openGameSection(page, "splash");
      await sec.scrollIntoViewIfNeeded();
      await sec.locator('[data-field="splash.logos"] .game-list-add').click();
      await sec.locator('[data-field="splash.logos"] .game-list-row select').first().selectOption({ index: 1 });
      await sec.locator('[data-field="splash.notice.title"] input').fill("はじめに");
      await sec.locator('[data-field="splash.notice.blocks"] .game-list-add').click();
      await sec.locator('[data-field="splash.notice.blocks"] .game-list-row textarea').fill("この物語はフィクションです。");
      await sec.locator('[data-field="splash.notice.auto"] input').uncheck();
      await sec.locator('[data-field="splash.fade"] input').fill("900");
      await sec.locator('[data-field="splash.fade"] input').press("Tab");
      await page.waitForTimeout(1200);
      const splash = (JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")) as { ui?: { splash?: { logos?: { image?: string }[]; notice?: { title?: string; blocks?: { text: string }[]; auto?: boolean }; fade?: number } } }).ui?.splash;
      ok("ゲームの設定: 起動の演出のロゴと注意書きを欄で書く", !!splash?.logos?.[0]?.image && splash.notice?.title === "はじめに" && splash.notice.blocks?.[0]?.text === "この物語はフィクションです。" && splash.notice.auto === false && splash.fade === 900, JSON.stringify(splash));
      await sec.screenshot({ path: join(shots, "game-splash.png") });
    }
    // 立ち絵表示設定（ui.chara）: 話者強調モードを選択して強度を入力する
    {
      const sec = await openGameSection(page, "chara");
      await sec.scrollIntoViewIfNeeded();
      await sec.locator('[data-field="chara.focus"] select').selectOption("dim-lower");
      await sec.locator('[data-field="chara.lower"] input').fill("10");
      await sec.locator('[data-field="chara.lower"] input').press("Tab");
      await page.waitForTimeout(1200);
      const chara = (JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")) as { ui?: { chara?: { focus?: string; lower?: number } } }).ui?.chara;
      ok("ゲームの設定: 立ち絵の見せ方で話者強調を選ぶ", chara?.focus === "dim-lower" && chara.lower === 10, JSON.stringify(chara));
      await sec.screenshot({ path: join(shots, "game-chara.png") });
    }
    // 背景別トーン設定（ui.backgroundTones）を背景画像とトーン名のペアで設定し、確認後に削除する
    {
      const sec = await openGameSection(page, "tones");
      const field = sec.locator('[data-field="backgroundTones"]');
      await field.scrollIntoViewIfNeeded();
      await field.locator(".game-list-add").click();
      const row = field.locator(".game-list-row").last();
      await row.locator("select").selectOption("hill_night.webp");
      await row.locator('input[type="text"]').fill("night");
      await row.locator('input[type="text"]').press("Tab");
      await page.waitForTimeout(1200);
      const read = () => (JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")) as { ui?: { backgroundTones?: Record<string, string> } }).ui?.backgroundTones;
      const tones = read();
      ok("ゲームの設定: 背景ごとの色調を欄で書く", tones?.["hill_night.webp"] === "night", JSON.stringify(tones));
      await sec.screenshot({ path: join(shots, "game-background-tones.png") });
      await row.locator(".icon-btn").click();
      await page.waitForTimeout(1200);
      ok("ゲームの設定: 背景ごとの色調の行を消すと項目を外す", read() === undefined, JSON.stringify(read()));
    }
    await page.keyboard.press("Control+9");
    await page.waitForSelector(".proj-section", { timeout: 10000 });
    ok("作品: 開くと基本の設定を出す", (await page.locator(".proj-section").count()) > 0);
    await page.keyboard.press("Control+8");
    await page.waitForTimeout(400);
    await page.locator(".plg-nav", { hasText: "スタンプ帳" }).first().click();
    await page.waitForTimeout(800);
    await page.locator(".plg-nav", { hasText: "スタンプ帳" }).click();
    await page.waitForTimeout(400);
    const book = page.locator('[data-view="stamp-book"]');
    ok("プラグインの画面: ⌘9 で開き、素材の画像を並べる", (await book.isVisible()) && (await book.locator("img").count()) === 1);
    await book.locator('input[type="text"]').fill("夜の星");
    const flushed = await page.evaluate("window.__liminaliaStudio.flush().then(() => 'ok', (e) => String(e))");
    const stamps = existsSync(join(project, "data/stamps.json")) ? (JSON.parse(readFileSync(join(project, "data/stamps.json"), "utf8")) as Record<string, string>) : {};
    ok("プラグインの画面: 作品のデータに書く（flush で保存待ちも）", flushed === "ok" && stamps["stamps/star.png"] === "夜の星", JSON.stringify(stamps));
    await page.keyboard.press("Control+1");
    await page.waitForTimeout(400);
    const tocWidth = () => page.locator(".toc").evaluate((e) => Math.round(e.getBoundingClientRect().width));
    const before = await tocWidth();
    const bar = (await page.locator(".desk > .splitter-left").boundingBox())!;
    await page.mouse.move(bar.x + 4, bar.y + 300);
    await page.mouse.down();
    await page.mouse.move(bar.x + 84, bar.y + 300, { steps: 4 });
    await page.mouse.up();
    ok("欄の幅: 境目をドラッグして目次を広げる", (await tocWidth()) - before > 70, `${before} → ${await tocWidth()}px`);
    await page.locator(".desk > .splitter-left").dblclick();
    ok("欄の幅: ダブルクリックで元の幅", (await tocWidth()) === before);
  }

  // ---- パーツパネルと各ペインの開閉切り替え ----
  {
    // パーツパネルは初期状態で閉じているため、端の折りたたみレールをクリックして開く
    await page.locator('.panel-rail[data-panel="parts"]').click();
    await page.waitForTimeout(200);
    const sections = await page.locator(".blk-sec-title").allTextContents();
    ok("パーツの欄: 部品は区切りごとに並ぶ（よく使う・本文・流れ…）", sections[0] === "よく使う" && sections.includes("本文") && sections.includes("流れ") && sections.includes("サウンド"), sections.join(" "));
    await page.locator(".blk-sec-head", { hasText: "サウンド" }).click();
    await page.waitForTimeout(200);
    const soundOpen = await page.locator(".blk-sec-sound .blk-sec-body").isVisible();
    await page.locator(".blk-sec-head", { hasText: "サウンド" }).click();
    ok("パーツの欄: 区切りの見出しで開閉する", soundOpen && !(await page.locator(".blk-sec-sound .blk-sec-body").isVisible()));
    // 各ペインの開閉（シーン一覧と右ペインはトップバーの「…」メニューから、パーツパネルはヘッダーと端のレールから切り替える）
    const toggle = async (t: string) => {
      if (t === "パーツの欄の表示を切り替え") {
        const close = page.locator('.panel-head[data-panel="parts"] .panel-close');
        return (await close.isVisible()) ? close.click() : page.locator('.panel-rail[data-panel="parts"]').click();
      }
      await page.locator(".topbar-more").click();
      await page.locator(".ctx-item", { hasText: t }).click();
    };
    for (const t of ["シーン一覧の表示を切り替え", "右の欄の表示を切り替え", "パーツの欄の表示を切り替え"]) await toggle(t);
    await page.waitForTimeout(300);
    ok("欄の開閉: 場面の一覧・右の欄・部品の欄を閉じる", !(await page.locator(".toc").isVisible()) && !(await page.locator(".right").isVisible()) && !(await page.locator(".blk-palette").isVisible()));
    for (const t of ["シーン一覧の表示を切り替え", "右の欄の表示を切り替え", "パーツの欄の表示を切り替え"]) await toggle(t);
    await goto(page, 27);
    await page.waitForTimeout(500);
    // 演出の流れ（ミニタイムライン）は初期状態で折りたたまれており、ヘッダーのシェブロンボタンで開閉する
    const flowCollapsed = async () => (await page.locator(".flow.collapsed").count()) === 1;
    const flowBefore = await flowCollapsed();
    await page.locator('button[title="タイムラインの表示を切り替え"]').click();
    await page.waitForTimeout(200);
    ok("欄の開閉: 演出の流れを開く・たたむ", flowBefore && !(await flowCollapsed()));
    await page.locator('button[title="タイムラインの表示を切り替え"]').click();
    await page.waitForTimeout(1500);
  }

  // ---- コード折りたたみ・コマンドチップ・インスペクタフォーム ----
  await page.locator(".script-tools button.toggle").click();
  await goto(page, 101);
  await page.waitForTimeout(300);
  const hiddenCmd = await page.locator(".cm-line", { hasText: "@chara-hide-all time=500ms" }).count();
  ok("畳むと命令の行が隠れる", hiddenCmd === 0);
  await goto(page, 113);
  await page.screenshot({ path: join(shots, "desk-fold-light.png") });
  const chip = page.locator(".cm-line", { hasText: "流れ星が消えるまでに" }).locator(".lim-chip", { hasText: "ソウ smile 右" });
  ok("札（本文の右に要約）", (await chip.count()) > 0);
  await chip.click();
  await page.waitForTimeout(300);
  ok("札を押すとフォーム", await page.locator(".inspector").isVisible());
  // 表情差分を顔サムネイル一覧（face-picker.tsx）から選択して変更する
  await page.locator('.inspector .face-choice[data-variant="surprised"]').click();
  await page.waitForTimeout(200);
  ok("フォームで差分を書き換え", (await lineText(page, 112)) === "@chara ソウ surprised at=right time=400ms", await lineText(page, 112));
  // フォーマット仕様 v4 で旧パラメータ名 fade= は time= に統一されている
  const time = page.locator(".inspector .field", { has: page.locator(".field-name", { hasText: /^time\b/ }) }).locator("input");
  await time.fill("0");
  await time.dispatchEvent("change");
  await page.waitForTimeout(200);
  ok("既定値と同じ値は書かない", (await lineText(page, 112)) === "@chara ソウ surprised at=right", await lineText(page, 112));
  await page.screenshot({ path: join(shots, "inspector-light.png") });
  await page.waitForTimeout(1600);
  ok("自動保存（フォームの変更）", disk("start").split("\n")[111] === "@chara ソウ surprised at=right", `${await status(page)}`);
  // 本文中のインラインコマンド {@…} のチップ表示確認
  await goto(page, 116);
  const inlineChip = page.locator(".lim-chip-inline").first();
  ok("本文中の {@…} の印", (await inlineChip.count()) > 0, (await inlineChip.textContent()) ?? "");
  // インスペクタフォームはカーソル行に追従するため、チップから開いた後もカーソルが通常の本文行へ移動すれば自動的に閉じる
  ok("札から開いたフォームは、カーソルが本文の行へ動くと閉じる", !(await page.locator(".inspector").isVisible()));
  await page.locator(".script-tools button.toggle").click();

  // ---- テキスト編集とデバウンス自動保存 ----
  // End キーは折り返し行の視覚上の行末で止まるため、エディタ幅が狭くならないよう先にパーツパネルを閉じておく
  const partsClose = page.locator('.panel-head[data-panel="parts"] .panel-close');
  if (await partsClose.isVisible()) await partsClose.click();
  await goto(page, 27);
  await page.keyboard.press("End");
  await page.keyboard.type("（追記）");
  ok("編集中の表示", ((await status(page)) ?? "") === "未保存", (await status(page)) ?? "");
  await page.waitForTimeout(1600);
  ok("自動保存（約 1 秒）", disk("start").includes("この坂、こんなに長かったっけ」（追記）") && (await status(page)) === "保存済み", (await status(page)) ?? "");
  // Undo が文字単位（CodeMirror の編集履歴）で動作することを確認する
  await page.keyboard.press("Meta+z");
  ok("取り消し（CodeMirror の履歴）", (await lineText(page, 27)).endsWith("長かったっけ」"), await lineText(page, 27));
  await page.keyboard.press("Meta+Shift+z");
  ok("やり直し", (await lineText(page, 27)).endsWith("」（追記）"), await lineText(page, 27));

  // ---- リアルタイム構文チェックのエラー波線と Quick Fix ----
  await goto(page, 29);
  await page.keyboard.press("End");
  await page.keyboard.type(" volum=50");
  await page.waitForTimeout(700);
  ok("打鍵ごとの検査の下線", (await page.locator(".cm-lintRange-error").count()) > 0, `${await page.locator(".ed-problems").textContent()}`);
  // 自動保存に伴うサーバー再チェック応答が届くと CodeMirror の lint ツールチップが一度閉じるため、保存完了を待ってからホバーする
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent === "保存済み", undefined, { timeout: 10000 });
  await page.waitForTimeout(500);
  const box = (await page.locator(".cm-lintRange-error", { hasText: "volum" }).first().boundingBox())!;
  await page.mouse.move(box.x - 200, box.y + 200);
  await page.waitForTimeout(100);
  await page.mouse.move(box.x + 6, box.y + 6, { steps: 5 });
  await page.waitForTimeout(150);
  await page.mouse.move(box.x + 9, box.y + 6);
  await page.waitForTimeout(900);
  const tip = (await page.locator(".cm-tooltip").allTextContents()).join(" / ");
  ok("hover で直し方", tip.includes("修正案"), tip || `${JSON.stringify(box)}`);
  await page.screenshot({ path: join(shots, "lint-light.png") });
  for (let i = 0; i < 9; i++) await page.keyboard.press("Backspace");
  await page.waitForTimeout(1500);

  // ---- コード補完（オートコンプリート） ----
  await goto(page, 30);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("本文{cli");
  await page.waitForSelector('.cm-tooltip-autocomplete li[aria-selected="true"]');
  await page.waitForTimeout(200);
  await page.keyboard.press("Tab");
  const inlineCompleted = await app(page, "return ed.state.doc.lineAt(ed.state.selection.main.head).text");
  ok("補完: Tab で候補を確定し、閉じ括弧を重ねない", inlineCompleted === "本文{click}", String(inlineCompleted));
  await app(page, "const l = ed.state.doc.lineAt(ed.state.selection.main.head); ed.view.dispatch({ changes: { from: l.from - 1, to: l.to } })");
  await goto(page, 30);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("@cha");
  await page.waitForTimeout(400);
  ok("補完: 命令名", (await page.locator(".cm-tooltip-autocomplete li", { hasText: "chara" }).count()) > 0);
  await page.keyboard.type("ra ア");
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await page.keyboard.type(" ");
  await page.waitForTimeout(400);
  const variants = await page.locator(".cm-tooltip-autocomplete li").allTextContents();
  ok("補完: キャストと差分", variants.some((v) => v.includes("smile")), variants.join(" / "));
  // 全コマンド行に記述可能な条件ガード if=(式) も補完候補に含まれることを確認する
  ok("補完: 行の if=", variants.some((v) => v.includes("if=")), variants.join(" / "));
  await page.screenshot({ path: join(shots, "completion-light.png") });
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(500);
  ok("補完: 差分の縮小画像", (await page.locator(".cm-completionInfo img.lim-thumb").count()) > 0);
  await page.keyboard.press("Enter");
  await page.keyboard.type(" at=");
  await page.waitForTimeout(400);
  const positions = await page.locator(".cm-tooltip-autocomplete li").allTextContents();
  ok("補完: 立ち位置", positions.some((p) => p.includes("left")), positions.join(" / "));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Meta+z");
  // 補完検証用に追加した行を削除して元に戻す
  await app(page, `const l = ed.state.doc.line(31); if (l.text.startsWith("@chara アカリ")) ed.view.dispatch({ changes: { from: l.from - 1, to: l.to } });`);
  await page.waitForTimeout(1600);

  // ---- 候補値を持つ文字列パラメータの補完（背景トーン名など） ----
  {
    await goto(page, 30);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("@bg hill_night.webp tone=");
    await page.waitForTimeout(500);
    const tones = await page.locator(".cm-tooltip-autocomplete li").allTextContents();
    ok("補完: 背景の色調（tone=）の候補", ["night", "evening", "plain", "none"].every((t) => tones.some((i) => i.includes(t))), tones.join(" / "));
    await page.screenshot({ path: join(shots, "completion-tone-light.png") });
    await page.keyboard.press("Escape");
    await app(page, `const l = ed.state.doc.line(31); if (l.text.startsWith("@bg hill_night.webp tone=")) ed.view.dispatch({ changes: { from: l.from - 1, to: l.to } });`);
    await page.waitForTimeout(1600);
  }

  // ---- アセットパスの補完候補と、入力中の未存在アセット検出 ----
  {
    await goto(page, 30);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("@bg ");
    await page.waitForTimeout(500);
    const items = await page.locator(".cm-tooltip-autocomplete li").allTextContents();
    ok("補完: 素材のフォルダの候補", ["hill_dusk.webp", "hill_morning.webp", "hill_night.webp"].every((f) => items.some((i) => i.includes(f))), items.join(" / "));
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(500);
    ok("補完: 背景の縮小画像", (await page.locator(".cm-completionInfo img.lim-thumb").count()) > 0);
    await page.screenshot({ path: join(shots, "completion-asset-light.png") });
    await page.keyboard.press("Escape");
    await page.keyboard.type("nothing.png");
    await page.waitForTimeout(600);
    const missing = await page.locator(".cm-lintRange-error", { hasText: "nothing.png" }).count();
    ok("打鍵中の検査: 無い素材", missing > 0 && (await status(page)) === "未保存", `${missing}・${await status(page)}`);
    // 存在しない画像パスを指定したコマンドチップのホバープレビュー表示
    const chipBox = (await page.locator(".lim-chip-bg", { hasText: "nothing" }).first().boundingBox())!;
    await page.mouse.move(chipBox.x + 5, chipBox.y + 5);
    await page.mouse.move(chipBox.x + 8, chipBox.y + 6);
    await page.waitForTimeout(900);
    const failed = (await page.locator(".lim-peek").textContent()) ?? "";
    ok("覗き窓: 読めない画像はそう出す", failed.includes("画像を読み込めません"), failed);
    await page.screenshot({ path: join(shots, "peek-missing-light.png") });
    await page.mouse.move(700, 600);
    await app(page, `const l = ed.state.doc.line(31); if (l.text.startsWith("@bg nothing")) ed.view.dispatch({ changes: { from: l.from - 1, to: l.to } });`);
    await page.waitForTimeout(1600);
  }

  // ---- 未編集状態での外部ファイル変更の自動取り込み ----
  const before = disk("start");
  writeFileSync(join(scenario, "start.lim"), before.replace("丸い屋根の、", "丸い屋根の、（外で直した）"));
  await page.waitForTimeout(1200);
  ok("外の変更を静かに読み直す", (await app(page, "return ed.text()") as string).includes("（外で直した）") && (await status(page)) === "ほかのアプリでの変更を読み込みました", (await status(page)) ?? "");

  // ---- 手動更新: 外部で追加・変更されたファイルの再読み込みと、liminalia.json 変更時の再起動案内 ----
  {
    const update = {
      click: async () => {
        await page.locator(".topbar-more").click();
        await page.locator(".ctx-item", { hasText: "更新" }).click();
      },
    };
    const notice = async () => (await page.locator(".notice").textContent()) ?? "";
    writeFileSync(join(scenario, "extra.lim"), "# extra\n外で足したファイル。\n");
    writeFileSync(join(scenario, "start.lim"), disk("start").replace("（外で直した）", "（更新で読んだ）"));
    await update.click();
    await page.waitForTimeout(2500);
    const read = (await app(page, "return ed.text()")) as string;
    ok(
      "更新: 外で足したファイルが目次に出て、開いているファイルも読み直す",
      (await page.locator(".toc-file", { hasText: "extra" }).count()) > 0 && read.includes("（更新で読んだ）") && (await notice()) === "最新の状態に更新しました",
      await notice(),
    );
    ok("更新: 舞台がつながり直してその行を出す", (await app(page, "return s.debug.stageShown() !== null || s.debug.stageStill()")) === true);
    const configPath = join(project, "liminalia.json");
    const config = readFileSync(configPath, "utf8");
    writeFileSync(configPath, config.replace(/"title":\s*"[^"]*"/, '"title": "更新の確かめ"'));
    await update.click();
    await page.waitForTimeout(1200);
    ok("更新: 作品の設定が変わったら、起動し直すよう知らせる（ブラウザ）", (await notice()).includes("再起動"), await notice());
    writeFileSync(configPath, config);
    unlinkSync(join(scenario, "extra.lim"));
    await page.waitForTimeout(800);
  }

  // ---- 409 競合解決: 編集中に外部で別行が変更された場合の自動3方向マージ ----
  await goto(page, 37);
  await page.keyboard.press("End");
  await page.keyboard.type("（ここで）");
  writeFileSync(join(scenario, "start.lim"), disk("start").replace("流れ星を見に来たんだろう。", "流れ星を見に来たんだろう？"));
  await page.keyboard.press("Meta+s");
  await page.waitForTimeout(1800);
  const merged = disk("start");
  ok("重ならない変更は自動で合わせる", merged.includes("（ここで）") && merged.includes("見に来たんだろう？"), (await status(page)) ?? "");

  // ---- 同一行への競合変更時にマージ選択ダイアログで解決するフロー ----
  await goto(page, 35);
  await page.keyboard.press("End");
  await page.keyboard.type("（こちら）");
  writeFileSync(join(scenario, "start.lim"), disk("start").replace("だれの物でもないから」", "だれの物でもないから」（あちら）"));
  await page.keyboard.press("Meta+s");
  await page.waitForTimeout(800);
  const dialog = page.locator(".dialog.merge");
  ok("重なったら両方を見せて選ばせる", await dialog.isVisible(), (await status(page)) ?? "");
  const flushRejected = await page.evaluate("window.__liminaliaStudio.flush().then(() => 'resolved', (r) => String(r))");
  ok("合わせ直し中の flush は拒否", String(flushRejected).includes("競合"), String(flushRejected));
  await page.screenshot({ path: join(shots, "merge-light.png") });
  await dialog.locator(".merge-side.theirs button").first().click();
  await dialog.locator("footer button.primary").click();
  await page.waitForTimeout(1800);
  ok("選んだ側で合わせて書く", disk("start").includes("（あちら）") && !disk("start").includes("（こちら）"), (await status(page)) ?? "");
  const flushed = await page.evaluate("window.__liminaliaStudio.flush().then(() => 'resolved', (r) => String(r))");
  ok("flush は解決する", flushed === "resolved", String(flushed));

  // ---- ⌘K シーンジャンプと ⌥PageDown による次ラベル移動 ----
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("telescope");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  ok("⌘P でラベルへ", (await app(page, "return ed.cursorLine()")) === 58, `${await app(page, "return ed.cursorLine()")}`);
  await page.keyboard.press("Alt+PageDown");
  ok("⌥PageDown で次のラベル", (await app(page, "return ed.cursorLine()")) === 74, `${await app(page, "return ed.cursorLine()")}`);

  // ---- UI ズーム倍率変更ショートカット（⌘+ / ⌘0） ----
  await page.keyboard.press("Meta+=");
  const zoomed = await page.locator(".topbar button", { hasText: "%" }).textContent();
  await page.keyboard.press("Meta+0");
  ok("⌘＋ で文字を大きく、⌘0 で戻す", zoomed === "110%" && (await page.locator(".topbar button", { hasText: "%" }).textContent()) === "100%", zoomed ?? "");

  // ---- プロジェクト全体検索（⌘⇧F） ----
  await page.keyboard.press("Meta+Shift+f");
  await page.keyboard.type("夜明け");
  await page.waitForTimeout(700);
  ok("全体の検索", (await page.locator(".toc-hit").count()) > 0, `${await page.locator(".toc-results p").first().textContent()}`);
  await page.locator(".toc-search").fill("");
  await page.locator(".toc-search").dispatchEvent("input");

  // ---- チェック画面での診断カテゴリ複数選択フィルタ ----
  {
    writeFileSync(join(scenario, "broken.lim"), ["@nosuch", "@bg missing.png", "@jump #nowhere", "@se lost.wav", "@chara ダレ normal"].join("\n"));
    await page.waitForTimeout(1000);
    await page.locator(".tab", { hasText: "チェック" }).click();
    await page.locator(".check-rerun, .check-clear-actions button").first().click();
    await page.waitForTimeout(1200);
    const all = await page.locator(".check-surface .diag-list li").count();
    await page.locator('.check-pill[data-category="asset"]').click();
    const shown = await page.locator(".check-surface .diag-list li").allTextContents();
    ok("点検: 分類で絞る", all >= 5 && shown.length === 2 && shown.every((t) => t.includes("素材")), `${all} 件 → ${shown.length} 件 ${shown.join(" / ")}`);
    await page.locator('.check-pill[data-category="target"]').click();
    // 大規模ファイル（big.lim）側の未到達シーン（info）もジャンプ先カテゴリに含まれるため、broken.lim 分のみを抽出して件数を検証する
    // （内訳: 未存在アセット2件、未定義ラベル1件、@jump 直後の未到達行1件の計4件）
    const two = (await page.locator(".check-surface .diag-list li").allTextContents()).filter((t) => t.includes("broken.lim")).length;
    ok("点検: 分類はいくつでも選べる", two === 4, `${two} 件`);
    await page.screenshot({ path: join(shots, "check-filter-light.png") });
    await page.locator(".check-filter button").click();
    ok("点検: すべて表示に戻す", (await page.locator(".check-surface .diag-list li").count()) === all);
    unlinkSync(join(scenario, "broken.lim"));
    await page.waitForTimeout(800);
    await page.locator(".tab", { hasText: "シナリオ" }).click();
  }

  // ---- チェック画面から未到達行へのジャンプ ----
  await page.locator(".tab", { hasText: "チェック" }).click();
  await page.locator(".check-actions button.primary, .check-clear-actions button:not(.ghost)").first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(shots, "check-light.png") });
  // 未到達行カードの先頭範囲（「start 18–23」など）をクリックすると、その開始行へエディタが遷移する
  const unreached = page.locator(".check-range").first();
  const target = Number(/(\d+)(?:–\d+)?$/.exec((await unreached.textContent()) ?? "")?.[1]);
  await unreached.click();
  await page.waitForTimeout(400);
  ok("点検から机のその行へ", (await app(page, "return ed.cursorLine()")) === target && (await page.locator(".desk").isVisible()), `${target}`);

  // ---- 8,000行規模ファイルでの入力パフォーマンス計測 ----
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("big.lim");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2500);
  const lines = await app(page, "return ed.state.doc.lines");
  await goto(page, 4000);
  // 1打鍵あたりの同期更新処理（行分類・持続状態トラック・コマンドチップ・スイープ行番号シフト・DOM 更新）の所要時間を計測する
  const perKey = (await page.evaluate(`(async () => {
    const ed = window.__liminaliaStudioApp.debug.editor;
    const times = [];
    for (let i = 0; i < 60; i++) {
      const pos = ed.state.selection.main.head;
      const t0 = performance.now();
      ed.view.dispatch({ changes: { from: pos, insert: "あ" }, selection: { anchor: pos + 1 }, userEvent: "input.type" });
      ed.view.dom.getBoundingClientRect();
      times.push(performance.now() - t0);
      await new Promise((r) => requestAnimationFrame(() => r()));
    }
    times.sort((a, b) => a - b);
    return { median: times[30], p95: times[57], max: times[59] };
  })()`)) as { median: number; p95: number; max: number };
  // 入力停止 250ms 後に走るリアルタイム構文チェック1回あたりの所要時間を計測する
  const lintMs = (await page.evaluate(`(async () => {
    const debug = window.__liminaliaStudioApp.debug;
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) debug.lint();
    return (performance.now() - t0) / 5;
  })()`)) as number;
  // Playwright からの実キー入力における1文字あたりの平均処理時間を計測する
  const t0 = Date.now();
  await page.keyboard.type("いろはにほへとちりぬるをわかよたれそつねならむ".repeat(2), { delay: 0 });
  const typed = (Date.now() - t0) / 48;
  results.push(
    `PERF 8,000 行級（${lines} 行）: 一打鍵の同期の更新 中央値 ${perKey.median.toFixed(1)}ms / 95% ${perKey.p95.toFixed(1)}ms / 最大 ${perKey.max.toFixed(1)}ms、検査一回 ${lintMs.toFixed(1)}ms、キー入力 1 文字あたり ${typed.toFixed(1)}ms`,
  );
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(shots, "big-file-light.png") });
  ok("大きなファイルも保存", disk("big").includes("いろはにほへと"), (await status(page)) ?? "");
  // 持続状態トラックがスイープ取得範囲外（ファイル先頭〜末尾全体）にも途切れず描画されることを確認する
  {
    await page.waitForTimeout(2500);
    const bands = (await app(page, "return s.debug.bands()")) as { whole: boolean; lanes: { id: string; segments: [number, number, string][] }[] };
    const bg = bands.lanes.find((l) => l.id === "bg");
    const first = Math.min(...(bg?.segments.map((x) => x[0]) ?? [Infinity]));
    const last = Math.max(...(bg?.segments.map((x) => x[1]) ?? [0]));
    const total = Number(await app(page, "return ed.state.doc.lines"));
    ok("帯をファイル全体で描く", bands.whole && first < 100 && last > total - 100, `材料 ${bands.whole ? "全体" : "範囲"}・背景の帯 ${first}〜${last} 行 / ${total} 行・帯 ${bands.lanes.length} 本`);
    const sizes = (await page.evaluate(`(async () => {
      const api = "/__liminalia/studio/api";
      const t0 = performance.now();
      const track = await (await fetch(api + "/sweep/stage?file=big")).text();
      const t1 = performance.now();
      const sweep = await (await fetch(api + "/sweep?file=big")).text();
      return { track: track.length, trackMs: t1 - t0, sweep: sweep.length };
    })()`)) as { track: number; trackMs: number; sweep: number };
    results.push(`PERF 8,000 行級の帯の材料 ${(sizes.track / 1024).toFixed(1)}KB（${sizes.trackMs.toFixed(0)}ms・覚えたあと）、現在地の全体 ${(sizes.sweep / 1024 / 1024).toFixed(2)}MB`);
    await page.screenshot({ path: join(shots, "big-file-bands-light.png") });
  }

  // ---- インスペクタフォームでのアセット選択候補 ----
  {
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("start.lim");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    const bgLine = ((await app(page, "return ed.text()")) as string).split("\n").indexOf("@bg hill_dusk.webp") + 1;
    await app(page, `s.openInspector({ line: ${bgLine} })`);
    await page.waitForTimeout(300);
    const input = page.locator(".inspector .field", { hasText: "image" }).locator("input").first();
    await input.focus();
    await page.waitForTimeout(300);
    const options = await page.locator(".inspector .asset-list li[role=option]").count();
    const thumbs = await page.locator(".inspector .asset-list li img").count();
    ok("フォーム: 素材の候補（縮小画像つき）", options === 3 && thumbs === 3 && (await page.locator(".inspector .asset-current img").count()) === 1, `${options} 件・画像 ${thumbs}`);
    await page.screenshot({ path: join(shots, "inspector-asset-light.png") });
    await page.locator(".inspector .asset-list li", { hasText: "hill_night.webp" }).dispatchEvent("mousedown");
    await page.waitForTimeout(300);
    ok("フォーム: 候補を押すとその素材に", (await lineText(page, bgLine)) === "@bg hill_night.webp", await lineText(page, bgLine));
    await page.locator(".inspector button.ghost").first().click();
    await page.waitForTimeout(1600);
    ok("フォームの素材の変更も保存", disk("start").includes("@bg hill_night.webp"), (await status(page)) ?? "");
  }

  // ---- ファイルの変更履歴ダイアログからの過去バージョン復元 ----
  {
    const beforeRestore = disk("start");
    await page.locator(".ed-title").click();
    await page.locator(".ctx-item", { hasText: "変更履歴" }).click();
    await page.waitForTimeout(800);
    const dialog = page.locator(".dialog.history");
    const entries = await dialog.locator(".history-item").count();
    // アセット変更前の直前スナップショットを選択して差分を確認・復元する
    await dialog.locator(".history-item").nth(0).click();
    await page.waitForTimeout(500);
    const removed = await dialog.locator(".diff-row.removed").allTextContents();
    const added = await dialog.locator(".diff-row.added").allTextContents();
    ok("前の版: 一覧と、今の内容との差分", entries >= 3 && removed.some((t) => t.includes("hill_dusk")) && added.some((t) => t.includes("hill_night")), `${entries} 版・消えた行 ${removed.length}・増えた行 ${added.length}`);
    const text = (await dialog.textContent()) ?? "";
    ok("前の版: 仕組みの言葉を出さない", !/git|hash|commit|JSON/i.test(text));
    await page.screenshot({ path: join(shots, "history-light.png") });
    const restoreTo = (await page.evaluate(`(async () => {
      const list = await (await fetch("/__liminalia/studio/api/history?file=start")).json();
      return (await (await fetch("/__liminalia/studio/api/history/item?file=start&id=" + list[0].id)).json()).text;
    })()`)) as string;
    await dialog.locator(".history-foot button.primary").click();
    await page.waitForTimeout(1500);
    ok("前の版: この版に戻す（書き込み口で保存）", disk("start") === restoreTo && disk("start").includes("@bg hill_dusk.webp"), (await status(page)) ?? "");
    const after = await dialog.locator(".history-item").count();
    const top = (await page.evaluate(`(async () => {
      const list = await (await fetch("/__liminalia/studio/api/history?file=start")).json();
      return (await (await fetch("/__liminalia/studio/api/history/item?file=start&id=" + list[0].id)).json()).text;
    })()`)) as string;
    // 同一分内の古いスナップショットは間引かれるため、復元後の履歴件数は +0 または +1 になる
    ok("前の版: 戻す前の内容も残る（戻したことも取り消せる）", after >= entries && after <= entries + 1 && top === beforeRestore && (await dialog.locator(".history-notice").isVisible()), `${entries} → ${after} 版`);
    await page.screenshot({ path: join(shots, "history-restored-light.png") });
    await page.keyboard.press("Escape");
    ok("前の版: Esc で閉じる", !(await dialog.isVisible()));
    await page.keyboard.press("Meta+z");
    await page.waitForTimeout(1600);
    ok("戻したあとも ⌘Z で取り消せる", disk("start") === beforeRestore, (await status(page)) ?? "");
  }

  // ---- 英語 UI 表示: パーツパネルとコード補完にコマンドの英語説明（summaryEn / docEn）を表示 ----
  {
    const en = await newPage({ locale: "en-US", viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    en.on("pageerror", (e) => errors.push(e.message));
    await en.goto(`${url}?lang=en`);
    await en.waitForSelector(".cm-content");
    await en.waitForTimeout(1500);
    await goto(en, 27);
    // パーツパネルが閉じていれば端の折りたたみレールから開く
    if (!(await en.locator(".blk-search").isVisible())) await en.locator('.panel-rail[data-panel="parts"]').click();
    await en.waitForTimeout(300);
    // 英語キーワードでのパーツ検索（"fade to black" は @mask の keywordsEn に登録されている）
    await en.locator(".blk-search").fill("fade to black");
    await en.waitForTimeout(400);
    const found = await en.locator(".blk-part").allTextContents();
    ok("英語: パーツを英語の言葉で探せる", found.length > 0, found.join(" / "));
    await en.locator(".blk-search").fill("quake");
    await en.waitForTimeout(400);
    await en.locator(".blk-part").first().hover();
    await en.waitForTimeout(800);
    const card = (await en.locator(".part-card").textContent()) ?? "";
    ok("英語: パーツの札の説明が英語", card.includes("Shake the screen") && card.includes("Number of shakes") && !/[ぁ-んァ-ン]/.test(card.replace(/@\S+/g, "")), card.slice(0, 200));
    await en.screenshot({ path: join(shots, "en-part-card.png") });
    await en.locator(".blk-search").fill("");
    // キャラクター名を含む使用例では英語用の exampleEn（英語 ID の Akari など）が表示されることを確認する
    if (!(await en.locator(".blk-search").isVisible())) await en.locator('.panel-rail[data-panel="parts"]').click();
    await en.waitForTimeout(300);
    await en.locator(".blk-search").fill("chara-shake");
    await en.waitForTimeout(400);
    await en.locator(".blk-part").first().hover();
    await en.waitForTimeout(800);
    const example = (await en.locator(".part-card .part-card-example").textContent().catch(() => "")) ?? "";
    ok("英語: パーツの札の例が英語の例", example === "@chara-shake Akari count=1 swing=20", example);
    await en.screenshot({ path: join(shots, "en-part-card-example.png") });
    await en.locator(".blk-search").fill("");
    await en.mouse.move(0, 0);
    // 折り返し行では End キーが視覚行末で止まるため、30行目の末尾に改行を挿入して空行で補完を入力する
    await app(en, "const l = ed.state.doc.line(30); ed.view.dispatch({ changes: { from: l.to, insert: '\\n' }, selection: { anchor: l.to + 1 } }); ed.view.focus()");
    await en.waitForTimeout(300);
    await en.keyboard.type("@quak");
    await en.waitForTimeout(500);
    const item = (await en.locator(".cm-tooltip-autocomplete li", { hasText: "quake" }).first().textContent()) ?? "";
    ok("英語: 補完の命令の説明が英語", item.includes("Shake the screen"), item);
    const info = (await en.locator(".cm-completionInfo").textContent().catch(() => "")) ?? "";
    ok("英語: 補完の詳しい説明も英語", info.includes("Horizontal amplitude"), info.slice(0, 200));
    await en.screenshot({ path: join(shots, "en-completion.png") });
    await en.keyboard.press("Enter");
    await en.keyboard.type(" cou");
    await en.waitForTimeout(500);
    const param = (await en.locator(".cm-completionInfo").textContent().catch(() => "")) ?? "";
    ok("英語: 補完のパラメータの説明が英語", param.includes("Number of shakes"), param);
    await en.screenshot({ path: join(shots, "en-completion-param.png") });
    await en.keyboard.press("Escape");
    // 検証用に入力途中の行を削除し、未保存のままページを閉じる
    await app(en, `const l = ed.state.doc.line(31); if (l.text.startsWith("@quake")) ed.view.dispatch({ changes: { from: l.from - 1, to: l.to } });`);
    await en.close();
  }

  // ---- ダークテーマでの表示・撮影確認 ----
  const dark = await open("dark");
  await goto(dark, 108);
  await dark.screenshot({ path: join(shots, "desk-dark.png") });
  await dark.locator("button.toggle").click();
  await goto(dark, 113);
  await dark.locator(".lim-chip").first().click();
  await dark.waitForTimeout(300);
  await dark.screenshot({ path: join(shots, "desk-fold-dark.png") });
  await dark.locator(".tab", { hasText: "チェック" }).click();
  await dark.locator(".check-actions button.primary, .check-clear-actions button:not(.ghost)").first().click();
  await dark.waitForTimeout(1500);
  await dark.screenshot({ path: join(shots, "check-dark.png") });
  // epilogue.lim（到達ルート表示付き）の確認
  await dark.locator(".tab", { hasText: "シナリオ" }).click();
  await dark.keyboard.press("Meta+k");
  await dark.keyboard.type("epilogue");
  await dark.keyboard.press("Enter");
  await dark.waitForTimeout(1500);
  await goto(dark, 16);
  ok("別のファイルの道筋", ((await dark.locator(".route").textContent()) ?? "").includes("→"), (await dark.locator(".route").textContent()) ?? "");
  await dark.screenshot({ path: join(shots, "epilogue-dark.png") });
  await dark.keyboard.press("Meta+k");
  await dark.keyboard.type("start.lim");
  await dark.keyboard.press("Enter");
  await dark.waitForTimeout(1000);
  await dark.locator(".ed-title").click();
    await dark.locator(".ctx-item", { hasText: "変更履歴" }).click();
  await dark.waitForTimeout(800);
  await dark.locator(".dialog.history .history-item").nth(1).click();
  await dark.waitForTimeout(500);
  await dark.screenshot({ path: join(shots, "history-dark.png") });
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await browser.close();
  await server.close();
}
console.log(results.join("\n"));
if (errors.length) console.log(`画面のエラー:\n${errors.join("\n")}`);
console.log(`スクリーンショット: ${shots}`);
process.exit(0);
