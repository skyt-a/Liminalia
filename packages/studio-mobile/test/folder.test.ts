import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, vfsGet, writeFileSync } from "../src/shims/vfs.ts";
import { FolderWorkspace, restoreSavedFolder } from "../src/sw/folder.ts";
import { FOLDER_KEY } from "../src/folder-key.ts";
import { ROOT } from "../src/sw/root.ts";

const memory = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../src/sw/db.ts", () => ({
  kvGet: async (k: string) => memory.get(k),
  kvSet: async (k: string, v: unknown) => void memory.set(k, v),
  kvDelete: async (k: string) => void memory.delete(k),
}));

/** File System Access API のインメモリモックディレクトリ実装。 */
class FakeDir {
  readonly kind = "directory";
  readonly dirs = new Map<string, FakeDir>();
  readonly files = new Map<string, FakeFile>();
  permission: PermissionState = "granted";
  constructor(readonly name: string) {}
  async *[Symbol.asyncIterator]() {
    for (const [n, d] of this.dirs) yield [n, d];
    for (const [n, f] of this.files) yield [n, f];
  }
  async getDirectoryHandle(name: string, o?: { create?: boolean }) {
    let d = this.dirs.get(name);
    if (!d) {
      if (!o?.create) throw new DOMException("no", "NotFoundError");
      d = new FakeDir(name);
      this.dirs.set(name, d);
    }
    return d;
  }
  async getFileHandle(name: string, o?: { create?: boolean }) {
    let f = this.files.get(name);
    if (!f) {
      if (!o?.create) throw new DOMException("no", "NotFoundError");
      f = new FakeFile(name, new Uint8Array());
      this.files.set(name, f);
    }
    return f;
  }
  async removeEntry(name: string) {
    if (!this.files.delete(name) && !this.dirs.delete(name)) throw new DOMException("no", "NotFoundError");
  }
  async isSameEntry(other: unknown) {
    return this === other;
  }
  async queryPermission() {
    return this.permission;
  }
  /** テストデータ投入・検証用ヘルパー。 */
  put(path: string, text: string): void {
    const parts = path.split("/");
    const name = parts.pop()!;
    let d: FakeDir = this;
    for (const p of parts) {
      if (!d.dirs.has(p)) d.dirs.set(p, new FakeDir(p));
      d = d.dirs.get(p)!;
    }
    const f = d.files.get(name);
    if (f) f.set(new TextEncoder().encode(text));
    else d.files.set(name, new FakeFile(name, new TextEncoder().encode(text)));
  }
  at(path: string): FakeFile | undefined {
    const parts = path.split("/");
    const name = parts.pop()!;
    let d: FakeDir | undefined = this;
    for (const p of parts) d = d?.dirs.get(p);
    return d?.files.get(name);
  }
  text(path: string): string | null {
    const f = this.at(path);
    return f ? new TextDecoder().decode(f.data) : null;
  }
}

let clock = 1000;

class FakeFile {
  readonly kind = "file";
  modified = ++clock;
  reads = 0;
  constructor(
    readonly name: string,
    public data: Uint8Array,
  ) {}
  set(data: Uint8Array): void {
    this.data = data;
    this.modified = ++clock;
  }
  async getFile() {
    const self = this;
    return { size: this.data.length, lastModified: this.modified, async arrayBuffer() { self.reads++; return self.data.slice().buffer; } };
  }
  async createWritable() {
    return {
      write: async (chunk: Uint8Array | { arrayBuffer(): Promise<ArrayBuffer> }) => {
        this.set(chunk instanceof Uint8Array ? chunk : new Uint8Array(await chunk.arrayBuffer()));
      },
      close: async () => undefined,
    };
  }
}

function project(): FakeDir {
  const root = new FakeDir("novel");
  root.put("liminalia.json", JSON.stringify({ id: "a", title: "A", entry: "start" }));
  root.put("scenario/start.lim", "一行目\n");
  root.put("assets/backgrounds/a.png", "PNG");
  root.put(".liminalia/studio.json", '{"reviewer":"me"}');
  root.put("node_modules/x/index.js", "x");
  root.put(".git/HEAD", "ref");
  root.put("plugins/p/package.json", "{}");
  return root;
}

