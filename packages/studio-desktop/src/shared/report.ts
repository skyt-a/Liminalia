/**
 * 問題報告（ヘルプ →「問題を報告…」）のテキスト整形および送信 URL 生成ロジック。
 * 本文は送信先 URL に埋め込まず、明示操作でプレビューと同じ内容をコピーする。
 */

export const DEFAULT_REPORT_PAGE = "https://github.com/skyt-a/Liminalia/issues/new";

/** メインプロセスが収集してスタート画面の問題報告パネルへ渡す初期ドラフトデータ。 */
export interface ReportDraft {
  /** アプリバージョン、Electron / Chromium バージョン、OS、表示言語の情報文字列。 */
  app: string;
  /** 直前に開いていたプロジェクトの設定抜粋（JSON 文字列。対象プロジェクトがない場合は null）。 */
  project: string | null;
  projectTitle: string | null;
  /** ログ末尾のテキスト（認証情報らしい行は伏せ字に、ホームディレクトリパスは `~` にマスク済み）。 */
  log: string;
  /** 抽出したログの行数。 */
  logLines: number;
  /** 問題報告ページの URL。 */
  reportUrl: string;
}

/** 問題報告フォームでユーザーが入力・選択した送信内容。 */
export interface ReportChoice {
  /** ユーザーが記入した事象の説明テキスト。 */
  what: string;
  app: boolean;
  project: boolean;
  log: boolean;
}

/** 選択された項目を結合して送信用の Markdown 本文を生成する。 */
export function reportText(d: ReportDraft, c: ReportChoice, en: boolean): string {
  const parts: string[] = [];
  parts.push(`## ${en ? "What happened" : "何が起きたか"}`, "", c.what.trim() || (en ? "(not written)" : "（未記入）"), "");
  if (c.app) parts.push(`## ${en ? "App and OS" : "アプリと OS"}`, "", d.app, "");
  if (c.project && d.project) parts.push(`## ${en ? "Project" : "プロジェクト"}`, "", "```json", d.project, "```", "");
  if (c.log && d.log) parts.push(`## ${en ? `Log (last ${d.logLines} ${d.logLines === 1 ? "line" : "lines"})` : `ログ（最後の ${d.logLines} 行）`}`, "", "```", d.log, "```", "");
  return parts.join("\n").trimEnd() + "\n";
}

/** 旧設定の差し込み欄は空にする。報告者の入力を URL のどの部分にも渡さない。 */
export function reportPageUrl(template: string): string {
  return template.replaceAll("{title}", "").replaceAll("{body}", "");
}

/** 報告先は資格情報を含まない固定の HTTPS ホストに限る。 */
export function reportUrlAllowed(template: string): boolean {
  try {
    const url = new URL(reportPageUrl(template));
    const probe = new URL(template.replaceAll("{title}", "t").replaceAll("{body}", "b"));
    return url.protocol === "https:" && !url.username && !url.password && url.origin === probe.origin;
  } catch {
    // URL としてパースできない文字列は拒否する
    return false;
  }
}

// 値に空白や区切り文字が含まれる場合も一部だけが残らないよう、該当行ごと伏せる。
const SECRET_FIELD = /\b[\w-]{0,96}(?:authorization|cookie|token|password|passwd|secret|api[-_]?key|access[-_]?key|session[-_]?id|private[-_]?key)["']?\s*[:=]|\b(?:bearer|basic)\s+\S|--(?:token|password|api-key|secret)\s+/i;
const SECRET_VALUE = /\b(?:gh[pousr]_|github_pat_|glpat-|sk-|xox[baprs]-|AKIA)[\w-]{12,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/;
const LOG_URL = /(?:https?|wss?):\/\/\S+/gi;

/** ログをプレビューへ渡す前に、既知の資格情報・署名付き URL 等を取り除く。 */
export function redactReportLog(text: string): string {
  // ログ末尾の切り出し位置が秘密鍵ブロックの途中の場合も、終了行までを伏せる。
  let inKey = text.match(/-----(BEGIN|END) [\w ]*PRIVATE KEY-----/)?.[1] === "END";
  return text.split(/\r?\n/).map((line) => {
    if (/-----BEGIN [\w ]*PRIVATE KEY-----/.test(line)) inKey = true;
    if (inKey) {
      if (/-----END [\w ]*PRIVATE KEY-----/.test(line)) inKey = false;
      return "[redacted]";
    }
    const privateUrl = line.match(LOG_URL)?.some((url) => /[?#@]/.test(url));
    return SECRET_FIELD.test(line) || SECRET_VALUE.test(line) || privateUrl ? "[redacted]" : line;
  }).join("\n");
}

/** ログやパスに含まれるユーザーのホームディレクトリを `~` に置換してローカルユーザー名の露出を防ぐ。 */
export function maskHome(text: string, home: string): string {
  if (!home || home.length < 2) return text;
  const variants = new Set([home, home.replaceAll("\\", "/"), home.replaceAll("/", "\\")]);
  let out = text;
  for (const v of variants) out = out.split(v).join("~");
  return out;
}

/** テキストの末尾 n 行と行数を抽出する。 */
export function lastLines(text: string, n: number): { text: string; lines: number } {
  const lines = text.replace(/\s+$/, "").split(/\r?\n/);
  const kept = lines.slice(-n);
  return { text: kept.join("\n"), lines: kept[0] === "" && kept.length === 1 ? 0 : kept.length };
}

/**
 * プロジェクト設定（liminalia.json）からレポート添付用の抜粋 JSON を生成する。
 * 証明書パスや App ID 等の機密・固有値を除外するため、build セクションは設定されているキー名のみを抽出する。
 */
export function projectExcerpt(config: unknown, scenarioFiles: number | null): string {
  const c = (config ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ["id", "title", "version", "format", "entry", "titleScreen", "screen", "languages", "plugins"]) if (c[key] !== undefined) out[key] = c[key];
  const ui = c.ui as Record<string, unknown> | undefined;
  if (ui && typeof ui === "object") out.ui = Object.keys(ui).sort();
  const build = c.build as Record<string, unknown> | undefined;
  if (build && typeof build === "object") out.build = Object.keys(build).sort();
  if (scenarioFiles !== null) out.scenarioFiles = scenarioFiles;
  return JSON.stringify(out, null, 2);
}
