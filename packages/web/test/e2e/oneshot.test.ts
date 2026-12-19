import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 単発演出（@flipbook, @flash, @blink, @cutin, @effect time=）および通知トースト（@notify）を実ブラウザで検証する。
 * - 再生完了後に DOM がクリーンアップされ、待機系コマンドは完了まで次へ進まず、クリック早送りで即完了すること
 * - 表現フィルタ（contentFilter）有効時は点滅・コマ送りを抑止すること（@flash は穏やかなフェードに緩和）
 * - 通知トーストは表示上限超過時に古いものから退場し、同一文言はカウント集約、全画面演出（coverUi）中は保留、ロード時は消去され、screens.toast で差し替え可能なこと
 */

const FIXTURES = resolve(import.meta.dirname, "fixtures");

const PLUGIN = `
import { defineWebPlugin } from "@liminalia/web";
export default defineWebPlugin({
  name: "t",
  screens: {
    toast(api) {
      const el = document.createElement("div");
      el.className = "t-toast";
      el.textContent = "[" + api.kind + "] " + api.text + (api.args.title ? " / " + api.args.title : "");
      return el;
    },
  },
});
`;

const SCENARIO = `@bg hill_dusk.webp
@window show
はじまり。
@flipbook fx/f_{n}.png frames=2 durations=300,300
コマ送りのあと。
@flash invert count=2 time=200ms gap=200ms
フラッシュのあと。
@blink close=200ms hold=300ms open=200ms
瞬きのあと。
@cutin key.png from=left time=600ms hide-window=true
カットインのあと。
@effect glitch time=400ms wait=true
効果のあと。
@effect vignette fade=500ms time=700ms wait=true
フェードのあと。
@notify 一つ目
@notify 二つ目 kind=success
@notify 三つ目
@notify 四つ目 max=3
@notify 二つ目 kind=success
通知のあと。
`;

const LOOP_SCENARIO = `@window show
はじまり。
@flipbook fx/f_{n}.png frames=2 durations=120,120 loop=0 name=rain
回り始めた。
次のページ。
@flipbook-off rain time=200ms
止めた。
`;

const CUTIN_ORDER = `@window show
@cutin key.png stay=true name=hidden in=0ms
最初。
@cutin late-key.png stay=true name=hidden in=0ms wait=false
@cutin-hide hidden time=0ms
@cutin late-key.png stay=true name=replaced in=0ms wait=false
@cutin key.png stay=true name=replaced in=0ms
差し替えた。
`;

const FLIPBOOK_ORDER = `@window show
@flipbook data=late-flipbook loop=0 name=stopped
@flipbook-off stopped
@flipbook data=late-flipbook loop=0 name=replaced
@flipbook fx/f_{n}.png frames=2 loop=0 name=replaced
差し替えた。
@flipbook data=late-flipbook wait=true
読み終えた。
`;

const BLEND_ORDER = `@window show
@blend name=stopped graphic=late-key.png time=0ms wait=false
@blend-off name=stopped time=0ms
@blend name=first graphic=late-key.png time=0ms wait=false
@blend name=second color=#aabbcc time=0ms
重ねた。
`;

const waitText = (p: Page, s: string) => p.waitForFunction((s) => document.querySelector(".message .text")?.textContent?.includes(s) && window.__liminalia!.host.waiting, s, { timeout: 15_000 });
const advance = (p: Page) => p.evaluate("window.__liminalia.host.advance()");

/** 指定画像ファイルの decode() 完了を一時保留し、後続コマンドへ進んだ後に解除できるようにするヘルパー。 */
async function holdImageDecode(p: Page, file: string): Promise<() => Promise<void>> {
  await p.addInitScript((file) => {
    const decode = HTMLImageElement.prototype.decode;
    const ready = new Promise<void>((resolve) => window.addEventListener("release-image", () => resolve(), { once: true }));
    let pending = 0;
    HTMLImageElement.prototype.decode = async function () {
      const loaded = decode.call(this);
      if (!new URL(this.src).pathname.endsWith(`/${file}`)) return loaded;
      document.documentElement.dataset.heldImageLoads = String(++pending);
      try {
        await loaded;
        await ready;
      } finally {
        document.documentElement.dataset.heldImageLoads = String(--pending);
      }
    };
  }, file);
  return async () => {
    expect(Number(await p.locator("html").getAttribute("data-held-image-loads"))).toBeGreaterThan(0);
    await p.evaluate(() => window.dispatchEvent(new Event("release-image")));
    await p.waitForFunction(() => document.documentElement.dataset.heldImageLoads === "0");
  };
}

