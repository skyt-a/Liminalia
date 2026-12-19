import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { formatTrace, traceProject } from "../../../cli/src/commands/trace.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * プレイヤー URL の `?start=ファイル#ラベル&skip=N`（`lim shot --skip N` や VS Code 拡張「ここからテストプレイ」の早送り）で停止するページと、
 * `lim trace` が出力するページ番号 `[N]` が一致することを実ブラウザで検証する。
 * `skip=N` は「N ページ飛ばす」ではなく「開始位置から数えて N ページ目（1 始まり）で停止する」仕様であり、trace の番号をそのまま指定できる。
 * 演出・マクロ内本文・条件分岐・文中クリック待ち（`{click}`）・`{noclick}` 行を含むシナリオで双方のカウント一致を確認する。
 */

const SCENARIO = `@define note(text: string)
（{= text}）
@end

@window show
前置き。

# scene
@bg hill_dusk.webp time=300ms
一つめ。
@set game.n = 1
@if game.n == 1
二つめ（分岐）。
@else
出ない。
@end
三つめ。{click}続き。
@note text=四つめ
@chara アカリ normal time=200ms wait=true
アカリ「五つめ」{noclick}
@wait 300ms
六つめ。
@mask time=300ms
@mask-off time=300ms
七つめ。
八つめ。
`;

/** 早送り完了後にクリック待ちで停止している現在ページ番号と表示テキストを取得する。 */
async function stopped(p: Page): Promise<{ pages: number; text: string }> {
  await p.waitForFunction(() => {
    const l = window.__liminalia;
    return !!l && l.pages() >= 1 && l.host.waiting && !l.host.skipping;
  }, null, { timeout: 30_000 });
  await p.waitForTimeout(400);
  return p.evaluate(() => ({ pages: window.__liminalia!.pages(), text: (document.querySelector(".message .text")?.textContent ?? "").replace("▼", "") }));
}

describe.skipIf(!e2e)("?skip=N が止まるページと lim trace のページの番号（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a" } });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("trace の [N] のページで止まる（0 と 1 は最初のページ。クリックを待たない行なら次のクリック待ちのページ）", async () => {
    const { trace, runtime } = await traceProject(project.dir, "a#scene");
    const pages = trace.flatMap((t) => (t.type === "page" ? [t] : []));
    expect(pages.map((t) => `${t.page}:${t.text}`)).toEqual(["1:一つめ。", "2:二つめ（分岐）。", "3:三つめ。続き。", "4:（四つめ）", "5:「五つめ」", "6:六つめ。", "7:七つめ。", "8:八つめ。"]);
    // CLI トレース出力先頭の `[N]` フォーマットを確認する
    expect(formatTrace(pages[2]!, runtime.registry)).toBe("[3] a:17  三つめ。続き。");
    for (const { name, browser } of list) {
      // skip 指定値と実際の停止ページ番号の対応を検証する（5 ページ目は {noclick} 行のため、次のクリック待ちである 6 ページ目で停止する）
      for (const [skip, page] of [[0, 1], [1, 1], [3, 3], [4, 4], [5, 6], [6, 6], [8, 8]] as const) {
        const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        await p.goto(`${project.url}?autostart=1&start=${encodeURIComponent("a#scene")}&skip=${skip}`);
        const at = await stopped(p);
        // 文中クリック待ち（{click}）を含むページでは、最初の {click} の手前まで表示された状態で停止する
        const text = pages[page - 1]!.text;
        expect({ skip, pages: at.pages, text: text.startsWith(at.text) && at.text !== "" ? text : at.text }, name).toEqual({ skip, pages: page, text });
        await p.close();
      }
    }
  });
});
