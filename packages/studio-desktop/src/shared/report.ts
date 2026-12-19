/**
 * 問題報告（ヘルプ →「問題を報告…」）のテキスト整形および送信 URL 生成ロジック。
 * 既定の送信先は GitHub Issues（配布設定 `liminaliaStudio.reportUrl` または環境変数で変更可）で、URL テンプレートの `{title}` と `{body}` を置換して開く。
 * 本文が URL 長上限を超える場合やテンプレートに `{body}` が含まれない場合は、本文をクリップボードへコピーするよう指示するフラグを返す。
 */

export const DEFAULT_REPORT_PAGE = "https://github.com/skyt-a/liminalia-releases/issues/new";
export const DEFAULT_REPORT_URL = `${DEFAULT_REPORT_PAGE}?title={title}&body={body}`;

/** メインプロセスが収集してスタート画面の問題報告パネルへ渡す初期ドラフトデータ。 */
export interface ReportDraft {
  /** アプリバージョン、Electron / Chromium バージョン、OS、表示言語の情報文字列。 */
  app: string;
  /** 直前に開いていたプロジェクトの設定抜粋（JSON 文字列。対象プロジェクトがない場合は null）。 */
  project: string | null;
  projectTitle: string | null;
  /** ログ末尾のテキスト（ホームディレクトリパスは `~` にマスク済み）。 */
  log: string;
  /** 抽出したログの行数。 */
  logLines: number;
  /** 問題報告ページの URL テンプレート。 */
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

/** 外部ブラウザで開く問題報告 URL 全体の最大文字数上限。 */
const MAX_REPORT_URL_LENGTH = 6000;

/** 選択された項目を結合して送信用の Markdown 本文を生成する。 */
export function reportText(d: ReportDraft, c: ReportChoice, en: boolean): string {
  const parts: string[] = [];
  parts.push(`## ${en ? "What happened" : "何が起きたか"}`, "", c.what.trim() || (en ? "(not written)" : "（未記入）"), "");
  if (c.app) parts.push(`## ${en ? "App and OS" : "アプリと OS"}`, "", d.app, "");
  if (c.project && d.project) parts.push(`## ${en ? "Project" : "プロジェクト"}`, "", "```json", d.project, "```", "");
  if (c.log && d.log) parts.push(`## ${en ? `Log (last ${d.logLines} ${d.logLines === 1 ? "line" : "lines"})` : `ログ（最後の ${d.logLines} 行）`}`, "", "```", d.log, "```", "");
  return parts.join("\n").trimEnd() + "\n";
}

/** 事象説明の 1 行目からレポート件名を生成する（空欄時は既定タイトル、長すぎる場合は切り詰める）。 */
export function reportTitle(what: string, en: boolean): string {
  const first = what.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (first === "") return en ? "Problem report" : "問題の報告";
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}

/**
 * URL テンプレートに件名と本文を埋め込む。URL が上限長を超える場合や `{body}` プレースホルダがない場合は、
 * 本文の代わりに貼り付け案内文を埋め込み `copy: true` を返す（呼び出し側で全文をクリップボードへコピーする）。
 */
export function fillReportUrl(template: string, title: string, body: string, en: boolean, max = MAX_REPORT_URL_LENGTH): { url: string; copy: boolean } {
  const withTitle = template.replaceAll("{title}", encodeURIComponent(title));
  const ready = withTitle.replaceAll("{body}", encodeURIComponent(body));
  if (withTitle.includes("{body}") && ready.length <= max) return { url: ready, copy: false };
  const note = encodeURIComponent(en ? "(The report is on the clipboard. Paste it here.)" : "（報告の内容はクリップボードにあります。ここに貼り付けてください）");
  return { url: withTitle.replaceAll("{body}", note), copy: true };
}

/** 問題報告先として許可される URL テンプレートか判定する（プレースホルダ置換後に https スキームであること）。 */
export function reportUrlAllowed(url: string): boolean {
  try {
    return new URL(url.replaceAll("{title}", "t").replaceAll("{body}", "b")).protocol === "https:";
  } catch {
    // URL としてパースできない文字列は拒否する
    return false;
  }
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
