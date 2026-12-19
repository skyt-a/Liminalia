import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { runCoverage } from "../../../cli/src/commands/coverage.ts";
import { runProjectTests } from "../../../cli/src/commands/test.ts";
import { traceProject } from "../../../cli/src/commands/trace.ts";
import { lineSave } from "@liminalia/editor/protocol";
import { StudioWorkspace } from "../../../studio/src/server/workspace.ts";
import { RUNTIME_OPTION_OWNERS } from "../../../runtime/src/project-options.ts";
import { PARITY_PAGES, PARITY_STATE, writeParityProject } from "../../../runtime/test/parity-project.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 実ブラウザの Web プレイヤー実行とヘッドレス実行（lim trace, lim test, lim coverage, Studio の全ルートカバレッジおよび Sweep）が、
 * 自動配置・commandDefaults・多言語・チャプター・バージョン・台詞括弧・voice-lock・CG・実績・エンディング種別を含むプロジェクトで完全に同一の結果となることを検証する。
 * CLI / Studio / VS Code 側の headless-parity.test.ts が参照する PARITY_PAGES および PARITY_STATE の期待値もここで実ブラウザ実行結果と突合する。
 */

/** Web プレイヤーを終了までクリック進行して収集した表示ページ一覧と最終状態。 */
interface Played {
  pages: string[];
  slots: Record<string, unknown>;
  nextVoice: unknown;
  version: unknown;
  cg: unknown;
  achievements: string[];
  /** RuntimeOptions のうちプロジェクト設定から導出される項目キー一覧（RUNTIME_OPTION_OWNERS が "project" のもの。データ読み込み関数は Web 側ではホスト側が担うため除外）。 */
  options: string[];
}

const projectKeys = (keys: readonly string[]): string[] => keys.filter((k) => RUNTIME_OPTION_OWNERS[k as keyof typeof RUNTIME_OPTION_OWNERS] === "project" && k !== "loadData").sort();

async function play(browser: Browser, url: string): Promise<Played> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    // ブラウザのロケール設定に依存しないよう原文言語（lang=ja）を明示して起動する
    await page.goto(`${url}?autostart=1&lang=ja&start=xa`);
    await page.waitForSelector(".message .text .ch", { timeout: 60_000 });
    const pages: string[] = [];
    let last: Omit<Played, "pages" | "cg" | "achievements"> | null = null;
    for (let i = 0; i < 60; i++) {
      const now = (await page.evaluate(`(() => {
        const rt = window.__liminalia.runtime();
        if (!rt) return null;
        return {
          text: document.querySelector(".message .text")?.textContent ?? "",
          slots: Object.fromEntries(Object.entries(rt.state.stage.sprites).map(([who, s]) => [who, s.autoSlot ?? null])),
          nextVoice: rt.state.stage.voice?.auto?.["アカリ"]?.next ?? null,
          version: rt.save().gameVersion ?? null,
          options: Object.keys(rt.options ?? {}),
        };
      })()`)) as ({ text: string } & Omit<Played, "pages" | "cg" | "achievements">) | null;
      if (now) {
        const { text, ...state } = now;
        last = state;
        const shown = text.replace(/▼$/, "");
        if (shown !== "" && pages.at(-1) !== shown) pages.push(shown);
      }
      if (await page.evaluate("!!window.__liminalia.ended || !window.__liminalia.runtime()")) break;
      await page.evaluate("window.__liminalia.host.advance()");
      // 次のページが表示されるか、またはシナリオ実行が終了するまで待機する
      await page.waitForFunction(`!window.__liminalia.runtime() || !!window.__liminalia.ended || (document.querySelector(".message .text")?.textContent ?? "") !== ${JSON.stringify(now?.text ?? "")}`, undefined, { timeout: 10_000 });
    }
    const system = (await page.evaluate("JSON.parse(JSON.stringify({ cg: window.__liminalia.system.systemVariables.cg_unlocked ?? null, achievements: window.__liminalia.system.systemVariables.achievements ?? {} }))")) as { cg: unknown; achievements: Record<string, unknown> };
    return { pages, ...last!, cg: system.cg, achievements: Object.keys(system.achievements).sort(), options: projectKeys(last!.options) };
  } finally {
    await page.close();
  }
}

