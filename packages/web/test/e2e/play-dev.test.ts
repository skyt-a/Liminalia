import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../../cli/src/chromium.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 開発サーバー専用のテストプレイ補助ツール（src/play-dev.ts）を実ブラウザで検証する。
 * - シナリオ編集時にプレイ中の画面へ更新通知と「この場所から読み直す」を表示し、Shift+R で履歴と変数を維持したまま現在ページを再読み込みする（タイトル画面では非表示）
 * - Shift+E で現在ページのファイル・行番号を Studio 側へ送信する（応答がなければ「Studio が開いていません」と表示）
 * - ランタイム警告数を右上バッジに表示し Studio 側へも転送する
 * - M キーでこの場面へのコメント追加カードを開き、入力中のキー操作でゲーム本編が進行しないこと、Studio 側の保存応答有無に応じた表示切り替え、および AI 有効時のみの「AI で修正」表示を検証する
 */

const SCRIPT = ["@window show", "@set game.n = 3", "一ページ目。", "@open-screen nowhere_screen", "二ページ目。もとの文。", "三ページ目。"].join("\n");

const text = (p: Page) => p.evaluate(`document.querySelector(".message .text")?.textContent ?? ""`) as Promise<string>;
const waitText = (p: Page, s: string) => p.waitForFunction((s) => document.querySelector(".message .text")?.textContent?.includes(s) && window.__liminalia!.host.waiting, s, { timeout: 15_000 });

