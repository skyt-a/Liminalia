import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { snapshotAssets, workcopyAssets, writeSnapshot } from "./assets.ts";
import { containedFile as workFile, within } from "@liminalia/project/contained-path";
import { findOnPath } from "./catalog.ts";
import type { ChangedFile, WorkcopyKind } from "./types.ts";

/**
 * タスク実行用の作業コピー管理。プロジェクトが Git 管理下かつ git コマンドが利用可能なら `git worktree`、それ以外はディレクトリコピーで作成する。
 * いずれの場合も作成時点のディスク上の保存済みファイル内容をベースとし、worktree（HEAD から作成）の場合は未コミットのローカル変更を上から上書き反映する。
 *
 * コピー対象外: `.liminalia`（Studio 用メタデータ）、`dist`・`exports`・`node_modules`（ビルド成果物・依存パッケージ）。
 * アセット（assets）は独立したコピーを作成し、対応ファイルシステムでは CoW clone を利用する。
 * 作成時点のテキストファイル内容を `.liminalia-task/` に保存し、反映時の 3-way マージのベース（base）として使用する。
 */

/** コピー対象外とするプロジェクト直下のディレクトリ名。 */
const SKIP_TOP = new Set([".liminalia", "dist", "exports", "node_modules", ".git"]);
/**
 * 階層を問わずプロジェクトのテキスト収集対象から除外するディレクトリ（`.git` および `plugins/` 配下以外の `node_modules`）。
 * プロジェクト内の補助ツール（動画生成スクリプト等）が持つ `node_modules` は数万ファイルに達することがあり、
 * 全ファイルを走査するとタスク開始時にサーバーが長時間ブロックするため除外する。
 * ただし `plugins/` 配下の `node_modules` は作業コピー上の構文チェック（プラグイン実行）で必要になるため対象に残す。
 */
function skippedNested(name: string, rel: string): boolean {
  if (name === ".git") return true;
  return name === "node_modules" && rel !== "plugins" && !rel.startsWith("plugins/");
}
/** テキスト差分・マージの対象とするファイル拡張子。 */
export const TEXT_FILE = /\.(lim|limtest|json|css|html|md|txt|csv|yaml|yml|ts|js|mjs|svg)$/i;
/** 作業コピー内でベーススナップショットやタスク管理データを格納するディレクトリ名。 */
const BASE_DIR = ".liminalia-task";

export interface Workcopy {
  compact?: boolean;
  kind: WorkcopyKind;
  path: string;
  /** 旧仕様でアセットディレクトリをプロジェクト本体へのシンボリックリンクにしたか（書き込みが本体アセットへ直接反映される状態）。 */
  assetsLinked?: boolean;
  mappedAssets?: string;
  /** 作業コピー作成時点の初期ファイル内容（相対パス → テキスト。テキストファイルのみ）。 */
  base: Map<string, string>;
}

function walk(root: string, rel: string, out: string[], skipTop = true, assets?: string): void {
  const dir = join(root, rel);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (r === assets) continue;
    if (skipTop && skippedNested(e.name, rel)) continue;
    if (!rel && skipTop && (SKIP_TOP.has(e.name) || e.name === BASE_DIR)) continue;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(root, r, out, skipTop, assets);
    else if (e.isFile()) out.push(r);
  }
}

/** プロジェクト内のテキストファイル一覧を返す（/ 区切りの相対パス。アセットディレクトリは除外）。 */
export function textFiles(root: string, assets = "assets", under = ""): string[] {
  let rel = "";
  if (under) {
    for (const part of under.split("/")) {
      if (!part || part === "." || part === ".." || part.includes("\\") || skippedNested(part, rel) || (!rel && (SKIP_TOP.has(part) || part === BASE_DIR))) return [];
      rel = rel ? `${rel}/${part}` : part;
      if (rel === assets || !lstatSync(join(root, rel), { throwIfNoEntry: false })?.isDirectory()) return [];
    }
  }
  const out: string[] = [];
  walk(root, rel, out, true, assets);
  return out.filter((f) => TEXT_FILE.test(f)).sort();
}

