import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { containedFile, plainName, within } from "@liminalia/project/contained-path";
import { readAdopted, type AssetStamp } from "./assets.ts";
import { createWorkcopy, gitFor, hash, openWorkcopy, TEXT_FILE, type Workcopy } from "./workcopy.ts";
import type { TaskRecord } from "./types.ts";

const META = ".liminalia-task";
const BASE = META + "/base.json";
const TEXT = META + "/base-text.json";
const ASSETS = META + "/assets-base.json";
const EXTRA = new Set([META + "/taken.json", META + "/assets-adopted.json"]);
const DAY = 86_400_000;

// 上限は再生成できる部分にのみ適用する。未反映の案や Undo のための差分は期限外でも保持する。
export const WORK_DAYS = 7;
export const WORK_BYTES = 10_000_000_000;

export interface WorkStorage {
  bytes: number;
  count: number;
  compact: number;
  eligible: number;
  cleaned: number;
  skipped: number;
  days: number;
  limit: number;
}

interface Tree {
  files: Map<string, { size: number; time: number; changed: number }>;
  stamp: string;
  bytes: number;
  unsafe: boolean;
}

const yieldTurn = () => new Promise<void>((done) => setImmediate(done));

// リンクを辿らず、走査後にファイルの追加・差し替え・編集があった場合も検出する。
function* scan(dir: string): Generator<void, Tree> {
  const files: Tree["files"] = new Map();
  const stamp = createHash("sha256");
  let bytes = 0;
  let unsafe = false;
  if (!lstatSync(dir).isDirectory()) throw new Error("作業コピーがありません");
  const created = lstatSync(join(dir, META), { throwIfNoEntry: false })?.birthtimeMs ?? 0;
  let start = performance.now();
  function* visit(rel: string): Generator<void> {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      if (performance.now() - start > 12) {
        yield;
        start = performance.now();
      }
      const f = rel ? rel + "/" + name : name;
      const st = lstatSync(join(dir, f));
      if (st.isSymbolicLink() && st.ctimeMs <= created && !f.startsWith(META + "/") && f !== META && name !== ".git") {
        const target = readlinkSync(join(dir, f));
        if (!isAbsolute(target) && within(dir, resolve(dir, rel, target))) {
          stamp.update(JSON.stringify([f, st.ino, st.ctimeMs, target]));
          continue;
        }
      }
      if ((name === ".git" && (rel || !st.isFile())) || !plainName(name) || (!st.isDirectory() && !st.isFile())) {
        unsafe = true;
        continue;
      }
      if (st.isDirectory()) {
        yield* visit(f);
        continue;
      }
      if (f === ".git") continue; // git worktree move が更新する管理ファイル
      stamp.update(JSON.stringify([f, st.dev, st.ino, st.size, st.ctimeMs, st.mtimeMs]));
      files.set(f, { size: st.size, time: Math.floor(st.mtimeMs), changed: st.ctimeMs });
      bytes += st.size;
    }
  };
  yield* visit("");
  return { files, stamp: stamp.digest("hex"), bytes, unsafe };
}

async function tree(dir: string): Promise<Tree> {
  const walk = scan(dir);
  for (;;) {
    const item = walk.next();
    if (item.done) return item.value;
    await yieldTurn();
  }
}

function unchanged(dir: string, original: Tree): boolean {
  const walk = scan(dir);
  for (;;) {
    const item = walk.next();
    if (item.done) return !item.value.unsafe && item.value.stamp === original.stamp;
  }
}

function read<T>(dir: string, f: string): T {
  return JSON.parse(readFileSync(containedFile(dir, f), "utf8")) as T;
}

function saveBase(dir: string, base: Map<string, string>, assets: Record<string, AssetStamp>, compact: boolean): void {
  mkdirSync(join(dir, META), { recursive: true });
  const files = Object.fromEntries([...base].map(([f, text]) => [f, hash(text)]));
  writeFileSync(join(dir, BASE), JSON.stringify({ kind: "copy", compact, files }));
  writeFileSync(join(dir, TEXT), JSON.stringify(Object.fromEntries(base)));
  writeFileSync(join(dir, ASSETS), JSON.stringify(assets));
}

function copyEntry(from: string, to: string, f: string): void {
  const dest = containedFile(to, f);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(containedFile(from, f), dest);
}

function validFile(f: string): boolean {
  return f.split("/").every(plainName) && !/^(?:\.git|\.liminalia-task)(?:\/|$)/i.test(f) && !f.includes(":");
}

function validBase(w: Workcopy): boolean {
  const { files } = read<{ files: Record<string, string> }>(w.path, BASE);
  return !w.assetsLinked && !w.mappedAssets && Object.keys(files).length === w.base.size &&
    [...w.base].every(([f, s]) => validFile(f) && typeof s === "string" && files[f] === hash(s));
}

