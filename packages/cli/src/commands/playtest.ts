import { readPlayRecording, type PlayRecording } from "@liminalia/editor/play-recording";
import { replayPlay, type ReplayResult } from "../play-replay.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadProject } from "@liminalia/project";
import { findChromium } from "../chromium.ts";
import { serveFolder } from "../serve-folder.ts";
export { serveFolder } from "../serve-folder.ts";
import { runBuild } from "./build.ts";
import { countEn } from "../english.ts";
import { BEGIN_SOURCE, DRIVE_SOURCE } from "../playtest-drive.ts";
import { playtestWatch, type PlaytestWatchOptions, type WatchResult } from "../playtest-watch.ts";

export { DRIVE_SOURCE } from "../playtest-drive.ts";

/**
 * lim playtest [プロジェクト] [ブラウザ版ビルドのパス] [--rebuild] [--runs 1] [--choose 0,1] [--max-pages 5000] [--timeout 600] [--stuck 20] [--json] [--lang en]
 *              [--fast] [--log] [--shots] [--avoid-choice 文字列,…] [--avoid-ending [種類,…]]
 *
 * ビルド済みのブラウザ版を Chromium（Playwright）で起動し、「はじめから」で開始して自動送りしながら最後まで進行できるか検証する。
 * - 選択肢は --choose の番号を順に使用し、使い切った後は実行回数や同一選択肢への再訪回数に応じて選択先をローテーションする。
 * - エンディング到達（プレイ終了またはタイトル画面への復帰）、進行停止（スタック）箇所、ページエラー、読み込み失敗アセットを報告する。
 * - スタック時やエラー発生時は <out>/playtest/ にスクリーンショットを保存する。--rebuild 指定時は事前にブラウザ版をビルドする（ビルド後検証は省略）。
 * - --lang en 指定時はコンソール出力を英語にする（--json のスキーマは共通）。
 * - --fast / --log / --shots / --avoid-choice / --avoid-ending の詳細は playtest-watch.ts を参照（待機時間短縮、進行ログ、画面変化ごとのスクリーンショット、特定選択肢・エンディングの回避）。
 */
export interface PlaytestOptions {
  target?: string;
  recording?: string;
  frames?: { path: string; fps: number };
  build?: boolean;
  runs: number;
  choose: number[];
  maxPages: number;
  timeoutSeconds: number;
  stuckSeconds: number;
  json?: boolean;
  /** コンソール出力の言語（既定は日本語）。 */
  language?: "ja" | "en";
  /** 監視・進行制御の追加オプション（--fast, --log, --shots, --avoid-choice, --avoid-ending。playtest-watch.ts 参照）。 */
  watch?: PlaytestWatchOptions;
}

export interface PlaytestRun {
  run: number;
  outcome: "ended" | "title" | "stuck" | "max-pages" | "timeout" | "no-start";
  pages: number;
  choices: string[];
  at: string | null;
  errors: string[];
  seconds: number;
  shot?: string;
  /** ページ進行ログ（--log / --shots 指定時）。 */
  log?: WatchResult["log"];
  /** 画面変化ごとに撮影したスクリーンショット一覧（--shots 指定時）。 */
  shots?: WatchResult["shots"];
  /** 回避条件によってスキップした選択肢の回数（--avoid-choice / --avoid-ending 指定時）。 */
  avoided?: number;
}

