import { vfsDrop, vfsEntries, vfsGet, vfsOnWrite, vfsPut, vfsReset, type VfsFile } from "../shims/vfs.ts";
import { EAGER_LIMIT, eagerDirs, isEagerPath, TEXT_FILE } from "./eager.ts";
import { CURRENT_KEY, FOLDER_KEY } from "../folder-key.ts";
import { isFontsourceFile } from "../fontsource.ts";
import { pluginInputPath } from "../plugin-inputs.ts";
import { kvDelete, kvGet, kvSet } from "./db.ts";
import { sampleDirectory, type SampleId } from "./sample.ts";
import { ROOT } from "./root.ts";

/**
 * ローカルフォルダ・ワークスペース: 選択されたディレクトリをブラウザ内の仮想ファイルシステム（../shims/vfs.ts）にマウントし、直接読み書きする（外部サーバーへの送信は一切行わない）。
 *
 * - シナリオと設定はオープン時に先行読み込みし、アセットはオンデマンドで読み込む。変更分はレスポンス返却前に実フォルダへ書き出す（flush）
 * - 外部エディタや AI による変更はファイル監視 API がないため再スキャン（rescan）で検出し、書き込み系リクエストの直前にも軽量スキャンして古い内容での上書きを防ぐ
 * - ディレクトリハンドルへの権限取得はページ側（../app/entry.ts）で行い、Service Worker 側では現在の権限状態の検証のみを行う
 */
const LOCAL_ID = "local";
const FOLDER_SESSION_KEY = "folder-session";

/** 以前の文字列だけの記録や、選択中の別フォルダには旧タブの書込先を引き継がない。 */
interface FolderBinding {
  handle: FileSystemDirectoryHandle;
  session: string;
  draftScope?: string;
}

async function previousBinding(root: FileSystemDirectoryHandle): Promise<FolderBinding | null> {
  const saved = await kvGet<FolderBinding>(FOLDER_SESSION_KEY);
  if (!saved?.handle || typeof saved.session !== "string" || !saved.session) return null;
  try {
    return await saved.handle.isSameEntry(root) ? saved : null;
  } catch {
    // 同一性が確認できないときは新しい作業場にする。
    return null;
  }
}
/** 走査対象から除外する巨大・非プロジェクト用ディレクトリ。 */
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".DS_Store"]);
const SKIP_IN_LIMINALIA = new Set(["vite", "build-cache"]);
const CONCURRENCY = 16;
/** 外部エディタや Chrome 自身が書き込み中に作成する一時ファイルのパターン。 */
const TEMP_FILE = /\.(?:crswap|tmp|swp)$|~$/;

type RemoteEvent = "add" | "change" | "unlink";

/** 外部変更を検知するためのファイルサイズ・更新日時スナップショット。 */
interface Seen {
  size: number;
  modified: number;
}

/** IndexedDB に保存済みのディレクトリハンドルと現在のアクセス権限状態を取得する。 */
export async function savedFolder(): Promise<{ handle: FileSystemDirectoryHandle; permission: PermissionState } | null> {
  const handle = await kvGet<FileSystemDirectoryHandle>(FOLDER_KEY);
  if (!handle) return null;
  return { handle, permission: await handle.queryPermission({ mode: "readwrite" }) };
}