const open = (root: FakeDir) => FolderWorkspace.open(root as unknown as FileSystemDirectoryHandle);
const read = (p: string) => readFileSync(`${ROOT}/${p}`, "utf8") as unknown as string;

beforeEach(() => memory.clear());

describe("PC のフォルダの作業場", () => {
  it("作品でないフォルダは断る", async () => {
    await expect(open(new FakeDir("other"))).rejects.toThrow(/liminalia\.json/);
  });

  it("SW 復帰は同じフォルダだけ引き継ぎ、選び直したら同じ作品でも新しい回にする", async () => {
    const first = project();
    const session = (await open(first)).session;
    const resumed = await restoreSavedFolder(async () => undefined);
    expect(resumed.folder?.session).toBe(session);
    expect((await open(first)).session).not.toBe(session);
  });

  it("選択中に SW が再起動しても、同名の別フォルダへ前のセッションを引き継がない", async () => {
    const session = (await open(project())).session;
    memory.set(FOLDER_KEY, project());
    const resumed = await restoreSavedFolder(async () => undefined);
    expect(resumed.folder?.session).toBeTruthy();
    expect(resumed.folder?.session).not.toBe(session);
  });

  it("同じフォルダへ戻ったと確認できる間だけ控えを引き継ぐ", async () => {
    const root = project();
    const first = await open(root);
    const resumed = await restoreSavedFolder(async () => undefined);
    expect(resumed.folder?.draftScope).toBe(first.draftScope);
    const reopened = await open(root);
    expect(reopened.session).not.toBe(first.session);
    expect(reopened.draftScope).toBe(first.draftScope);
    const other = await open(project());
    expect(other.draftScope).not.toBe(first.draftScope);
    expect((await open(root)).draftScope).not.toBe(other.draftScope);
  });

  it("古い文字列の記録や照合できないハンドルなら、新しい回として開く", async () => {
    const original = project();
    const first = await open(original);
    memory.set("folder-session", first.session);
    const second = await restoreSavedFolder(async () => undefined);
    expect(second.folder?.session).not.toBe(first.session);
    vi.spyOn(original, "isSameEntry").mockRejectedValueOnce(new Error("unavailable"));
    const third = await restoreSavedFolder(async () => undefined);
    expect(third.folder?.session).toBeTruthy();
    expect(third.folder?.session).not.toBe(second.folder?.session);
  });

  it("再起動後に戻せないフォルダを選び直せる", async () => {
    const invalid = new FakeDir("other");
    memory.set("current", "local");
    memory.set(FOLDER_KEY, invalid);
    const mount = vi.fn(async () => undefined);

    const restored = await restoreSavedFolder(mount);

    expect(restored).toEqual({ folder: null, waitingFolder: "other" });
    expect(memory.has("current")).toBe(false);
    expect(memory.get(FOLDER_KEY)).toBe(invalid);
    expect(mount).not.toHaveBeenCalled();

    const selected = project();
    memory.set(FOLDER_KEY, selected);
    const reopened = await FolderWorkspace.open(selected as unknown as FileSystemDirectoryHandle);
    expect(reopened.name).toBe("novel");
    expect(read("scenario/start.lim")).toBe("一行目\n");
    expect(memory.get("current")).toBe("local");
  });

  it("有効なフォルダは再起動後に復元してマウントする", async () => {
    const root = project();
    memory.set("current", "local");
    memory.set(FOLDER_KEY, root);
    const mount = vi.fn(async () => undefined);

    const restored = await restoreSavedFolder(mount);

    expect(restored.folder?.name).toBe("novel");
    expect(restored.waitingFolder).toBeNull();
    expect(mount).toHaveBeenCalledWith(restored.folder);
    expect(memory.get("current")).toBe("local");
  });

  it("権限のない保存済みフォルダはページに選び直してもらう", async () => {
    const root = new FakeDir("novel");
    root.permission = "prompt";
    memory.set("current", "local");
    memory.set(FOLDER_KEY, root);
    const mount = vi.fn(async () => undefined);

    const restored = await restoreSavedFolder(mount);

    expect(restored).toEqual({ folder: null, waitingFolder: "novel" });
    expect(mount).not.toHaveBeenCalled();
    expect(memory.get("current")).toBe("local");
  });

  it("backend のマウント失敗はフォルダ復元失敗として扱わない", async () => {
    const root = project();
    memory.set("current", "local");
    memory.set(FOLDER_KEY, root);

    await expect(restoreSavedFolder(async () => { throw new Error("backend failed"); })).rejects.toThrow("backend failed");
    expect(memory.get("current")).toBe("local");
  });

  it("台本と覚え書きは開くときに読み、素材は読まない。node_modules と .git は広げない", async () => {
    const root = project();
    await open(root);
    expect(read("scenario/start.lim")).toBe("一行目\n");
    expect(read(".liminalia/studio.json")).toContain("reviewer");
    expect(root.at("assets/backgrounds/a.png")!.reads).toBe(0);
    expect(() => read("assets/backgrounds/a.png")).toThrow(/ENOTLOADED/);
    expect(existsSync(`${ROOT}/node_modules`)).toBe(false);
    expect(existsSync(`${ROOT}/.git`)).toBe(false);
  });

  it("書いたものは flush でフォルダへ届く。.liminalia も書く", async () => {
    const root = project();
    const ws = await open(root);
    writeFileSync(`${ROOT}/scenario/start.lim`, "直した\n");
    writeFileSync(`${ROOT}/scenario/sub/new.lim`, "新しい\n");
    writeFileSync(`${ROOT}/.liminalia/history/start/1.lim`, "前の版");
    expect(root.text("scenario/start.lim")).toBe("一行目\n");
    await ws.flush();
    expect(root.text("scenario/start.lim")).toBe("直した\n");
    expect(root.text("scenario/sub/new.lim")).toBe("新しい\n");
    expect(root.text(".liminalia/history/start/1.lim")).toBe("前の版");
  });

  it("読んでいない素材を動かしても中身を失わない", async () => {
    const root = project();
    const ws = await open(root);
    renameSync(`${ROOT}/assets/backgrounds/a.png`, `${ROOT}/assets/backgrounds/sub/b.png`);
    expect(new TextDecoder().decode((await ws.bytes(`${ROOT}/assets/backgrounds/sub/b.png`))!)).toBe("PNG");
    await ws.flush();
    expect(root.text("assets/backgrounds/sub/b.png")).toBe("PNG");
    expect(root.at("assets/backgrounds/a.png")).toBeUndefined();
  });

  it("読む前に動かして flush しても写せる", async () => {
    const root = project();
    const ws = await open(root);
    renameSync(`${ROOT}/assets/backgrounds/a.png`, `${ROOT}/assets/c.png`);
    await ws.flush();
    expect(root.text("assets/c.png")).toBe("PNG");
    expect(vfsGet(`${ROOT}/assets/c.png`)?.origin).toBe(`${ROOT}/assets/c.png`);
    expect(new TextDecoder().decode((await ws.bytes(`${ROOT}/assets/c.png`))!)).toBe("PNG");
  });

  it("消すと消える。一時ファイルは残らない", async () => {
    const root = project();
    const ws = await open(root);
    rmSync(`${ROOT}/scenario/start.lim`);
    writeFileSync(`${ROOT}/scenario/.tmp`, "一時");
    renameSync(`${ROOT}/scenario/.tmp`, `${ROOT}/scenario/kept.lim`);
    await ws.flush();
    expect(root.at("scenario/start.lim")).toBeUndefined();
    expect(root.at("scenario/.tmp")).toBeUndefined();
    expect(root.text("scenario/kept.lim")).toBe("一時");
  });

  it("書き込みに失敗したら投げ、次の flush で書き直す", async () => {
    const root = project();
    const ws = await open(root);
    const file = root.at("scenario/start.lim")!;
    const real = file.createWritable.bind(file);
    file.createWritable = async () => {
      throw new DOMException("disk", "NoModificationAllowedError");
    };
    writeFileSync(`${ROOT}/scenario/start.lim`, "残す\n");
    await expect(ws.flush()).rejects.toThrow();
    file.createWritable = real;
    await ws.flush();
    expect(root.text("scenario/start.lim")).toBe("残す\n");
  });

  it("保存の再試行で外部編集を上書きしない", async () => {
    const root = project();
    const ws = await open(root);
    const file = root.at("scenario/start.lim")!;
    const writable = file.createWritable.bind(file);
    file.createWritable = async () => { throw new DOMException("disk", "NoModificationAllowedError"); };
    writeFileSync(`${ROOT}/scenario/start.lim`, "ブラウザの編集\n");
    await expect(ws.flush()).rejects.toThrow();
    file.createWritable = writable;
    root.put("scenario/start.lim", "外部の編集\n");
    await expect(ws.flush()).rejects.toThrow(/外部で変更/);
    expect(root.text("scenario/start.lim")).toBe("外部の編集\n");
    expect(readFileSync(`${ROOT}/scenario/start.lim`, "utf8")).toBe("ブラウザの編集\n");
  });

  it("再スキャンの途中で同期読み取りをしても確定済みの本文が見え、失敗は再試行できる", async () => {
    const root = project();
    const ws = await open(root);
    root.put("scenario/start.lim", "変更中");
    const file = root.at("scenario/start.lim")!;
    const get = file.getFile.bind(file);
    let during = "";
    vi.spyOn(file, "getFile").mockImplementationOnce(get).mockImplementationOnce(async () => {
      during = read("scenario/start.lim");
      throw new Error("read failed");
    });
    await expect(ws.rescan(false)).rejects.toThrow("read failed");
    expect(during).toBe("一行目\n");
    expect(read("scenario/start.lim")).toBe(during);
    expect(await ws.rescan(false)).toBe(1);
    expect(read("scenario/start.lim")).toBe("変更中");
    ws.disconnect();
    expect(vfsGet(ROOT + "/scenario/start.lim")).toBeFalsy();
  });

  it("外部変更を読み込む間に作品を切り替えても、前の作品の台本は反映しない", async () => {
    const root = project();
    const ws = await open(root);
    root.put("scenario/start.lim", "前の作品の変更");
    const file = root.at("scenario/start.lim")!;
    const get = file.getFile.bind(file);
    vi.spyOn(file, "getFile").mockImplementationOnce(get).mockImplementationOnce(async () => {
      const next = project();
      next.put("scenario/start.lim", "別の作品");
      await open(next);
      return get();
    });
    expect(await ws.rescan(false)).toBe(0);
    expect(read("scenario/start.lim")).toBe("別の作品");
  });

  it("ほかで変わった台本を読み直して知らせる。自分の書き込みは知らせない", async () => {
    const root = project();
    const ws = await open(root);
    const events: string[] = [];
    ws.onRemoteChange = (ev, p) => events.push(`${ev} ${p.slice(ROOT.length + 1)} ${existsSync(p) ? read(p.slice(ROOT.length + 1)).length : "-"}`);
    writeFileSync(`${ROOT}/scenario/start.lim`, "自分\n");
    await ws.flush();
    expect(await ws.rescan(false)).toBe(0);
    root.put("scenario/start.lim", "AI が直した\n");
    root.put("scenario/ai.lim", "AI\n");
    await ws.rescan(false);
    expect(read("scenario/start.lim")).toBe("AI が直した\n");
    expect(events.sort()).toEqual([`add scenario/ai.lim 2`.replace("2", String("AI\n".length)), `change scenario/start.lim ${"AI が直した\n".length}`]);
  });

  it("軽い見直しでは、見ていない場所のファイルを消えたことにしない", async () => {
    const root = project();
    const ws = await open(root);
    const events: string[] = [];
    ws.onRemoteChange = (ev, p) => events.push(`${ev} ${p}`);
    expect(await ws.rescan(false)).toBe(0);
    expect(events).toEqual([]);
    expect(read(".liminalia/studio.json")).toContain("reviewer");
    expect(readdirSync(`${ROOT}/plugins/p`)).toEqual(["package.json"]);
    expect(existsSync(`${ROOT}/assets/backgrounds/a.png`)).toBe(true);
  });

  it("全部の見直しで、素材の増減とほかで消した台本に気づく", async () => {
    const root = project();
    const ws = await open(root);
    const events: string[] = [];
    ws.onRemoteChange = (ev, p) => events.push(`${ev} ${p.slice(ROOT.length + 1)}`);
    root.put("assets/backgrounds/new.png", "N");
    await root.dirs.get("scenario")!.removeEntry("start.lim");
    await ws.rescan(true);
    expect(events.sort()).toEqual(["add assets/backgrounds/new.png", "unlink scenario/start.lim"]);
    expect(existsSync(`${ROOT}/scenario/start.lim`)).toBe(false);
    expect(root.at("assets/backgrounds/new.png")!.reads).toBe(0);
  });
});

