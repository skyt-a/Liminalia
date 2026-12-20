import { describe, expect, it, vi } from "vitest";
import type { FileText, WriteRequest } from "../src/protocol.ts";
import type { Api, WriteOutcome } from "../src/client/api.ts";
import { FileSync, SAVE_DELAY, type SaveStatus, type SyncHost } from "../src/client/sync.ts";
import { fuzzyScore } from "../src/client/panes/overlays.tsx";
import { UnsavedBackups } from "../src/client/unsaved-backup.ts";
import type { Resolution } from "../src/client/model/merge3.ts";

/** ディスク保存を模倣するテスト用ヘルパー。ハッシュはテキスト長と内容から簡易生成する。 */
function fakeDisk(initial: string) {
  const disk = { text: initial, writes: [] as WriteRequest[] };
  const hash = (t: string) => `h:${t.length}:${t}`;
  const api = {
    async file(file: string): Promise<FileText> {
      return { file, text: disk.text, hash: hash(disk.text) };
    },
    async write(req: WriteRequest): Promise<WriteOutcome> {
      disk.writes.push(req);
      if (req.baseHash !== hash(disk.text)) return { ok: false, conflict: { file: req.file, current: { file: req.file, text: disk.text, hash: hash(disk.text) } } };
      disk.text = req.text;
      return { ok: true, result: { file: req.file, hash: hash(req.text), diagnostics: [], history: null } };
    },
  } as unknown as Api;
  return { disk, api, hash };
}

function fakeEditor(initial: string, resolutions: Resolution[] = []) {
  const ed = { text: initial, statuses: [] as SaveStatus[], locked: false };
  const host: SyncHost = {
    text: () => ed.text,
    apply: (t) => void (ed.text = t),
    lock: (l) => void (ed.locked = l),
    status: (s) => void ed.statuses.push(s),
    saved: () => {},
    resolve: async () => resolutions,
  };
  return { ed, host };
}