/** 全ファイル分の Promise を同時に作らず、失敗時も実行中の処理が終わってから返す。 */
async function readMany<T>(items: readonly T[], read: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        await read(items[index]!, index);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

export class FolderWorkspace {
  onRemoteChange: ((event: RemoteEvent, path: string) => void) | null = null;
  private readonly pending = new Map<string, VfsFile | null>();
  private readonly seen = new Map<string, Seen>();
  private static mounted: FolderWorkspace | null = null;
  private readonly loading = new WeakMap<VfsFile, Promise<Uint8Array>>();
  private stopWatch: (() => void) | null = null;
  private eagerDirs: string[] = [];
  /** 書き込みと再スキャンを直列化するキュー（書き込み途中のファイルを外部変更と誤認しないため）。 */
  private queue: Promise<void> = Promise.resolve();

  private constructor(private readonly root: FileSystemDirectoryHandle, readonly session: string, readonly draftScope: string, readonly id: typeof LOCAL_ID | SampleId) {}

  isMounted(): boolean {
    return FolderWorkspace.mounted === this;
  }

  get name(): string {
    return this.root.name;
  }

  /** 選択されたディレクトリのハンドル実体（プラグイン実行同意の紐付けに使用）。 */
  get handle(): FileSystemDirectoryHandle {
    return this.root;
  }

  /** 指定ディレクトリをプロジェクトとして開く（liminalia.json が存在しない場合はエラーにする）。 */
  static async open(root: FileSystemDirectoryHandle, restore = false, id: typeof LOCAL_ID | SampleId = LOCAL_ID): Promise<FolderWorkspace> {
    const previous = await previousBinding(root);
    const session = (restore ? previous?.session : null) ?? crypto.randomUUID();
    // 新しく開いたタブと以前のタブは別の回。同じ実体と確認できた場合のみ、未保存の控えは引き継ぐ。
    // 別フォルダを経由した控えは自動で割り当てず、入口の読取専用画面に残す。
    const draftScope = typeof previous?.draftScope === "string" && previous.draftScope ? previous.draftScope : crypto.randomUUID();
    const ws = new FolderWorkspace(root, session, draftScope, id);
    const files = await ws.prepare();
    if (id === LOCAL_ID) await kvSet(FOLDER_KEY, root);
    await kvSet(FOLDER_SESSION_KEY, { handle: root, session, draftScope } satisfies FolderBinding);
    await kvSet(CURRENT_KEY, id);
    ws.mount(files);
    return ws;
  }

  static async forget(): Promise<void> {
    await kvDelete(CURRENT_KEY);
  }

  /** フォルダの読み込みが失敗しても、現在の作品や監視を置き換えない。 */
  private async prepare(): Promise<Map<string, VfsFile>> {
    const found = await this.walk(this.root, "", true);
    if (!found.has("liminalia.json")) throw new Error(`フォルダ「${this.root.name}」に liminalia.json がありません。プロジェクトフォルダを選択してください`);
    const config = await this.read(`${ROOT}/liminalia.json`);
    this.eagerDirs = eagerDirs(config);
    const files = new Map<string, VfsFile>();
    const eager: string[] = [];
    for (const [rel, f] of found) {
      const local = `${ROOT}/${rel}`;
      const data = rel === "liminalia.json" ? config : null;
      files.set(local, { data, sha: null, size: f.size, mtimeMs: f.modified, origin: local });
      this.seen.set(local, f);
      if (!data && this.isEager(rel, f.size)) eager.push(local);
    }
    await readMany(eager, async (p) => { files.get(p)!.data = await this.read(p); });
    return files;
  }

  disconnect(): void {
    this.stopWatch?.();
    this.stopWatch = null;
    this.onRemoteChange = null;
    if (FolderWorkspace.mounted === this) {
      FolderWorkspace.mounted = null;
      if (this.pending.size === 0) vfsReset();
    }
  }

  private mount(files: Map<string, VfsFile>): void {
    FolderWorkspace.mounted?.disconnect();
    vfsReset();
    for (const [path, file] of files) vfsPut(path, file);
    FolderWorkspace.mounted = this;
    this.stopWatch = vfsOnWrite((path, file) => {
      if (path.startsWith(`${ROOT}/`)) this.pending.set(path, file);
    });
  }

  /** Studio 開発サーバーが同期読み取りする先行読み込み対象ファイルか判定する（.liminalia/ 配下のメタデータも読み込まないと既存データが消失するため対象に含める）。 */
  private isEager(rel: string, size: number): boolean {
    if (size <= EAGER_LIMIT && TEXT_FILE.test(rel) && rel.startsWith(".liminalia/")) return !rel.startsWith(".liminalia/history/");
    return isEagerPath(rel, size, this.eagerDirs);
  }

  /** 軽量スキャン（all=false）の走査対象パスかどうかを判定する。 */
  private inLightScan(rel: string): boolean {
    return !rel.includes("/") || this.eagerDirs.some((d) => rel.startsWith(d));
  }

  /** ディレクトリ配下を再帰走査する。all=false の場合は同期読み取り対象ディレクトリのみに限定する。 */
  private async walk(dir: FileSystemDirectoryHandle, prefix: string, all: boolean): Promise<Map<string, Seen>> {
    const out = new Map<string, Seen>();
    const files: FileSystemFileHandle[] = [];
    const names: string[] = [];
    for await (const [name, entry] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      const rel = `${prefix}${name}`;
      if (TEMP_FILE.test(name)) continue;
      if (entry.kind === "directory") {
        if (SKIP_DIRS.has(name) || (prefix === ".liminalia/" && SKIP_IN_LIMINALIA.has(name))) continue;
        if (name.startsWith(".") && name !== ".liminalia") continue;
        if (!all && prefix === "" && !this.eagerDirs.some((d) => d.startsWith(`${name}/`))) continue;
        for (const [k, v] of await this.walk(entry as FileSystemDirectoryHandle, `${rel}/`, all).catch(gone<Map<string, Seen>>(new Map()))) out.set(k, v);
      } else {
        files.push(entry as FileSystemFileHandle);
        names.push(rel);
      }
    }
    await readMany(files, async (h, i) => {
      // 走査中に外部アプリが削除したファイルは存在しなかったものとして扱う
      const f = await h.getFile().catch(gone<File | null>(null));
      if (f) out.set(names[i]!, { size: f.size, modified: f.lastModified });
    });
    return out;
  }

  private async dirOf(rel: string, create: boolean): Promise<{ dir: FileSystemDirectoryHandle; name: string } | null> {
    const parts = rel.split("/");
    const name = parts.pop()!;
    let dir = this.root;
    try {
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    } catch (e) {
      if ((e as DOMException).name === "NotFoundError") return null;
      throw e;
    }
    return { dir, name };
  }

  private async fileHandle(local: string): Promise<FileSystemFileHandle | null> {
    const at = await this.dirOf(local.slice(ROOT.length + 1), false);
    if (!at) return null;
    try {
      return await at.dir.getFileHandle(at.name);
    } catch (e) {
      if ((e as DOMException).name === "NotFoundError") return null;
      throw e;
    }
  }

  private async read(local: string): Promise<Uint8Array> {
    const h = await this.fileHandle(local);
    if (!h) throw new Error(`${local.slice(ROOT.length + 1)} を読み込めません`);
    return new Uint8Array(await (await h.getFile()).arrayBuffer());
  }

  /** node_modules 全体は走査せず、エクスポートに必要な Fontsource パッケージ内のファイルのみを個別取得する。 */
  async fontsourceFile(path: string): Promise<File | null> {
    if (!isFontsourceFile(path)) return null;
    return (await this.fileHandle(`${ROOT}/node_modules/${path}`))?.getFile() ?? null;
  }

  /** プラグインの照合では時刻とサイズが同じでも実物を読み直す。先読みした本文や以前の配信キャッシュを使わない。 */
  async pluginFile(path: string): Promise<Uint8Array | File | null> {
    if (!pluginInputPath(path)) return null;
    if (path.startsWith("node_modules/")) return this.fontsourceFile(path.slice("node_modules/".length));
    const local = `${ROOT}/${path}`;
    const file = vfsGet(local);
    if (!file) return null;
    if (this.pending.has(local) && file.data) return file.data;
    const handle = await this.fileHandle(file.origin ?? local);
    return handle ? handle.getFile() : null;
  }

  /** 指定ファイルのバイト列を取得する（リネーム後まだ flush されていない場合は移動元パスから読み取る）。 */
  async bytes(local: string): Promise<Uint8Array | null> {
    const f = vfsGet(local);
    if (!f) return null;
    if (f.data) return f.data;
    const loading = this.loading.get(f);
    if (loading) return loading;
    const pending = this.read(f.origin ?? local);
    this.loading.set(f, pending);
    try {
      return f.data = await pending;
    } finally {
      this.loading.delete(f);
    }
  }

  /** 配信用の未読素材は File のまま返し、動画を丸ごと VFS に残さない。 */
  async responseBody(local: string): Promise<Uint8Array | File | null> {
    const file = vfsGet(local);
    if (!file) return null;
    if (file.data) return file.data;
    const handle = await this.fileHandle(file.origin ?? local);
    return handle ? handle.getFile() : null;
  }

  /** エクスポート用に、未保存変更のフラッシュと全体スキャンを完了させた最新のファイル読み取り関数を提供する。 */
  withFreshFiles<T>(run: (read: (path: string) => Promise<File>) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
      await this.writePending();
      await this.scan(true);
      if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
      return run(async (path) => {
        const handle = path.startsWith(`${ROOT}/`) ? await this.fileHandle(path) : null;
        if (!handle) throw new Error(`${path.startsWith(`${ROOT}/`) ? path.slice(ROOT.length + 1) : path} を読み込めません`);
        const file = await handle.getFile();
        const seen = this.seen.get(path);
        if (!seen || seen.size !== file.size || seen.modified !== file.lastModified) {
          throw new Error(`${path.slice(ROOT.length + 1)} が書き出し中に変わりました。もう一度書き出してください`);
        }
        return file;
      });
    });
  }

  /**
   * 未保存の変更を実フォルダへ書き出す。リネームされたファイルは移動元からコピーするため、書き込みを先に実行してから削除を行う。
   * 失敗したエントリは pending に残して例外を投げ、次回の flush で再試行できるようにする（画面には保存エラーバナーを表示）。
   */
  flush(): Promise<void> {
    if (this.pending.size === 0) return this.queue.then(() => undefined, () => undefined);
    return this.serial(() => this.writePending());
  }

  /** 非同期タスクをキューで直列実行する（先行タスクが失敗しても後続タスクは継続させる）。 */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    // エラー自体は呼び出し元へ next 経由で伝播させつつ、内部キュー自体は詰まらせない
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async assertUnchanged(path: string): Promise<void> {
    const before = this.seen.get(path);
    const disk = await (await this.fileHandle(path))?.getFile();
    if (before ? !disk || before.size !== disk.size || before.modified !== disk.lastModified : disk !== undefined) {
      throw new Error(`外部で変更されたため保存を中止しました: ${path.slice(ROOT.length + 1)}`);
    }
  }

  private async writePending(): Promise<void> {
    if (this.pending.size === 0) return;
    if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
    const changes = [...this.pending];
    // 前回の保存に失敗しても、その間に外部で更新されたファイルを上書きしない。
    for (const [path, file] of changes) {
      if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
      if (file ? vfsGet(path) !== file : vfsGet(path)) continue;
      await this.assertUnchanged(path);
    }
    for (const [path, file] of changes) {
      if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
      if (!file) continue;
      if (vfsGet(path) !== file) {
        if (this.pending.get(path) === file) this.pending.delete(path);
        continue;
      }
      await this.assertUnchanged(path);
      if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
      await this.writeFile(path, file);
      if (this.pending.get(path) === file) this.pending.delete(path);
    }
    for (const [path, file] of changes) {
      if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
      if (file) continue;
      if (!vfsGet(path)) {
        await this.assertUnchanged(path);
        if (FolderWorkspace.mounted !== this) throw new Error("開いているプロジェクトが変わりました");
        await this.removeFile(path);
      }
      if (this.pending.get(path) === file) this.pending.delete(path);
    }
  }

  private async writeFile(local: string, file: VfsFile): Promise<void> {
    const at = (await this.dirOf(local.slice(ROOT.length + 1), true))!;
    const h = await at.dir.getFileHandle(at.name, { create: true });
    // 新規ファイルは空の状態で作成される。書き込みに失敗しても再試行の比較元が残るようにする。
    if (!this.seen.has(local)) {
      const created = await h.getFile();
      this.seen.set(local, { size: created.size, modified: created.lastModified });
    }
    // VFS にデータ未ロードのままリネームされたアセットは、移動元の実ファイルをそのままコピーする
    const source = file.data ?? (await (await this.fileHandle(file.origin ?? local))?.getFile());
    if (!source) throw new Error(`${local.startsWith(`${ROOT}/`) ? local.slice(ROOT.length + 1) : local} の元のファイルが見つかりません`);
    const w = await h.createWritable();
    await w.write(source as FileSystemWriteChunkType);
    await w.close();
    file.origin = local;
    const written = await h.getFile();
    this.seen.set(local, { size: written.size, modified: written.lastModified });
  }

  private async removeFile(local: string): Promise<void> {
    const at = await this.dirOf(local.slice(ROOT.length + 1), false);
    try {
      if (at) await at.dir.removeEntry(at.name);
    } catch (e) {
      if ((e as DOMException).name !== "NotFoundError") throw e;
    }
    this.seen.delete(local);
  }

  /**
   * 外部で変更されたファイルを再スキャンして通知する。all=false ならシナリオと設定のみを対象とするため軽量に高頻度で実行できる。
   * 変更通知を受けた Studio 画面は、開いているファイルのマージ・同期を行う（デスクトップ版のファイルウォッチャーと同等）。
   */
  rescan(all: boolean): Promise<number> {
    return this.serial(() => this.scan(all));
  }

  private async scan(all: boolean): Promise<number> {
    if (FolderWorkspace.mounted !== this) return 0;
    try {
      await this.writePending();
    } catch {
      // 未保存の競合や書込失敗があるファイルは pending に残して保護しつつ、他ファイルの外部変更検出を継続する。
      if (FolderWorkspace.mounted !== this) return 0;
    }
    const found = await this.walk(this.root, "", all);
    // 読み込み途中の台本を同期 API に見せない。読み取りに失敗したときも
    // seen と VFS のどちらも進めず、次回のスキャンで同じ変更を検出する。
    const changed: { local: string; meta: Seen; data: Uint8Array | null; event: RemoteEvent }[] = [];
    for (const [rel, f] of found) {
      const local = `${ROOT}/${rel}`;
      if (this.pending.has(local)) continue;
      const was = this.seen.get(local);
      if (was && was.size === f.size && was.modified === f.modified) continue;
      changed.push({ local, meta: f, data: null, event: was ? "change" : "add" });
    }
    const eager = changed.filter(({ local, meta }) => this.isEager(local.slice(ROOT.length + 1), meta.size));
    await readMany(eager, async (item) => { item.data = await this.read(item.local); });
    if (FolderWorkspace.mounted !== this) return 0;
    const events: [RemoteEvent, string][] = [];
    for (const { local, meta, data, event } of changed) {
      if (this.pending.has(local)) continue;
      this.seen.set(local, meta);
      vfsPut(local, { data, sha: null, size: meta.size, mtimeMs: meta.modified, origin: local });
      events.push([event, local]);
    }
    for (const [local] of vfsEntries()) {
      if (!local.startsWith(`${ROOT}/`) || this.pending.has(local)) continue;
      const rel = local.slice(ROOT.length + 1);
      if (found.has(rel) || !this.seen.has(local)) continue;
      if (!all && !this.inLightScan(rel)) continue;
      this.seen.delete(local);
      vfsDrop(local);
      events.push(["unlink", local]);
    }
    for (const [event, path] of events) this.onRemoteChange?.(event, path);
    return events.length;
  }
}