export const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Git worktree が利用可能か判定し、git 実行ファイルのパスを返す。macOS の `/usr/bin/git` は Command Line Tools 未導入だとインストールダイアログが起動するため直接検索からは除外する。 */
export function gitFor(root: string, path: string, platform: NodeJS.Platform = process.platform): string | null {
  if (!existsSync(join(root, ".git"))) return null;
  const git = findOnPath("git", path.split(platform === "win32" ? ";" : ":").filter((d) => !(platform === "darwin" && d === "/usr/bin")).join(platform === "win32" ? ";" : ":"), platform);
  if (git) return git;
  // macOS の `/usr/bin/git` は Command Line Tools の実体が存在する場合のみ使用する
  if (platform === "darwin" && existsSync("/usr/bin/git") && existsSync("/Library/Developer/CommandLineTools/usr/bin/git")) return "/usr/bin/git";
  return null;
}

const run = promisify(execFile);

/**
 * CoW（Copy-on-Write）クローンでディレクトリツリーを複製する（非対応環境では false を返す）。
 * macOS では `cp -c`（APFS clonefile。Node の COPYFILE_FICLONE_FORCE は macOS 非対応）、その他 OS では Node の FICLONE（Btrfs, XFS, ReFS）を使用する。
 * いずれも更新時刻（mtime）を維持するため、作成時スナップショットとの比較で変更アセットを検出できる。
 */
async function cloneTree(from: string, to: string, dereference = false): Promise<boolean> {
  try {
    if (process.platform === "darwin") await run("/bin/cp", [dereference ? "-cpRL" : "-cR", from, to]);
    else await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE_FORCE, dereference, verbatimSymlinks: !dereference, preserveTimestamps: true });
    return true;
  } catch {
    // CoW クローン非対応のファイルシステム（NTFS, ext4, 別ボリューム間など）では途中まで作成された出力先を削除してフォールバックさせる
    await rm(to, { recursive: true, force: true });
    return false;
  }
}

/** ディレクトリツリーを複製する（CoW クローンを試み、非対応なら通常コピーにフォールバックする）。 */
async function copyTree(from: string, to: string): Promise<void> {
  if (await cloneTree(from, to)) return;
  await cp(from, to, { recursive: true, verbatimSymlinks: true });
}

/** コピー内のシンボリックリンクについて、コピー元プロジェクト内を指すものは作業コピー内の対応パスへの相対リンクに張り替え、外部を指すリンクは削除する。 */
function localizeLinks(dir: string, source: string, dest: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.name === ".git") continue;
    if (e.isDirectory()) localizeLinks(path, source, dest);
    if (!e.isSymbolicLink()) continue;
    const original = join(source, relative(dest, path));
    rmSync(path, { force: true });
    const target = existsSync(original) ? realpathSync(original) : null;
    if (!target || !within(source, target) || [".git", BASE_DIR, ".liminalia"].includes(relative(source, target).split(sep)[0]!)) continue;
    const local = join(dest, relative(source, target));
    symlinkSync(relative(dirname(path), local) || ".", path, statSync(target).isDirectory() ? "dir" : "file");
  }
}

/** `liminalia.json` の外部アセットパス設定を作業コピー内の配置先パスへ書き換える（元の設定テキストは base に保持する）。 */
function configWithAssets(text: string, assets: string): string {
  const config = JSON.parse(text);
  config.paths.assets = assets;
  return JSON.stringify(config, null, 2) + "\n";
}

export function draftText(w: Workcopy, file: string): string {
  const text = readFileSync(workFile(w.path, file), "utf8");
  if (file !== "liminalia.json" || !w.mappedAssets) return text;
  const original = w.base.get(file)!;
  if (text === configWithAssets(original, w.mappedAssets)) return original;
  // エージェントが設定ファイルの他項目を変更した場合も、反映用テキストでは元のアセットパス設定に戻す
  try {
    if (JSON.parse(text)?.paths?.assets === w.mappedAssets) return configWithAssets(text, JSON.parse(original).paths.assets);
  } catch {
    // JSON 構文エラーのある編集途中ファイルはそのまま返し、品質ゲートで検出させる
  }
  return text;
}

