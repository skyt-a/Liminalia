import { lstatSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { loadProject } from "@liminalia/project";

/**
 * タイムスタンプ付きで蓄積されるビルド出力（<out>/mac/<名前>_<日時>/ など）のクリーンアップ処理。lim clean コマンドおよびビルド後の自動整理（build.keep）で使用する。
 * 削除対象は <out>/<ターゲット>/ 直下の「名前_YYYYMMDD_HHMMSS」（Android は .apk / .aab 付きも含む）のみで、同一ベース名（エディション名違いは別集計）ごとに
 * 新しい方から keep 件を残す。毎回上書きされるブラウザ版（<out>/browser/<id>）、パッチ、アップデート配信用ファイルは対象外。
 * 分離出力されたソースマップ（build.sourcemap: "separate" の <out>/sourcemaps/<名前>-<日時>/）も同様にベース名単位で保持件数を管理する（build.keepSourcemaps）。
 */

/** タイムスタンプ付きで出力されるビルドターゲット一覧。 */
export const STAMPED_TARGETS = ["mac", "windows", "linux", "android", "ios"] as const;
export type StampedTarget = (typeof STAMPED_TARGETS)[number];

const STAMPED = /^(.+)_(\d{8}_\d{6})(\.apk|\.aab)?$/;

/** 分離ソースマップの保存先ディレクトリ名（<out>/sourcemaps）。lim clean --target の指定値としても使用する。 */
export const SOURCEMAPS = "sourcemaps";
/** ソースマップ保存ディレクトリ名のパターン（<ブラウザ版出力名>-<ビルド日時の ISO 文字列の : と . を - に置換したもの>。build.ts 参照）。 */
const SOURCEMAP_STAMPED = /^(.+)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)$/;

export interface OldBuild {
  target: StampedTarget | typeof SOURCEMAPS;
  /** ベース名（タイムスタンプより前の部分。エディション名のサフィックスを含む）。 */
  name: string;
  stamp: string;
  path: string;
  bytes: number;
}

function sizeOf(path: string): number {
  const s = statSync(path, { throwIfNoEntry: false });
  if (!s) return 0;
  if (!s.isDirectory()) return s.size;
  let n = 0;
  for (const e of readdirSync(path, { withFileTypes: true })) {
    const p = join(path, e.name);
    if (e.isSymbolicLink()) continue;
    n += e.isDirectory() ? sizeOf(p) : statSync(p).size;
  }
  return n;
}

/** out 配下で保持上限 keep 件を超えた古いビルド出力を列挙する。protect に含まれるパス（今回のビルド出力など）は件数に含めるが削除対象から除外する。 */
export function oldBuilds(out: string, keep: number, targets: readonly StampedTarget[] = STAMPED_TARGETS, protect: readonly string[] = []): OldBuild[] {
  if (!Number.isInteger(keep) || keep < 0) throw new Error(`残す数は 0 以上の整数で指定してください: ${keep}`);
  const found: OldBuild[] = [];
  for (const target of targets) {
    const dir = join(out, target);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const groups = new Map<string, { name: string; stamp: string; path: string }[]>();
    for (const entry of readdirSync(dir)) {
      const m = STAMPED.exec(entry);
      if (!m) continue;
      // Android は同一ビルドで .apk と .aab の両方を残せるよう拡張子ごとに別グループとして集計する
      const key = `${m[1]}${m[3] ?? ""}`;
      const list = groups.get(key) ?? [];
      list.push({ name: m[1]!, stamp: m[2]!, path: join(dir, entry) });
      groups.set(key, list);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => b.stamp.localeCompare(a.stamp));
      for (const b of list.slice(keep)) if (!protect.includes(b.path)) found.push({ target, ...b, bytes: sizeOf(b.path) });
    }
  }
  return found;
}

/** 保存済みソースマップのうち、ベース名ごとに最新 keep 件を超えた古いものを列挙する。protect に含まれるパスは件数に含めるが削除対象から除外する。 */
export function oldSourceMaps(out: string, keep: number, protect: readonly string[] = []): OldBuild[] {
  if (!Number.isInteger(keep) || keep < 0) throw new Error(`残す数は 0 以上の整数で指定してください: ${keep}`);
  const dir = join(out, SOURCEMAPS);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const groups = new Map<string, { name: string; stamp: string; path: string }[]>();
  for (const entry of readdirSync(dir)) {
    const m = SOURCEMAP_STAMPED.exec(entry);
    if (!m) continue;
    const list = groups.get(m[1]!) ?? [];
    list.push({ name: m[1]!, stamp: m[2]!, path: join(dir, entry) });
    groups.set(m[1]!, list);
  }
  const found: OldBuild[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => b.stamp.localeCompare(a.stamp));
    for (const b of list.slice(keep)) if (!protect.includes(b.path)) found.push({ target: SOURCEMAPS, ...b, bytes: sizeOf(b.path) });
  }
  return found;
}

