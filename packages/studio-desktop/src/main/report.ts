import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { app, clipboard, dialog, shell } from "electron";
import { appLanguage, tr } from "../shared/i18n.ts";
import { DEFAULT_REPORT_PAGE, lastLines, maskHome, projectExcerpt, redactReportLog, reportPageUrl, reportUrlAllowed, type ReportDraft } from "../shared/report.ts";
import { distribution } from "./distribution.ts";
import { log, logFile } from "./log.ts";
import { focusedProject, openProjects } from "./projects.ts";

/**
 * 問題報告データの収集・送信モジュール（ヘルプ →「問題を報告…」、UI はスタート画面の問題報告パネル、フォーマット処理は shared/report.ts）。
 * アプリバージョン・OS 情報、メニュー選択時点でアクティブだったプロジェクトの設定抜粋、およびログ末尾を収集し、送信前に画面上で添付有無を選択できるようにする。
 */

/** レポートに添付するログ末尾の最大行数。 */
export const REPORT_LOG_LINES = 200;
/** ログファイル末尾から読み取る最大バイト数（巨大化したログ全体を読み込まないための上限）。 */
const LOG_TAIL_BYTES = 256 * 1024;

/** メニュー選択時点でアクティブだったプロジェクトのルートパス（スタート画面が前面化する前に記録）。 */
let reportRoot: string | null = null;

/** 問題報告パネルを開く直前に添付対象プロジェクトを記録する（フォーカス中のプロジェクト、なければ唯一開いているプロジェクト）。 */
export function rememberReportProject(): void {
  const open = openProjects();
  reportRoot = focusedProject()?.root ?? (open.length === 1 ? open[0]!.root : null);
}

/** 添付対象プロジェクトを明示設定する（E2E 自動テスト用）。 */
export function setReportProject(root: string | null): void {
  reportRoot = root;
}

/** 報告先 URL を解決する（環境変数、配布メタデータ、既定の GitHub Issues URL の優先順）。 */
function reportUrl(): string {
  const env = process.env.LIMINALIA_STUDIO_REPORT_URL?.trim();
  if (env && reportUrlAllowed(env)) return reportPageUrl(env);
  return reportPageUrl(distribution().reportUrl ?? DEFAULT_REPORT_PAGE);
}

function osName(): string {
  if (process.platform === "darwin") return `macOS ${process.getSystemVersion()}`;
  if (process.platform === "win32") return `Windows ${process.getSystemVersion()}`;
  return `Linux ${release()}`;
}

function tail(file: string): string {
  const size = statSync(file).size;
  const length = Math.min(size, LOG_TAIL_BYTES);
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    // ファイル途中から読み始めた先頭の半端な行は破棄する
    const text = buffer.toString("utf8");
    if (size === length) return text;
    const firstBreak = text.indexOf("\n");
    return firstBreak === -1 ? "" : text.slice(firstBreak + 1);
  } finally {
    closeSync(fd);
  }
}

function scenarioCount(root: string, config: { paths?: { scenario?: unknown } }): number | null {
  const dir = join(root, typeof config.paths?.scenario === "string" ? config.paths.scenario : "scenario");
  let n = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name.endsWith(".lim")) n++;
    }
  };
  try {
    walk(dir);
    return n;
  } catch {
    // 走査に失敗した場合はシナリオファイル数をレポートに含めない
    return null;
  }
}

/** 問題報告フォームに表示する初期ドラフトデータを構築する。 */
export function reportDraft(): ReportDraft {
  const home = homedir();
  const app_ = [
    `Liminalia Studio ${app.getVersion()}${app.isPackaged ? "" : " (development)"}`,
    `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}, Node ${process.versions.node}`,
    `${osName()} (${process.platform} ${process.arch})`,
    `${tr("言語", "Language")}: ${appLanguage()} (${app.getLocale()})`,
  ].join("\n");
  let project: string | null = null;
  let projectTitle: string | null = null;
  if (reportRoot && existsSync(join(reportRoot, "liminalia.json"))) {
    try {
      const config = JSON.parse(readFileSync(join(reportRoot, "liminalia.json"), "utf8")) as Record<string, unknown> & { paths?: { scenario?: unknown } };
      project = maskHome(projectExcerpt(config, scenarioCount(reportRoot, config)), home);
      projectTitle = typeof config.title === "string" ? config.title : null;
    } catch {
      // liminalia.json を読み取れない場合はプロジェクト設定の抜粋を添付しない
      project = null;
    }
  }
  const file = logFile();
  let logText = "";
  let logLines = 0;
  if (file && existsSync(file)) {
    try {
      // 秘密鍵などの開始行が 200 行より前でも、ブロック途中を添付しない。
      const t = lastLines(redactReportLog(tail(file)), REPORT_LOG_LINES);
      logText = maskHome(t.text, home);
      logLines = t.lines;
    } catch {
      // ログファイルを読み取れない場合はログ抜粋を添付しない
      logText = "";
    }
  }
  return { app: app_, project, projectTitle, log: logText, logLines, reportUrl: reportUrl() };
}

export function copyReport(text: string): void {
  clipboard.writeText(String(text));
}

/** 問題報告テキストをローカルファイルに保存する（保存完了時は true）。 */
export async function saveReport(text: string): Promise<boolean> {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const name = `liminalia-report-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.md`;
  const r = await dialog.showSaveDialog({ title: tr("報告を保存", "Save report"), defaultPath: join(app.getPath("desktop"), name), filters: [{ name: "Markdown", extensions: ["md"] }] });
  if (r.canceled || !r.filePath) return false;
  writeFileSync(r.filePath, String(text));
  log("アプリ", `問題の報告を保存しました: ${r.filePath}`);
  return true;
}

/** プレビュー内容をコピーしてから、件名・本文を渡さず外部ブラウザで報告先を開く。 */
export async function sendReport(text: string): Promise<{ ok: boolean; copied: boolean }> {
  const url = reportUrl();
  try {
    copyReport(text);
  } catch {
    log("アプリ", "問題の報告をコピーできませんでした");
    return { ok: false, copied: false };
  }
  // Windows の shell.openExternal の URL 長制限も、固定の報告先に対して確認する。
  const max = process.platform === "win32" ? 2081 : 6000;
  if (!reportUrlAllowed(url) || new URL(url).href.length > max) return { ok: false, copied: true };
  try {
    await shell.openExternal(url);
  } catch {
    log("アプリ", "問題の報告ページを開けませんでした");
    return { ok: false, copied: true };
  }
  log("アプリ", "問題の報告をコピーして報告ページを開きました");
  return { ok: true, copied: true };
}