describe("自動保存と合わせ直し", () => {
  it("打鍵が止まって約 1 秒で書く", async () => {
    vi.useFakeTimers();
    const { disk, api, hash } = fakeDisk("一\n二");
    const { ed, host } = fakeEditor("一\n二");
    const sync = new FileSync(api, { file: "a", text: disk.text, hash: hash(disk.text) }, host);
    ed.text = "一\n二\n三";
    sync.edited();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY - 100);
    expect(disk.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(disk.text).toBe("一\n二\n三");
    expect(ed.statuses.at(-1)).toBe("saved");
    vi.useRealTimers();
  });

  it("409 なら重ならない変更を合わせて書き直す", async () => {
    const { disk, api, hash } = fakeDisk("一\n二\n三");
    const { ed, host } = fakeEditor("一\n二\n三");
    const sync = new FileSync(api, { file: "a", text: disk.text, hash: hash(disk.text) }, host);
    disk.text = "一\n二\n三\n四";
    ed.text = "壱\n二\n三";
    await sync.flush();
    expect(disk.text).toBe("壱\n二\n三\n四");
    expect(ed.text).toBe("壱\n二\n三\n四");
    expect(ed.statuses.at(-1)).toBe("external");
  });

  it("重なったら選ばせ、そのあいだの flush は拒否する", async () => {
    const { disk, api, hash } = fakeDisk("一\n二");
    let release!: (r: Resolution[]) => void;
    const { ed, host } = fakeEditor("一\n二");
    host.resolve = () => new Promise((r) => (release = r));
    const sync = new FileSync(api, { file: "a", text: disk.text, hash: hash(disk.text) }, host);
    disk.text = "一\nに";
    ed.text = "一\n2";
    const first = sync.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.blocked).toBe(true);
    expect(ed.locked).toBe(true);
    await expect(sync.flush()).rejects.toThrow("conflict");
    release(["theirs"]);
    await first;
    expect(disk.text).toBe("一\nに");
    expect(ed.locked).toBe(false);
  });

  it("編集していなければ外の変更を静かに読み直す", async () => {
    const { disk, api, hash } = fakeDisk("一");
    const { ed, host } = fakeEditor("一");
    const sync = new FileSync(api, { file: "a", text: disk.text, hash: hash(disk.text) }, host);
    disk.text = "いち";
    await sync.externalChange(hash(disk.text));
    expect(ed.text).toBe("いち");
    expect(disk.writes).toHaveLength(0);
    expect(ed.statuses.at(-1)).toBe("external");
  });

  it("離れる前に止める変更: 保存していない・保存に失敗した・競合しているときだけ", async () => {
    const { disk, api, hash } = fakeDisk("一\n二");
    const { ed, host } = fakeEditor("一\n二");
    let release!: (r: Resolution[]) => void;
    host.resolve = () => new Promise((r) => (release = r));
    let fail = false;
    const write = api.write.bind(api);
    api.write = async (req) => {
      if (fail) throw new Error("つながらない");
      return write(req);
    };
    const sync = new FileSync(api, { file: "a", text: disk.text, hash: hash(disk.text) }, host);
    expect(sync.unsaved).toBe(false);
    ed.text = "一\n二\n三";
    sync.edited();
    expect(sync.unsaved).toBe(true);
    await sync.flush();
    expect(sync.unsaved).toBe(false);
    // 保存 API が失敗した場合は unsaved のまま例外を送出する
    fail = true;
    ed.text = "一\n二\n三\n四";
    await expect(sync.flush()).rejects.toThrow();
    expect(sync.status).toBe("error");
    expect(sync.unsaved).toBe(true);
    fail = false;
    await sync.flush();
    expect(sync.unsaved).toBe(false);
    // 外部変更との競合解決待ちの間は flush が保留される
    disk.text = "一\nに\n三\n四";
    ed.text = "一\n2\n三\n四";
    const pending = sync.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.status).toBe("conflict");
    expect(sync.unsaved).toBe(true);
    release(["ours"]);
    await pending;
    expect(sync.unsaved).toBe(false);
    sync.dispose();
  });

  it.each(["編集済み", "編集済み、さらに追記", "元"])("実フォルダの保存失敗後、Worker の再試行と編集中の本文を重ねない（%s）", async (next) => {
    const { disk, api, hash } = fakeDisk("元");
    const { ed, host } = fakeEditor("編集済み");
    const backup = vi.fn();
    const failure = vi.fn();
    const resolve = vi.fn(async () => []);
    const sync = new FileSync(api, await api.file("a"), { ...host, backupBeforeWrite: true, backup, failure, resolve });
    const write = api.write.bind(api);
    api.write = async () => {
      expect(backup).toHaveBeenLastCalledWith("編集済み", hash("元"));
      throw new Error("507");
    };
    try {
      await expect(sync.flush()).rejects.toThrow("507");
      expect(sync.unsaved).toBe(true);
      expect(backup).not.toHaveBeenCalledWith(null, expect.anything());
      // 先に Worker が再保存したため、次の PUT は保存前のハッシュと一致せず 409 になる。
      disk.text = "編集済み";
      ed.text = next;
      sync.edited();
      api.write = write;
      await sync.flush();
      expect(resolve).not.toHaveBeenCalled();
      expect(disk.text).toBe(next);
      expect(ed.text).toBe(next);
      expect(sync.unsaved).toBe(false);
      expect(failure).toHaveBeenLastCalledWith(null);
      expect(backup).toHaveBeenLastCalledWith(null, hash(next));
    } finally {
      sync.dispose();
    }
  });

  it("保存できないあいだは書けなかった内容をバックアップに渡し、理由を知らせ、保存できたら消す", async () => {
    vi.useFakeTimers();
    const { disk, api, hash } = fakeDisk("一");
    const { ed, host } = fakeEditor("一");
    const backups: (string | null)[] = [];
    const failures: unknown[] = [];
    host.backup = (text) => void backups.push(text);
    host.failure = (e) => void failures.push(e);
    const write = api.write.bind(api);
    let down = true;
    api.write = async (req) => {
      if (down) throw new TypeError("Failed to fetch");
      return write(req);
    };
    const sync = new FileSync(api, { file: "a", text: disk.text, hash: hash(disk.text) }, host);
    ed.text = "一\n二";
    sync.edited();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY + 10);
    expect(sync.status).toBe("error");
    expect(backups).toEqual(["一\n二"]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBeInstanceOf(TypeError);
    // オフライン中に編集を続けた場合も、リトライごとに最新内容でローカルバックアップを更新する
    ed.text = "一\n二\n三";
    sync.edited();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY + 10);
    expect(backups.at(-1)).toBe("一\n二\n三");
    // 通信復旧後に保存が完了すると、エラー状態とローカルバックアップがクリアされる
    down = false;
    await vi.advanceTimersByTimeAsync(SAVE_DELAY * 3 + 10);
    expect(disk.text).toBe("一\n二\n三");
    expect(failures.at(-1)).toBeNull();
    expect(backups.at(-1)).toBeNull();
    expect(sync.status).toBe("saved");
    sync.dispose();
    vi.useRealTimers();
  });

  it.each([true, false])("書き込み中の追記も最新の保存済み内容を基準に復元できる（保存成功 %s）", async (ok) => {
    const { api, hash } = fakeDisk("元");
    const { ed, host } = fakeEditor("変更");
    const backup = vi.fn();
    host.backup = backup;
    const sync = new FileSync(api, { file: "a", text: "元", hash: hash("元") }, host);
    const write = api.write.bind(api);
    api.write = async (req) => {
      if (!ok) throw new Error("offline");
      return write(req);
    };
    try {
      const pending = sync.flush();
      ed.text = "変更と追記";
      sync.edited();
      if (ok) await pending;
      else await expect(pending).rejects.toThrow("offline");
      expect(backup).toHaveBeenLastCalledWith(ed.text, hash(ok ? "変更" : "元"));
      api.write = write;
      await sync.flush();
      expect(backup).toHaveBeenLastCalledWith(null, hash(ed.text));
    } finally {
      sync.dispose();
    }
  });

  it("dispose 後に遅延した externalChange が返っても、エディタ上書きや保存を行わない", async () => {
    let resolveFile!: (v: { file: string; text: string; hash: string }) => void;
    const writes: unknown[] = [];
    const applied: string[] = [];
    const api = {
      file: () =>
        new Promise<{ file: string; text: string; hash: string }>((r) => {
          resolveFile = r;
        }),
      write: async (req: unknown) => {
        writes.push(req);
        return { ok: true as const, result: { hash: "h3", diagnostics: [] } };
      },
    };
    let currentText = "A";
    const sync = new FileSync(api as never, { file: "a", text: "A", hash: "h1" }, {
      text: () => currentText,
      apply: (t) => {
        applied.push(t);
        currentText = t;
      },
      lock: () => undefined,
      status: () => undefined,
      saved: () => undefined,
      resolve: async () => [],
    });
    const pending = sync.externalChange("h2");
    // 外部変更の取得完了前に別ファイル B へ切り替わって dispose されたケース
    sync.dispose();
    currentText = "B";
    resolveFile({ file: "a", text: "A\nexternal", hash: "h2" });
    await pending;
    expect(applied).toEqual([]);
    expect(writes).toEqual([]);
    expect(currentText).toBe("B");
  });
});