/** <out>/browser/ 配下で最も更新日時が新しいビルド出力ディレクトリ（index.html を含むフォルダ）を返す。 */
export function latestBrowserBuild(out: string): string | null {
  const dir = join(out, "browser");
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir)
    .map((n) => join(dir, n))
    .filter((p) => statSync(p).isDirectory() && existsSync(join(p, "index.html")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return found[0] ?? null;
}

/** ブラウザコンテキスト内で自動送りループを実行した結果（Playwright との往復通信を省いて高速化するためページ内で完結させる）。 */
interface DriveResult {
  outcome: PlaytestRun["outcome"];
  pages: number;
  choices: string[];
  at: string | null;
}

export async function runPlaytest(dir: string, o: PlaytestOptions): Promise<boolean> {
  const project = loadProject(dir);
  const en = o.language === "en";
  const recording = o.recording ? readPlayRecording(JSON.parse(readFileSync(o.recording, "utf8"))) : null;
  if (o.frames && !o.recording) throw new Error("--frames は --recording と一緒に使ってください");
  if (o.recording && (!recording || recording.project !== project.config.id)) throw new Error(en ? "Use a valid recording for this project" : "このプロジェクトの操作記録を指定してください");
  if (o.build) {
    if (!(await runBuild(dir, { targets: ["browser"], import: true, verify: false }))) return false;
  }
  const target = o.target ? resolve(o.target) : latestBrowserBuild(project.paths.out);
  if (!target || !existsSync(join(target, "index.html"))) {
    if (en) throw new Error(o.target ? `${o.target} has no index.html (give the folder of an exported browser version)` : "There's no exported browser version (run lim build browser, or add --rebuild)");
    throw new Error(o.target ? `${o.target} に index.html がありません（書き出したブラウザ版のフォルダを指定します）` : "書き出したブラウザ版がありません（lim build browser か、--rebuild を付けて）");
  }
  const shots = join(project.paths.out, "playtest");
  if (recording) return runRecording(target, shots, recording, o);
  const watch = await playtestWatch(project, o.watch);
  if (watch && !o.json) for (const line of watch.notes) console.log(line);
  const { chromium } = await import("playwright-core");
  let browser: import("playwright-core").Browser | undefined;
  const results: PlaytestRun[] = [];
  const { server, url } = await serveFolder(target);
  try {
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    for (let run = 0; run < o.runs; run++) {
      const started = Date.now();
      const page = await browser.newPage({ viewport: project.screen });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
      });
      page.on("response", (r) => {
        if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
      });
      let result: DriveResult;
      const watching = await watch?.attach(page, run);
      try {
        await page.goto(url);
        await page.waitForFunction(() => !!window.__liminalia, null, { timeout: 60_000 });
        await page.evaluate(() => void window.__liminalia!.system.boot());
        await page.waitForFunction(() => ["title", "game"].includes(window.__liminalia!.screen().mode ?? ""), null, { timeout: 90_000 });
        // 「はじめから」を実行する（標準システム画面の newGame API、またはカスタムタイトル画面の開始ボタンをクリック）
        const began = (await page.evaluate(BEGIN_SOURCE)) as boolean;
        if (!began) result = { outcome: "no-start", pages: 0, choices: [], at: null };
        else {
          await page.waitForFunction(() => window.__liminalia!.screen().mode === "game", null, { timeout: 60_000 });
          await watching?.install();
          result = (await page.evaluate(`(${DRIVE_SOURCE})(${JSON.stringify({ run, choose: o.choose, maxPages: o.maxPages, timeout: o.timeoutSeconds * 1000, stuck: o.stuckSeconds * 1000 })})`)) as DriveResult;
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message.split("\n")[0]! : String(e));
        result = { outcome: "no-start", pages: 0, choices: [], at: null };
      }
      const r: PlaytestRun = { run, ...result, errors: [...new Set(errors)], seconds: Math.round((Date.now() - started) / 100) / 10 };
      if (watching) Object.assign(r, await watching.finish({ outcome: r.outcome, pages: r.pages, at: r.at, seconds: r.seconds }));
      if (r.outcome !== "ended" && r.outcome !== "title") {
        mkdirSync(shots, { recursive: true });
        r.shot = join(shots, `run-${run + 1}.png`);
        // スクリーンショット撮影に失敗した場合はパスを削除して結果に含めない
        await page.screenshot({ path: r.shot }).catch(() => delete r.shot);
      }
      results.push(r);
      await page.close();
      if (!o.json) printRun(r, target, en);
    }
  } finally {
    server.close();
    await browser?.close();
  }
  const ok = results.every((r) => (r.outcome === "ended" || r.outcome === "title") && r.errors.length === 0);
  if (o.json) console.log(JSON.stringify({ build: target, ok, runs: results }, null, 2));
  else if (en) console.log(ok ? `\n${results.length === 1 ? "The run" : `All ${results.length} runs`} played to the end` : `\nSome runs didn't reach the end or had errors${existsSync(shots) ? ` (screenshots in ${shown(shots)})` : ""}`);
  else console.log(ok ? `\n${results.length} 通り、どれも最後まで流せました` : existsSync(shots) ? `\n最後まで流せなかったか、エラーの出たものがあります（画面は ${shown(shots)}）` : "\n最後まで流せなかったか、エラーの出たものがあります");
  return ok;
}