describe("多数の素材と作業場の切り替え", () => {
  it("同じ素材の同時読み出しを共有し、動画配信だけでは同期用 VFS に取り込まない", async () => {
    const root = project();
    const ws = await open(root);
    const path = ROOT + "/assets/backgrounds/a.png";
    const source = root.at("assets/backgrounds/a.png")!;
    const file = await ws.responseBody(path);
    expect(file).toHaveProperty("size", 3);
    expect(vfsGet(path)?.data).toBeNull();
    expect(source.reads).toBe(0);
    expect(root.at("liminalia.json")!.reads).toBe(1);
    const results = await Promise.all(Array.from({ length: 16 }, () => ws.bytes(path)));
    expect(source.reads).toBe(1);
    expect(results.every((v) => v === results[0])).toBe(true);
    writeFileSync(path, "new");
    expect(await ws.responseBody(path)).toEqual(new TextEncoder().encode("new"));
    await ws.flush();
  });

  it("新しいフォルダを開いた後で古い監視が別作品の変更を拾わない", async () => {
    const before = project();
    const first = await open(before);
    await expect(open(new FakeDir("invalid"))).rejects.toThrow(/liminalia\.json/);
    expect(read("scenario/start.lim")).toBe("一行目\n");
    const next = project();
    const current = await open(next);
    writeFileSync(ROOT + "/scenario/start.lim", "新しい作品");
    await first.flush();
    expect(before.text("scenario/start.lim")).toBe("一行目\n");
    await current.flush();
    expect(next.text("scenario/start.lim")).toBe("新しい作品");
  });

  it("フォルダ内の件数が増えてもメタデータを同時に調べる数には上限がある", async () => {
    const root = project();
    let pending = 0;
    let peak = 0;
    for (let i = 0; i < 150; i++) {
      const path = "assets/voice/" + i + ".ogg";
      root.put(path, "audio");
      const f = root.at(path)!;
      const get = f.getFile.bind(f);
      f.getFile = async () => {
        peak = Math.max(peak, ++pending);
        const result = await get();
        pending--;
        return result;
      };
    }
    await open(root);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(16);
    expect(readdirSync(ROOT + "/assets/voice")).toHaveLength(150);
  });

});