/** アセットディレクトリ内のファイル一覧（相対パス → サイズと mtime 文字列）を取得する。リンク共有時に更新されたアセットの検出に使う。 */
function assetStamp(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const files: string[] = [];
  walk(dir, "", files, false);
  for (const f of files) {
    const st = statSync(join(dir, f));
    out[f] = `${st.size}:${Math.floor(st.mtimeMs)}`;
  }
  return out;
}

interface WorkcopyOptions {
  path: string;
  assets?: string;
  prefer?: WorkcopyKind;
  /** 分割実行で先行サブタスクが完了した変更内容。作業コピーとベースの両方に初期状態として重ねる。 */
  overlay?: ReadonlyMap<string, string>;
}

const preparing = new Set<string>();

/** プロジェクト外の空ディレクトリに作業コピーを作成し、途中で失敗した場合は作成途中のディレクトリをクリーンアップする。 */
export async function createWorkcopy(root: string, dest: string, o: WorkcopyOptions = { path: process.env.PATH ?? "" }): Promise<Workcopy> {
  mkdirSync(dirname(dest), { recursive: true });
  const parent = realpathSync(dirname(dest));
  const actual = join(parent, basename(dest));
  if (within(realpathSync(root), actual)) throw new Error("作業コピーは作品の外に作ります");
  const existing = lstatSync(dest, { throwIfNoEntry: false });
  if (existing && (!existing.isDirectory() || readdirSync(dest).length)) throw new Error("作業コピーのフォルダが空ではありません");
  if (preparing.has(actual)) throw new Error("作業コピーを準備しています");
  preparing.add(actual);
  try {
    return await prepareWorkcopy(root, dest, o);
  } catch (error) {
    const kind = lstatSync(join(dest, ".git"), { throwIfNoEntry: false })?.isFile() ? "worktree" : "copy";
    removeWorkcopy(root, { kind, path: dest }, o.path);
    throw error;
  } finally {
    preparing.delete(actual);
  }
}

