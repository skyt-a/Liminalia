import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e } from "../../web/test/e2e/harness.ts";

/**
 * コード表示でコマンド行を折りたたんだ際、本文行の右側に表示される要約チップ（editor/cards.tsx）のブラウザ E2E テスト。
 * エディタ幅が狭くチップが複数段に折り返す場合でも、チップ列が次行へはみ出して後続行のチップに隠れないことを検証する:
 * - チップコンテナが自身の行ボックス内に収まること
 * - すべてのチップの中央および上下左右端（1px 内側）のヒットテストが自身に当たり、他行の要素に覆われないこと
 * - 2 つ目のチップをクリックして該当コマンドのインスペクタフォームが開くこと
 * エディタ幅が狭い場合（チップ列 9rem）と広い場合（12.5rem）の両方で確認する。
 */

/** 2 個、3 個、2 個のコマンドを折りたたむ本文行が連続するテスト用シナリオ（チップは 4、8、11 行目に表示される）。 */
const SCRIPT = [
  "# start",
  "@bg hill_dusk.webp",
  "@chara アカリ normal at=left",
  "　一行目の本文。",
  "@wait 1s",
  "@se chime.wav",
  "@chara アカリ smile",
  "　二行目の本文。",
  "@bgm quiet_night.wav",
  "@wait 500ms",
  "　三行目の本文。",
  "　四行目の本文。",
  "",
].join("\n");

describe.skipIf(!e2e)("コード表示の札", { timeout: 180_000 }, () => {
  let dir: string, url: string, server: ChildProcess;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    dir = mkdtempSync(join(tmpdir(), "liminalia-code-cards-"));
    cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
    writeFileSync(join(dir, "scenario/start.lim"), SCRIPT);
    server = spawn(process.execPath, [resolve(import.meta.dirname, "../../cli/bin/lim.mjs"), "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
    url = await new Promise<string>((done, reject) => {
      let output = "";
      server.stdout!.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = /Studio: (\S+)/.exec(output);
        if (match) done(match[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio exited: ${code}\n${output}`)));
    });
  }, 120_000);
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** 表示中の各チップ列について、行内への収まり、各チップのヒットテスト結果、およびチップ列の幅を取得する。 */
  const layout = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".cm-content .lim-cards")].map((cards) => {
        const line = cards.closest<HTMLElement>(".cm-line")!;
        const box = cards.getBoundingClientRect();
        const row = line.getBoundingClientRect();
        const chips = [...cards.querySelectorAll<HTMLElement>(".lim-chip")].map((chip) => {
          const r = chip.getBoundingClientRect();
          // 中央および角丸内側の端 4 点（ピル型角丸のため四隅の頂点自体はヒット領域外）を検査する
          const round = Math.min(r.height / 2, r.width / 2);
          const points = [
            ["真ん中", r.left + r.width / 2, r.top + r.height / 2],
            ["左上", r.left + round, r.top + 1],
            ["右上", r.right - round, r.top + 1],
            ["左下", r.left + round, r.bottom - 1],
            ["右下", r.right - round, r.bottom - 1],
            ["左", r.left + 1, r.top + r.height / 2],
            ["右", r.right - 1, r.top + r.height / 2],
          ] as const;
          const missed = points.flatMap(([where, x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return chip === hit || chip.contains(hit) ? [] : [`${where}→${(hit as HTMLElement | null)?.outerHTML.slice(0, 120) ?? "なし"}`];
          });
          return missed.length === 0 ? "ok" : `${chip.textContent}: ${missed.join(", ")}`;
        });
        return { text: line.textContent!.replace(/.*　/, "　"), width: Math.round(box.width), inside: box.bottom <= row.bottom + 0.5, chips };
      }),
    );

  for (const [label, viewport, narrow] of [
    // シーン一覧を開いた状態で、要約欄の縮小と通常表示を両方検証する。
    ["台本の欄が狭いとき", { width: 1280, height: 900 }, true],
    ["台本の欄が広いとき", { width: 2200, height: 900 }, false],
  ] as const) {
    it(`${label}も、札の欄は自分の行に収まり、どの札も押せる`, async () => {
      for (const { browser, name } of list) {
        const page = await browser.newPage({ locale: "ja-JP", viewport });
        await page.addInitScript(() => {
          localStorage.setItem("liminalia.studio.tourDone", "1");

          localStorage.setItem("liminalia.studio.fold", "1");
        });
        await page.goto(url);
        await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug?.editor);
        if (await page.locator(".ai-dock-close").isVisible()) await page.locator(".ai-dock-close").click();
        if (await page.locator(".desk.toc-closed").count()) await page.locator(".script-tools .panel-toggles button").first().click();
        // カーソルはチップを持たない末尾の本文行に置く（チップ対象行にカーソルがあると折りたたみが展開されるため）
        await page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.gotoLine(12));
        await expect.poll(() => page.locator(".cm-content .lim-cards").count()).toBe(3);
        await page.evaluate("document.fonts.ready.then(() => undefined)");
        await page.waitForTimeout(300);
        const rows = await layout(page);
        const detail = `${name}: ${JSON.stringify(rows)}`;
        // チップ列の実測幅（9rem - 24px または 12.5rem - 24px）から縮小レイアウトと通常レイアウトの適用を確認する
        expect(rows.every((r) => (narrow ? r.width > 0 && r.width < 130 : r.width > 140)), detail).toBe(true);
        expect(rows.map((r) => r.inside), detail).toEqual([true, true, true]);
        expect(rows.flatMap((r) => r.chips).filter((c) => c !== "ok"), detail).toEqual([]);
        // 1 つ目の本文行の 2 番目のチップ（2 行目の @chara 要約）をクリックすると、@chara のインスペクタが開く
        await page.locator(".cm-line", { hasText: "一行目の本文。" }).locator(".lim-chip-ch").click();
        await expect.poll(() => page.locator(".inspector:not([hidden]) header .muted").textContent()).toBe("@chara");
        await page.close();
      }
    });
  }
});
