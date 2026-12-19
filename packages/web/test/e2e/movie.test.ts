import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * @movie 再生中のクイックメニュー非表示制御（menu=true 指定時は表示維持）および動画スキップ可否条件を実ブラウザで検証する。
 *
 * 並列 E2E 実行時の負荷変動でタイムアウトしないよう、待機条件を以下のように設計している:
 * - 固定時間 sleep ではなく状態変化（本文クリック待ち host.waiting、動画要素数と再生進行カウント）のみを待ち、個別 wait のタイムアウトは無効化して describe 全体のタイムアウトに委ねる
 *   （開発サーバー起動直後の初回バンドルで 15 秒を超える場合があるため）
 * - 2 秒のテスト動画が検証前に自然終了しないよう、追加された <video> 要素を自動的に loop=true にしておき、自然終了を検証する箇所でのみ loop を解除する
 *   （WebKit では一度 pause した動画を再開しても currentTime が進まない場合があるため一時停止は使わない）
 * - 開発サーバー起動コストを抑えるため、プロジェクトはプラグイン有無の 2 つのみ起動しシナリオファイルを切り替えて検証する
 */

const MOVIE = resolve(import.meta.dirname, "fixtures/test-movie.webm");
const SUBTITLES = resolve(import.meta.dirname, "fixtures/test-movie.vtt");
const menu = (args: string) => `@window show
はじまり。
@movie m.webm${args}
終わり。
`;
const SCENARIOS = {
  plain: menu(""),
  menu: menu(" menu=true"),
  subtitles: "@window show\nはじまり。\n@movie m.webm subtitles=m.vtt\n終わり。\n",
  seen: "@window show\nはじまり。\n@movie m.webm\n一回目。\n@movie m.webm\n二回目。\n@movie m.webm skip-seen=false\n三回目。\n",
  skippable: "@window show\nはじまり。\n@movie m.webm skip=true\n一回目。\n@movie m.webm skip=true\n二回目。\n@movie m.webm skip=true\n三回目。\n",
  unskippable: "@window show\nはじまり。\n@movie m.webm skip-seen=false\n一回目。\n@movie m.webm skip-seen=false\n二回目。\n",
};

/** クイックメニューを差し替えるテスト用プラグイン（status.menuBar による表示制御はシステム側が担う）。 */
const PLUGIN = `
import { defineWebPlugin } from "@liminalia/web";
export default defineWebPlugin({
  name: "t",
  screens: {
    menuBar() {
      const el = document.createElement("div");
      el.className = "t-bar";
      el.textContent = "BAR";
      return el;
    },
  },
});
`;

/** 個別待機のタイムアウトを無効化するオプション（テスト全体のタイムアウトに委ねる）。 */
const UNTIL_DONE = { timeout: 0 };

