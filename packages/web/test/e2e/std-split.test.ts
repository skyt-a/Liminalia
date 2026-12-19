import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { serveFolder } from "../../../cli/src/serve-folder.ts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { STD_WEB_FEATURE_NAMES } from "@liminalia/std/features";
import { runBuild } from "../../../cli/src/commands/build.ts";
import { browsers, e2e } from "./harness.ts";

/**
 * エクスポートしたエンジンで、プロジェクトが未使用の標準コマンド描画モジュール（図鑑、調査画面、マップ、チャット、パーティクルなど）を初期ロードしないことを検証する。
 * 機能ごとに別チャンク（engine/<機能名>-<ハッシュ>.js）へ分割し、使用中の機能（シナリオ内のコマンドや data/archive.json の図鑑）は起動時に読み込み、
 * ビルド時に検出できない追加パック内のシナリオ機能は描画時に遅延読み込みする。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../../templates/default");

// パーティクルはシナリオから、図鑑は data/archive.json から使用する。図鑑は @open-screen で開く（メニューやおまけ画面と共通）
const SCENARIO = `@window show
@bg hill_dusk.webp
@particles snow
はじまり。
@open-screen archive
図鑑を閉じた。
`;
const ARCHIVE = { categories: [{ id: "places", label: "場所" }], entries: [{ id: "hill", category: "places", title: "丘", sections: [{ text: "町の外れの丘。" }] }] };
// パックで後から追加するシナリオ（ビルド時には存在しない）。集中線（manga）を描画する
const PACK_SCENARIO = `@window show
@speedlines focus time=3000ms
足した話。
`;

/** チャンクファイル名（engine/<機能名>-<ハッシュ>.js）から機能名を取り出す。 */
const featureOf = (file: string) => STD_WEB_FEATURE_NAMES.find((f) => new RegExp(`^${f}-[\\w-]+\\.js$`).test(file));

/** ページが読み込んだエンジン JS ファイル名（engine/ 配下）を記録する。 */
function watchEngine(page: Page): string[] {
  const loaded: string[] = [];
  page.on("request", (r) => {
    const m = /\/engine\/([^/?]+\.js)(?:\?|$)/.exec(r.url());
    if (m) loaded.push(m[1]!);
  });
  return loaded;
}

describe.skipIf(!e2e)("書き出したエンジンの標準の命令の描画を、使う部品だけ始めに読む", { timeout: 600_000 }, () => {
  let root: string;
  let web: string;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "liminalia-std-split-"));
    const dir = join(root, "game");
    cpSync(TEMPLATE, dir, { recursive: true });
    writeFileSync(join(dir, "scenario", "a.lim"), SCENARIO);
    mkdirSync(join(dir, "data"), { recursive: true });
    writeFileSync(join(dir, "data", "archive.json"), JSON.stringify(ARCHIVE));
    const cfg = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
    cfg.entry = "a";
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(cfg));
    const log = console.log;
    console.log = () => undefined;
    try {
      expect(await runBuild(dir, { targets: ["browser"], import: false, verify: false })).toBe(true);
    } finally {
      console.log = log;
    }
    web = join(dir, "dist", "browser", "hoshi_wo_matsu_oka");
    // ビルド完了後に配置する追加コンテンツパック
    mkdirSync(join(web, "packs", "more", "scenario"), { recursive: true });
    writeFileSync(join(web, "packs", "index.json"), JSON.stringify(["more"]));
    writeFileSync(join(web, "packs", "more", "pack.json"), JSON.stringify({ id: "more", files: { scenario: ["more"], data: [], assets: [] } }));
    writeFileSync(join(web, "packs", "more", "scenario", "more.lim"), PACK_SCENARIO);
    list = await browsers();
  }, 300_000);
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("部品ごとに別のファイルに分け、CSS は一つのまま", () => {
    const files = readdirSync(join(web, "engine"));
    const parts = files.flatMap((f) => featureOf(f) ?? []);
    expect([...new Set(parts)].sort()).toEqual([...STD_WEB_FEATURE_NAMES].sort());
    // 機能別の CSS は分割しない（標準 CSS の順序や、テーマ・プロジェクト CSS による上書き順序を維持するため）
    expect(files.filter((f) => f.endsWith(".css"))).toHaveLength(1);
  });

  it("始めは作品が使う部品（台本の粒子、データの図鑑）だけを読み、使わない部品は読まない。図鑑は @open-screen で開ける", async () => {
    const { server, url } = await serveFolder(web);
    try {
      for (const { name, browser } of list) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const loaded = watchEngine(page);
        await page.goto(`${url}?autostart=1&start=a`);
        await page.waitForFunction(() => document.querySelector(".message .text")?.textContent?.includes("はじまり"), null, { timeout: 60_000 });
        expect(await page.locator("canvas.lim-particles").count(), name).toBe(1);
        expect([...new Set(loaded.flatMap((f) => featureOf(f) ?? []))].sort(), name).toEqual(["archive", "particles"]);
        // エントリと共通コアチャンク（core）は読み込まれ、未使用機能のチャンクは読み込まれないため、初期ロードの JS 合計サイズが全チャンク合計より小さくなる
        const size = (f: string) => statSync(join(web, "engine", f)).size;
        const all = readdirSync(join(web, "engine")).filter((f) => f.endsWith(".js"));
        const unused = all.filter((f) => !loaded.includes(f));
        expect(loaded.filter((f) => /^(index|core)-/.test(f)).length, `${name} ${loaded}`).toBeGreaterThanOrEqual(2);
        expect(new Set(unused.flatMap((f) => featureOf(f) ?? [])).size, `${name} ${unused}`).toBe(STD_WEB_FEATURE_NAMES.length - 2);
        expect(unused.some((f) => /^(index|core)-/.test(f)), `${name} ${unused}`).toBe(false);
        expect([...new Set(loaded)].reduce((n, f) => n + size(f), 0), name).toBeLessThan(all.reduce((n, f) => n + size(f), 0));
        // 文字送り完了を待ってからクリックで進める（文字送り中のクリックは全文表示のみでページが進まない）
        await page.waitForTimeout(800);
        await page.mouse.click(640, 300);
        await page.waitForSelector(".lm-archive", { timeout: 10_000 });
        expect(await page.evaluate("window.__liminalia.screen().screen"), name).toBe("archive");
        expect(errors, name).toEqual([]);
        await page.close();
      }
    } finally {
      server.close();
    }
  });

  it("書き出しのときに見えない使い方（パックの台本）の部品は、描くときに読んで描く", async () => {
    const { server, url } = await serveFolder(web);
    try {
      for (const { name, browser } of list) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const loaded = watchEngine(page);
        await page.goto(`${url}?autostart=1&start=more`);
        await page.waitForFunction(() => document.querySelector(".message .text")?.textContent?.includes("足した話"), null, { timeout: 60_000 });
        expect(await page.locator("canvas.lim-speedlines").count(), name).toBe(1);
        expect(loaded.flatMap((f) => featureOf(f) ?? []), name).toContain("manga");
        expect(errors, name).toEqual([]);
        await page.close();
      }
    } finally {
      server.close();
    }
  });
});
