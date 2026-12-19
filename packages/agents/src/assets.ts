import { containedFile as workFile, containedPath } from "@liminalia/project/contained-path";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

/**
 * 作業コピー内で追加・変更されたアセットの検出（docs/design/ai-mode.md 第 10 章 3）。
 * アセットはテキストのような変更履歴を持たないため、作業コピー作成時にプロジェクト本体のアセット一覧（ファイルサイズと更新時刻を stat のみで取得）を
 * スナップショットとして保存し、あとで作業コピー内のアセットと比較する。
 * アセットのコピー（APFS clone や通常コピー）は更新時刻を維持するため、未変更のアセットはスナップショットと一致する。
 * 旧仕様でアセットディレクトリがシンボリックリンクになっている作業コピーでは、書き込まれたアセットはすでに本体側へ反映されているため、
 * 差分比較は行わず assetsTouched（変更記録）のみを返し、個別選択による反映は無効とする。
 *
 * 作業コピー内のアセットはエージェントが配置した信頼できないファイルとして扱う:
 * シンボリックリンクは辿らず、アセットディレクトリ外への参照も比較・読み取りともに拒否する。
 */

/** 作業コピー作成時点のアセットスナップショット保存パス（作業コピールートからの相対パス）。 */
export const ASSET_SNAPSHOT = join(".liminalia-task", "assets-base.json");

/** プロジェクト外のアセットディレクトリが設定されている場合も、作業コピー内では専用ディレクトリ配下に配置する。 */
export function workcopyAssets(assets: string): string {
  return isAbsolute(assets) || assets.split(/[\\/]/).includes("..") ? ".liminalia-task/assets" : assets;
}

/** アセット 1 件のスナップショット情報（バイト数、作業コピー側の mtimeMs、必要に応じて本体側の mtimeMs）。 */
export type AssetStamp = [size: number, mtimeMs: number, authorMtimeMs?: number];

/** アセットディレクトリ内にあっても反映対象外とするスクリプトファイル（JS / TS）。 */
export const ASSET_SKIP = /\.(?:[cm]?[jt]sx?)$/i;

/** アセットディレクトリ内の通常ファイル一覧を返す（/ 区切りの相対パス）。シンボリックリンクや特殊ファイルは除外する。 */
export function assetFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    let entries;
    try {
      entries = readdirSync(join(dir, rel), { withFileTypes: true });
    } catch {
      // 読み取れないディレクトリはスキップする
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  if (existsSync(dir)) walk("");
  return out.sort();
}

/** アセット一覧のスナップショットを作成する（stat のみ使用し、大規模プロジェクトでもファイル本体は読み込まない）。 */
export function snapshotAssets(dir: string, sourceDir?: string): Record<string, AssetStamp> {
  const out: Record<string, AssetStamp> = {};
  for (const f of assetFiles(dir)) {
    const st = lstatSync(join(dir, f));
    const time = Math.floor(st.mtimeMs);
    // 通常コピーではファイルシステム間で更新時刻の精度が異なる場合があるため、作業コピー側と本体側それぞれの mtime を記録して比較する
    const original = sourceDir ? statSync(join(sourceDir, f), { throwIfNoEntry: false }) : undefined;
    const sourceTime = original ? Math.floor(original.mtimeMs) : time;
    out[f] = time === sourceTime ? [st.size, time] : [st.size, time, sourceTime];
  }
  return out;
}

/** 作業コピー作成時のアセットスナップショットを作業コピー内に保存する。 */
export function writeSnapshot(workcopy: string, snapshot: Record<string, AssetStamp>): void {
  writeFileSync(workFile(workcopy, ASSET_SNAPSHOT), JSON.stringify(snapshot));
}

/** 反映済みアセットの記録ファイルパス（作業コピールートからの相対パス）。作業コピー削除時にあわせて消去される。 */
const ASSET_ADOPTED = join(".liminalia-task", "assets-adopted.json");

/** 反映済みアセットの記録エントリ（作業コピー内アセットパス → 反映先情報）。 */
export interface AssetAdopted {
  /** 反映先パス（アセットディレクトリからの相対パス。別名保存時はそのファイル名）。 */
  to: string;
  /** 反映日時（ISO 8601）。 */
  at: string;
  /** 同名アセットを上書きした場合の情報。trash は退避先のごみ箱 ID（退避しなかった場合は null）。 */
  overwrote?: { trash: string | null };
}

/** 反映済みアセットの記録を読み取る（未作成・読み取り失敗時は空オブジェクト。不正な形式のエントリは無視する）。 */
export function readAdopted(workcopy: string): Record<string, AssetAdopted> {
  const out: Record<string, AssetAdopted> = {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(workFile(workcopy, ASSET_ADOPTED), "utf8"));
  } catch {
    // 未反映または JSON 破損時は空として扱う
    return out;
  }
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const r = v as { to?: unknown; at?: unknown; overwrote?: { trash?: unknown } };
    if (!r || typeof r !== "object" || typeof r.to !== "string" || typeof r.at !== "string") continue;
    if (r.overwrote !== undefined) {
      const trash = r.overwrote && typeof r.overwrote === "object" ? r.overwrote.trash : undefined;
      if (trash !== null && typeof trash !== "string") continue;
      out[k] = { to: r.to, at: r.at, overwrote: { trash } };
    } else out[k] = { to: r.to, at: r.at };
  }
  return out;
}

