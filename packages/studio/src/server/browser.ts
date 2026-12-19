import type { PlayAction } from "@liminalia/editor/play-recording";
import { applyPlayAction } from "./play-replay.ts";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CHROMIUM_MISSING_STATUS } from "../protocol.ts";

/**
 * ヘッドレスブラウザで開発サーバー上のプレイヤーページを開く抽象レイヤー（スクリーンショット撮影・パフォーマンス計測用、`lim profile` でも共用）。
 *
 * バックエンドは以下の 2 種類:
 * - Playwright（`playwright-core`）+ `LIMINALIA_CHROMIUM` または Playwright 導入済みの `chrome-headless-shell`（findChromium）: `lim studio`・`lim profile` で使用
 * - デスクトップ版の非表示 Electron BrowserWindow（`packages/studio-desktop` の `engine/electron-pages.ts` が `setBrowserProvider` で登録）:
 *   パッケージング済みアプリには `playwright-core` も Chromium も同梱しないためこちらを使用する
 *
 * パッケージング済みアプリでこのモジュールをロードしても失敗しないよう、`playwright-core` はトップレベルで読まず使用時に動的 import する。
 */

/** オープン中のブラウザページハンドル。evaluate・waitFor に渡す fn はシリアライズされてページ内で実行されるため外部クロージャ変数を参照しないこと（引数は JSON 経由で渡す）。 */
export interface BrowserPage {
  evaluate<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  /** fn が truthy を返すまで待機する（timeout ミリ秒超過時は例外を投げる）。 */
  waitFor<A>(fn: (arg: A) => unknown, arg: A, timeout: number): Promise<void>;
  input?(action: PlayAction, timeout: number): Promise<void>;
  /** 現在のビューポート（open 時の指定サイズ）のスクリーンショットを取得する。デフォルトは PNG、jpeg 指定時は該当品質（0〜100）の JPEG。 */
  screenshot(o?: { jpeg?: number }): Promise<Buffer>;
  close(): Promise<void>;
  /** ページオープン以降に発生したエラー一覧（未捕捉例外・console.error・リソース読み込み失敗）。タイムアウト時の診断メッセージに添える。 */
  problems?(): Promise<string[]>;
}

export interface BrowserProvider {
  /** 指定 URL を指定ビューポートサイズ（CSS ピクセル、deviceScaleFactor=1）で開く。 */
  open(url: string, size: { width: number; height: number }): Promise<BrowserPage>;
}

/** Chromium 実行ファイルが見つからない場合のエラー（UI 側では導入手順付きの案内を表示し、HTTP ステータスは CHROMIUM_MISSING_STATUS を返す）。 */
export class ChromiumMissingError extends Error {
  readonly status = CHROMIUM_MISSING_STATUS;
  constructor(detail: string) {
    super(`Chromium が見つかりません（${detail}）。npx playwright install chromium-headless-shell でインストールするか、LIMINALIA_CHROMIUM で指定してください`);
  }
}

/** 撮影・自動検証用の Chromium 実行ファイルパスを解決する。`LIMINALIA_CHROMIUM` または Playwright の `chrome-headless-shell` を探し、無ければ ChromiumMissingError を投げる。 */
export function findChromium(): string {
  const given = process.env.LIMINALIA_CHROMIUM;
  if (given) {
    if (!existsSync(given)) throw new ChromiumMissingError(`LIMINALIA_CHROMIUM の ${given} がありません`);
    return given;
  }
  const bases = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright"), join(homedir(), "AppData/Local/ms-playwright")];
  for (const base of bases) {
    if (!base || !existsSync(base)) continue;
    for (const dir of readdirSync(base).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse()) {
      for (const sub of readdirSync(join(base, dir))) {
        for (const name of ["chrome-headless-shell", "chrome-headless-shell.exe"]) {
          const bin = join(base, dir, sub, name);
          if (existsSync(bin)) return bin;
        }
      }
    }
  }
  throw new ChromiumMissingError("Playwright の chrome-headless-shell が入っていません");
}