async function prepareWorkcopy(root: string, dest: string, o: WorkcopyOptions): Promise<Workcopy> {
  const assets = o.assets ?? "assets";
  const sourceAssets = resolve(root, assets);
  const localAssets = workcopyAssets(assets);
  const files = textFiles(root, localAssets);
  const base = new Map<string, string>();
  // 大規模プロジェクトではテキスト読み込みに数秒かかることがあるため、イベントループを長時間ブロックしないよう定期的に制御を譲る
  let turn = Date.now();
  for (const f of files) {
    base.set(f, readFileSync(join(root, f), "utf8"));
    if (Date.now() - turn > 30) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      turn = Date.now();
    }
  }
  for (const [f, text] of o.overlay ?? []) base.set(f, text);
  const git = o.prefer === "copy" ? null : gitFor(root, o.path);
  let kind: WorkcopyKind = "copy";
  const source = realpathSync(root);
  if (git) {
    try {
      // アセットは git checkout では展開しない（大規模プロジェクトで時間がかかるため、後段でローカルのアセットを CoW クローンまたはコピーする）
      await run(git, ["worktree", "add", "--detach", "--no-checkout", dest, "HEAD"], { cwd: root });
      await run(git, ["checkout", "HEAD", "--", ".", ...[localAssets, BASE_DIR, ...SKIP_TOP].map((name) => `:(exclude,top,literal)${name}`)], { cwd: dest });
      kind = "worktree";
    } catch {
      // コミット未作成（HEAD 不在）等で worktree 作成に失敗した場合は通常のディレクトリコピーへフォールバックする
      if (lstatSync(join(dest, ".git"), { throwIfNoEntry: false })?.isFile()) removeWorkcopy(root, { kind: "worktree", path: dest }, o.path);
      else rmSync(dest, { recursive: true, force: true });
    }
  }
  if (kind === "copy") {
    mkdirSync(dest, { recursive: true });
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (SKIP_TOP.has(e.name) || e.name === BASE_DIR) continue;
      const from = join(root, e.name);
      const to = join(dest, e.name);
      if (e.name === localAssets) continue;
      await copyTree(from, to);
    }
  }
  localizeLinks(dest, source, dest);
  if (kind === "worktree") {
    // worktree は HEAD 時点の内容になるため、ローカルの未コミット変更（保存済みファイルの上書きおよび削除）を反映して一致させる
    for (const [f, text] of base) {
      const to = workFile(dest, f);
      if (!existsSync(to) || readFileSync(to, "utf8") !== text) {
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, text);
      }
    }
    for (const f of textFiles(dest, assets)) if (!base.has(f)) rmSync(join(dest, f), { force: true });
  }
  const assetDest = workFile(dest, localAssets);
  await rm(assetDest, { recursive: true, force: true });
  if (existsSync(sourceAssets)) {
    mkdirSync(dirname(assetDest), { recursive: true });
    // アセットパスには外部ドライブや別ディレクトリへのリンクも指定できるため、リンク先の実体を独立して作業コピー内へ複製する
    const from = realpathSync(sourceAssets);
    if (!await cloneTree(from, assetDest, true)) {
      await cp(from, assetDest, { recursive: true, dereference: true, preserveTimestamps: true });
    }
  }
  // オーバーレイ指定がある場合はコピー完了後に上書きする（worktree の未コミット変更反映より後に適用する）
  for (const [f, text] of o.overlay ?? []) {
    const to = workFile(dest, f);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
  const config = base.get("liminalia.json");
  const configured = config && JSON.parse(config)?.paths?.assets;
  const mappedAssets = typeof configured === "string" && resolve(dest, configured) !== assetDest ? localAssets : undefined;
  if (mappedAssets && config) writeFileSync(workFile(dest, "liminalia.json"), configWithAssets(config, mappedAssets));
  mkdirSync(workFile(dest, BASE_DIR), { recursive: true });
  writeFileSync(workFile(dest, join(BASE_DIR, "base.json")), JSON.stringify({ kind, mappedAssets, files: Object.fromEntries([...base].map(([f, t]) => [f, hash(t)])) }));
  writeFileSync(workFile(dest, join(BASE_DIR, "base-text.json")), JSON.stringify(Object.fromEntries(base)));
  if (existsSync(sourceAssets)) writeSnapshot(dest, snapshotAssets(assetDest, sourceAssets));
  return { kind, path: dest, base, ...(mappedAssets ? { mappedAssets } : {}) };
}

/** シンボリックリンク共有のアセットのうち、作業コピー作成後にサイズまたは更新時刻が変化したファイル一覧を返す（ユーザー自身の変更も含む）。 */
export function assetsTouched(w: Workcopy, root: string, assets = "assets"): string[] {
  if (!w.assetsLinked) return [];
  let before: Record<string, string>;
  try {
    before = JSON.parse(readFileSync(join(w.path, BASE_DIR, "assets.json"), "utf8")) as Record<string, string>;
  } catch {
    // 作成時のアセット一覧ファイルが存在しない場合は比較できないため空配列を返す
    return [];
  }
  const now = assetStamp(resolve(root, assets));
  const out = new Set<string>();
  for (const [f, v] of Object.entries(now)) if (before[f] !== v) out.add(`${assets}/${f}`);
  for (const f of Object.keys(before)) if (!(f in now)) out.add(`${assets}/${f}`);
  return [...out].sort();
}