describe("保存できなかった変更のバックアップ", () => {
  it("プロジェクトとファイルごとに残し、読み、消す", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    };
    const a = new UnsavedBackups("game_a", storage);
    const b = new UnsavedBackups("game_b", storage);
    a.save("start", "本文", "h1");
    a.save("part/two", "二", "h2");
    b.save("start", "別の作品", "h3");
    expect(a.load("start")).toMatchObject({ text: "本文", baseHash: "h1" });
    expect(a.files()).toEqual(["part/two", "start"]);
    expect(b.files()).toEqual(["start"]);
    a.clear("start");
    expect(a.load("start")).toBeNull();
    expect(b.load("start")?.text).toBe("別の作品");
    // 破損した JSON エントリは無視して null を返す
    store.set("liminalia.studio.unsaved:game_a:bad", "{");
    expect(a.load("bad")).toBeNull();
    // 未保存確認ダイアログを経て画面を離れたバックアップには left: true フラグを付け、再オープン時に自動復元しない
    a.save("start", "離れた", "h4", true);
    expect(a.load("start")).toMatchObject({ text: "離れた", left: true });
    a.save("start", "書き続けた", "h5");
    expect(a.load("start")).not.toHaveProperty("left");
  });
});

describe("⌘P の絞り込み", () => {
  it("含むものを前に、飛び飛びでも順に含めば当たり", () => {
    expect(fuzzyScore("tele", "# telescope")).toBe(2);
    expect(fuzzyScore("tlsc", "# telescope")).not.toBeNull();
    expect(fuzzyScore("xyz", "# telescope")).toBeNull();
  });
});