/** 反映済みアセットの記録を保存する。 */
export function writeAdopted(workcopy: string, record: Record<string, AssetAdopted>): void {
  writeFileSync(workFile(workcopy, ASSET_ADOPTED), JSON.stringify(record));
}

function readSnapshot(workcopy: string): Record<string, AssetStamp> | null {
  try {
    const raw = JSON.parse(readFileSync(workFile(workcopy, ASSET_SNAPSHOT), "utf8")) as Record<string, unknown>;
    const out: Record<string, AssetStamp> = {};
    for (const [k, v] of Object.entries(raw)) if (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "number") out[k] = typeof v[2] === "number" ? [v[0], v[1], v[2]] : [v[0], v[1]];
    return out;
  } catch {
    // スナップショットが存在しない作業コピー（旧バージョンで作成されたもの）
    return null;
  }
}

/** 作業コピー内アセットの変更情報。added は新規追加、modified は作成時点からサイズまたは更新時刻が変化したファイル。 */
export interface AssetChangeRaw {
  /** アセットディレクトリからの相対パス（/ 区切り。例: "backgrounds/cape_dawn.png"）。 */
  path: string;
  status: "added" | "modified";
  /** 作業コピー側ファイルのバイト数。 */
  size: number;
  /** プロジェクト本体側の現在ファイルのバイト数（同パスに存在しなければ null）。 */
  existing: number | null;
  /** 作業コピー作成後にプロジェクト本体側でも同じアセットが変更されたか（作成時スナップショットと本体側の現在状態が異なるか）。 */
  authorChanged: boolean;
  /** 作成時スナップショットがない旧作業コピーのため、ファイルサイズのみで比較した不確実な判定であることを示すフラグ。 */
  unsure?: true;
}

export interface AssetDiff {
  /** 作業コピーのアセットディレクトリがプロジェクト本体へのリンクになっているか（書き込み時点で本体に反映済みのため個別反映は不可）。 */
  linked: boolean;
  changes: AssetChangeRaw[];
  /** 作業コピー側で削除されたアセットの件数（反映時に本体側の削除は行わず、件数のみ通知する）。 */
  removed: number;
}

/**
 * 作業コピー内のアセットを作成時スナップショットおよびプロジェクト本体の現在状態と比較する。
 * シンボリックリンク共有時は changes を空にし linked: true を返す。
 * スクリプトファイル（.js, .ts 等）はアセットディレクトリ内にあっても集計対象から除外する。
 */
export function diffAssets(w: { path: string; assetsLinked?: boolean }, root: string, assets = "assets"): AssetDiff {
  if (w.assetsLinked) return { linked: true, changes: [], removed: 0 };
  const mine = join(w.path, workcopyAssets(assets));
  const author = resolve(root, assets);
  if (!containedPath(w.path, mine) || lstatSync(mine, { throwIfNoEntry: false })?.isSymbolicLink()) return { linked: false, changes: [], removed: 0 };
  const base = readSnapshot(w.path);
  const changes: AssetChangeRaw[] = [];
  const present = new Set<string>();
  for (const f of assetFiles(mine)) {
    present.add(f);
    if (ASSET_SKIP.test(f)) continue;
    const st = lstatSync(join(mine, f));
    const was = base?.[f];
    // コピー時点からサイズ・更新時刻が変わっていないアセットは本体側の stat を省略する
    if (was && st.size === was[0] && Math.floor(st.mtimeMs) === was[1]) continue;
    let now: { size: number; mtimeMs: number } | null = null;
    try {
      const a = lstatSync(join(author, f));
      if (a.isFile()) now = { size: a.size, mtimeMs: Math.floor(a.mtimeMs) };
    } catch {
      // プロジェクト本体側に同パスのアセットが存在しない場合
    }
    const authorChanged = !!was && !!now && (now.size !== was[0] || now.mtimeMs !== (was[2] ?? was[1]));
    if (base) {
      if (!was) changes.push({ path: f, status: "added", size: st.size, existing: now?.size ?? null, authorChanged: false });
      else changes.push({ path: f, status: "modified", size: st.size, existing: now?.size ?? null, authorChanged });
    } else if (!now) changes.push({ path: f, status: "added", size: st.size, existing: null, authorChanged: false });
    else if (now.size !== st.size) changes.push({ path: f, status: "modified", size: st.size, existing: now.size, authorChanged: false, unsure: true });
  }
  const removed = base ? Object.keys(base).filter((f) => !present.has(f) && !ASSET_SKIP.test(f)).length : 0;
  return { linked: false, changes, removed };
}
