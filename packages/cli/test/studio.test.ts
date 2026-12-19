import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { STUDIO_API, STUDIO_PAGE, type ProjectInfo, type StageReply, type Sweep } from "@liminalia/studio/protocol";
import { findChromium } from "../src/chromium.ts";

/**
 * lim studio の開発サーバーを別プロセスで起動し、Studio API とプレイヤーの Studio 連携機能（?studio=1 と postMessage）を検証する。
 * Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 のときのみ実行する。
 */

const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("制作画面の開発サーバー", { timeout: 120_000 }, () => {
  let work: string;
  let server: ChildProcess;
  let url: string;
  let game: string;
  let browser: Browser;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-studio-e2e-"));
    const r = spawnSync(process.execPath, [LIM, "new", "game"], { cwd: work, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
    server = spawn(process.execPath, [LIM, "studio", join(work, "game"), "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
    [url, game] = await new Promise<[string, string]>((resolve, reject) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const s = /Studio: (\S+)/.exec(out);
        const g = /プレイヤー: (\S+)/.exec(out);
        if (s && g) resolve([`${new URL(s[1]!).origin}/`, g[1]!]);
      });
      server.on("exit", (code) => reject(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    server?.kill();
    rmSync(work, { recursive: true, force: true });
  });

  it("別のサイトから使われる口を閉じている（2026-11-20 の S7・S8）", async () => {
    // Vite 標準の /__open-in-editor は外部ページからも呼び出せるため 403 でブロックする
    expect((await fetch(new URL("__open-in-editor?file=/etc/hosts", url))).status).toBe(403);
    // 別ポートの localhost ページからシナリオやアセットを読み取れないよう CORS 許可ヘッダーを付与しない
    const scenario = await fetch(new URL("project/scenario/start.lim", url), { headers: { Origin: "http://localhost:1" } });
    expect(scenario.status).toBe(200);
    expect(scenario.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("制作画面のページと口が開発サーバーにある", async () => {
    const page = await browser.newPage();
    await page.goto(new URL(STUDIO_PAGE.slice(1), url).href);
    // CodeMirror エディタの DOM 生成を待つ（初期表示がブロックモードの場合、テキスト欄自体は非表示のことがあるため state: "attached" で待機する）
    await page.waitForSelector(".cm-content", { state: "attached" });
    const info = await page.evaluate(async (api) => (await fetch(`${api}/project`)).json(), STUDIO_API);
    expect((info as ProjectInfo).files.map((f) => f.file)).toEqual(["epilogue", "start"]);
    await page.close();
  });

  it("?studio=1 のプレイヤーは、受けたセーブのページを出して返事をする", async () => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(new URL(STUDIO_PAGE.slice(1), url).href);
    const sweep = (await page.evaluate(async (api) => (await fetch(`${api}/sweep?file=start`)).json(), STUDIO_API)) as Sweep;
    // Studio のプレビュー用 iframe を手動で配置し、postMessage の送受信を検証する
    const replies = await page.evaluate(
      async ({ save, cast, game }) => {
        const replies: StageReply[] = [];
        const frame = document.createElement("iframe");
        // Studio 本体が持つプレビュー iframe からのメッセージは除外する
        window.addEventListener("message", (e) => e.source === frame.contentWindow && replies.push(e.data as StageReply));
        frame.id = "e2e-stage";
        frame.src = `${game}?studio=1`;
        // 画面外のクロスオリジン iframe はブラウザに requestAnimationFrame をスロットルされるため、ビューポート内に重ねて配置する
        frame.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10000; width: 1280px; height: 720px";
        document.body.append(frame);
        const wait = (type: string) =>
          new Promise<void>((resolve) => {
            const timer = setInterval(() => {
              if (replies.some((r) => r.type === type)) {
                clearInterval(timer);
                resolve();
              }
            }, 50);
          });
        await wait("liminalia:stage-ready");
        frame.contentWindow!.postMessage({ type: "liminalia:stage-show", save }, new URL(game).origin);
        await wait("liminalia:stage-shown");
        frame.contentWindow!.postMessage({ type: "liminalia:stage-cast", cast }, new URL(game).origin);
        return replies;
      },
      // SaveData 型のままだと page.evaluate の型展開が深くなりすぎるため unknown にキャストして渡す
      { save: sweep.lines[27]!.save as unknown, cast: {} as unknown, game },
    );
    // stage-shown にはシステム変数（system）も含まれるが、ここではメッセージの順序と表示位置（at）を検証する
    expect(replies).toMatchObject([{ type: "liminalia:stage-ready" }, { type: "liminalia:stage-shown", at: { file: "start", line: 27 } }]);
    // Studio 自身のプレビューも ?studio=1 を使うため、テスト用に配置した #e2e-stage の frame を取得する
    const frame = (await (await page.$("#e2e-stage"))!.contentFrame())!;
    // クリック待ちゲートやタイトル画面をスキップし、指定行の画面を直接表示していることを確認する
    await frame.waitForFunction(() => document.querySelector(".text")?.textContent?.includes("着いた"), null, { timeout: 10_000 });
    expect(await frame.evaluate(() => [window.__liminalia!.screen().mode, document.querySelector(".lm-gate"), document.querySelector(".lm-title")])).toEqual(["game", null, null]);
    expect(await frame.evaluate(() => Object.keys(window.__liminalia!.runtime()!.state.stage.sprites))).toEqual(["アカリ"]);

    // 選択肢行のプレビュー表示
    await page.evaluate(({ save, game }) => {
      const frame = document.querySelector<HTMLIFrameElement>("#e2e-stage")!;
      frame.contentWindow!.postMessage({ type: "liminalia:stage-show", save }, new URL(game).origin);
    }, { save: sweep.lines[52]!.save as unknown, game });
    await frame.waitForFunction(() => document.querySelectorAll(".choices button, .choices > *").length === 3, null, { timeout: 10_000 });

    // コマンド行（32 行目 @chara ソウ）の直後: テキストを出さずに背景と 2 人の立ち絵だけを静止プレビュー（stage-still）で描画し、ランタイムは進めない
    const still = sweep.stages[sweep.after[32]!.stage]!;
    const stillReply = await page.evaluate(async ({ stage, game }) => {
      const frame = document.querySelector<HTMLIFrameElement>("#e2e-stage")!;
      // 先の手順で空にしたキャスト定義を元に戻し、立ち絵を描画できるようにする
      const { cast } = (await (await fetch("/__liminalia/studio/api/project")).json()) as { cast: unknown };
      frame.contentWindow!.postMessage({ type: "liminalia:stage-cast", cast }, new URL(game).origin);
      const got = new Promise<unknown>((resolve) => {
        const on = (e: MessageEvent) => {
          if (e.source === frame.contentWindow && (e.data as StageReply).type === "liminalia:stage-still-shown") {
            window.removeEventListener("message", on);
            resolve(e.data);
          }
        };
        window.addEventListener("message", on);
        setTimeout(() => resolve("timeout"), 10_000);
      });
      frame.contentWindow!.postMessage({ type: "liminalia:stage-still", stage }, new URL(game).origin);
      return got;
    }, { stage: still as unknown, game });
    expect(stillReply).toEqual({ type: "liminalia:stage-still-shown" });
    const look = () =>
      frame.evaluate(() => ({
        text: document.querySelector(".text")?.textContent ?? "",
        name: document.querySelector(".name")?.textContent ?? "",
        sprites: document.querySelectorAll(".sprites .sprite").length,
        background: document.querySelector(".background img")?.getAttribute("src") ?? "",
        choices: document.querySelectorAll(".choices > *").length,
      }));
    expect(await look()).toEqual({ text: "", name: "", sprites: 2, background: "assets/backgrounds/hill_dusk.webp", choices: 0 });
    // 静止プレビュー中はステージをクリックしても次の行へ進まないことを確認する
    await frame.evaluate(() => document.querySelector(".stage")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await frame.waitForTimeout(500);
    expect(await look()).toMatchObject({ text: "", sprites: 2 });
    expect(errors).toEqual([]);
    await page.close();
  });

  it("制作画面でないプレイヤーは、これまでどおり「クリックで開始」を出す", async () => {
    const page = await browser.newPage();
    await page.goto(game);
    await page.waitForFunction(() => !!window.__liminalia);
    await page.waitForSelector(".lm-gate");
    await page.close();
  });
});
