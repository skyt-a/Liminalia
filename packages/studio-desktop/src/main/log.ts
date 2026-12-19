import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

/**
 * アプリケーションログのファイル出力モジュール。アプリ本体のイベントと各開発サーバーの出力をタイムスタンプ付きで単一ファイルへ追記する。
 * 「ヘルプ → ログを開く」から参照可能。ファイルサイズが上限（5MB）を超えた場合は直前世代を .old.log にローテーションする。
 */
const LIMIT = 5_000_000;

let file: string | null = null;

export function openLog(path: string): void {
  file = path;
  mkdirSync(dirname(path), { recursive: true });
  try {
    if (existsSync(path) && statSync(path).size > LIMIT) renameSync(path, path.replace(/\.log$/, ".old.log"));
  } catch {
    // ローテーションに失敗した場合は既存ファイルへの追記を継続する
  }
}

export function logFile(): string | null {
  return file;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** source は出力元ラベル（「アプリ」やプロジェクト名など）。複数行テキストは各行にタイムスタンプとラベルを付与する。 */
export function log(source: string, text: string): void {
  const lines = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n");
  const out = lines.map((l) => `${stamp()} [${source}] ${l}`).join("\n") + "\n";
  if (process.env.LIMINALIA_STUDIO_ECHO === "1" || !file) process.stdout.write(out);
  if (!file) return;
  try {
    appendFileSync(file, out);
  } catch {
    // ログ書き込みに失敗してもアプリ本体の動作は止めない
  }
}