describe.skipIf(!e2e)("遊ぶ側と画面なしの流しの結果（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: Awaited<ReturnType<typeof browsers>>;

  beforeAll(async () => {
    project = await startProject({ scenario: {}, before: (dir) => writeParityProject(dir) });
    list = await browsers();
  });

  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("lim trace、lim test、lim coverage、制作画面の全ルートテストと現在地が、遊ぶ側と同じ本文を通り、同じ状態で終わる", async () => {
    // lim trace
    const { trace, runtime } = await traceProject(project.dir, "xa");
    const traced: Played = {
      pages: trace.flatMap((t) => (t.type === "page" ? [t.text] : [])),
      slots: Object.fromEntries(Object.entries(runtime.state.stage.sprites).map(([who, s]) => [who, s.autoSlot ?? null])),
      nextVoice: runtime.state.stage.voice?.auto?.アカリ?.next ?? null,
      version: runtime.save().gameVersion ?? null,
      cg: runtime.system.cg_unlocked ?? null,
      achievements: Object.keys((runtime.system.achievements ?? {}) as object).sort(),
      options: projectKeys(Object.keys(runtime.options)),
    };
    // lim test（Web プレイヤーと同じ出力を期待値として記述したテストの実行）
    const [tests] = await runProjectTests(project.dir);
    // lim coverage
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    let coverage: { files: { file: string; reached: number; total: number }[]; route: { lines: { reached: number } } };
    try {
      await runCoverage(project.dir, 2, 1, 2, { json: true });
      coverage = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    } finally {
      log.mockRestore();
    }
    // Studio の全ルートカバレッジと現在地状態（Sweep）
    const ws = await StudioWorkspace.open(loadProject(project.dir));
    const studioCoverage = await ws.coverage(2);
    const { sweep } = await ws.sweep("xa");
    const lines = Object.keys(sweep.lines).map(Number).sort((a, b) => a - b);
    const end = lineSave(sweep, sweep.lines[lines.at(-1)!]!);

    for (const { name, browser } of list) {
      const played = await play(browser, project.url);
      // ヘッドレス側のテストフィクスチャ（PARITY_PAGES / PARITY_STATE）と実ブラウザ実行結果の一致を検証する
      expect(played.pages, name).toEqual(PARITY_PAGES);
      expect(played, name).toMatchObject({ slots: PARITY_STATE.slots, nextVoice: PARITY_STATE.nextVoice, version: "1.0.0", cg: PARITY_STATE.cg, achievements: PARITY_STATE.achievements });

      // Web プレイヤーのランタイムがプロジェクト由来のオプション項目を漏れなく保持していることを確認する（ui.chat 未設定のため chatDialogue は除く）
      expect(played.options, name).toEqual(projectKeys(Object.keys(RUNTIME_OPTION_OWNERS)).filter((k) => k !== "chatDialogue"));
      expect(traced, name).toEqual(played);
      expect(tests!.tests.map((t) => [t.ok, t.failures.map((f) => f.ja)]), name).toEqual([[true, []]]);
      expect(coverage.files, name).toEqual([{ file: "xa", reached: played.pages.length, total: played.pages.length, complete: true }]);
      expect(coverage.route.lines.reached, name).toBe(played.pages.length);
      expect(studioCoverage.files, name).toEqual([{ file: "xa", lines: played.pages.length, reached: played.pages.length, unreached: [] }]);
      expect(lines, name).toHaveLength(played.pages.length);
      expect({ slots: Object.fromEntries(Object.entries(end.stage.sprites).map(([who, s]) => [who, s.autoSlot ?? null])), nextVoice: end.stage.voice?.auto?.アカリ?.next, version: end.gameVersion }, name).toEqual({ slots: played.slots, nextVoice: played.nextVoice, version: played.version });
    }
  });
});
