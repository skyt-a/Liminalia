import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * モバイルアプリおよびモバイルブラウザ環境でのプレイヤー動作（戻る操作、@quit、@open-url、スリープ抑止、@vibrate、セーブ移行）を実ブラウザで検証する。
 * ネイティブブリッジ（Android の window.LiminaliaApp、iOS の window.webkit.messageHandlers.liminaliaApp）はモックを注入して検証する。
 */

const waitText = (p: Page, s: string) => p.waitForFunction((s) => document.querySelector(".message .text")?.textContent?.includes(s) && window.__liminalia!.host.waiting, s);
const screen = (p: Page) => p.evaluate(`window.__liminalia.screen()`) as Promise<{ mode: string; screen: string | null }>;
const back = (p: Page) => p.evaluate(`window.__liminalia.back()`) as Promise<boolean>;

/** Android ネイティブブリッジ（window.LiminaliaApp）のモック（呼び出し履歴を window.__calls に記録）。 */
const ANDROID_APP = `window.__calls = []; window.LiminaliaApp = { quit() { window.__calls.push("quit"); }, openUrl(u) { window.__calls.push("open " + u); }, keepAwake(on) { window.__calls.push("awake " + on); }, vibrate(p) { window.__calls.push("vibrate " + p); } };`;
/** iOS ネイティブブリッジ（webkit.messageHandlers.liminaliaApp）のモック。 */
const IOS_APP = `window.__calls = []; window.webkit = { messageHandlers: { liminaliaApp: { postMessage(m) { window.__calls.push("ios " + m); } } } };`;
/** ブラウザの Screen Wake Lock API、Vibration API、および振動対応ゲームパッドのモック。 */
const BROWSER_DEVICE = `window.__calls = [];
Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request(t) { window.__calls.push("lock " + t); const s = { released: false, release() { s.released = true; window.__calls.push("unlock"); return Promise.resolve(); } }; return Promise.resolve(s); } } });
navigator.vibrate = (p) => { window.__calls.push("vibrate " + JSON.stringify(p)); return true; };
const pad = { connected: true, buttons: [], axes: [], vibrationActuator: { playEffect(t, o) { window.__calls.push("pad " + t + " " + o.duration); return Promise.resolve("complete"); }, reset() { window.__calls.push("pad reset"); return Promise.resolve("complete"); } } };
navigator.getGamepads = () => [pad];`;
const MOVIE = resolve(import.meta.dirname, "fixtures/test-movie.webm");
/** ブラウザの window.open 呼び出しを記録するモック。 */
const BROWSER_OPEN = `window.__calls = []; window.open = (u, t, f) => { window.__calls.push("window.open " + u + " " + t + " " + f); return null; };`;

