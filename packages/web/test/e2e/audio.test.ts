import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * Web Audio による音声再生制御を実ブラウザで検証する。
 * - デコード中に次の BGM、同一チャンネルの効果音、または停止コマンドが発行された場合は、先行していた音声を再生開始しない（再生されると停止不能な孤立ループ音源になりメモリリークするため）
 * - デコード時のサンプルレート上限を 48kHz に抑える（96kHz 出力デバイスでも展開後の AudioBuffer サイズが倍増しないようにする）
 */

/** 無音のステレオ 16-bit PCM WAV データを生成する。 */
function wav(seconds: number, rate = 44_100): Buffer {
  const samples = Math.round(seconds * rate);
  const data = samples * 4;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(data, 40);
  return b;
}

/** start() 済みかつ stop() も ended も完了していない再生中 AudioBufferSourceNode の秒数リストを追跡するスクリプト。 */
const TRACK = `
  window.__sounding = new Set();
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    window.__sounding.add(this);
    this.addEventListener("ended", () => window.__sounding.delete(this));
    return start.apply(this, a);
  };
  const stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.stop = function (...a) {
    window.__sounding.delete(this);
    return stop.apply(this, a);
  };
`;
const SOUNDING = `[...window.__sounding].map((s) => Math.round(s.buffer.duration)).sort((a, b) => a - b)`;

describe.skipIf(!e2e)("音（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  const dir = mkdtempSync(join(tmpdir(), "liminalia-e2e-audio-"));
  beforeAll(async () => {
    // 尺の長い音声ほどデコードに時間がかかり、後から要求した短い音声より遅れてデコード完了する状況を再現する
    const files: Record<string, string> = {};
    for (const [name, seconds] of [["long", 40], ["short", 2], ["se-long", 30], ["se-short", 3]] as const) {
      const path = join(dir, `${name}.wav`);
      writeFileSync(path, wav(seconds));
      files[`assets/${name.startsWith("se") ? "se" : "bgm"}/${name}.wav`] = path;
    }
    const scenario = [
      "@window show",
      "@bgm long.wav",
      "@bgm short.wav",
      "@se se-long.wav channel=1 loop=true",
      "@se se-short.wav channel=1 loop=true",
      "鳴らした。",
      "@bgm long.wav",
      "@stop-bgm",
      "@stop-se channel=1",
      "止めた。",
    ].join("\n");
    project = await startProject({
      scenario: {
        a: `${scenario}\n`,
        crossfade: "@window show\n@bgm short.wav\n鳴らした。\n@bgm long.wav crossfade=1s\n@stop-bgm\n止めた。\n",
      },
      files,
    });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("読み込み中に次の音・止める指示が来たら、前の音は鳴らさない。展開は 48kHz まで", async () => {
    for (const { name, browser } of list) {
      const page = await openPlayerWith(browser, project.url, TRACK);
      await page.waitForTimeout(1500);
      expect(await page.evaluate(SOUNDING), `${name} 鳴らした`).toEqual([2, 3]);
      expect(await page.evaluate("window.__liminalia.host.audio.context.sampleRate"), name).toBeLessThanOrEqual(48_000);
      await page.mouse.click(640, 360);
      await page.waitForTimeout(1500);
      expect(await page.evaluate(SOUNDING), `${name} 止めた`).toEqual([]);
      await page.close();
    }
  });

  it("クロスフェード先を読み込み中でも、止めると元の BGM が止まる", async () => {
    for (const { name, browser } of list) {
      const page = await browser.newPage();
      await page.addInitScript(TRACK);
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const track = "**/long.wav";
      await page.route(track, async (route) => {
        await held;
        await route.continue();
      });
      try {
        const requested = page.waitForRequest(track);
        await page.goto(`${project.url}?autostart=1&start=crossfade`);
        await page.waitForFunction(() => window.__liminalia?.host.waiting === true);
        await page.waitForFunction(`${SOUNDING}.includes(2)`);
        await page.evaluate(() => window.__liminalia!.host.advance());
        await requested;
        await page.waitForFunction(() => window.__liminalia!.host.waiting && document.querySelector(".message .text")?.textContent?.includes("止めた"));
        expect(await page.evaluate(SOUNDING), name).toEqual([]);
      } finally {
        release();
        await page.close();
      }
    }
  });
});

describe.skipIf(!e2e)("一時停止した BGM のセーブ（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  const dir = mkdtempSync(join(tmpdir(), "liminalia-e2e-audio-"));
  beforeAll(async () => {
    const path = join(dir, "tune.wav");
    writeFileSync(path, wav(5));
    project = await startProject({ scenario: { a: "@window show\n@bgm tune.wav\n鳴らした。\n@pause-bgm\n止めた。\n@resume-bgm\n続けた。\n" }, files: { "assets/bgm/tune.wav": path } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("@pause-bgm で止めた位置をセーブに残し、ロードしたあとの @resume-bgm はそこから鳴らす", async () => {
    // AudioBufferSourceNode.start の第 2 引数（再生開始オフセット秒）を記録する
    const starts = `window.__starts = []; const s = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (...a) { window.__starts.push(a[1] ?? 0); return s.apply(this, a); };`;
    for (const { name, browser } of list) {
      const page = await openPlayerWith(browser, project.url, starts + TRACK);
      // BGM の再生位置が 0.2 秒を超えるまで待つ（AudioContext の時刻進行は負荷によって実時間より遅れるため固定時間 sleep は使わない）
      await page.waitForFunction("(window.__liminalia.host.audio.bgmProgress()?.position ?? 0) > 0.2", null, { timeout: 60_000 });
      await page.mouse.click(640, 360);
      await page.waitForFunction(`document.querySelector(".message .text").textContent.includes("止めた") && window.__liminalia.host.waiting`);
      const at = (await page.evaluate("window.__liminalia.runtime().state.stage.bgm.pausedAt")) as number;
      expect(at, name).toBeGreaterThan(0.2);
      await page.evaluate('window.__liminalia.system.perform("quick-save")');
      // 同じ曲が再生中の状態から、一時停止状態を記録したクイックセーブをロードする
      await page.evaluate("window.__liminalia.host.advance()");
      await page.waitForFunction(`document.querySelector(".message .text").textContent.includes("続けた") && ${SOUNDING}.length === 1`);
      await page.evaluate('window.__liminalia.system.perform("quick-load")');
      await page.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("止めた") && window.__liminalia.host.waiting`);
      expect(await page.evaluate(SOUNDING), name).toEqual([]);
      await page.evaluate("window.__starts.length = 0");
      await page.mouse.click(640, 360);
      await page.waitForFunction(`document.querySelector(".message .text").textContent.includes("続けた")`);
      await page.waitForTimeout(500);
      const started = (await page.evaluate("window.__starts")) as number[];
      expect(started.length, name).toBeGreaterThan(0);
      expect(Math.abs(started[0]! - at), name).toBeLessThan(0.05);
      // 再開後は一時停止位置（pausedAt）がクリアされる
      expect(await page.evaluate("window.__liminalia.runtime().state.stage.bgm.pausedAt"), name).toBeUndefined();
      await page.close();
    }
  });
});

/** 初期化スクリプトを注入した新規コンテキストでプレイヤーを開く。 */
async function openPlayerWith(browser: Browser, url: string, script: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(script);
  const page = await context.newPage();
  await page.goto(`${url}?autostart=1&start=a`);
  await page.waitForSelector(".message .text .ch", { timeout: 60_000 });
  return page;
}
