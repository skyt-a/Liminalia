import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserWindow, session } from "electron";
import { BEGIN_SOURCE, DRIVE_SOURCE, PLAYTEST_DEFAULTS } from "@liminalia/cli/src/playtest-drive.ts";
import { tr } from "../shared/i18n.ts";
import { log } from "./log.ts";
import { safePreferences } from "./projects.ts";
import { serveFolder } from "@liminalia/cli/src/serve-folder.ts";

/**
 * エクスポート画面の「通しプレイで確認」実行モジュール。
 * ビルド済みのブラウザ版を一時 HTTP サーバー（serve-folder.ts）で配信し、非表示ウィンドウで「はじめから」自動進行させて検証する
 * （lim playtest と同一の進行手順・設定、ページ内自動操作は @liminalia/cli の playtest-drive.ts を使用）。
 * デスクトップ版 Studio には別途 Chromium を同梱しないため、Playwright の代わりにミュート状態の Electron BrowserWindow で実行する。
 * セーブデータや既読状態はテストプレイ用ストレージと混ざらないよう毎回クリーンな専用パーティション（PARTITION）で開始する。
 */

const PARTITION = "liminalia-playtest";

export type PlaytestOutcome = "ended" | "title" | "stuck" | "max-pages" | "timeout" | "no-start" | "canceled";

export interface PlaytestResult {
  outcome: PlaytestOutcome;
  pages: number;
  choices: string[];
  at: string | null;
  errors: string[];
  seconds: number;
  /** 停止時またはエラー発生時に保存したスクリーンショットのファイルパス（`<出力先>/playtest/run-1.png`）。 */
  shot?: string;
}

/** エラーなくエンディングまたはタイトル画面復帰まで完走したかを判定する（lim playtest の成功条件と同一）。 */
export const playtestPassed = (r: PlaytestResult): boolean => (r.outcome === "ended" || r.outcome === "title") && r.errors.length === 0;

async function waitFor(win: BrowserWindow, expression: string, timeout: number, isCanceled: () => boolean): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (isCanceled() || win.isDestroyed()) throw new Error("canceled");
    // ページ読み込み途中でスクリプト評価に失敗した場合は初期化未完了とみなしてポーリングを継続する
    if ((await win.webContents.executeJavaScript(`(() => { try { return !!(${expression}); } catch { return false; } })()`, true).catch(() => false)) === true) return;
    if (Date.now() - started > timeout) throw new Error(tr(`${timeout / 1000} 秒たっても始まりませんでした`, `It didn't start within ${timeout / 1000} seconds`));
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** 通しプレイ結果を進捗ログ表示用の文字列配列に整形する（lim playtest のサマリー出力と同一構成）。 */
export function playtestLines(r: PlaytestResult): string[] {
  const outcome = {
    ended: tr("通しプレイで最後まで進みました", "playthrough reached the end"),
    title: tr("タイトル画面に戻りました（エンディング）", "returned to the title screen (ending)"),
    stuck: tr("ページが進まなくなりました", "pages stopped advancing"),
    "max-pages": tr("ページ数の上限に達しました", "reached the page limit"),
    timeout: tr("時間の上限に達しました", "reached the time limit"),
    "no-start": tr("始められませんでした", "couldn't start"),
    canceled: tr("中止しました", "canceled"),
  }[r.outcome];
  const out = [tr(`結果: ${outcome}（${r.pages} ページ、選択肢 ${r.choices.length} 回、${r.seconds} 秒）`, `Result: ${outcome} (${r.pages} ${r.pages === 1 ? "page" : "pages"}, ${r.choices.length} ${r.choices.length === 1 ? "choice" : "choices"}, ${r.seconds} s)`)];
  if (r.at && r.outcome !== "ended" && r.outcome !== "title") out.push(tr(`  止まった位置: ${r.at}`, `  Stopped at: ${r.at}`));
  if (r.choices.length > 0) {
    const more = r.choices.length - 12;
    out.push(tr(`  選んだ選択肢: ${r.choices.slice(0, 12).join(" → ")}${more > 0 ? ` ほか ${more} 回` : ""}`, `  Choices selected: ${r.choices.slice(0, 12).join(" → ")}${more > 0 ? ` and ${more} more` : ""}`));
  }
  for (const e of r.errors.slice(0, 20)) out.push(tr(`  エラー: ${e}`, `  Error: ${e}`));
  if (r.shot) out.push(tr(`  スクリーンショット: ${r.shot}`, `  Screenshot: ${r.shot}`));
  return out;
}