describe.skipIf(!e2e)("一回きりの演出と通知（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: SCENARIO, b: "@window show\nはじまり。\n@notify 待たされる\n覆いのあと。\n", c: LOOP_SCENARIO, d: CUTIN_ORDER, e: FLIPBOOK_ORDER, f: BLEND_ORDER },
      config: { entry: "a" },
      plugin: PLUGIN,
      before(dir) {
        mkdirSync(join(dir, "data"), { recursive: true });
        writeFileSync(join(dir, "data", "late-flipbook.json"), JSON.stringify({ image: "late-key.png", durations: [80] }));
      },
      files: { "assets/images/fx/f_1.png": `${FIXTURES}/layer-top.png`, "assets/images/fx/f_2.png": `${FIXTURES}/layer-body.png`, "assets/images/key.png": `${FIXTURES}/stripes.png`, "assets/images/late-key.png": `${FIXTURES}/layer-body.png` },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("演出を出して片付け、待つ命令は終わるまで進まない。通知を積み、まとめ、差し替えた見た目で出す", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await waitText(p, "はじまり");
      await advance(p);
      await p.waitForSelector(".lim-flipbook");
      const frame = await p.evaluate(`document.querySelector(".lim-flipbook").getAttribute("src")`);
      expect(String(frame), name).toContain("fx/f_");
      expect(await p.evaluate(`document.querySelector(".message .text").textContent`), name).not.toContain("コマ送りのあと");
      await waitText(p, "コマ送りのあと");
      expect(await p.evaluate(`document.querySelectorAll(".lim-flipbook").length`), name).toBe(0);
      await advance(p);
      await p.waitForSelector(".lim-flash--invert");
      await waitText(p, "フラッシュのあと");
      expect(await p.evaluate(`document.querySelectorAll(".lim-flash").length`), name).toBe(0);
      await advance(p);
      await p.waitForSelector(".lim-blink");
      // クリックで早送りするとアニメーションが即座に完了する
      await p.waitForTimeout(50);
      const t0 = Date.now();
      await advance(p);
      await waitText(p, "瞬きのあと");
      expect(Date.now() - t0, name).toBeLessThan(500);
      expect(await p.evaluate(`document.querySelectorAll(".lim-blink").length`), name).toBe(0);
      await advance(p);
      await p.waitForSelector(".lim-cutin-frame img");
      expect(await p.evaluate(`document.querySelector(".message").classList.contains("lm-window-held")`), name).toBe(true);
      await waitText(p, "カットインのあと");
      expect(await p.evaluate(`[document.querySelectorAll(".lim-cutin-frame").length, document.querySelector(".message").classList.contains("lm-window-held")]`), name).toEqual([0, false]);
      await advance(p);
      await p.waitForFunction(() => [...document.querySelectorAll("[data-fx-filter]")].some((e) => (e as HTMLElement).dataset.fxFilter));
      await waitText(p, "効果のあと");
      expect(await p.evaluate(`[...document.querySelectorAll("[data-fx-filter]")].filter((e) => e.dataset.fxFilter).length`), name).toBe(0);
      await advance(p);
      await p.waitForFunction(() => {
        const level = Number(document.querySelector<HTMLElement>(".lim-effect-vignette")?.dataset.level);
        return level > 0 && level < 1;
      }, null, { timeout: 5000 });
      await waitText(p, "フェードのあと");
      expect(await p.locator(".lim-effect-vignette").count(), name).toBe(0);
      // 単発エフェクトはセーブデータのステージ状態に残らない
      expect(await p.evaluate(`JSON.stringify(window.__liminalia.system.runtime.state.stage.extra)`), name).toBe("{}");
      await advance(p);
      await waitText(p, "通知のあと");
      await p.waitForTimeout(100);
      const notices = (await p.evaluate(`[...document.querySelectorAll(".lm-notice")].map((e) => [e.textContent, e.dataset.lmState, e.dataset.lmCount, e.dataset.kind])`)) as string[][];
      // 1 件目は 4 件目の追加で押し出され、2 回連続で出した 2 件目は 1 つのトースト（カウント 2）に集約される
      expect(notices.filter((n) => n[1] !== "out").map((n) => [n[0], n[2], n[3]]), name).toEqual([
        ["[success] 二つ目", "2", "success"],
        ["[info] 三つ目", "1", "info"],
        ["[info] 四つ目", "1", "info"],
      ]);
      // セーブデータをロードすると表示中の通知トーストはクリアされる
      await p.evaluate("window.__liminalia.system.loadSave(window.__liminalia.system.runtime.save())");
      await p.waitForTimeout(300);
      expect(await p.evaluate(`document.querySelectorAll(".lm-notice").length`), name).toBe(0);
      await p.close();
    }
  });

  it("画像の読み込みが遅いカットインは、後から消したり差し替えたりしたら出さない", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const release = await holdImageDecode(p, "late-key.png");
      await p.goto(`${project.url}?autostart=1&start=d`);
      await waitText(p, "最初");
      await advance(p);
      await waitText(p, "差し替えた");
      const frames = () => p.locator(".lim-cutin-frame--stay").evaluateAll((els) =>
        els.map((el) => [(el as HTMLElement).dataset.cutin, el.querySelector("img")?.src.split("/").at(-1)]),
      );
      expect(await frames(), name).toEqual([["replaced", "key.png"]]);
      await release();
      expect(await frames(), name).toEqual([["replaced", "key.png"]]);
      await p.close();
    }
  });

  it("コマのデータを読んでいる途中でも、繰り返しを止めたり差し替えたりできる", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const dataUrl = "**/late-flipbook.json";
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      await p.route(dataUrl, async (route) => {
        await held;
        await route.continue();
      });
      const requested = p.waitForRequest(dataUrl);
      await p.goto(`${project.url}?autostart=1&start=e`);
      await requested;
      await waitText(p, "差し替えた");
      await p.waitForSelector('.lim-flipbook[src*="/fx/f_"]');
      release();
      await advance(p);
      await waitText(p, "読み終えた");
      expect(await p.locator(".lim-flipbook").count(), name).toBe(1);
      expect(await p.locator('.lim-flipbook[src*="/fx/f_"]').count(), name).toBe(1);
      await p.close();
    }
  });

  it("読み込み中の @blend を消せて、残した合成は指定順に重なる", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const release = await holdImageDecode(p, "late-key.png");
      await p.goto(`${project.url}?autostart=1&start=f`);
      await waitText(p, "重ねた");
      const visible = () => p.locator(".lim-blend:visible").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.blend));
      expect(await visible(), name).toEqual(["second"]);
      await release();
      expect(await visible(), name).toEqual(["first", "second"]);
      await p.close();
    }
  });

  it("loop=0 は待たずに止めるまで繰り返し、ページを越えて残り、スキップで止まらず、ロードで流し直し、@flipbook-off で消える", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=c`);
      await waitText(p, "はじまり");
      await advance(p);
      // ループ指定の @flipbook は完了を待たずに次の本文へ進行する
      await waitText(p, "回り始めた");
      await p.waitForSelector(".lim-flipbook");
      const frames = new Set<string>();
      for (let i = 0; i < 8; i++) {
        frames.add(String(await p.evaluate(`document.querySelector(".lim-flipbook")?.getAttribute("src")`)));
        await p.waitForTimeout(60);
      }
      expect(frames.size, name).toBe(2);
      // ループ中の @flipbook はステージ状態（stage.extra["std.flipbooks"]）に保持される
      expect(await p.evaluate(`JSON.stringify(window.__liminalia.system.runtime.state.stage.extra["std.flipbooks"].map((l) => l.name))`), name).toBe('["rain"]');
      // 早送りスキップ開始時にもループ中の @flipbook は消去されない
      await p.evaluate("window.__liminalia.host.skipping = true");
      await p.waitForTimeout(100);
      expect(await p.evaluate(`document.querySelectorAll(".lim-flipbook").length`), name).toBe(1);
      await p.evaluate("window.__liminalia.host.skipping = false");
      await advance(p);
      await waitText(p, "次のページ");
      expect(await p.evaluate(`document.querySelectorAll(".lim-flipbook").length`), name).toBe(1);
      // セーブ＆ロード後もループ中の @flipbook が復元されて再生再開する
      await p.evaluate("window.__liminalia.system.loadSave(window.__liminalia.system.runtime.save())");
      await p.waitForTimeout(400);
      await p.waitForSelector(".lim-flipbook");
      expect(await p.evaluate(`document.querySelectorAll(".lim-flipbook").length`), name).toBe(1);
      await p.screenshot({ path: `${process.env.LIMINALIA_E2E_SHOTS ?? "/tmp"}/flipbook-loop-${name}.png` }).catch(() => undefined);
      await waitText(p, "次のページ");
      await advance(p);
      await waitText(p, "止めた");
      await p.waitForTimeout(400);
      expect(await p.evaluate(`document.querySelectorAll(".lim-flipbook").length`), name).toBe(0);
      expect(await p.evaluate(`window.__liminalia.system.runtime.state.stage.extra["std.flipbooks"] ?? null`), name).toBeNull();
      await p.close();
    }
  });

  it("「光の点滅: 控えめ」ではフラッシュを薄い幕にする。全画面の演出の間は通知を待たせる", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await waitText(p, "はじまり");
      await p.evaluate("window.__liminalia.host.flashReduced = true");
      await advance(p);
      await waitText(p, "コマ送りのあと");
      await advance(p);
      await p.waitForSelector(".lim-flash--soft");
      expect(await p.evaluate(`document.querySelectorAll(".lim-flash--invert").length`), name).toBe(0);
      await p.close();
      const q = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await q.goto(`${project.url}?autostart=1&start=b`);
      await waitText(q, "はじまり");
      await q.evaluate("window.__release = window.__liminalia.host.coverUi()");
      await advance(q);
      await waitText(q, "覆いのあと");
      await q.waitForTimeout(200);
      expect(await q.evaluate(`document.querySelectorAll(".lm-notice").length`), name).toBe(0);
      await q.evaluate("window.__release()");
      await q.waitForSelector(".lm-notice");
      expect(await q.evaluate(`document.querySelector(".lm-notice").textContent`), name).toBe("[info] 待たされる");
      await q.close();
    }
  });
});