describe("フォルダ保存の再試行と外部変更", () => {
  it("1 件目の書き込み中に 2 件目が外部編集された場合、2 件目を上書きせず中止する", async () => {
    const root = project();
    root.put("scenario/second.lim", "二本目\n");
    const ws = await open(root);
    const first = root.at("scenario/start.lim")!;
    const real = first.createWritable.bind(first);
    first.createWritable = async () => {
      // 1 件目の書き込み開始時点で、2 件目が外部エディタによって更新される
      root.put("scenario/second.lim", "外部が書き換えた二本目\n");
      return real();
    };
    writeFileSync(`${ROOT}/scenario/start.lim`, "ブラウザの一本目\n");
    writeFileSync(`${ROOT}/scenario/second.lim`, "ブラウザの二本目\n");
    await expect(ws.flush()).rejects.toThrow(/外部で変更/);
    expect(root.text("scenario/start.lim")).toBe("ブラウザの一本目\n");
    expect(root.text("scenario/second.lim")).toBe("外部が書き換えた二本目\n");
  });

  it("複数ファイル書き込みの 2 件目で失敗したとき、すでに成功した 1 件目は pending に残さず再書き込みしない", async () => {
    const root = project();
    root.put("scenario/second.lim", "二本目\n");
    const ws = await open(root);
    const first = root.at("scenario/start.lim")!;
    const second = root.at("scenario/second.lim")!;
    let firstWrites = 0;
    const realFirst = first.createWritable.bind(first);
    first.createWritable = async () => {
      firstWrites++;
      return realFirst();
    };
    const realSecond = second.createWritable.bind(second);
    second.createWritable = async () => {
      throw new DOMException("disk", "NoModificationAllowedError");
    };
    writeFileSync(`${ROOT}/scenario/start.lim`, "一本目更新\n");
    writeFileSync(`${ROOT}/scenario/second.lim`, "二本目更新\n");
    await expect(ws.flush()).rejects.toThrow();
    expect(firstWrites).toBe(1);

    // 1 件目がその後外部編集されても、1 件目はすでにフラッシュ済みなので 2 件目の再試行を妨げない
    second.createWritable = realSecond;
    root.put("scenario/start.lim", "一本目の外部編集\n");
    await ws.flush();
    expect(firstWrites).toBe(1);
    expect(root.text("scenario/start.lim")).toBe("一本目の外部編集\n");
    expect(root.text("scenario/second.lim")).toBe("二本目更新\n");
  });

  it("未保存変更が外部変更と競合したあとも、競合ファイルを保護したまま他ファイルの rescan を継続できる", async () => {
    const root = project();
    root.put("scenario/other.lim", "他ファイル\n");
    const ws = await open(root);
    const start = root.at("scenario/start.lim")!;
    const real = start.createWritable.bind(start);
    start.createWritable = async () => { throw new DOMException("disk", "NoModificationAllowedError"); };
    writeFileSync(`${ROOT}/scenario/start.lim`, "ブラウザ未保存\n");
    await expect(ws.flush()).rejects.toThrow();
    start.createWritable = real;

    root.put("scenario/start.lim", "外部編集\n");
    root.put("scenario/other.lim", "他ファイルの外部更新\n");
    await expect(ws.flush()).rejects.toThrow(/外部で変更/);

    // rescan は競合した start.lim の未保存原稿・外部編集を壊さず、other.lim の更新を検出できること
    expect(await ws.rescan(false)).toBe(1);
    expect(read("scenario/other.lim")).toBe("他ファイルの外部更新\n");
    expect(read("scenario/start.lim")).toBe("ブラウザ未保存\n");
    expect(root.text("scenario/start.lim")).toBe("外部編集\n");
  });

  it("未フラッシュの pending を持つ旧ワークスペースが別ワークスペースに置き換わった後の flush は黙って成功せずエラーにする", async () => {
    const firstRoot = project();
    const first = await open(firstRoot);
    writeFileSync(`${ROOT}/scenario/start.lim`, "未保存の編集\n");
    const secondRoot = project();
    await open(secondRoot);
    await expect(first.flush()).rejects.toThrow(/開いているプロジェクトが変わりました/);
    expect(firstRoot.text("scenario/start.lim")).toBe("一行目\n");
  });
});