const barShown = (p: Page, selector: string) => p.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.hidden; })()`) as Promise<boolean>;

/** 本文表示が完了して動画再生のないクリック待ち状態になるまで待機する（初回起動時のエンジン初期化待ちも兼ねる）。 */
const clickWait = (p: Page, text?: string) =>
  p.waitForFunction(`window.__liminalia?.host.waiting === true && !document.querySelector("video.lim-movie")${text ? ` && document.querySelector(".message .text")?.textContent.includes(${JSON.stringify(text)})` : ""}`, null, UNTIL_DONE);

/** 通算 n 本目の動画が再生開始して再生時刻が進み始めるまで待機する（loop=true のため待機中に終了しない）。 */
const flowing = (p: Page, n: number) => p.waitForFunction(`window.__moviesFlowing >= ${n}`, null, UNTIL_DONE);

/** 再生中動画のループ設定を解除し、現在の周回の末尾で自然終了させる。 */
const release = (p: Page) => p.evaluate(`document.querySelector("video.lim-movie").loop = false`);

/** クリック入力に対する反映を待つため requestAnimationFrame を 2 フレーム進める（固定時間では待たない）。 */
const frames = (p: Page) => p.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");

const playing = (p: Page) => p.evaluate(`!!document.querySelector("video.lim-movie")`) as Promise<boolean>;

/**
 * <video> 要素の追加・再生進行・削除を監視する初期化スクリプト。
 * 追加された動画は自動終了しないよう load() 前に loop=true を設定し、最後まで再生させる場合のみ release() で解除する。
 */
const watchMovies = (p: Page) =>
  p.addInitScript(() => {
    const w = window as unknown as { __movies: number; __moviesFlowing: number; __moviesRemoved: { ended: boolean; time: number }[] };
    w.__movies = 0;
    w.__moviesFlowing = 0;
    w.__moviesRemoved = [];
    new MutationObserver((list) => {
      for (const m of list) {
        for (const n of m.addedNodes) {
          if (!(n instanceof HTMLVideoElement) || !n.classList.contains("lim-movie")) continue;
          w.__movies++;
          n.loop = true;
          const flow = () => {
            if (n.paused || n.currentTime <= 0) return;
            n.removeEventListener("timeupdate", flow);
            w.__moviesFlowing++;
          };
          n.addEventListener("timeupdate", flow);
        }
        for (const n of m.removedNodes) if (n instanceof HTMLVideoElement && n.classList.contains("lim-movie")) w.__moviesRemoved.push({ ended: n.ended, time: n.currentTime });
      }
    }).observe(document, { childList: true, subtree: true });
  });
const movies = (p: Page) => p.evaluate("window.__movies") as Promise<number>;
const removed = (p: Page) => p.evaluate("window.__moviesRemoved") as Promise<{ ended: boolean; time: number }[]>;

describe.skipIf(!e2e)("動画の再生中のクイックメニュー（ブラウザ）", { timeout: 300_000 }, () => {
  let plain: TestProject;
  let plugin: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    const files = { "assets/video/m.webm": MOVIE, "assets/video/m.vtt": SUBTITLES };
    plain = await startProject({ scenario: SCENARIOS, config: { entry: "plain" }, files });
    plugin = await startProject({ scenario: { plain: SCENARIOS.plain }, config: { entry: "plain" }, files, plugin: PLUGIN });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await plain?.close();
    await plugin?.close();
  });

  /** 動画監視スクリプトを注入したうえで指定シナリオ start を開く（完了待機は呼び出し側の状態チェックで行う）。 */
  async function open(browser: Browser, project: TestProject, start: string, query = ""): Promise<Page> {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await watchMovies(p);
    await p.goto(`${project.url}?autostart=1&start=${start}${query}`, { waitUntil: "commit", ...UNTIL_DONE });
    return p;
  }

  async function run(project: TestProject, start: string, selector: string): Promise<{ before: boolean; during: boolean; after: boolean }[]> {
    const out = [];
    for (const { browser } of list) {
      const p = await open(browser, project, start);
      await clickWait(p, "はじまり");
      const before = await barShown(p, selector);
      await p.mouse.click(640, 360);
      await flowing(p, 1);
      const during = await barShown(p, selector);
      // ループを解除して動画を自然終了させ、次のページが表示されるまで待つ
      await release(p);
      await clickWait(p, "終わり");
      const after = await barShown(p, selector);
      out.push({ before, during, after });
      await p.close();
    }
    return out;
  }

  it("標準のクイックメニューは、再生中だけ隠れる", async () => {
    for (const r of await run(plain, "plain", ".lm-menubar")) expect(r).toEqual({ before: true, during: false, after: true });
  });

  it("プラグインが差し替えたクイックメニューも、再生中だけ隠れる", async () => {
    for (const r of await run(plugin, "plain", ".t-bar")) expect(r).toEqual({ before: true, during: false, after: true });
  });

  it("menu=true なら再生中も出したまま", async () => {
    for (const r of await run(plain, "menu", ".lm-menubar")) expect(r).toEqual({ before: true, during: true, after: true });
  });

  it("subtitles= の字幕（WebVTT）を動画に重ねて出す", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, plain, "subtitles");
      await clickWait(p, "はじまり");
      await p.mouse.click(640, 360);
      await p.waitForFunction(`(() => { const t = document.querySelector("video.lim-movie")?.textTracks[0]; return !!t && t.mode === "showing" && (t.cues?.length ?? 0) > 0; })()`, null, UNTIL_DONE);
      expect(await p.evaluate(`document.querySelector("video.lim-movie").textTracks[0].cues[0].text`), name).toBe("丘の上で星を待つ");
      await p.close();
    }
  });

  it("一度最後まで見た動画は、skip=false でもクリックで飛ばせる（skip-seen=false なら飛ばせない）", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, plain, "seen");
      await clickWait(p, "はじまり");
      // 1 回目（未視聴）: skip-seen 条件のためクリックしてもスキップされず、ループ解除後に自然終了して次ページへ進む
      await p.mouse.click(640, 360);
      await flowing(p, 1);
      await p.mouse.click(640, 360);
      await frames(p);
      expect(await playing(p), name).toBe(true);
      await release(p);
      await clickWait(p, "一回目");
      expect(await p.evaluate(`window.__liminalia.system.systemVariables.movies_watched`), name).toEqual({ "m.webm": true });
      // 2 回目（視聴済み）: クリックで途中スキップされ、ended: false の状態で動画要素が除去される
      await p.mouse.click(640, 360);
      await flowing(p, 2);
      await p.mouse.click(640, 360);
      await clickWait(p, "二回目");
      expect((await removed(p)).at(-1)?.ended, name).toBe(false);
      // 3 回目: skip-seen=false 明示時は視聴済みでもクリックでスキップされない
      await p.mouse.click(640, 360);
      await flowing(p, 3);
      await p.mouse.click(640, 360);
      await frames(p);
      expect(await playing(p), name).toBe(true);
      await release(p);
      await clickWait(p, "三回目");
      expect((await removed(p)).map((m) => m.ended), name).toEqual([true, false, true]);
      await p.close();
    }
  });

  it("飛ばせる動画（skip=true）は、決定キー、送り（host.advance）、スキップの始まりで終わる", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, plain, "skippable");
      // 再生開始したループ動画に対してスキップ操作を行い、自然終了を待たずに次ページへ遷移することを確認するヘルパー
      const next = async (text: string, n: number) => {
        await clickWait(p, text);
        await p.mouse.click(640, 360);
        await flowing(p, n);
      };
      await next("はじまり", 1);
      await p.keyboard.press("Enter");
      await next("一回目", 2);
      await p.evaluate("window.__liminalia.host.advance()");
      await next("二回目", 3);
      await p.evaluate("window.__liminalia.host.skipping = true");
      await p.waitForFunction(`!document.querySelector("video.lim-movie") && document.querySelector(".message .text")?.textContent.includes("三回目")`, null, UNTIL_DONE);
      // 3 本とも自然終了（ended: true）ではなく途中スキップで終了していることを確認する
      expect((await removed(p)).map((m) => m.ended), name).toEqual([false, false, false]);
      await p.close();
    }
  });

  it("飛ばせない動画は、決定キーと送りでは終わらず、スキップ中も流す。開発用の早送り（?skip=）と自動確認（?autoplay=1）では流さない", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, plain, "unskippable");
      await clickWait(p, "はじまり");
      await p.mouse.click(640, 360);
      // スキップ不可の動画再生中に Enter キーや advance() を送ってもスキップされず、ループ解除後に最後まで再生される
      await flowing(p, 1);
      await p.keyboard.press("Enter");
      await p.evaluate("window.__liminalia.host.advance()");
      await frames(p);
      expect(await playing(p), name).toBe(true);
      await release(p);
      await clickWait(p, "一回目");
      // 早送りスキップモード中（host.skipping = true）に突入してもスキップ不可動画は再生完了まで待機する
      await p.evaluate("window.__liminalia.host.skipping = true; window.__liminalia.host.advance()");
      await flowing(p, 2);
      await release(p);
      await p.waitForFunction(`!document.querySelector("video.lim-movie") && document.querySelector(".message .text")?.textContent.includes("二回目")`, null, UNTIL_DONE);
      expect((await removed(p)).map((m) => m.ended), name).toEqual([true, true]);
      await p.close();

      // 開発用の開始スキップ（?skip=2）および自動進行検証モード（?autoplay=1）ではスキップ不可動画も即座に通過する
      for (const query of ["skip=2", "autoplay=1"]) {
        const q = await open(browser, plain, "unskippable", `&${query}`);
        await q.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("はじまり") || document.querySelector(".message .text")?.textContent.includes("一回目")`, null, UNTIL_DONE);
        if (query === "autoplay=1") {
          await clickWait(q);
          await q.mouse.click(640, 360);
        }
        await q.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("一回目")`, null, UNTIL_DONE);
        expect(await movies(q), `${name} ${query}`).toBe(0);
        await q.close();
      }
    }
  });
});
