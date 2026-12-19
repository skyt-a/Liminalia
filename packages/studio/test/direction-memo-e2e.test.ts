import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pickAgents, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * ト書きメモ（`// @memo`）の単発即時展開（相談経路 + インライン diff + カメラ枠連携）と、
 * シナリオ全体の一括展開（隔離 worktree 依頼経路 + InlineReviewBar ハンク反映）を検証するブラウザ E2E テスト。
 */

const FAKE_MEMO_ACP = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const chunk = (text) => send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });

let cwd = "";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    return send({
      id: m.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: "fake-memo-acp", version: "0.0.1" }, authMethods: [] },
    });
  }
  if (m.method === "session/new") {
    cwd = m.params?.cwd ?? "";
    return send({ id: m.id, result: { sessionId: "s1" } });
  }
  if (m.method === "session/cancel") {
    return;
  }
  if (m.method === "session/prompt") {
    const text = m.params.prompt[0].text;
    if (text.includes("操作: メモを反映")) {
      const okStage = text.includes("## この行の直前のプレビュー状態") && text.includes("アカリ");
      const okCmd = text.includes("### @camera") && text.includes("### @se");
      const body = okStage && okCmd
        ? "@camera zoom=1.35 x=-120 time=500ms\\n@se gust.wav"
        : "@wait 200ms";
      chunk("アカリへカメラを寄せ、風の音を鳴らします。\\n\\n\`\`\`lim\\n" + body + "\\n\`\`\`");
      return send({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (cwd && text.includes("演出メモ")) {
      const target = join(cwd, "scenario/start.lim");
      const src = readFileSync(target, "utf8");
      const updated = src
        .replace(/^.*\\/\\/ @memo 夜風の音を入れて少し間を置く.*$/m, "@se gust.wav\\n@wait 400ms")
        .replace(/^.*\\/\\/ @memo カメラをゆっくり元に戻す.*$/m, "@reset-camera time=600ms");
      writeFileSync(target, updated);
      chunk("残りの演出メモ 2 か所をコマンドへ展開しました。");
      return send({ id: m.id, result: { stopReason: "end_turn" } });
    }
    chunk("完了しました。");
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
});
`;

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("ト書きメモ（// @memo）の AI コマンド展開とインライン diff", { timeout: 180_000 }, () => {
  let run: StudioRun;

  beforeAll(async () => {
    run = await startStudio({
      tag: "direction-memo-e2e",
      agents: (work) => {
        const scriptPath = join(work, "fake-memo-acp.mjs");
        writeFileSync(scriptPath, FAKE_MEMO_ACP);
        return [{ id: "local:memo-ai", name: "MemoAI", protocol: "acp", command: process.execPath, args: [scriptPath] }];
      },
      before: (root) => {
        const file = join(root, "scenario/start.lim");
        const orig = readFileSync(file, "utf8");
        const withMemos = orig
          .replace(
            'アカリ「着いた……っ。この坂、こんなに長かったっけ」',
            '// @memo アカリに寄って風の音を鳴らす\nアカリ「着いた……っ。この坂、こんなに長かったっけ」',
          )
          .replace(
            "# night\n@scene-change hill_night.webp",
            "# night\n@scene-change hill_night.webp\n// @memo 夜風の音を入れて少し間を置く",
          )
          .replace(
            "# menu",
            "// @memo カメラをゆっくり元に戻す\n# menu",
          );
        writeFileSync(file, withMemos);
      },
    });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("単発の即時展開（インライン diff 置換とカメラ枠連携）と、複数メモの一括 worktree 展開が動作する", async () => {
    const { page, errors } = await run.open();
    try {
      await page.waitForFunction(() => !!(window as unknown as { __liminaliaStudioApp?: { debug?: { editor?: unknown } } }).__liminaliaStudioApp?.debug?.editor);
      const scriptText = () =>
        page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { debug: { editor: { text(): string } } } }).__liminaliaStudioApp.debug.editor.text());
      const goto = (line: number) =>
        page.evaluate((n) => (window as unknown as { __liminaliaStudioApp: { debug: { editor: { gotoLine(l: number): void } } } }).__liminaliaStudioApp.debug.editor.gotoLine(n), line);

      // 1. 初期状態: 3 件の演出メモが認識され、先頭シーン（# start）にカーソルがあるので「このシーンを反映 (1)」と「すべて反映 (3)」が出る
      await expect.poll(() => page.locator(".memo-bar .memo-bar-pill b").textContent()).toBe("演出メモ 3 件");
      await expect.poll(() => page.locator(".memo-bar .memo-expand-scene").textContent()).toBe("このシーンを反映 (1)");
      await expect.poll(() => page.locator(".memo-bar .memo-expand-file").textContent()).toBe("すべて反映 (3)");
      await expect.poll(() => page.locator(".cm-direction-memo-chip").count()).toBeGreaterThanOrEqual(1);
      await pickAgents(page.locator(".memo-bar"), ["local:memo-ai"]);

      // 2. 1 つ目の // @memo 行末の「コマンド案を展開」をクリックして単発展開する
      const firstMemoLine = (await scriptText()).split("\n").findIndex((l) => l.includes("// @memo アカリに寄って風の音を鳴らす")) + 1;
      expect(firstMemoLine).toBeGreaterThan(1);
      await goto(firstMemoLine);
      await page.locator(".cm-direction-memo-chip").first().click();

      // インライン diff（DraftMark）に直前状態を踏まえた @camera と @se の追加案が出る
      await expect.poll(() => page.locator(".cm-draft-add").allTextContents(), { timeout: 30_000 }).toEqual([
        "@camera zoom=1.35 x=-120 time=500ms",
        "@se gust.wav",
      ]);

      // 「置き換える」をクリックすると、// @memo 行が生成コマンドに置き換わり、残りのメモ数が 2 件になる
      await page.locator(".cm-draft-foot button", { hasText: "置き換える" }).click();
      await expect.poll(scriptText).not.toContain("// @memo アカリに寄って風の音を鳴らす");
      await expect.poll(scriptText).toContain("@camera zoom=1.35 x=-120 time=500ms\n@se gust.wav");
      await expect.poll(() => page.locator(".memo-bar .memo-bar-pill b").textContent()).toBe("演出メモ 2 件");

      // 展開された @camera 行にカーソルを合わせると、プレビューのカメラ枠オーバーレイがそのまま立ち上がる
      const cameraLine = (await scriptText()).split("\n").findIndex((l) => l.startsWith("@camera zoom=1.35")) + 1;
      await goto(cameraLine);
      await expect.poll(() => page.locator(".camera-gizmo-wrap:not([hidden]) .camera-gizmo-svg").count()).toBe(1);

      // 3. 残りの 2 件をメモバーの「シナリオ全体を展開 (2)」から隔離 worktree で一括展開する
      await page.locator(".memo-bar .memo-expand-file").click();

      // worktree 依頼が完了すると InlineReviewBar が立ち上がり、2 か所のインライン diff が表示される
      await expect.poll(() => page.locator(".review-bar .review-bar-adopt").isEnabled(), { timeout: 60_000 }).toBe(true);
      expect(await page.locator(".review-bar .review-bar-count").textContent()).toContain("2");

      // 一括反映すると残りの // @memo もすべて展開コマンドへ置き換わり、メモバーが閉じる
      await page.locator(".review-bar .review-bar-adopt").click();
      await expect.poll(scriptText, { timeout: 20_000 }).toContain("@reset-camera time=600ms");
      expect(await scriptText()).not.toContain("// @memo");
      await expect.poll(() => page.locator(".memo-bar").count()).toBe(0);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
