import { BrowserWindow, session, type UtilityProcess } from "electron";
import { goneReason } from "../shared/crash-limit.ts";
import type { EngineCommand, EngineMessage, PageRequest } from "../shared/engine-protocol.ts";
import { log } from "./log.ts";
import { safePreferences } from "./projects.ts";

/**
 * エンジン側プロセスからの要求（Studio のスクリーンショット撮影・パフォーマンス計測）に応じてオフスクリーン BrowserWindow でプレイヤーを実行するモジュール（engine/electron-pages.ts の対向実装）。
 * - 対象プロジェクトの開発サーバーと同一オリジンの URL のみ読み込みを許可し、非表示（offscreen）かつミュート状態で描画する。
 * - 論理画面サイズ（CSS px）でレンダリングし、HiDPI 環境でも指定解像度ぴったりの画像にリサイズして返す。
 * - 開発サーバー停止時に全オフスクリーンウィンドウを破棄する。
 * - ストレージパーティション（メモリ専用）はテストプレイや他プロジェクトウィンドウと完全に分離し、他ウィンドウの clearStorageData 実行時に撮影中セッションが消えないようにする。
 */
let partitionSeq = 0;
/** 複数ウィンドウから同時に capturePage / resize / エンコードが走ってメインプロセスが固まらないよう直列化する。 */
let shotQueue: Promise<unknown> = Promise.resolve();
/** 最後の操作からこの時間だけ使われなければオフスクリーン描画を止めて GPU 負荷を下げる（ミリ秒）。 */
const IDLE_PAINT_STOP_MS = 1500;

function enqueueShot<T>(work: () => Promise<T>): Promise<T> {
  const next = shotQueue.then(async () => {
    await new Promise<void>((r) => setImmediate(r));
    return work();
  });
  shotQueue = next.catch(() => {
    // エラーは呼び出し元の Promise（next）へ伝播させ、直列化キュー自体は止めずに後続の撮影リクエストを受け付ける
  });
  return next;
}