/** 通常の Workcopy と同じ形式で、変更した本文・変更前の本文・反映済み素材・部分反映位置だけを残す。 */
function reduce(root: string, task: TaskRecord, w: Workcopy, source: Tree, dest: string | null, assets: string): boolean {
  if (source.unsafe || !validBase(w) || !validFile(assets) || w.compact) return false;
  const created = lstatSync(join(w.path, BASE)).birthtimeMs;
  if (!(created > 0)) return false;
  const before = source.files.has(ASSETS) ? read<Record<string, AssetStamp>>(w.path, ASSETS) : {};
  const adopted = readAdopted(w.path);
  const remaining = new Set(Object.keys(before));
  // クローンの共有状態が変わっただけでも ctime が更新される。サイズ・mtime だけでは判断しない。
  const identical = (f: string, size: number) => {
    if (size > 16 * 1024 * 1024) return false;
    const file = containedFile(root, f);
    const st = lstatSync(file, { throwIfNoEntry: false });
    return st?.isFile() && st.size === size && readFileSync(file).equals(readFileSync(containedFile(w.path, f)));
  };
  const keep: string[] = [];
  const stamps: Record<string, AssetStamp> = Object.create(null);
  const paths = new Set(task.changes.map((c) => c.path));
  if (paths.size && task.status !== "adopted") return false;
  for (const c of task.changes) {
    if (!validFile(c.path) || (c.kind === "deleted") === source.files.has(c.path) || (c.kind === "added") === w.base.has(c.path)) return false;
  }
  for (const name of w.base.keys()) if (!source.files.has(name) && !paths.has(name)) return false;
  const base = new Map([...w.base].filter(([f]) => paths.has(f)));
  for (const [f, st] of source.files) {
    if (f === BASE || f === TEXT || f === ASSETS) continue;
    if (f.startsWith(assets + "/")) {
      const key = f.slice(assets.length + 1);
      const old = before[key];
      remaining.delete(key);
      if (old && old[0] === st.size && old[1] === st.time) {
        // mtime を保ったまま書き換えられた可能性があるときも破棄しない。
        if (st.changed >= created && !identical(f, st.size) && !key.endsWith("/.DS_Store") && key !== ".DS_Store") return false;
        continue;
      }
      if (!Object.hasOwn(adopted, key)) return false;
      if (old) stamps[key] = old;
      keep.push(f);
    } else if (paths.has(f) || f.startsWith(".liminalia/history/") || EXTRA.has(f) || f.startsWith(META + "/attachments/")) {
      keep.push(f);
    } else if (w.base.has(f)) {
      if (!TEXT_FILE.test(f) || !readFileSync(containedFile(w.path, f)).equals(Buffer.from(w.base.get(f)!))) return false;
    } else if (f.startsWith(META + "/") || ((TEXT_FILE.test(f) || st.changed >= created) && !identical(f, st.size))) {
      // 変更一覧に含まれないバイナリや追加ファイル、未知の管理情報があれば保留。
      return false;
    }
  }
  if (remaining.size) return false;
  if (!dest) return true;
  saveBase(dest, base, stamps, true);
  for (const f of keep) copyEntry(w.path, dest, f);
  return true;
}

type Move = (from: string, to: string) => void;
function gitOps(root: string, path: string, dir: string) {
  const git = gitFor(root, path);
  if (!git || !lstatSync(join(dir, ".git")).isFile()) throw new Error("作業コピーを確認できません");
  const run = (...args: string[]) => execFileSync(git, args, { cwd: root, encoding: "utf8", stdio: "pipe", timeout: 60_000 });
  const lines = run("worktree", "list", "--porcelain", "-z").split("\0\0").find((x) => x.startsWith("worktree " + dir + "\0"))?.split("\0");
  const head = lines?.find((s) => s.startsWith("HEAD "))?.slice(5);
  if (!head || !lines?.includes("detached") || !run("branch", "--contains", head).trim()) throw new Error("作業コピーを確認できません");
  // --no-checkout 後に展開しなかった素材は削除に見える。追加・更新のステージがあれば保留する。
  if (run("-C", dir, "diff", "--cached", "--no-ext-diff", "--name-only", "--diff-filter=ACMRTUXB", "HEAD", "--")) throw new Error("作業コピーを確認できません");
  return {
    move: (from: string, to: string) => { run("worktree", "move", from, to); },
    remove: (old: string) => { run("worktree", "remove", "--force", old); },
  };
}

interface Context {
  root: string;
  store: string;
  path: string;
  assets: string;
  current(t: TaskRecord): boolean;
  release(t: TaskRecord): Promise<void>;
  installed(t: TaskRecord): void;
}

function safeDir(ctx: Context, task: TaskRecord): string {
  const dir = task.workcopy!.path;
  if (!/^[\w-]{1,64}$/.test(task.id) || dir !== join(ctx.store, "work", task.id) ||
    !lstatSync(join(ctx.store, "work")).isDirectory() || !lstatSync(dir).isDirectory() ||
    realpathSync.native(dir) !== dir || within(realpathSync(ctx.root), dir) || within(dir, realpathSync(ctx.root))) throw new Error("作業コピーを確認できません");
  return dir;
}

