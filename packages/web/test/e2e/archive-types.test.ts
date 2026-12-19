import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 図鑑のカテゴリ表示形式（年表・相関図・マップ）およびカスタム図鑑画面プラグイン（WebPlugin の screens.archive）を実ブラウザで検証する。
 * 項目未指定で開いた場合やカテゴリ切り替え時は、未読（「新」バッジ付き）の先頭項目、なければ一覧先頭の項目を詳細ペインに初期表示する。
 * 初期表示されただけの項目は既読扱いにせず（「新」バッジを維持）、プレイヤーがクリックして選択した項目または @archive で ID 指定して開いた項目のみ既読にする。
 */

const SCENARIO = `@bg hill_night.webp
はじまり。
@set game.met = true
@archive haru
おわり。
@stop
`;

/** エントリ ID を指定せずに図鑑を開くシナリオ（@archive 単体呼び出し）。 */
const OPEN_ANY = `@bg hill_night.webp
はじまり。
@set game.met = true
@archive
おわり。
@stop
`;

const ARCHIVE = {
  title: "記録",
  categories: [
    { id: "people", label: "相関図", type: "relations" },
    { id: "years", label: "年表", type: "timeline" },
    { id: "town", label: "地図", type: "map", map: "town.png" },
  ],
  entries: [
    { id: "haru", category: "people", title: "ハル", image: "face.png", x: 25, y: 50, if: "game.met", links: [{ to: "yuika", label: "友人", tone: "positive" }], sections: [{ text: "天文部の部長。" }] },
    { id: "yuika", category: "people", title: "ユイカ", x: 75, y: 50, if: "game.met", sections: [{ text: "後輩。" }] },
    { id: "late", category: "years", title: "事件", date: "1925年", order: 2, if: "game.met" },
    { id: "early", category: "years", title: "出会い", date: "1923年", order: 1, if: "game.met" },
    { id: "station", category: "town", title: "駅", x: 40, y: 30, if: "game.met" },
  ],
};

const PLUGIN = `
import { defineWebPlugin } from "@liminalia/web";
const log = (window.__archive = { calls: [], closed: 0 });
export default defineWebPlugin({
  name: "t",
  screens: {
    archive(api) {
      log.calls.push({
        entries: api.entries.map((e) => e.id + ":" + e.links.map((l) => l.to + "/" + l.tone).join(",")),
        types: api.data.categories.map((c) => c.type),
        entry: api.entry ?? null,
        playing: api.playing,
        fresh: api.entries.filter((e) => e.fresh).map((e) => e.id),
        title: api.text("記録", "Records"),
      });
      api.onClose(() => log.closed++);
      const el = document.createElement("div");
      el.className = "t-archive";
      const b = document.createElement("button");
      b.className = "t-close";
      b.textContent = "close";
      b.onclick = () => {
        api.markSeen(["haru", "haru#0"]);
        api.close();
      };
      el.append(b);
      return el;
    },
  },
});
`;

const FIXTURES = resolve(import.meta.dirname, "fixtures");
const SHOTS = process.env.LIMINALIA_E2E_SHOTS ?? "/tmp";
const files = { "assets/images/face.png": join(FIXTURES, "layer-top.png"), "assets/images/town.png": join(FIXTURES, "stripes.png") };
const before = (dir: string) => {
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "archive.json"), JSON.stringify(ARCHIVE));
};