export function servePages(child: UtilityProcess, serverUrl: () => string | null): void {
  const partition = `liminalia-pages-${++partitionSeq}`;
  const pages = new Map<number, { win: BrowserWindow; width: number; height: number; problems: string[]; idleTimer: ReturnType<typeof setTimeout> | null }>();
  let next = 0;
  const reply = (m: EngineCommand) => {
    try {
      child.postMessage(m);
    } catch {
      // エンジン側プロセスが既に終了している場合の送信失敗は無視する
    }
  };
  const sleepSoon = (p: { win: BrowserWindow; idleTimer: ReturnType<typeof setTimeout> | null }, ms = IDLE_PAINT_STOP_MS) => {
    if (p.idleTimer) clearTimeout(p.idleTimer);
    p.idleTimer = setTimeout(() => {
      p.idleTimer = null;
      if (!p.win.isDestroyed() && p.win.webContents.isPainting()) p.win.webContents.stopPainting();
    }, ms);
  };
  const wake = (p: { win: BrowserWindow; idleTimer: ReturnType<typeof setTimeout> | null }) => {
    if (p.idleTimer) {
      clearTimeout(p.idleTimer);
      p.idleTimer = null;
    }
    if (!p.win.isDestroyed() && !p.win.webContents.isPainting()) p.win.webContents.startPainting();
    sleepSoon(p);
  };
  const run = async (r: PageRequest): Promise<unknown> => {
    if (r.op === "open") {
      const base = serverUrl();
      if (!base || new URL(r.url).origin !== new URL(base).origin) throw new Error("作品の開発サーバーのページだけを開けます");
      if (pages.size === 0) await session.fromPartition(partition).clearStorageData();
      const win = new BrowserWindow({
        show: false,
        width: r.width,
        height: r.height,
        useContentSize: true,
        skipTaskbar: true,
        webPreferences: { ...safePreferences(), partition, offscreen: true, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" },
      });
      win.webContents.setAudioMuted(true);
      win.webContents.setFrameRate(20);
      // 別オリジンへのページ遷移および新規ウィンドウのオープンを禁止する
      win.webContents.on("will-navigate", (e, target) => {
        if (new URL(target).origin !== new URL(r.url).origin) e.preventDefault();
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      // 待機タイムアウト時のエラー詳細用にコンソールエラーや例外を収集する（エンジン側が problems で取得。最大直近 20 件）
      const problems: string[] = [];
      const note = (text: string) => {
        problems.push(text);
        if (problems.length > 20) problems.shift();
      };
      win.webContents.on("console-message", (e) => {
        if (e.level === "error") note(`${e.message}（${e.sourceId}:${e.lineNumber}）`);
      });
      win.webContents.on("did-fail-load", (_e, code, description, url) => {
        log("アプリ", `画面の読み込みに失敗しました（${code} ${description}）: ${url}`);
        note(`ページの読み込みに失敗しました（${url}）`);
      });
      win.webContents.on("render-process-gone", (_e, details) => {
        log("アプリ", `画面の表示が予期せず停止しました（${details.reason}）`);
        note(`画面の表示が予期せず停止しました（${goneReason(details.reason)}）`);
      });
      win.webContents.on("preload-error", (_e, path, error) => {
        log("アプリ", `画面の初期化エラー（${path}）: ${error.message}`);
        note("画面の初期化中にエラーが発生しました");
      });
      const id = ++next;
      const entry = { win, width: r.width, height: r.height, problems, idleTimer: null as ReturnType<typeof setTimeout> | null };
      pages.set(id, entry);
      win.on("closed", () => {
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        pages.delete(id);
      });
      await win.loadURL(r.url);
      sleepSoon(entry);
      return id;
    }
    const page = pages.get(r.page);
    if (!page || page.win.isDestroyed()) {
      if (r.op === "close") return null;
      throw new Error("ページが閉じられています");
    }
    if (r.op === "eval") {
      wake(page);
      return page.win.webContents.executeJavaScript(r.code, true);
    }
    if (r.op === "input") {
      wake(page);
      const driver = page.win.webContents.debugger;
      if (!driver.isAttached()) driver.attach("1.3");
      const input = r.input;
      if (input.type === "key") {
        const key = input.key === "Space" ? " " : input.key;
        const codes: Record<string, number> = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, PageUp: 33, PageDown: 34, Home: 36, End: 35, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
        const windowsVirtualKeyCode = codes[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : /^F[1-9]$/.test(key) ? 111 + Number(key[1]) : 0);
        await driver.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode });
        await driver.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode });
      } else {
        const { x, y } = input;
        await driver.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        if (input.type === "wheel") await driver.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: input.delta });
        else {
          await driver.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: input.button, clickCount: 1 });
          await driver.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: input.button, clickCount: 1 });
        }
      }
      return null;
    }
    if (r.op === "problems") return [...page.problems];
    if (r.op === "shot") {
      return enqueueShot(async () => {
        if (page.win.isDestroyed()) throw new Error("ページが閉じられています");
        wake(page);
        let image = await page.win.webContents.capturePage();
        const size = image.getSize();
        if (size.width !== page.width || size.height !== page.height) image = image.resize({ width: page.width, height: page.height, quality: "good" });
        const encoded = (r.jpeg !== undefined ? image.toJPEG(Math.max(0, Math.min(100, Math.round(r.jpeg)))) : image.toPNG()).toString("base64");
        // 撮影直後は次の指示までオフスクリーン描画を止める
        sleepSoon(page, 200);
        return encoded;
      });
    }
    if (page.idleTimer) clearTimeout(page.idleTimer);
    page.win.destroy();
    return null;
  };
  child.on("message", (m: EngineMessage) => {
    if (m.type !== "page") return;
    run(m.request).then(
      (value) => reply({ type: "page-reply", id: m.id, ok: true, value: value ?? null }),
      (e: unknown) => reply({ type: "page-reply", id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
  });
  child.once("exit", () => {
    for (const p of pages.values()) {
      if (p.idleTimer) clearTimeout(p.idleTimer);
      if (!p.win.isDestroyed()) p.win.destroy();
    }
    pages.clear();
  });
}