/** 既存の作業コピーをディスク上のメタデータから読み込み直す。 */
export function openWorkcopy(dest: string): Workcopy | null {
  try {
    const meta = JSON.parse(readFileSync(workFile(dest, join(BASE_DIR, "base.json")), "utf8")) as { kind: WorkcopyKind; compact?: boolean; assetsLinked?: boolean; mappedAssets?: string };
    const text = JSON.parse(readFileSync(workFile(dest, join(BASE_DIR, "base-text.json")), "utf8")) as Record<string, string>;
    return { kind: meta.kind, path: dest, ...(meta.compact === true ? { compact: true } : {}), base: new Map(Object.entries(text)), ...(meta.assetsLinked ? { assetsLinked: true } : {}), ...(typeof meta.mappedAssets === "string" ? { mappedAssets: meta.mappedAssets } : {}) };
  } catch {
    // 作業コピーが存在しないかメタデータが破損している場合は null を返す
    return null;
  }
}

/** 変更前後のテキストから追加行数・削除行数の概算を算出する。 */
function lineDelta(before: string, after: string): { added: number; removed: number } {
  const a = before.split("\n");
  const b = after.split("\n");
  const count = new Map<string, number>();
  for (const l of a) count.set(l, (count.get(l) ?? 0) + 1);
  let same = 0;
  for (const l of b) {
    const n = count.get(l) ?? 0;
    if (n > 0) {
      same++;
      count.set(l, n - 1);
    }
  }
  return { added: b.length - same, removed: a.length - same };
}

/** 作業コピー内で初期ベースから追加・変更・削除されたテキストファイル一覧を返す。 */
export function changedFiles(w: Workcopy, assets = "assets", drafts?: Map<string, string>): ChangedFile[] {
  const now = new Set(textFiles(w.path, assets));
  const out: ChangedFile[] = [];
  for (const f of now) {
    const text = draftText(w, f);
    const before = w.base.get(f);
    if (before === text) continue;
    drafts?.set(f, text);
    const d = lineDelta(before ?? "", text);
    out.push({ path: f, kind: before === undefined ? "added" : "modified", text: true, added: before === undefined ? text.split("\n").length : d.added, removed: before === undefined ? 0 : d.removed });
  }
  for (const [f, before] of w.base) if (!now.has(f)) out.push({ path: f, kind: "deleted", text: true, added: 0, removed: before.split("\n").length });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** 作業コピーを削除する（git worktree の場合は worktree 登録も解除する）。 */
export function removeWorkcopy(root: string, w: { kind: WorkcopyKind; path: string }, path = process.env.PATH ?? ""): void {
  if (w.kind === "worktree") {
    const git = gitFor(root, path);
    if (git) {
      try {
        // `git worktree remove` がリンク先の実体を誤って辿らないよう、直下のシンボリックリンクを先に解除する
        unlinkLinks(w.path);
        execFileSync(git, ["worktree", "remove", "--force", w.path], { cwd: root, stdio: "pipe" });
        return;
      } catch {
        // `git worktree remove` に失敗した場合はディレクトリを直接削除してから `git worktree prune` を実行する
      }
      rmSync(w.path, { recursive: true, force: true });
      try {
        execFileSync(git, ["worktree", "prune"], { cwd: root, stdio: "pipe" });
      } catch {
        // prune に失敗しても作業コピーの実ディレクトリ自体は削除済みのため無視する
      }
      return;
    }
  }
  unlinkLinks(w.path);
  rmSync(w.path, { recursive: true, force: true });
}

/** ディレクトリ直下のシンボリックリンクのみを解除する（リンク先の実体は削除しない）。 */
function unlinkLinks(dir: string): void {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (lstatSync(p).isSymbolicLink()) rmSync(p, { force: true });
  }
}

/** 指定パスが root ディレクトリ配下（root 自身を除く）に収まっているか判定する。 */
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !rel.includes(`..${sep}`);
}

/** 作業コピーのディスク使用量（バイト数）を計算する（シンボリックリンク先は集計しない）。 */
export function sizeOf(dir: string): number {
  let n = 0;
  const files: string[] = [];
  walk(dir, "", files, false);
  for (const f of files) n += statSync(join(dir, f)).size;
  return n;
}