describe.skipIf(!e2e)("スマホのアプリとブラウザの振る舞い", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: {
        a: [
          "@window show",
          "いちページめ。",
          '@dialog "よろしいですか" type=confirm target=#yes cancel-target=#no',
          "# yes",
          "はいのページ。",
          "@jump #end",
          "# no",
          "いいえのページ。",
          '@text-input game.name prompt="名前"',
          "# end",
          "おわりのページ。",
          "",
        ].join("\n"),
        q: "@window show\nやめるページ。\n@quit\nつづきのページ。\n",
        q2: "@window show\nやめるページ。\n@quit ask=false\nつづきのページ。\n",
        u: "@window show\nリンクのページ。\n@open-url https://example.com/a?b=1\nあとのページ。\n",
        m: "@window show\n動画の前。\n@movie m.webm\n動画の後。\n",
        v: "@window show\nふるえる前。\n@vibrate time=200ms count=2\nふるえた。\n@vibrate-stop\nとまった。\n",
      },
      files: { "assets/video/m.webm": MOVIE },
      config: { entry: "a", variables: { "game.name": "" } },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  const open = async (browser: Browser, init?: string): Promise<Page> => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    if (init) await p.addInitScript(init);
    await p.goto(`${project.url}?autostart=1`);
    await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
    return p;
  };

  it("戻る: 入力の枠は取り消し、開いている画面は閉じ、ゲーム中はメニュー。タイトルはアプリを閉じられるときだけ終わるかを尋ねる", async () => {
    for (const { name, browser } of list) {
      // 通常ブラウザ環境（アプリ終了不可）: タイトル画面では戻る操作を消費せずブラウザ履歴に委ね、「終了」ボタンも表示しない
      const p = await open(browser);
      expect(await back(p), name).toBe(false);
      expect(await p.locator(".lm-title-button", { hasText: "終了" }).count(), name).toBe(0);
      await p.locator(".lm-title-button", { hasText: "はじめから" }).click();
      await waitText(p, "いちページめ");
      // ゲーム本編プレイ中は 1 回目の戻る操作でシステムメニューを開き、2 回目で閉じる
      expect(await back(p), name).toBe(true);
      expect((await screen(p)).screen, name).toBe("menu");
      expect(await back(p), name).toBe(true);
      expect((await screen(p)).screen, name).toBe(null);
      // 確認パネル（@dialog type=confirm）表示中の戻る操作はキャンセル（cancel-target 遷移）として扱い、メニューを開かない
      await p.mouse.click(640, 300);
      await p.waitForSelector(".lm-panel");
      expect(await back(p), name).toBe(true);
      await waitText(p, "いいえのページ");
      expect((await screen(p)).screen, name).toBe(null);
      // テキスト入力（@text-input）はキャンセル不可のため、戻る操作でシステムメニューを開き、再度戻るとメニューを閉じて入力欄へ復帰する
      await p.mouse.click(640, 300);
      await p.waitForSelector(".lm-panel input");
      expect(await back(p), name).toBe(true);
      await p.waitForSelector("[data-lm-screen='menu']");
      expect(await p.locator(".lm-panel input").count(), name).toBe(1);
      expect(await back(p), name).toBe(true);
      expect((await screen(p)).screen, name).toBe(null);
      expect(await p.locator(".lm-panel input").count(), name).toBe(1);
      // キーボードの Esc キーでも同様にメニュー開閉として動作する
      await p.locator(".lm-panel input").press("Escape");
      await p.waitForSelector("[data-lm-screen='menu']");
      await p.keyboard.press("Escape");
      await p.waitForSelector("[data-lm-screen='menu']", { state: "detached" });
      expect(await p.locator(".lm-panel input").count(), name).toBe(1);
      expect((await screen(p)).screen, name).toBe(null);
      await p.locator(".lm-panel input").fill("ユイ");
      await p.locator(".lm-panel input").press("Enter");
      await waitText(p, "おわりのページ");
      await p.close();

      // Android アプリ環境（アプリ終了可能）: タイトル画面での戻る操作で終了確認ダイアログを表示し、再度戻るとキャンセル、「はい」で quit() を呼ぶ
      const a = await open(browser, ANDROID_APP);
      expect(await a.locator(".lm-title-button", { hasText: "終了" }).count(), name).toBe(1);
      expect(await back(a), name).toBe(true);
      expect((await screen(a)).screen, name).toBe("confirm");
      expect(await back(a), name).toBe(true);
      expect((await screen(a)).screen, name).toBe(null);
      expect(await back(a), name).toBe(true);
      await a.locator(".lm-dialog button", { hasText: "はい" }).click();
      await a.waitForFunction(`window.__calls.includes("quit")`);
      await a.close();
    }
  });

  it("スマホのブラウザは、戻るでゲームから出ていかない（履歴に一つ積む）。タイトルでは前のページへ戻る", async () => {
    for (const { name, browser } of list) {
      const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" });
      const p = await context.newPage();
      // 遷移元ページを用意する（Chrome の履歴スキップ防止のため一度ユーザー操作を入れてから遷移する）
      await p.goto(`${project.url}?from=before`);
      await p.mouse.click(5, 5);
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      await p.locator(".lm-title-button", { hasText: "はじめから" }).click();
      await waitText(p, "いちページめ");
      const game = p.url();
      await p.goBack();
      await p.waitForFunction(`window.__liminalia.screen().screen === "menu"`);
      expect(p.url(), name).toBe(game);
      await p.goBack();
      await p.waitForFunction(`window.__liminalia.screen().screen === null`);
      expect(p.url(), name).toBe(game);
      // タイトル画面でブラウザの戻るを実行すると遷移元のページへ戻る
      await p.evaluate(`window.__liminalia.system.showTitle(true)`);
      await p.goBack();
      await p.waitForURL((u) => u.search === "?from=before", { timeout: 10_000 });
      await context.close();
    }
  });

  it("@quit: 閉じられない（ブラウザと iOS のアプリ）なら知らせてタイトルへ。Android のアプリは閉じる", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser);
      await p.evaluate(`window.__liminalia.system.startAt("q")`);
      await waitText(p, "やめるページ");
      await p.mouse.click(640, 300);
      await p.waitForSelector(".lm-dialog");
      expect(await p.locator(".lm-dialog").textContent(), name).toContain("ここではゲームを終了できません");
      await p.locator(".lm-dialog button", { hasText: "はい" }).click();
      await p.waitForFunction(`window.__liminalia.screen().mode === "title"`);
      // @quit ask=false 指定時は確認ダイアログを出さず通知のみ表示してタイトルへ戻る
      await p.evaluate(`window.__liminalia.system.startAt("q2")`);
      await waitText(p, "やめるページ");
      await p.mouse.click(640, 300);
      await p.waitForFunction(`window.__liminalia.screen().mode === "title"`);
      expect(await p.locator(".lm-toast").last().textContent(), name).toContain("タイトル画面に戻りました");
      await p.close();

      const a = await open(browser, ANDROID_APP);
      await a.evaluate(`window.__liminalia.system.startAt("q2")`);
      await waitText(a, "やめるページ");
      await a.mouse.click(640, 300);
      await a.waitForFunction(`window.__calls.includes("quit")`);
      await a.close();
    }
  });

  it("@open-url: スマホのアプリは端末のブラウザへ渡し、ブラウザは新しいタブで開く", async () => {
    for (const { name, browser } of list) {
      for (const [init, want] of [
        [ANDROID_APP, "open https://example.com/a?b=1"],
        [IOS_APP, 'ios {"method":"open-url","url":"https://example.com/a?b=1"}'],
        [BROWSER_OPEN, "window.open https://example.com/a?b=1 _blank noopener"],
      ] as const) {
        const p = await open(browser, init);
        await p.evaluate(`window.__liminalia.system.startAt("u")`);
        await waitText(p, "リンクのページ");
        await p.mouse.click(640, 300);
        await waitText(p, "あとのページ");
        expect(await p.evaluate(`window.__calls`), name).toEqual([want]);
        await p.close();
      }
    }
  });

  it("描画のプロセスが落ちて読み直したら（?resume=1）、裏へ回したときのオートセーブから続ける。戻ってきたあとや、ふつうの起動では続けない", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser);
      await p.locator(".lm-title-button", { hasText: "はじめから" }).click();
      await waitText(p, "いちページめ");
      // バックグラウンド遷移時（モバイルアプリの onPause / sceneWillResignActive からの leave() 呼び出し相当）の後、?resume=1 付きで再読み込みする
      await p.evaluate(`window.__liminalia.leave()`);
      await p.goto(`${project.url}?resume=1`);
      // バックグラウンド状態で再読み込みされたページがフォアグラウンド復帰（visibilitychange）しても再開用フラグを消去しない
      await p.waitForSelector(".layer.start");
      await p.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
      await p.locator(".layer.start").click();
      await waitText(p, "いちページめ");
      expect((await screen(p)).mode, name).toBe("game");
      // リロードを伴わずそのままフォアグラウンド復帰した場合は再開用フラグをクリアする
      const marked = () => p.evaluate(`Object.keys(window.__liminalia.saves.entries()).some((k) => k.endsWith(":resume"))`);
      await p.waitForTimeout(1100);
      await p.evaluate(`window.__liminalia.leave()`);
      expect(await marked(), name).toBe(true);
      await p.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
      expect(await marked(), name).toBe(false);
      // タイトル画面でバックグラウンド遷移した場合は再開用フラグが作成されず、?resume=1 で開いても通常のタイトル起動になる
      await p.evaluate(`window.__liminalia.system.showTitle(true)`);
      await p.goto(`${project.url}?resume=1`);
      await p.locator(".layer.start").click();
      await p.waitForFunction(`window.__liminalia.screen().mode === "title"`);
      await p.close();
    }
  });

  it("iOS のアプリ: セーブはアプリの置き場所（LiminaliaSaves）に書き、前の版の IndexedDB のセーブは、はじめて起動したときに一度だけ移す", async () => {
    // iOS ネイティブストレージ（LiminaliaSaves）のモック（リロードを跨いで保持するため sessionStorage に記録）
    const IOS_SAVES = `(() => {
      const read = () => JSON.parse(sessionStorage.getItem("native") || "{}");
      const write = (m) => sessionStorage.setItem("native", JSON.stringify(m));
      window.LiminaliaSaves = {
        previous: "indexeddb", load: () => JSON.stringify(read()),
        set: async (k, v) => { const m = read(); m[k] = v; write(m); return true; },
        remove: async (k) => { const m = read(); delete m[k]; write(m); return true; },
      };
    })();`;
    for (const { name, browser } of list) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      // 旧バージョン相当（通常のブラウザ IndexedDB ストレージ）でセーブデータを作成しておく
      const before = await context.newPage();
      await before.goto(`${project.url}?autostart=1`);
      await before.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      await before.evaluate(`window.__liminalia.system.startAt("a")`);
      await waitText(before, "いちページめ");
      expect(await before.evaluate(`window.__liminalia.system.saveTo(2)`), name).toBe(true);
      await before.evaluate(`window.__liminalia.flushSaves()`);
      await before.close();
      // ネイティブブリッジ付きで初回起動すると IndexedDB からネイティブストレージへ移行されて読み込まれる
      const p = await context.newPage();
      await p.addInitScript(IOS_SAVES);
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      const native = () => p.evaluate(`JSON.parse(sessionStorage.getItem("native") || "{}")`) as Promise<Record<string, string>>;
      const keys = Object.keys(await native());
      expect(keys.some((k) => k.endsWith(":slot:2")), name).toBe(true);
      expect(keys, name).toContain("liminalia-store:carried");
      expect(await p.evaluate(`window.__liminalia.system.slot(2).empty`), name).toBe(false);
      // 以降の新規セーブはネイティブストレージ側に書き込まれる
      await p.evaluate(`window.__liminalia.system.startAt("a")`);
      await waitText(p, "いちページめ");
      await p.evaluate(`window.__liminalia.system.saveTo(3)`);
      expect(Object.keys(await native()).some((k) => k.endsWith(":slot:3")), name).toBe(true);
      // 2 回目以降の起動では再移行を行わない（アプリ側で削除したスロットが旧 IndexedDB から復活しないことを確認）
      await p.evaluate(`window.__liminalia.system.deleteSlot(2)`);
      await p.reload();
      await p.waitForFunction(`window.__liminalia?.screen().mode === "title"`);
      expect(await p.evaluate(`window.__liminalia.system.slot(2).empty`), name).toBe(true);
      expect(await p.evaluate(`window.__liminalia.system.slot(3).empty`), name).toBe(false);
      await context.close();
    }
  });

  const called = (p: Page, s: string) => p.waitForFunction((s) => (window as unknown as { __calls: string[] }).__calls.includes(s), s);

  it("オートの間と動画の再生中だけスリープを止める（ブラウザは Screen Wake Lock、Android のアプリは FLAG_KEEP_SCREEN_ON の口）", async () => {
    for (const { name, browser } of list) {
      for (const [init, on, off] of [
        [BROWSER_DEVICE, "lock screen", "unlock"],
        [ANDROID_APP, "awake true", "awake false"],
        [IOS_APP, 'ios {"method":"keep-awake","on":true}', 'ios {"method":"keep-awake","on":false}'],
      ] as const) {
        const p = await open(browser, init);
        await p.evaluate(`window.__liminalia.system.startAt("a")`);
        await waitText(p, "いちページめ");
        expect(await p.evaluate(`window.__calls`), name).toEqual([]);
        await p.evaluate(`void window.__liminalia.system.perform("auto")`);
        await called(p, on);
        await p.evaluate(`void window.__liminalia.system.perform("auto")`);
        await called(p, off);
        expect(await p.evaluate(`window.__calls`), name).toEqual([on, off]);
        // ムービー（@movie）再生中のスリープ抑止（Wake Lock）制御を検証する
        await p.evaluate(`window.__calls.length = 0; window.__liminalia.system.startAt("m")`);
        await waitText(p, "動画の前");
        await p.mouse.click(640, 300);
        await p.waitForSelector("video.lim-movie");
        await called(p, on);
        await waitText(p, "動画の後");
        await called(p, off);
        expect(await p.evaluate(`window.__calls`), name).toEqual([on, off]);
        await p.close();
      }
    }
  });

  it("@vibrate: Android のアプリは端末の振動、iOS のアプリは触覚、ブラウザは Vibration API。つないだゲームパッドも振動させる", async () => {
    for (const { name, browser } of list) {
      for (const [init, want] of [
        [ANDROID_APP, ["vibrate [200,200,200]", "vibrate []"]],
        [IOS_APP, ['ios {"method":"haptic","pattern":[200,200,200]}', 'ios {"method":"haptic","pattern":[]}']],
        // ゲームパッド振動はパターン区間ごとに発火する（0ms 時点と 400ms 時点）
        [BROWSER_DEVICE, ["vibrate [200,200,200]", "pad dual-rumble 200", "pad dual-rumble 200", "pad reset", "vibrate 0"]],
      ] as const) {
        const p = await open(browser, init);
        await p.evaluate(`window.__liminalia.system.startAt("v")`);
        await waitText(p, "ふるえる前");
        await p.mouse.click(640, 300);
        await waitText(p, "ふるえた");
        await p.waitForTimeout(600);
        await p.mouse.click(640, 300);
        await waitText(p, "とまった");
        expect(await p.evaluate(`window.__calls`), name).toEqual(want);
        await p.close();
      }
    }
  });
});
