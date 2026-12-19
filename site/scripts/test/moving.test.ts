import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { findChromium } from "../../../packages/cli/src/chromium.ts";
import { hideParticles, movingBoxes, timeSpans, toImage, unstableBoxes } from "../shots/moving.ts";

/**
 * スクリーンショット比較の除外領域検出（scripts/shots/moving.ts）のテスト。
 * ループアニメーション中の小要素（クリック待ちアイコンの点滅など）、日時テキスト、文字送り途中の本文、
 * パーティクル用キャンバスの領域を、縮小表示されたプレビュー iframe 内の要素も含めてページ座標系で算出できるか検証する。
 * ブラウザを使うテストは Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 指定時のみ実行する。
 */

describe("時刻の文字", () => {
  it("Studio とゲームの日時の書き方を、日付ごと拾う", () => {
    for (const text of ["今日 14:20:13", "今日 9:05:03", "昨日 23:59:01", "10月21日 9:30:12", "2025年10月21日 9:30:12", "Today 14:20:13", "Yesterday 9:05:03", "11/19 9:30:12", "2025/11/19 9:30:12", "2026/11/20 14:28", "3 分前", "たった今", "12 min ago", "just now"])
      expect(timeSpans(text), text).toEqual([{ at: 0, text }]);
    // 文中に日時が含まれる場合は日時部分のみを抽出する
    expect(timeSpans("今日 14:27:36 から 3 行削除、5 行追加")).toEqual([{ at: 0, text: "今日 14:27:36" }]);
  });

  it("時刻でない数は拾わない", () => {
    for (const text of ["16:9", "このシーン 135 字", "start.lim 7 行目", "lim:12", "1.3 KB", "v0.6.0", "@wait 500", "8 行目", "BGM の音量 40"]) expect(timeSpans(text), text).toEqual([]);
  });
});

