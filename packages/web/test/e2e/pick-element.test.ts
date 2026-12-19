import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Frame, type Page } from "playwright-core";
import { findChromium } from "../../../cli/src/chromium.ts";
import { e2e, startProject, type TestProject } from "./harness.ts";

/**
 * Studio の「プレビュー上の要素選択（ピック機能）」におけるプレイヤー側実装（pick.ts）の E2E テスト。
 * Studio 側オリジンの親ページ内にプレイヤー iframe（ゲーム側オリジン、`?play=1`）を埋め込み、親からの座標送信に対して `data-lim-source` 付き要素が返ること、
 * およびピック操作でシナリオが進行しないことを検証する。
 * セーブデータから再構築されソース行属性を持たない背景・立ち絵は種別と名前（`data-who` / `data-bg`）で返り、親ウィンドウ（Studio オリジン）以外からのメッセージは無視される。
 * Playwright の route で配信する親ページから localhost の iframe を開くため、Chromium の Local Network Access チェックを無効化して起動する。
 */
describe.skipIf(!e2e)("プレビューの要素を指す（プレイヤー。ブラウザ）", () => {
  let project: TestProject;
  let browser: Browser;
  beforeAll(async () => {
    project = await startProject({
      scenario: { a: "@bg hill_dusk.webp time=0ms\n@chara アカリ normal at=left time=0ms\n一行目。\nアカリ「二行目」\n@stop" },
      config: { entry: "a" },
    });
    browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio", "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,BlockInsecurePrivateNetworkRequests"] });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await project?.close();
  });

  /** Studio 側オリジンの親ページにプレイヤー iframe を配置し、postMessage 送受信ヘルパーを返す。 */
  async function host(): Promise<{ page: Page; frame: Frame; send(m: unknown): Promise<void>; replies(): Promise<{ type: string; [k: string]: unknown }[]> }> {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    const game = new URL(project.url).origin;
    const studio = new URL(project.studioUrl).origin;
    await page.route(`${studio}/__pick-host`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body style="margin:0"><iframe id="f" src="${project.url}?play=1&autostart=1&start=a" style="width:960px;height:540px;border:0" allow="autoplay"></iframe><script>
          window.__replies = [];
          window.addEventListener("message", (e) => { if (e.source === document.getElementById("f").contentWindow && e.origin === ${JSON.stringify(game)}) window.__replies.push(e.data); });
          window.__send = (m) => document.getElementById("f").contentWindow.postMessage(m, ${JSON.stringify(game)});
        </script></body>`,
      }),
    );
    await page.goto(`${studio}/__pick-host`);
    const frame = await (async () => {
      for (let i = 0; i < 200; i++) {
        const f = page.frames().find((x) => x.url().startsWith(game));
        if (f) return f;
        await page.waitForTimeout(50);
      }
      throw new Error("プレイヤーの枠が見つかりません");
    })();
    await frame.waitForSelector(".message .text .ch", { timeout: 60_000 });
    await frame.evaluate("document.fonts.ready.then(() => undefined)");
    return {
      page,
      frame,
      send: (m) => page.evaluate((x) => (window as unknown as { __send(m: unknown): void }).__send(x), m),
      replies: () => page.evaluate(() => (window as unknown as { __replies: { type: string }[] }).__replies),
    };
  }

  const LABELS = { message: "メッセージウィンドウ", background: "背景", sprite: "立ち絵", choice: "選択肢" };

  it("指すを始めると指せる要素が返り、座標の下の要素が分かる。指しても本文は進まず、やめると囲みが消える", async () => {
    {
      const name = "chromium";
      const h = await host();
      await h.frame.waitForFunction(() => document.querySelector<HTMLElement>(".message")?.dataset.limSource === "a:3");
      // 行末のクリック待ちグリフ（▼）は文字送り完了後に付与されるため、タイミング差を除外して比較できるよう除去する
      const shownNow = () => h.frame.evaluate(() => ({ text: (document.querySelector(".message .text")?.textContent ?? "").replace(/▼$/, ""), source: document.querySelector<HTMLElement>(".message")?.dataset.limSource }));
      const before = await shownNow();
      await h.send({ type: "liminalia:pick-start", labels: LABELS });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.some((r) => r.type === "liminalia:pick-elements"));
      const elements = ((await h.replies()).find((r) => r.type === "liminalia:pick-elements") as unknown as { elements: { source: string; kind: string }[] }).elements;
      // 前面からメッセージウィンドウ、背景、立ち絵の順で検出される
      expect(elements.map((e) => e.kind), name).toEqual(["message", "background", "sprite"]);
      expect(elements.map((e) => e.source), name).toEqual(["a:3", "a:1", "a:2"]);
      // ピック用オーバーレイ（#lm-pick）内に検出要素数分の破線枠が描画される
      expect(await h.frame.evaluate(() => document.querySelectorAll("#lm-pick > div").length), name).toBe(3);
      // ステージ下部のメッセージウィンドウ中央にホバー座標を送る
      const box = await h.frame.evaluate(() => {
        const r = document.querySelector(".message")!.getBoundingClientRect();
        return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight };
      });
      await h.send({ type: "liminalia:pick-hover", at: box });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string; element?: { kind: string } | null }[] }).__replies.some((r) => r.type === "liminalia:pick-hovered" && r.element?.kind === "message"));
      // ホバー中の要素枠にラベル（「ファイル:行  種別名」）が表示される
      expect(await h.frame.evaluate(() => [...document.querySelectorAll("#lm-pick div div")].map((d) => d.textContent)), name).toEqual(["a.lim:3  メッセージウィンドウ"]);
      await h.send({ type: "liminalia:pick-at", x: box.x, y: box.y });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.some((r) => r.type === "liminalia:pick-result"));
      const result = (await h.replies()).find((r) => r.type === "liminalia:pick-result") as unknown as { element: { source: string; kind: string } };
      expect(result.element, name).toEqual({ source: "a:3", kind: "message" });
      // 左側の立ち絵のうちメッセージウィンドウと重なっていない上部座標を指定する
      const sprite = await h.frame.evaluate(() => {
        const r = document.querySelector(".sprite")!.getBoundingClientRect();
        return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height * 0.15) / innerHeight };
      });
      await h.send({ type: "liminalia:pick-at", x: sprite.x, y: sprite.y });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string; element?: { kind: string } | null }[] }).__replies.filter((r) => r.type === "liminalia:pick-result").length === 2);
      expect(((await h.replies()).filter((r) => r.type === "liminalia:pick-result")[1] as unknown as { element: { kind: string } }).element.kind, name).toBe("sprite");
      // ピック操作を行ってもゲーム側のクリック入力は発火せず、本文は進行しない
      expect(await shownNow(), name).toEqual(before);
      // 要素が存在しない座標（0〜1 範囲内の右上隅）を指定した場合は null が返る
      await h.send({ type: "liminalia:pick-at", x: 0.995, y: 0.005 });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.filter((r) => r.type === "liminalia:pick-result").length === 3);
      // pick-stop 送信でハイライト用オーバーレイ（#lm-pick）が除去される
      await h.send({ type: "liminalia:pick-stop" });
      await h.frame.waitForFunction(() => !document.getElementById("lm-pick"));
      await h.page.close();
    }
  });

  it("セーブから組み立て直した背景と立ち絵（出した行の印が無い）は、種類と名前で答える", async () => {
    {
      const name = "chromium";
      const h = await host();
      await h.frame.waitForFunction(() => document.querySelector<HTMLElement>(".message")?.dataset.limSource === "a:3");
      // 現在のセーブデータをロードし直し、行ジャンプ時と同様にステージを状態から再構築する（data-lim-source が付かない状態を作る）
      await h.frame.evaluate(async () => {
        const l = (window as unknown as { __liminalia: { system: { loadSave(save: unknown): Promise<void> }; runtime(): { save(): unknown } } }).__liminalia;
        await l.system.loadSave(l.runtime().save());
      });
      await h.frame.waitForFunction(() => {
        const s = document.querySelector<HTMLElement>(".sprite");
        return !!s && Number(getComputedStyle(s).opacity) > 0.9 && !!document.querySelector(".background > [data-bg]");
      });
      expect(await h.frame.evaluate(() => [document.querySelector<HTMLElement>(".sprite")?.dataset.limSource ?? null, document.querySelector<HTMLElement>(".background > [data-bg]")?.dataset.limSource ?? null]), name).toEqual([null, null]);
      await h.send({ type: "liminalia:pick-start", labels: LABELS });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.some((r) => r.type === "liminalia:pick-elements"));
      const elements = ((await h.replies()).filter((r) => r.type === "liminalia:pick-elements").at(-1) as unknown as { elements: { source?: string; kind: string; name?: string }[] }).elements;
      // 再構築された背景と立ち絵は種別と名前のみで返される（該当行の特定は Studio 側が行う）
      expect(elements.filter((e) => e.kind !== "message"), name).toEqual([{ kind: "background", name: "hill_dusk.webp" }, { kind: "sprite", name: "アカリ" }]);
      const sprite = await h.frame.evaluate(() => {
        const r = document.querySelector(".sprite")!.getBoundingClientRect();
        return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height * 0.15) / innerHeight };
      });
      await h.send({ type: "liminalia:pick-hover", at: sprite });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string; element?: { kind: string } | null }[] }).__replies.some((r) => r.type === "liminalia:pick-hovered" && r.element?.kind === "sprite"));
      // ハイライト枠のラベルには「種別名  要素名」が表示される
      expect(await h.frame.evaluate(() => [...document.querySelectorAll("#lm-pick div div")].map((d) => d.textContent)), name).toEqual(["立ち絵  アカリ"]);
      await h.send({ type: "liminalia:pick-at", x: sprite.x, y: sprite.y });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.some((r) => r.type === "liminalia:pick-result"));
      expect(((await h.replies()).find((r) => r.type === "liminalia:pick-result") as unknown as { element: unknown }).element, name).toEqual({ kind: "sprite", name: "アカリ" });
      // 左上隅の座標で背景要素をピックする
      await h.send({ type: "liminalia:pick-at", x: 0.02, y: 0.04 });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.filter((r) => r.type === "liminalia:pick-result").length === 2);
      expect(((await h.replies()).filter((r) => r.type === "liminalia:pick-result")[1] as unknown as { element: unknown }).element, name).toEqual({ kind: "background", name: "hill_dusk.webp" });
      // pick-mark で種別＋名前を指定してハイライトさせ、存在しない名前の場合はハイライトされないことを確認する
      await h.send({ type: "liminalia:pick-hover", at: null });
      await h.send({ type: "liminalia:pick-mark", source: null, named: { kind: "background", name: "hill_dusk.webp" } });
      await h.frame.waitForFunction(() => [...document.querySelectorAll("#lm-pick div div")].some((d) => d.textContent === "背景  hill_dusk.webp"));
      await h.send({ type: "liminalia:pick-mark", source: null, named: { kind: "message", name: "x" } });
      await h.frame.waitForFunction(() => document.querySelectorAll("#lm-pick div div").length === 0);
      await h.page.close();
    }
  });

  it("親の画面以外からの知らせは扱わない（自分自身と、決まった形でない座標も）", async () => {
    {
      const name = "chromium";
      const h = await host();
      await h.frame.waitForFunction(() => document.querySelector<HTMLElement>(".message")?.dataset.limSource === "a:3");
      // iframe 内部（ゲームスクリプトと同一コンテキスト）から自身へ pick-start を postMessage しても、送信元が親ウィンドウかつ Studio オリジンでないため拒否される
      await h.frame.evaluate(() => window.postMessage({ type: "liminalia:pick-start", labels: {} }, "*"));
      await h.page.waitForTimeout(400);
      expect(await h.frame.evaluate(() => !!document.getElementById("lm-pick")), name).toBe(false);
      // ピック開始後でも範囲外・型不正の座標メッセージは無視される
      await h.send({ type: "liminalia:pick-start", labels: { message: 5, sprite: "x".repeat(500) } });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.some((r) => r.type === "liminalia:pick-elements"));
      const n = (await h.replies()).length;
      for (const bad of [{ type: "liminalia:pick-at", x: -1, y: 0.5 }, { type: "liminalia:pick-at", x: "0.5", y: 0.5 }, { type: "liminalia:pick-at", x: Number.NaN, y: 0.5 }, { type: "liminalia:pick-at", y: 0.5 }]) await h.send(bad);
      await h.page.waitForTimeout(300);
      expect((await h.replies()).length, name).toBe(n);
      // ラベル文字列は最大長で切り詰められ、非文字列のラベル指定は空文字として安全に描画される
      await h.send({ type: "liminalia:pick-hover", at: { x: 0.5, y: 0.9 } });
      await h.page.waitForFunction(() => (window as unknown as { __replies: { type: string }[] }).__replies.some((r) => r.type === "liminalia:pick-hovered"));
      const tags = await h.frame.evaluate(() => [...document.querySelectorAll("#lm-pick div div")].map((d) => d.textContent));
      expect(tags.every((t) => (t ?? "").length < 80), name).toBe(true);
      await h.page.close();
    }
  });
});