describe("改名時の原稿保全", () => {
  it("リネーム先の保存成功が確定するまで、移動元の削除を実行しない（上書き編集やチェーンリネームを含む）", async () => {
    const root = project();
    const ws = await open(root);
    // すでに読み込み済みのファイルをリネームし、さらにリネーム先を編集する
    renameSync(`${ROOT}/scenario/start.lim`, `${ROOT}/scenario/moved.lim`);
    writeFileSync(`${ROOT}/scenario/moved.lim`, "リネーム先の新本文\n");

    // 移動先への書き込みを失敗させる（ディレクトリ getFileHandle で moved.lim のみ拒否）
    const scenarioDir = root.dirs.get("scenario")!;
    const origGetFile = scenarioDir.getFileHandle.bind(scenarioDir);
    let failMoved = true;
    scenarioDir.getFileHandle = async (name: string, o?: { create?: boolean }) => {
      if (failMoved && name === "moved.lim" && o?.create) {
        throw new DOMException("disk full", "QuotaExceededError");
      }
      return origGetFile(name, o);
    };

    await expect(ws.flush()).rejects.toThrow();
    // 移動先の保存が確定していないため、移動元 start.lim はディスクから削除されてはならない
    expect(root.text("scenario/start.lim")).toBe("一行目\n");
    expect(root.at("scenario/moved.lim")).toBeUndefined();

    // 移動先の保存が可能になったら、保存成功後に初めて移動元を削除する
    failMoved = false;
    await ws.flush();
    expect(root.text("scenario/moved.lim")).toBe("リネーム先の新本文\n");
    expect(root.at("scenario/start.lim")).toBeUndefined();

    // チェーンリネーム（moved.lim -> mid.lim -> final.lim）でも final.lim の保存失敗時に moved.lim を削除しない
    renameSync(`${ROOT}/scenario/moved.lim`, `${ROOT}/scenario/mid.lim`);
    renameSync(`${ROOT}/scenario/mid.lim`, `${ROOT}/scenario/final.lim`);
    let failFinal = true;
    scenarioDir.getFileHandle = async (name: string, o?: { create?: boolean }) => {
      if (failFinal && name === "final.lim" && o?.create) {
        throw new DOMException("disk full", "QuotaExceededError");
      }
      return origGetFile(name, o);
    };
    await expect(ws.flush()).rejects.toThrow();
    expect(root.text("scenario/moved.lim")).toBe("リネーム先の新本文\n");
    expect(root.at("scenario/final.lim")).toBeUndefined();

    failFinal = false;
    await ws.flush();
    expect(root.text("scenario/final.lim")).toBe("リネーム先の新本文\n");
    expect(root.at("scenario/moved.lim")).toBeUndefined();
  });

  it("未保存の編集を伴うリネームで移動先が競合しても移動元を削除しない", async () => {
    const path = "scenario/start.lim";
    const local = ROOT + "/" + path;
    const root = project();
    const ws = await open(root);
    writeFileSync(local, "ブラウザ版");
    renameSync(local, ROOT + "/scenario/next.lim");
    root.put("scenario/next.lim", "外部版");
    await expect(ws.flush()).rejects.toThrow(/外部で変更/);
    expect(root.text("scenario/next.lim")).toBe("外部版");
    expect(root.text(path)).toBe("一行目\n");
  });

  it("シナリオの改名で保存先が競合した場合、元の原稿をディスクに残す", async () => {
    const root = project();
    const ws = await open(root);
    const src = "scenario/start.lim";
    const dest = "scenario/after.lim";
    // manage.ts の新ファイル作成、旧ファイル削除の順序を VFS 上で再現する。
    writeFileSync(ROOT + "/scenario/staged.tmp", read(src));
    renameSync(ROOT + "/scenario/staged.tmp", ROOT + "/" + dest);
    rmSync(ROOT + "/" + src);
    root.put(dest, "外部で作成した原稿");
    await expect(ws.flush()).rejects.toThrow(/外部で変更/);
    expect(root.text(dest)).toBe("外部で作成した原稿");
    expect(root.text(src)).toBe("一行目\n");
  });
});