// 新しいコピーを検証してから旧版と入れ替える。元のディレクトリを退避した後でもう一度内容を照合する。
async function replace(ctx: Context, t: TaskRecord, original: Tree, expand: boolean): Promise<number | null> {
  const dir = safeDir(ctx, t);
  const w = openWorkcopy(dir);
  if (!w || w.kind !== t.workcopy?.kind || original.unsafe || !!w.compact !== expand) return null;
  const tmp = mkdtempSync(join(ctx.store, ".storage-" + t.id + "-"));
  const old = join(tmp, "old");
  const next = join(tmp, "next");
  try {
    if (expand) await expandCopy(ctx, w, original, next);
    else if (!reduce(ctx.root, t, w, original, next, ctx.assets)) return null;
    const size = (await tree(next)).bytes;
    if (!expand && !openWorkcopy(next)?.compact) return null;
    const git = w.kind === "worktree" ? gitOps(ctx.root, ctx.path, dir) : null;
    if (!git && lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) return null;
    if (!expand && ctx.current(t)) await ctx.release(t);
    const move: Move = git?.move ?? renameSync;
    if (!ctx.current(t) || safeDir(ctx, t) !== dir) return null;
    move(dir, old);
    try {
      if (!unchanged(old, original) || !ctx.current(t)) return null;
      renameSync(next, dir);
    } finally {
      if (!existsSync(dir)) move(old, dir);
    }
    t.workcopy.kind = "copy";
    ctx.installed(t);
    if (git) git.remove(old);
    else rmSync(old, { recursive: true });
    return size;
  } finally {
    if (!existsSync(old)) rmSync(tmp, { recursive: true, force: true });
  }
}

// 追加依頼では現在のプロジェクトを土台に戻し、差分のあるファイルの三者マージ基準は必ず元の版を使う。
async function expandCopy(ctx: Context, w: Workcopy, source: Tree, dest: string): Promise<void> {
  if (!validBase(w) || !validFile(ctx.assets)) throw new Error("作業コピーを確認できません");
  const full = await createWorkcopy(ctx.root, dest, { assets: ctx.assets, path: ctx.path, prefer: "copy" });
  const assets = existsSync(join(dest, ASSETS)) ? read<Record<string, AssetStamp>>(dest, ASSETS) : {};
  const previous = read<Record<string, AssetStamp>>(w.path, ASSETS);
  for (const [f, text] of w.base) {
    full.base.set(f, text);
    if (!source.files.has(f)) rmSync(containedFile(dest, f), { force: true });
  }
  for (const f of source.files.keys()) {
    if (f === BASE || f === TEXT || f === ASSETS) continue;
    if (f.startsWith(ctx.assets + "/")) {
      const key = f.slice(ctx.assets.length + 1);
      if (previous[key]) assets[key] = previous[key];
      else delete assets[key];
    } else if (!f.startsWith(META + "/") && !w.base.has(f)) full.base.delete(f);
    copyEntry(w.path, dest, f);
  }
  saveBase(dest, full.base, assets, false);
}

export async function expandWork(ctx: Context, task: TaskRecord): Promise<void> {
  const source = await tree(safeDir(ctx, task));
  if (await replace(ctx, task, source, true) === null) throw new Error("作業コピーを確認できません");
}

export async function workStorage(ctx: Context, tasks: TaskRecord[], mode: "inspect" | "clean" | "auto"): Promise<WorkStorage> {
  const result: WorkStorage = { bytes: 0, count: 0, compact: 0, eligible: 0, cleaned: 0, skipped: 0, days: WORK_DAYS, limit: WORK_BYTES };
  const rows: TaskRecord[] = [];
  for (const t of tasks) {
    if (!t.workcopy) continue;
    try {
      const dir = safeDir(ctx, t);
      const source = await tree(dir);
      result.bytes += source.bytes;
      result.count++;
      if (source.unsafe || !source.files.has(BASE)) result.skipped++;
      else if (read<{ compact?: boolean }>(dir, BASE).compact) result.compact++;
      else if (ctx.current(t)) {
        if (mode === "inspect") {
          const w = openWorkcopy(dir);
          if (w && w.kind === t.workcopy?.kind && reduce(ctx.root, t, w, source, null, ctx.assets)) {
            if (w.kind === "worktree") gitOps(ctx.root, ctx.path, dir);
            result.eligible++;
          } else result.skipped++;
          await yieldTurn();
        } else rows.push(t);
      } else result.skipped++;
    } catch {
      // 作成中や読み取れないコピーは整理しない。
      result.skipped++;
    }
  }
  if (mode === "inspect") return result;
  for (const t of rows.sort((a, b) => a.updated.localeCompare(b.updated))) {
    const age = Date.now() - Date.parse(t.updated);
    if (mode === "auto" && age < WORK_DAYS * DAY && result.bytes <= WORK_BYTES &&
      !(t.status === "adopted" || (t.status === "ready" && age > 60_000))) continue;
    try {
      if (ctx.current(t)) {
        await yieldTurn();
        const source = await tree(safeDir(ctx, t));
        const size = await replace(ctx, t, source, false);
        if (size !== null) {
          result.cleaned++;
          result.compact++;
          result.bytes += size - source.bytes;
          continue;
        }
      }
    } catch (error) {
      console.warn("Studio: 作業コピーの整理を保留しました", t.id, error);
    }
    result.skipped++;
  }
  return result;
}