/** Playwright ベースの BrowserProvider 実装。ページごとにブラウザを起動し、close 時に終了する。 */
export const playwrightProvider: BrowserProvider = {
  async open(url, size) {
    const executablePath = findChromium();
    let pw: typeof import("playwright-core");
    try {
      pw = await import("playwright-core");
    } catch {
      throw new ChromiumMissingError("playwright-core が入っていません");
    }
    const browser = await pw.chromium.launch({ executablePath, args: ["--mute-audio"] });
    try {
      const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") problems.push(m.text());
      });
      await page.goto(url);
      return {
        // 引数は JSON シリアライズ可能な値のみを渡す（Playwright 固有のハンドル型は使わない）
        evaluate: (fn, arg) => page.evaluate(fn as (a: unknown) => never, arg as unknown),
        waitFor: async (fn, arg, timeout) => void (await page.waitForFunction(fn as (a: unknown) => unknown, arg as unknown, { timeout })),
        input: (action, timeout) => applyPlayAction(page, action, timeout),
        screenshot: (o) => page.screenshot(o?.jpeg !== undefined ? { type: "jpeg", quality: o.jpeg } : {}),
        close: () => browser.close(),
        problems: async () => [...problems],
      };
    } catch (e) {
      await browser.close().catch(() => undefined);
      throw e;
    }
  },
};

const KEY = Symbol.for("liminalia.studio.browser");

/** BrowserProvider 実装を差し替える（デスクトップ版用）。Vite バンドルとメイン側で同一プロセス内のインスタンスを共有できるよう globalThis に保持する。 */
export function setBrowserProvider(provider: BrowserProvider | null): void {
  (globalThis as Record<symbol, unknown>)[KEY] = provider ?? undefined;
}

/** 現在有効な BrowserProvider を返す（未差し替え時は Playwright 実装）。 */
export function browserProvider(): BrowserProvider {
  return ((globalThis as Record<symbol, unknown>)[KEY] as BrowserProvider | undefined) ?? playwrightProvider;
}

/** fn が truthy を返すまで一定間隔で evaluate ポーリングする（ネイティブ waitFor を持たないプロバイダ用のヘルパー）。 */
export async function pollUntil<A>(evaluate: BrowserPage["evaluate"], fn: (arg: A) => unknown, arg: A, timeout: number, interval = 50): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await evaluate(fn, arg)) return;
    if (Date.now() > deadline) throw new Error(`${Math.round(timeout / 1000)} 秒待っても、ページが用意できません`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

/**
 * タイムアウト発生時にエラーへ添えるページの現在状態サマリー（URL・readyState・エンジン起動段階・現在の画面・表示テキスト冒頭・直近のページエラー最大 5 件）を取得する。
 * クラッシュやクローズ済みで状態を取得できない場合はその理由文字列を返す。
 */
export async function describePage(page: BrowserPage): Promise<string> {
  const state = await page
    .evaluate(() => {
      const l = window.__liminalia;
      let mode = "";
      try {
        mode = l?.screen().mode ?? "";
      } catch (e) {
        mode = `screen() threw: ${e instanceof Error ? e.message : String(e)}`;
      }
      const text = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      // ブート進行段階（web/main.ts の __liminaliaBoot）と HTTP 400 以上のリソース読み込み失敗を収集する
      const boot = (globalThis as { __liminaliaBoot?: string }).__liminaliaBoot ?? "";
      const resources = performance.getEntriesByType("resource") as (PerformanceResourceTiming & { responseStatus?: number })[];
      const failed = resources.filter((r) => (r.responseStatus ?? 0) >= 400).map((r) => `${r.responseStatus} ${r.name}`).slice(-8);
      return { href: location.href, readyState: document.readyState, engine: !!l, mode, boot, resources: resources.length, failed, text };
    }, null)
    .catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  const problems = await (page.problems?.() ?? Promise.resolve([])).catch(() => []);
  return JSON.stringify({ ...state, problems: problems.slice(-5) });
}
