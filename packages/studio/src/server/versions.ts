import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { realStorePath, storeRefused } from "./store-dir.ts";

/**
 * 変更履歴（上書き前の旧バージョン）の保存と間引き管理。
 * シナリオ（`.liminalia/history/<ファイル>/`）・プロジェクトデータ（`@data`）・翻訳（`@lang`）・`liminalia.json`（`@config`）で共用し、ファイル名は保存日時スタンプ（`versionStamp`）＋拡張子とする。
 *
 * 保存のたびに全文スナップショットを書くため、直近は高密度に、古い履歴は段階的に間引いて保持する（`thinVersions`）:
 * - 最新から `HISTORY_RECENT` 件は無条件で保持
 * - 10 分前までは 1 分バケットごと、24 時間前までは 1 時間バケットごと、それ以前は 1 日バケットごとに各バケットの最新 1 件を保持
 * - 合計 `HISTORY_KEEP` 件かつ `HISTORY_BYTES` バイト以内に収まるよう古いものから削除（ただし最新 1 件は必ず保持）
 *
 * `.liminalia` から対象 `dir` までの経路上にシンボリックリンクが含まれる場合は一切の列挙・削除・書き込みを行わない（`./store-dir.ts`）。
 */

export const BACKUP_DIR = join(".liminalia", "backups");

export const HISTORY_KEEP = 50;
export const HISTORY_BYTES = 16 * 1024 * 1024;
export const HISTORY_RECENT = 5;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface VersionInfo {
  id: string;
  /** 保存日時のエポックミリ秒。 */
  time: number;
  bytes: number;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** 履歴 ID 用の日時スタンプ文字列（`20260101-093000-123`、辞書順＝時系列順）を生成する。 */
export function versionStamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
}

const STAMP = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})/;

/** 履歴 ID からローカル時刻のエポックミリ秒を復元する（形式不正時は null）。 */
export function versionTime(id: string): number | null {
  const m = STAMP.exec(id);
  if (!m) return null;
  const [y, mo, d, h, mi, s, ms] = m.slice(1).map(Number) as [number, number, number, number, number, number, number];
  return new Date(y, mo - 1, d, h, mi, s, ms).getTime();
}

/** 履歴 ID（日時スタンプ、同一ミリ秒時は `-連番`）を古い順（昇順）に比較するコンパレータ。 */
export function compareVersionIds(a: string, b: string): number {
  const [ta, na] = splitId(a);
  const [tb, nb] = splitId(b);
  return ta < tb ? -1 : ta > tb ? 1 : na - nb;
}

function splitId(id: string): [string, number] {
  const m = /^(.*?-\d{3})(?:-(\d+))?$/.exec(id);
  return m ? [m[1]!, Number(m[2] ?? 0)] : [id, 0];
}

/** 間引き集計用の時間バケット識別子（ローカル時刻の分・時・日単位）を返す。 */
function bucket(time: number, size: "minute" | "hour" | "day"): string {
  const d = new Date(time);
  const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  if (size === "day") return day;
  return size === "hour" ? `${day} ${d.getHours()}` : `${day} ${d.getHours()}:${d.getMinutes()}`;
}

/** 間引き後に保持すべき履歴 ID の集合を算出する（`entries` は新しい順）。 */
export function thinVersions(entries: readonly VersionInfo[], now: number): Set<string> {
  const picked: VersionInfo[] = [];
  const seen = { minute: new Set<string>(), hour: new Set<string>(), day: new Set<string>() };
  entries.forEach((e, i) => {
    if (i < HISTORY_RECENT) {
      picked.push(e);
      return;
    }
    const age = now - e.time;
    const size = age < 10 * MINUTE ? "minute" : age < DAY ? "hour" : "day";
    const key = bucket(e.time, size);
    if (seen[size].has(key)) return;
    seen[size].add(key);
    picked.push(e);
  });
  const keep = new Set<string>();
  let bytes = 0;
  for (const e of picked) {
    if (keep.size >= HISTORY_KEEP) break;
    bytes += e.bytes;
    if (keep.size > 0 && bytes > HISTORY_BYTES) break;
    keep.add(e.id);
  }
  return keep;
}

/** `dir` 内の有効な履歴バージョン一覧を新しい順で返す（`ext` は `".lim"` 等、スタンプ形式に合わないファイル名は除外）。 */
export function listVersions(dir: string, ext: string): VersionInfo[] {
  if (!existsSync(dir) || !realStorePath(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(ext) && STAMP.test(e.name))
    .map((e) => e.name.slice(0, -ext.length))
    .sort(compareVersionIds)
    .reverse()
    .map((id) => {
      const st = statSync(join(dir, `${id}${ext}`));
      return { id, time: versionTime(id) ?? st.mtimeMs, bytes: st.size };
    });
}

/** `dir` 内の履歴ファイルを `thinVersions` に従って間引き削除する。 */
export function pruneVersions(dir: string, ext: string, now = Date.now()): void {
  const all = listVersions(dir, ext);
  const keep = thinVersions(all, now);
  for (const v of all) if (!keep.has(v.id)) rmSync(join(dir, `${v.id}${ext}`), { force: true });
}

/** 置換が確定した後の整理失敗は保存結果に影響させず、次の保存で再度間引く。 */
export function pruneAfterSave(dir: string, ext: string): void {
  try {
    pruneVersions(dir, ext);
  } catch (error) {
    console.warn("Studio: 保存は完了しましたが、古い履歴を整理できませんでした", error);
  }
}

/** `text` を `dir` に新しい履歴バージョンとして保存して履歴 ID を返す（古い履歴の間引きは行わない。置換成功後に `pruneVersions` を呼ぶ）。 */
export function stageVersion(dir: string, ext: string, text: string, now = new Date()): string {
  if (!realStorePath(dir)) throw storeRefused();
  mkdirSync(dir, { recursive: true });
  const base = versionStamp(now);
  let id = base;
  for (let i = 1; existsSync(join(dir, `${id}${ext}`)); i++) id = `${base}-${i}`;
  writeAtomic(join(dir, `${id}${ext}`), text);
  return id;
}

/** `text` を `dir` に新しい履歴バージョンとして保存したうえで古い履歴を間引き、発行した履歴 ID を返す。 */
export function keepVersion(dir: string, ext: string, text: string, now = new Date()): string {
  const id = stageVersion(dir, ext, text, now);
  pruneVersions(dir, ext, now.getTime());
  return id;
}

/** 同一ディレクトリの一時ファイルへ書き出してから `renameSync` でアトミックに置換する（中断時の破損ファイル残存を防止）。 */
export function writeAtomic(file: string, data: string | Buffer): void {
  replaceFile(file, data);
}

/** 上書き直前にも読み直す。保存の準備中に変更されたら、現在の内容（削除なら null）を返す。 */
export function replaceFile(file: string, data: string | Buffer, expected?: string | null): string | null | undefined {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${randomUUID()}.tmp`);
  let mode = 0o666;
  if (typeof expected === "string") {
    try {
      mode = (statSync(file).mode ?? 0o666) & 0o777;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  let cleanup = true;
  try {
    writeFileSync(tmp, data, { flag: "wx", mode });
    if (expected !== undefined) {
      let current: string | null = null;
      try {
        current = readFileSync(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      if (current !== expected) return current;
    }
    renameSync(tmp, file);
    cleanup = false;
    return undefined;
  } catch (error) {
    // 既存の一時ファイルには触れない。
    if ((error as NodeJS.ErrnoException).code === "EEXIST") cleanup = false;
    throw error;
  } finally {
    if (cleanup) rmSync(tmp, { force: true });
  }
}
