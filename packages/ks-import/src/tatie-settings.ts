import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Cast } from "@liminalia/lang";
import { readWindowAssignments } from "./js-literal.ts";
import { realWithin } from "./safe-path.ts";
import { applyCastToTatieSettings } from "./tatie.ts";

/** インポート元プロジェクト内における立ち絵プラグイン（tatie）設定ファイルの標準相対パス。 */
export const TATIE_SETTINGS = "data/others/plugin/tatie/settings.js";

export interface WriteTatieOptions {
  /** 更新前の設定ファイルを退避するバックアップディレクトリ。 */
  backupDir: string;
  /** 保持するバックアップ世代数の上限（デフォルト 20）。 */
  keep?: number;
  /** 対象の設定ファイルパス（インポート元ルートからの相対パス。デフォルトは TATIE_SETTINGS。同形式の設定を別パスに置くプロジェクト用）。 */
  file?: string;
  /** 設定オブジェクトが代入されている window プロパティ名（デフォルトは "TYRANO_TATIE_SETTINGS"）。 */
  global?: string;
}

export interface WriteTatieResult {
  file: string;
  /** 作成したバックアップファイルのパス。 */
  backup: string;
  /** 書き戻した表情・差分エントリの件数。 */
  written: number;
  /** 対応する枠が settings.js 側に存在しないためスキップした差分一覧（"キャスト / 立ち絵セット / 差分" 形式）。 */
  skipped: string[];
}

/**
 * Liminalia 側のキャスト定義（画像パスとトリミング枠）を、インポート元の tatie 設定ファイル（settings.js）へ書き戻す。
 * マージ規則は applyCastToTatieSettings に従う。settings.js はコードを実行せずリテラルとしてパースし（readWindowAssignments）、
 * 整形済み JSON を同じ代入文形式（`window.TYRANO_TATIE_SETTINGS = {…};`）で出力する。
 * 書き込み前に旧ファイルをタイムスタンプ付きで backupDir へコピーし、一時ファイルからのアトミックな rename で更新する。対象ファイルが存在しない場合は null を返す。
 */
export function writeTatieSettings(source: string, cast: Cast, o: WriteTatieOptions): WriteTatieResult | null {
  const file = join(source, o.file ?? TATIE_SETTINGS);
  const variable = o.global ?? "TYRANO_TATIE_SETTINGS";
  if (!existsSync(file)) return null;
  // シンボリックリンクや "../" を経由してインポート元プロジェクト外のファイルを読み書きしないよう検証する
  if (!realWithin([source], file)) throw new Error(`${file} はインポート元のプロジェクトの外を指すため、読み込みません`);
  let assigned: Map<string, unknown>;
  try {
    assigned = readWindowAssignments(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`tatie の設定を読めません（${(e as Error).message}）`);
  }
  const settings = assigned.get(variable);
  if (!settings || typeof settings !== "object") throw new Error(`${file} に window.${variable} がありません`);
  const { settings: updated, written, skipped } = applyCastToTatieSettings(settings, cast);
  const backup = backupFile(file, o.backupDir, "tatie-settings", o.keep ?? 20);
  writeAtomic(file, `window.${variable} = ${JSON.stringify(updated, null, 4)};\n`);
  return { file, backup, written, skipped };
}

/** file を dir 配下に "<prefix>-<タイムスタンプ><拡張子>" の名前でバックアップし、同一 prefix の古いバックアップを最新 keep 件までに整理する。 */
function backupFile(file: string, dir: string, prefix: string, keep: number): string {
  mkdirSync(dir, { recursive: true });
  const ext = file.slice(file.lastIndexOf("."));
  const out = join(dir, `${prefix}-${stamp(new Date())}${ext}`);
  copyFileSync(file, out);
  const old = readdirSync(dir)
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith(ext))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return out;
}

/** ファイル名ソートで時系列順になるタイムスタンプ文字列（例: "20260101-093000-123"）を生成する。 */
function stamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