/** 古いソースマップを削除し、削除対象の一覧を返す。dryRun 指定時は削除せず一覧のみ返す。 */
export function pruneSourceMaps(out: string, keep: number, o: { protect?: readonly string[]; dryRun?: boolean } = {}): OldBuild[] {
  const old = oldSourceMaps(out, keep, o.protect);
  if (!o.dryRun) for (const b of old) rmSync(b.path, { recursive: true, force: true });
  return old;
}

/**
 * ソースマップの保持件数を決定する（build.keepSourcemaps、未指定時はビルド本体の保持件数 buildKeep に従う）。0 の場合は自動削除しない（null を返す）。
 * 配布済みバージョンのクラッシュレポート解析用にビルド本体より多く残したい場合は build.keepSourcemaps を指定する。
 */
export function keepSourceMaps(keep: unknown, buildKeep: number | null): number | null {
  if (keep === undefined) return buildKeep;
  if (typeof keep !== "number" || !Number.isInteger(keep) || keep < 0) throw new Error(`ソースマップの保持件数は 0 以上の整数で指定してください（0 は自動整理しない）: ${String(keep)}`);
  return keep === 0 ? null : keep;
}

/** 古いビルド出力を削除し、削除対象の一覧を返す。dryRun 指定時は削除せず一覧のみ返す。 */
export function pruneBuilds(out: string, keep: number, o: { targets?: readonly StampedTarget[]; protect?: readonly string[]; dryRun?: boolean } = {}): OldBuild[] {
  const old = oldBuilds(out, keep, o.targets, o.protect);
  if (!o.dryRun) for (const b of old) rmSync(b.path, { recursive: true, force: true });
  return old;
}

export function formatBytes(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(0, Math.round(n / 1e3))} KB`;
}

/** ビルドごとのデフォルト保持件数（build.keep 未指定時。ベース名ごとに最新のものから保持）。 */
export const DEFAULT_KEEP = 3;

/**
 * ビルド完了時に保持する件数を決定する（環境変数 LIMINALIA_KEEP、build.keep、デフォルト値 DEFAULT_KEEP の優先順）。0 の場合は自動削除しない（null を返す）。
 * 0 以上の整数でない場合はエラーを投げる。
 */
export function keepAfterBuild(keep: unknown, env: string | undefined): number | null {
  const raw = (env ?? "").trim();
  const n = raw === "" ? (keep ?? DEFAULT_KEEP) : Number(raw);
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) throw new Error(`書き出しの保持件数は 0 以上の整数で指定してください（0 は自動整理しない）: ${String(n)}`);
  return n === 0 ? null : n;
}

/**
 * lim clean [プロジェクト] [--keep N] [--target mac,windows,sourcemaps] [--dry-run]
 * keep 未指定時は build.keep（0 の場合は 1、未設定なら 1）を使用する。
 * ソースマップ（sourcemaps）の保持件数は、keep 未指定時に build.keepSourcemaps（0 の場合は 1、未設定ならビルド本体と同じ件数）を使用する。
 */
export function runClean(dir: string, o: { keep?: number; targets?: string[]; dryRun?: boolean }): boolean {
  const project = loadProject(dir);
  const config = project.config.build;
  const keep = o.keep ?? (config?.keep || 1);
  const known = [...STAMPED_TARGETS, SOURCEMAPS] as readonly string[];
  const bad = (o.targets ?? []).filter((t) => !known.includes(t));
  if (bad.length > 0) throw new Error(`--target に ${bad.join("、")} は使えません（${known.join(" / ")}）`);
  const chosen = o.targets?.length ? o.targets : known;
  const targets = chosen.filter((t): t is StampedTarget => (STAMPED_TARGETS as readonly string[]).includes(t));
  const mapsKeep = o.keep ?? (config?.keepSourcemaps || keep);
  const maps = chosen.includes(SOURCEMAPS) && mapsKeep !== keep ? `（ソースマップは ${mapsKeep} 件）` : "";
  const old = [
    ...(targets.length > 0 ? pruneBuilds(project.paths.out, keep, { targets, ...(o.dryRun ? { dryRun: true } : {}) }) : []),
    ...(chosen.includes(SOURCEMAPS) ? pruneSourceMaps(project.paths.out, mapsKeep, o.dryRun ? { dryRun: true } : {}) : []),
  ];
  if (old.length === 0) {
    console.log(`片付ける書き出しはありません（${relative(process.cwd(), project.paths.out) || "."} の中で、名前ごとに新しい ${keep} 件${maps}を残します）`);
    return true;
  }
  for (const b of old) console.log(o.dryRun ? `消すもの: ${relative(process.cwd(), b.path)}（${formatBytes(b.bytes)}）` : `消しました: ${relative(process.cwd(), b.path)}（${formatBytes(b.bytes)}）`);
  const total = old.reduce((n, b) => n + b.bytes, 0);
  console.log(o.dryRun ? `\n${old.length} 件、${formatBytes(total)} を消せます（--dry-run を外すと消します）。名前ごとに新しい ${keep} 件${maps}を残しています` : `\n${old.length} 件、${formatBytes(total)} を片付けました。名前ごとに新しい ${keep} 件${maps}を残しています`);
  return true;
}