async function runRecording(target: string, shots: string, recording: PlayRecording, o: PlaytestOptions): Promise<boolean> {
  const { chromium } = await import("playwright-core");
  const { server, url } = await serveFolder(target);
  let browser: import("playwright-core").Browser | undefined;
  try {
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    const page = await browser.newPage({ viewport: recording.viewport });
    if (o.frames) {
      const { renderPlayFrames } = await import("../play-frames.ts");
      const result = await renderPlayFrames(page, url, recording, { ...o.frames, timeout: o.timeoutSeconds * 1000, stuck: o.stuckSeconds * 1000 });
      console.log(o.json ? JSON.stringify({ ok: true, ...result }) : o.language === "en" ? `Exported ${result.frames} frames and audio to ${result.out}` : `${result.frames} コマと音声を書き出しました。${result.out}`);
      return true;
    }
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const result: ReplayResult & { shot?: string; errors?: string[] } = await replayPlay(page, url, recording, { timeout: o.timeoutSeconds * 1000, stuck: o.stuckSeconds * 1000 });
    if (errors.length) {
      result.errors = errors;
      result.ok = false;
    }
    if (!result.ok) {
      mkdirSync(shots, { recursive: true });
      const shot = join(shots, "replay.png");
      await page.screenshot({ path: shot }).then(() => { result.shot = shot; }).catch(() => {
        // ページが既に閉じている等で撮影に失敗しても無視し、リプレイ失敗の結果だけを残す
      });
    }
    if (o.json) console.log(JSON.stringify(result, null, 2));
    else if (result.ok) console.log(o.language === "en" ? `Replayed ${result.steps} steps` : `操作記録を ${result.steps} ステップ再生しました`);
    else {
      console.log(o.language === "en" ? `Replay stopped after ${result.steps} steps` : `操作記録の再生は ${result.steps} ステップで停止しました`);
      console.log(JSON.stringify(result, null, 2));
    }
    return result.ok;
  } finally {
    await browser?.close();
    server.close();
  }
}

/** カレントディレクトリからの相対パス（ディレクトリ外または同一パスの場合は絶対パス）を返す。 */
function shown(p: string): string {
  const r = relative(process.cwd(), p);
  return r.startsWith("..") || r === "" ? p : r;
}

/** 1 回分のテストプレイ実行結果をコンソールに出力する（en が true なら英語表示）。 */
export function printRun(r: PlaytestRun, build: string, en = false): void {
  if (en) {
    const outcome = { ended: "played to the end", title: "returned to the title screen (ending)", stuck: "pages stopped advancing", "max-pages": "reached the page limit (--max-pages)", timeout: "reached the time limit (--timeout)", "no-start": "couldn't start" }[r.outcome];
    console.log(`${r.run === 0 ? `${shown(build)}\n` : ""}Run ${r.run + 1}: ${outcome} (${countEn(r.pages, "page")}, ${countEn(r.choices.length, "choice")}, ${r.seconds} s)`);
    if (r.at && r.outcome !== "ended" && r.outcome !== "title") console.log(`  Stopped at: ${r.at}`);
    if (r.choices.length > 0) console.log(`  Chose: ${r.choices.slice(0, 12).join(" → ")}${r.choices.length > 12 ? ` and ${r.choices.length - 12} more` : ""}`);
    for (const e of r.errors.slice(0, 20)) console.log(`  Error: ${e}`);
    if (r.shot) console.log(`  Screenshot: ${r.shot}`);
    if (r.avoided !== undefined) console.log(`  Avoided: ${countEn(r.avoided, "choice")}`);
    if (r.log) console.log(`  Page log: ${shown(r.log)}`);
    if (r.shots) console.log(`  Screenshots on changes: ${countEn(r.shots.count, "image")} in ${shown(r.shots.dir)}`);
    return;
  }
  const outcome = { ended: "最後まで流せました", title: "タイトル画面に戻りました（エンディング）", stuck: "ページが進まなくなりました", "max-pages": "ページの数の上限に達しました（--max-pages）", timeout: "時間の上限に達しました（--timeout）", "no-start": "始められませんでした" }[r.outcome];
  if (r.run === 0) console.log(shown(build));
  console.log(`${r.run + 1} 通り目: ${outcome}（${r.pages} ページ、選択肢 ${r.choices.length} 回、${r.seconds} 秒）`);
  if (r.at && r.outcome !== "ended" && r.outcome !== "title") console.log(`  止まった所: ${r.at}`);
  if (r.choices.length > 0) console.log(r.choices.length > 12 ? `  選んだもの: ${r.choices.slice(0, 12).join(" → ")} ほか ${r.choices.length - 12} 回` : `  選んだもの: ${r.choices.join(" → ")}`);
  for (const e of r.errors.slice(0, 20)) console.log(`  エラー: ${e}`);
  if (r.shot) console.log(`  画面: ${r.shot}`);
  if (r.avoided !== undefined) console.log(`  避けた選択肢: ${r.avoided} 回`);
  if (r.log) console.log(`  ページのログ: ${shown(r.log)}`);
  if (r.shots) console.log(`  変わるたびのスクリーンショット: ${r.shots.count} 枚（${shown(r.shots.dir)}）`);
}