describe.skipIf(!e2e)("図鑑の年表・相関図・地図と差し替え（ブラウザ）", { timeout: 240_000 }, () => {
  let standard: TestProject;
  let custom: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    standard = await startProject({ scenario: { a: SCENARIO, b: OPEN_ANY }, config: { entry: "a" }, files, before });
    custom = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a" }, files, before, plugin: PLUGIN });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await standard?.close();
    await custom?.close();
  });

  const open = async (browser: Browser, url: string, selector: string, start = "a"): Promise<Page> => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await p.goto(`${url}?autostart=1&start=${start}`);
    for (let i = 0; i < 20 && (await p.locator(selector).count()) === 0; i++) {
      await p.mouse.click(640, 650);
      await p.waitForTimeout(300);
    }
    await p.waitForSelector(selector, { timeout: 20_000 });
    return p;
  };

  it("相関図は線と位置、年表は日付の順、地図は絵の上に並べる", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, standard.url, ".lm-archive");
      // @archive haru: 相関図カテゴリで「ハル」を選択した状態で開く
      expect(await p.locator(".lm-archive-body").getAttribute("data-type"), name).toBe("relations");
      expect(await p.locator(".lm-archive-node").count(), name).toBe(2);
      expect(await p.locator('.lm-archive-line[data-link="haru>yuika"]').count(), name).toBe(1);
      expect(await p.locator(".lm-archive-line-label").textContent(), name).toBe("友人");
      expect(await p.locator(".lm-archive-node-image").count(), name).toBe(1);
      // ノード座標はボード幅に対する比率で配置される（ハルは左から 25%）
      const board = (await p.locator(".lm-archive-board").boundingBox())!;
      const haru = (await p.locator('.lm-archive-node[data-entry="haru"]').boundingBox())!;
      expect(Math.abs(haru.x + haru.width / 2 - (board.x + board.width * 0.25)), name).toBeLessThan(3);
      // 詳細ペインの関連項目に相関図のリンク先キャラクターが表示される
      expect(await p.locator(".lm-archive-related .lm-archive-link").textContent(), name).toBe("ユイカ（友人）");
      await p.screenshot({ path: join(SHOTS, `archive-relations-${name}.png`) }).catch(() => undefined);
      // 年表カテゴリ: order 順に年号とタイトルが並ぶ
      await p.locator('.lm-tab[data-category="years"]').click();
      expect(await p.locator(".lm-archive-body").getAttribute("data-type"), name).toBe("timeline");
      expect(await p.locator(".lm-archive-event-date").allTextContents(), name).toEqual(["1923年", "1925年"]);
      await p.screenshot({ path: join(SHOTS, `archive-timeline-${name}.png`) }).catch(() => undefined);
      // マップカテゴリ: マップ画像上にマーカーが表示される
      await p.locator('.lm-tab[data-category="town"]').click();
      expect(await p.locator(".lm-archive-board-image").count(), name).toBe(1);
      expect(await p.locator(".lm-archive-marker").count(), name).toBe(1);
      // マーカー座標はマップ画像サイズに対する比率で配置される（駅は左から 40%、上から 30%）
      await p.waitForFunction(() => (document.querySelector(".lm-archive-board-image") as HTMLImageElement | null)?.complete === true);
      await p.waitForTimeout(100);
      const image = (await p.locator(".lm-archive-board-image").boundingBox())!;
      const marker = (await p.locator('.lm-archive-marker[data-entry="station"]').boundingBox())!;
      expect(Math.abs(marker.x + marker.width / 2 - (image.x + image.width * 0.4)), name).toBeLessThan(3);
      expect(Math.abs(marker.y + marker.height / 2 - (image.y + image.height * 0.3)), name).toBeLessThan(3);
      await p.locator('.lm-archive-marker[data-entry="station"]').click();
      expect(await p.locator(".lm-archive-title").textContent(), name).toBe("駅");
      await p.screenshot({ path: join(SHOTS, `archive-map-${name}.png`) }).catch(() => undefined);
      await p.close();
    }
  });

  it("項目を決めずに開くと、新しい印の付いた項目（無ければ一つ目）を右の欄に出し、区分を替えてもその区分の項目を出す。出しておいただけの項目は読んだことにしない", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, standard.url, ".lm-archive", "b");
      const shown = () => p.evaluate(() => document.querySelector(".lm-archive-detail .lm-archive-title")?.textContent ?? null);
      const fresh = (id: string) => p.locator(`[data-entry="${id}"] .lm-archive-fresh`).count();
      const seen = () => p.evaluate("Object.keys(window.__liminalia.runtime().state.game['@archive']?.seen ?? {}).sort()");
      // 相関図カテゴリ: ハル・ユイカともに未読のため先頭のハルが初期表示されるが、自動表示のみなので「新」バッジは残り既読記録にも入らない
      expect(await shown(), name).toBe("ハル");
      expect(await p.locator('.lm-archive-node[data-entry="haru"]').getAttribute("aria-pressed"), name).toBe("true");
      expect(await fresh("haru"), name).toBe(1);
      expect(await seen(), name).toEqual([]);
      // 年表カテゴリに切り替えた場合も日付順先頭（出会い）が初期表示されるのみで未読状態が維持される
      await p.locator('.lm-tab[data-category="years"]').click();
      expect(await shown(), name).toBe("出会い");
      expect(await fresh("early"), name).toBe(1);
      // 相関図カテゴリへ戻ると、引き続き未読の先頭であるハルが初期表示される
      await p.locator('.lm-tab[data-category="people"]').click();
      expect(await shown(), name).toBe("ハル");
      // ノードをクリックして明示的に選択すると既読になり（「新」バッジが消え seen に記録）、次回カテゴリ復帰時は次の未読項目（ユイカ）が初期表示される
      await p.locator('.lm-archive-node[data-entry="haru"]').click();
      expect(await fresh("haru"), name).toBe(0);
      expect(await seen(), name).toEqual(["haru", "haru#0"]);
      await p.locator('.lm-tab[data-category="years"]').click();
      await p.locator('.lm-tab[data-category="people"]').click();
      expect(await shown(), name).toBe("ユイカ");
      await p.locator('.lm-archive-node[data-entry="yuika"]').click();
      // カテゴリ内の全項目が既読になった後は一覧先頭の項目が初期表示される
      await p.locator('.lm-tab[data-category="years"]').click();
      await p.locator('.lm-tab[data-category="people"]').click();
      expect(await shown(), name).toBe("ハル");
      await p.close();
    }
  });

  it("@archive で名前を決めて開いた項目は、読んだことにする", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, standard.url, ".lm-archive");
      expect(await p.locator(".lm-archive-detail .lm-archive-title").textContent(), name).toBe("ハル");
      expect(await p.locator('[data-entry="haru"] .lm-archive-fresh').count(), name).toBe(0);
      expect(await p.evaluate("window.__liminalia.runtime().state.game['@archive'].seen"), name).toMatchObject({ haru: true });
      await p.close();
    }
  });

  it("作品の screens.archive が画面を作る。中身（開いた項目・線・新しい印）は api に入る", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, custom.url, ".t-archive");
      const call = (await p.evaluate("window.__archive.calls[0]")) as Record<string, unknown>;
      expect(call, name).toEqual({
        entries: ["haru:yuika/positive", "yuika:", "late:", "early:", "station:"],
        types: ["relations", "timeline", "map"],
        entry: "haru",
        playing: true,
        fresh: ["haru", "yuika", "late", "early", "station"],
        title: "記録",
      });
      await p.locator(".t-close").click();
      expect(await p.evaluate("window.__archive.closed"), name).toBe(1);
      // プラグイン画面から閉じた際も既読フラグがランタイムのゲーム状態に記録される
      expect(await p.evaluate("window.__liminalia.runtime().state.game['@archive'].seen"), name).toEqual({ haru: true, "haru#0": true });
      await p.close();
    }
  });
});