describe.skipIf(!e2e)("テストプレイの道具（ブラウザ）", { timeout: 240_000 }, () => {
  it("制作画面の中に並べた枠と、AI の案で遊ぶときは、コメントの道具を出さない（M はゲームのキーのまま）", async () => {
    // コメント機能の有効可否は main.ts で決定される（AI 提案の作業コピー再生や iframe 埋め込み時は行番号が本体と一致しないため無効化）
    expect(readFileSync(join(import.meta.dirname, "../../src/main.ts"), "utf8")).toMatch(/comment: !draftId && window\.parent === window,/);
    // Playwright の route で配信する親ページから localhost の iframe を開くため、Chromium の Local Network Access チェックを無効化して起動する
    const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio", "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,BlockInsecurePrivateNetworkRequests"] });
    const context = await browser.newContext({ viewport: { width: 1000, height: 640 }, locale: "ja-JP" });
    const page = await context.newPage();
    // Studio 側オリジンの親ページ内にプレイヤー iframe を配置する（並列比較プレビューと同等の構成）
    const studio = new URL(project.studioUrl).origin;
    await page.route(`${studio}/__play-host`, (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><body style="margin:0"><iframe id="f" src="${project.url}?play=1&start=a" style="width:960px;height:540px;border:0"></iframe></body>` }));
    await page.goto(`${studio}/__play-host`);
    const frame = page.frameLocator("#f");
    await frame.locator(".layer.start").click();
    await frame.locator(".lm-play-dev-entry").waitFor();
    await frame.locator(".message .text").first().waitFor();
    // コメントボタンは非表示となり、三点メニューには再読み込みとエディタジャンプの 2 項目のみ並ぶ
    expect(await frame.locator(".lm-play-dev-comments").isVisible()).toBe(false);
    await frame.locator(".lm-play-dev-entry").click();
    expect(await frame.locator(".lm-play-dev-menu > button").allTextContents()).toEqual(["この場所から読み直す⇧R", "このページをシナリオで開く⇧E"]);
    await page.keyboard.press("Escape");
    // M キーを押してもコメント追加カードは開かない
    await frame.locator(".message").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
    await page.keyboard.press("m");
    await page.waitForTimeout(400);
    expect(await frame.locator(".lm-play-dev-card").count()).toBe(0);
    await browser.close();
  });


  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({ scenario: { a: SCRIPT }, config: { entry: "a" } });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("シナリオを直したら知らせ、⇧R で今のページから読み直す。⇧E と実行時の問題、M のコメントは制作画面へ送る", async () => {
    const file = join(project.dir, "scenario", "a.lim");
    for (const { name, browser } of list) {
      writeFileSync(file, SCRIPT);
      // 開発ツール UI の表示言語はブラウザロケールに従うため ja-JP ロケールで検証する
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "ja-JP" });
      const p = await context.newPage();
      // Studio 本体の代わりに Studio 側オリジンで開発サーバー WebSocket を購読して応答を返すモックページを用意する
      // （テストプレイ画面はゲーム側オリジンのため BroadcastChannel ではなく開発サーバー WebSocket 経由で中継される）
      const studio = await context.newPage();
      // Studio 側オリジンのページ（立ち絵調整画面など、テストプレイ中継を自動処理しないページ）を開く
      await studio.goto(`${project.studioUrl}__liminalia/cast`);
      await studio.evaluate(async () => {
        const w = window as unknown as { got: unknown[] };
        w.got = [];
        const client = await (await fetch("/@vite/client")).text();
        const token = /wsToken = "([^"]+)"/.exec(client)![1]!;
        const ws = new WebSocket(`ws://${location.host}/?token=${token}`, "vite-hmr");
        await new Promise((ok) => ws.addEventListener("open", ok));
        const send = (data: unknown) => ws.send(JSON.stringify({ type: "custom", event: "liminalia:test-play", data }));
        (w as unknown as { tell(data: unknown): void }).tell = send;
        ws.addEventListener("message", (e) => {
          const m = JSON.parse(String(e.data)) as { type: string; event?: string; data?: { type?: string; id?: string; body?: string } };
          if (m.type !== "custom" || m.event !== "liminalia:test-play" || m.data?.type === "test-play-ack" || m.data?.type === "test-play-comments") return;
          w.got.push(m.data);
          if (m.data?.type === "test-play-open" || m.data?.type === "test-play-reviews") send({ type: "test-play-ack", id: m.data.id });
          // コメント送信に対する応答モック: 本文に「断る」を含めば失敗応答、「黙る」を含めば無応答、それ以外は成功応答と更新後件数を返す
          if (m.data?.type === "test-play-comment" && !m.data.body?.includes("黙る")) {
            const ok = !m.data.body?.includes("断る");
            send({ type: "test-play-ack", id: m.data.id, ...(ok ? {} : { ok: false }) });
            if (ok) send({ type: "test-play-comments", count: 3, ai: true });
          }
        });
      });
      type Got = { type: string; id?: string; session?: string; file?: string; line?: number; body?: string; shot?: boolean; ai?: boolean; diagnostic?: { code: string; line: number } };
      const got = () => studio.evaluate(() => (window as unknown as { got: Got[] }).got);
      const tell = (data: unknown) => studio.evaluate((d) => (window as unknown as { tell(data: unknown): void }).tell(d), data);

      await p.goto(`${project.url}?play=1&start=a`);
      await p.locator(".layer.start").click();
      await waitText(p, "一ページ目");
      await p.evaluate("window.__liminalia.host.advance()");
      await waitText(p, "もとの文");
      await p.waitForFunction(() => document.querySelector(".lm-play-dev-count")?.textContent === "警告 1", undefined, { timeout: 5000 });
      expect((await got()).some((m) => m.type === "test-play-diagnostic" && m.diagnostic?.code === "unknown-screen" && m.diagnostic.line === 4), name).toBe(true);
      expect((await got()).some((m) => m.type === "test-play-start"), name).toBe(true);

      // シナリオ書き換え → 更新バナー表示 → Shift+R で現在位置からホットリロード
      writeFileSync(file, SCRIPT.replace("もとの文", "直した文").replace("@set game.n = 3", "@set game.n = 3\n// 行を一つ足す"));
      await p.waitForSelector(".lm-play-dev-banner", { timeout: 10_000 });
      expect(await text(p), name).toContain("もとの文");
      const logBefore = (await p.evaluate("window.__liminalia.system.backlog.length")) as number;
      await p.keyboard.press("Shift+R");
      await waitText(p, "直した文");
      expect(await p.locator(".lm-play-dev-banner").count(), name).toBe(0);
      expect(await p.evaluate("window.__liminalia.runtime().state.game.n"), name).toBe(3);
      expect((await p.evaluate("window.__liminalia.system.backlog.length")) as number, name).toBeGreaterThanOrEqual(logBefore);
      // 先頭側への行追加で行番号が 6 行目にシフトし、行ずれ通知自体は警告件数にカウントされない
      expect(await p.locator(".lm-play-dev-count").textContent(), name).toBe("警告 1");

      // Shift+E: 現在ページのファイル・行番号を送信し、Studio 側から ack が返ればエラーバナーは出さない
      await p.keyboard.press("Shift+E");
      await p.waitForTimeout(400);
      const open = (await got()).filter((m) => m.type === "test-play-open");
      expect(open.at(-1), name).toMatchObject({ file: "a", line: 6 });
      expect(await p.locator(".lm-play-dev-banner").count(), name).toBe(0);
      // ---- この場面にコメント（M）----
      // Studio から件数が通知されるまでは「コメント」、通知受信後は「コメント N」と表示される
      expect(await p.locator(".lm-play-dev-comments").textContent(), name).toBe("コメント");
      await tell({ type: "test-play-comments", count: 2, ai: false });
      await p.waitForFunction(() => document.querySelector(".lm-play-dev-comments")?.textContent === "コメント 2", undefined, { timeout: 5000 });
      const shown = await text(p);
      await p.keyboard.press("m");
      const card = p.locator(".lm-play-dev-card");
      await card.waitFor();
      expect(await card.locator(".lm-play-dev-pin").textContent(), name).toBe("3");
      expect(await card.locator(".lm-play-dev-sub").textContent(), name).toBe("a.lim 6 行、スクリーンショットを添付");
      // Studio 側が ai: false を通知している間は「AI で修正」チェックボックスを表示しない
      expect(await card.locator(".lm-play-dev-fix").isVisible(), name).toBe(false);
      // コメント欄への文字入力（ページ送りやセーブ・バックログのショートカットキーを含む）で背面のゲームが反応しない
      await p.keyboard.type("s a b ");
      await p.keyboard.press("Enter");
      await p.keyboard.type("断る");
      await p.waitForTimeout(300);
      expect(await text(p), name).toBe(shown);
      expect(await p.evaluate("[window.__liminalia.system.mode, window.__liminalia.system.screen]"), name).toEqual(["game", null]);
      expect(await card.locator(".lm-play-dev-input").inputValue(), name).toBe("s a b \n断る");
      // 保存失敗（ok: false）の応答時はカードを閉じず、入力中のテキストも保持する
      await p.keyboard.press("ControlOrMeta+Enter");
      await p.waitForFunction(() => document.querySelector(".lm-play-dev-note")?.textContent === "コメントを追加できませんでした", undefined, { timeout: 5000 });
      expect(await card.locator(".lm-play-dev-input").inputValue(), name).toBe("s a b \n断る");
      // 保存成功の応答時はカードを閉じて完了通知を出し、件数表示を更新する（送信ペイロードは位置・本文・フラグ 2 つのみ）
      await tell({ type: "test-play-comments", count: 2, ai: true });
      await card.locator(".lm-play-dev-fix").waitFor();
      await card.locator(".lm-play-dev-shot").click();
      await card.locator(".lm-play-dev-input").fill("  言い回しがかたい  ");
      await card.locator(".lm-play-dev-fix").click();
      await p.waitForFunction(() => document.querySelector(".lm-play-dev-banner")?.textContent?.includes("Studio の AI に渡しました"), undefined, { timeout: 5000 });
      expect(await card.count(), name).toBe(0);
      expect(await p.locator(".lm-play-dev-comments").textContent(), name).toBe("コメント 3");
      const sent = (await got()).filter((m) => m.type === "test-play-comment");
      expect(sent, name).toHaveLength(2);
      expect(Object.keys(sent[1]!).sort(), name).toEqual(["ai", "body", "file", "id", "line", "session", "shot", "type"]);
      expect(sent[1], name).toMatchObject({ file: "a", line: 6, body: "言い回しがかたい", shot: false, ai: true });
      expect(sent[0], name).toMatchObject({ file: "a", line: 6, body: "s a b \n断る", shot: true, ai: false });
      expect(sent[1]!.id, name).toMatch(/^[a-z0-9]{1,32}$/);
      expect(sent[1]!.id, name).not.toBe(sent[0]!.id);
      expect(sent[1]!.session, name).toBe((await got()).find((m) => m.type === "test-play-start")!.session);
      // メニューから「コメントの一覧を Studio で開く」を実行する
      await p.locator(".lm-play-dev-banner button").last().click();
      await p.locator(".lm-play-dev-entry").click();
      expect(await p.locator(".lm-play-dev-menu > button").allTextContents(), name).toEqual(["コメントを追加M", "この場所から読み直す⇧R", "このページをシナリオで開く⇧E", "コメントの一覧を Studio で開く"]);
      await p.locator(".lm-play-dev-menu > button").nth(3).click();
      await p.waitForTimeout(400);
      expect((await got()).some((m) => m.type === "test-play-reviews"), name).toBe(true);
      expect(await p.locator(".lm-play-dev-banner").count(), name).toBe(0);

      // Studio タブを閉じた状態で Shift+E を押すと「Studio が開いていません」バナーが表示される
      await studio.close();
      await p.keyboard.press("Shift+E");
      await p.waitForSelector(".lm-play-dev-banner", { timeout: 5000 });
      expect(await p.locator(".lm-play-dev-banner").textContent(), name).toContain("Studio が開いていません");
      // コメント送信も応答タイムアウト時に「Studio が開いていません」と表示し、入力テキストを保持する
      await p.locator(".lm-play-dev-banner button").last().click();
      await p.keyboard.press("m");
      await p.locator(".lm-play-dev-input").fill("だれも受けない");
      await p.keyboard.press("ControlOrMeta+Enter");
      await p.waitForFunction(() => document.querySelector(".lm-play-dev-note")?.textContent === "Studio が開いていません", undefined, { timeout: 10_000 });
      expect(await p.locator(".lm-play-dev-input").inputValue(), name).toBe("だれも受けない");
      // Esc キーでコメントカードのみを閉じ、背面のシステムメニューは開かない
      await p.keyboard.press("Escape");
      expect(await p.locator(".lm-play-dev-card").count(), name).toBe(0);
      expect(await p.evaluate("[window.__liminalia.system.mode, window.__liminalia.system.screen]"), name).toEqual(["game", null]);

      // タイトル画面表示中はシナリオ更新バナーを表示しない
      const title = await context.newPage();
      await title.goto(`${project.url}?play=1`);
      await title.waitForTimeout(1000);
      writeFileSync(file, readFileSync(file, "utf8").replace("直した文", "三度目"));
      await title.waitForTimeout(2000);
      expect(await title.locator(".lm-play-dev-banner").count(), name).toBe(0);
      await context.close();
    }
  });
});