export async function restoreSavedFolder(
  mount: (folder: FolderWorkspace) => Promise<void>,
): Promise<{ folder: FolderWorkspace | null; waitingFolder: string | null }> {
  const id = await kvGet<string>(CURRENT_KEY);
  if (id !== LOCAL_ID && id !== "sample-ja" && id !== "sample-en") return { folder: null, waitingFolder: null };
  const saved = id === LOCAL_ID ? await savedFolder() : null;
  if (id === LOCAL_ID && saved?.permission !== "granted") return { folder: null, waitingFolder: saved?.handle.name ?? null };
  let folder: FolderWorkspace;
  try {
    folder = await FolderWorkspace.open(id === LOCAL_ID ? saved!.handle : await sampleDirectory(id), true, id);
  } catch (error) {
    console.warn("Could not restore the saved Studio folder", error);
    await FolderWorkspace.forget();
    return { folder: null, waitingFolder: saved?.handle.name ?? null };
  }
  await mount(folder);
  return { folder, waitingFolder: null };
}

/** NotFoundError（対象ファイルが既に削除されていた場合）のみ fallback 値に変換するエラーハンドラ。 */
function gone<T>(fallback: T): (e: unknown) => T {
  return (e) => {
    if ((e as DOMException).name === "NotFoundError") return fallback;
    throw e;
  };
}