/**
 * dir（index.html を含むブラウザ版ビルド出力フォルダ）を通しプレイ実行する。screen は論理画面サイズ、shots はスクリーンショット出力先フォルダ。
 * cancel() で途中停止できる（結果の outcome は "canceled" となる）。
 */
export function playtestBuild(dir: string, o: { screen: { width: number; height: number }; shots: string; onLine: (text: string) => void }): { done: Promise<PlaytestResult>; cancel(): void } {
  let canceled = false;
  let win: BrowserWindow | null = null;
  const done = (async (): Promise<PlaytestResult> => {
    const started = Date.now();
    const errors: string[] = [];
    const server = await serveFolder(dir);
    log("アプリ", `最後まで流して確かめます: ${dir}（${server.url}）`);
    const ses = session.fromPartition(PARTITION);
    await ses.clearStorageData();
    ses.webRequest.onCompleted({ urls: [`${server.url}*`] }, (d) => {
      if (d.statusCode >= 400) {
        const pathname = new URL(d.url).pathname;
        log("アプリ", `通しプレイで読み込みエラー: HTTP ${d.statusCode} ${pathname}`);
        errors.push(
          d.statusCode === 404
            ? tr(`ファイルが見つかりません（${pathname}）`, `File not found (${pathname})`)
            : tr(`ファイルを読み込めませんでした（${pathname}）`, `Could not load file (${pathname})`),
        );
      }
    });
    const w = new BrowserWindow({
      show: false,
      width: o.screen.width,
      height: o.screen.height,
      useContentSize: true,
      skipTaskbar: true,
      webPreferences: { ...safePreferences(), partition: PARTITION, offscreen: true, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" },
    });
    win = w;
    w.webContents.setAudioMuted(true);
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (e, target) => {
      if (!target.startsWith(server.url)) e.preventDefault();
    });
    w.webContents.on("console-message", (details) => {
      if (details.level === "error" && !details.message.startsWith("Failed to load resource")) errors.push(details.message);
    });
    let result: Omit<PlaytestResult, "errors" | "seconds">;
    try {
      o.onLine(tr("● はじめから通しプレイを実行しています", "● Running playthrough from the start"));
      await w.loadURL(server.url);
      await waitFor(w, "window.__liminalia", 60_000, () => canceled);
      await w.webContents.executeJavaScript("void window.__liminalia.system.boot()", true);
      await waitFor(w, '["title", "game"].includes(window.__liminalia.screen().mode)', 90_000, () => canceled);
      const began = (await w.webContents.executeJavaScript(BEGIN_SOURCE, true)) as boolean;
      if (!began) result = { outcome: "no-start", pages: 0, choices: [], at: null };
      else {
        await waitFor(w, 'window.__liminalia.screen().mode === "game"', 60_000, () => canceled);
        const options = { run: 0, choose: [], maxPages: PLAYTEST_DEFAULTS.maxPages, timeout: PLAYTEST_DEFAULTS.timeoutSeconds * 1000, stuck: PLAYTEST_DEFAULTS.stuckSeconds * 1000 };
        result = (await w.webContents.executeJavaScript(`(${DRIVE_SOURCE})(${JSON.stringify(options)})`, true)) as typeof result;
      }
    } catch (e) {
      if (!canceled) errors.push(e instanceof Error ? e.message.split("\n")[0]! : String(e));
      result = { outcome: canceled ? "canceled" : "no-start", pages: 0, choices: [], at: null };
    }
    const r: PlaytestResult = { ...result, errors: [...new Set(errors)], seconds: Math.round((Date.now() - started) / 100) / 10 };
    if (!canceled && !playtestPassed(r) && !w.isDestroyed()) {
      try {
        let image = await w.webContents.capturePage();
        const size = image.getSize();
        if (size.width !== o.screen.width || size.height !== o.screen.height) image = image.resize({ width: o.screen.width, height: o.screen.height, quality: "best" });
        mkdirSync(o.shots, { recursive: true });
        r.shot = join(o.shots, "run-1.png");
        writeFileSync(r.shot, image.toPNG());
      } catch {
        // スクリーンショット撮影に失敗した場合は shot パスを削除し、結果サマリーに表示しない
        delete r.shot;
      }
    }
    if (!w.isDestroyed()) w.destroy();
    ses.webRequest.onCompleted(null);
    server.close();
    log("アプリ", `最後まで流した結果: ${r.outcome}（${r.pages} ページ、エラー ${r.errors.length} 件）`);
    return r;
  })();
  return {
    done,
    cancel: () => {
      canceled = true;
      if (win && !win.isDestroyed()) win.destroy();
    },
  };
}