const GAME = `<style>
  body { margin: 0; width: 1280px; height: 720px; }
  @keyframes blink { 50% { opacity: 0; } }
  @keyframes once { to { opacity: 0.5; } }
  .glyph { position: absolute; left: 600px; top: 500px; width: 20px; height: 20px; background: red; animation: blink 1s infinite; }
  .big { position: absolute; left: 0; top: 0; width: 400px; height: 300px; background: blue; animation: blink 1s infinite; }
  .once { position: absolute; left: 900px; top: 100px; width: 20px; height: 20px; background: green; animation: once 10s; }
</style><div class="glyph"></div><div class="big"></div><div class="once"></div>`;

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("写真で比べない所", { timeout: 60_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("縮めて置いたフレームの中の、繰り返し動く小さな要素だけを、ページの座標で返す", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    // 1280×720 のゲーム画面 iframe を (100, 50) に scale(0.5) で配置する（Studio のプレビューと同じ縮小配置）
    await page.setContent(
      `<body style="margin:0"><iframe srcdoc="${GAME.replace(/"/g, "&quot;")}" style="position:absolute;left:100px;top:50px;width:1280px;height:720px;border:0;transform:scale(0.5);transform-origin:0 0"></iframe></body>`,
    );
    await page.frames()[1]!.waitForLoadState();
    const boxes = await movingBoxes(page);
    // 1回限りのアニメーション（.once）と大きな要素（.big）は除外対象に含めず、小要素のみ上下左右にサイズの半分ずつ広げた矩形を返す
    expect(boxes).toHaveLength(1);
    const [b] = boxes;
    expect(b!.x).toBeCloseTo(100 + 600 * 0.5 - 5, 0);
    expect(b!.y).toBeCloseTo(50 + 500 * 0.5 - 5, 0);
    expect(b!.width).toBeCloseTo(20, 0);
    expect(b!.height).toBeCloseTo(20, 0);
    // ビューポート（1000×800）を幅 1800px の出力画像にリサイズしたときのピクセル座標への変換を確認する
    const [area] = toImage(boxes, { x: 0, y: 0, width: 1000, height: 800 }, 1800);
    expect(area!.x).toBe(Math.floor(395 * 1.8));
    expect(area!.y).toBe(Math.floor(295 * 1.8));
    await page.close();
  });

  it("時刻の文字、出している途中の本文、粒のキャンバスの範囲を返し、出し終えた本文は返さない", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const game = `<style>
      body { margin: 0; width: 1280px; height: 720px; font: 28px sans-serif; }
      @keyframes reveal { from { opacity: 0; } to { opacity: 1; } }
      .ch { opacity: 0; animation: reveal 120ms forwards; }
      .text { position: absolute; left: 100px; top: 560px; width: 1000px; }
      canvas { position: absolute; left: 0; top: 0; width: 1280px; height: 720px; }
    </style><canvas class="lim-particles" width="1280" height="720"></canvas>
    <div class="text" id="typing"><span><span class="ch">雪</span><span class="ch">だ</span><span class="ch" style="animation-delay: 30s">。</span></span></div>
    <div class="text" id="shown" style="top: 640px"><span><span class="ch">朝</span></span></div>
    <p style="position:absolute;left:900px;top:20px;margin:0">2026/11/20 14:28</p>`;
    await page.setContent(
      `<body style="margin:0;font:16px sans-serif"><ul style="margin:0;padding:20px"><li>draft <span id="when">今日 9:05:03</span></li><li>このシーン 135 字、16:9</li></ul>
      <p style="position:absolute;left:20px;top:70px;margin:0;width:600px"><b>今日 14:27:36</b> から <span id="after">3 行削除、5 行追加</span></p>
      <iframe srcdoc="${game.replace(/"/g, "&quot;")}" style="position:absolute;left:100px;top:100px;width:1280px;height:720px;border:0;transform:scale(0.5);transform-origin:0 0"></iframe></body>`,
    );
    await page.frames()[1]!.waitForLoadState();
    // 1〜2文字目は表示済み、3文字目は 30 秒遅延でアニメーション途中とし、下段のテキストは全文字表示完了の状態にする
    await page.waitForTimeout(400);
    const u = await unstableBoxes(page);
    const inside = (outer: { x: number; y: number; width: number; height: number }, inner: { x: number; y: number; width: number; height: number }) =>
      outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
    // 日時: メインページの2件と iframe 内のセーブ日時1件のみ検出し、「135 字」や「16:9」は誤検出しない
    expect(u.times).toHaveLength(3);
    const when = (await page.locator("#when").boundingBox())!;
    expect(u.times.some((b) => inside(b, when))).toBe(true);
    // 日時の桁数変化で位置がずれる同一行の後続テキストも除外矩形に含まれることを確認する
    const after = (await page.locator("#after").boundingBox())!;
    expect(u.times.some((b) => inside(b, after))).toBe(true);
    const frame = page.frames()[1]!;
    const date = (await frame.locator("p").boundingBox())!;
    expect(u.times.some((b) => inside(b, date))).toBe(true);
    // 文字送り中テキスト: アニメーション途中のコンテナ全体（表示済み文字を含む）が対象になり、完了済みの下段テキストは含まれない
    expect(u.typing).toHaveLength(1);
    for (const ch of await frame.locator("#typing .ch").all()) expect(inside(u.typing[0]!, (await ch.boundingBox())!)).toBe(true);
    expect(inside(u.typing[0]!, (await frame.locator("#shown .ch").boundingBox())!)).toBe(false);
    // パーティクル: iframe のオフセットと縮小率が反映されたキャンバス矩形になることを確認する
    expect(u.particles).toEqual([{ x: 100, y: 100, width: 640, height: 360 }]);
    // パーティクルキャンバスの非表示・再表示の切り替えを確認する
    await hideParticles(page, true);
    expect(await frame.locator("canvas").evaluate((c) => getComputedStyle(c).visibility)).toBe("hidden");
    await hideParticles(page, false);
    expect(await frame.locator("canvas").evaluate((c) => getComputedStyle(c).visibility)).toBe("visible");
    await page.close();
  });

  it("撮影と同じ tsx で動かしても範囲を返す（ページで動く関数に tsx が足す __name で止まらない）", () => {
    // 実撮影と同じ node --import tsx 実行時に、ブラウザ側へシリアライズされる関数内で __name 未定義エラーが起きないことを確認する
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const script = `
      import { chromium } from "playwright-core";
      import { findChromium } from "./packages/cli/src/chromium.ts";
      import { unstableBoxes } from "./site/scripts/shots/moving.ts";
      const b = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
      const p = await b.newPage();
      await p.setContent('<style>@keyframes k{50%{opacity:0}} i{display:inline-block;width:10px;height:10px;animation:k 1s infinite}</style><p>今日 9:05:03</p><i></i><canvas class="lim-particles" width="100" height="100"></canvas>');
      console.log(JSON.stringify(await unstableBoxes(p)));
      await b.close();`;
    const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: repo, encoding: "utf8" });
    expect(run.stderr).toBe("");
    const u = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as Record<string, unknown[]>;
    expect([u.moving!.length, u.times!.length, u.particles!.length]).toEqual([1, 1, 1]);
  });
});
