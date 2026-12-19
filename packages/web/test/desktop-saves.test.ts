import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * デスクトップ版のセーブストレージ（window.liminaliaDesktop.storage、Electron main.cjs 側でファイルへ永続化）。
 * 書き込み・削除はメインプロセス側の完了を待って結果を返し、書き込み失敗時はエラー通知コールバック（onSaveStoreError）を呼び出す。
 */
describe("デスクトップ版のセーブの置き場所", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("書けなかった結果を知らせ、閉じる前の flushSaveStore は書き終わるまで待つ", async () => {
    const files = new Map<string, string>();
    const pending: (() => void)[] = [];
    let fail = false;
    vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal("window", {
      liminaliaDesktop: {
        platform: "test",
        storage: {
          load: () => Object.fromEntries(files),
          set: (k: string, v: string) =>
            new Promise((resolve) => {
              pending.push(() => {
                if (fail) return resolve({ ok: false, code: "EPERM", message: "operation not permitted" });
                files.set(k, v);
                resolve({ ok: true });
              });
            }),
          remove: (k: string) => {
            files.delete(k);
            return Promise.resolve({ ok: true });
          },
        },
      },
    });
    const { Storage, flushSaveStore, onSaveStoreError } = await import("../src/system/storage.ts");
    const errors: unknown[] = [];
    onSaveStoreError((e) => errors.push(e));
    const s = new Storage("game");
    expect(s.write("config", { a: 1 })).toBe(true);
    // ディスク書き込みが完了するまで flushSaveStore は解決しない
    let flushed = false;
    const flush = flushSaveStore().then(() => (flushed = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(flushed).toBe(false);
    pending.shift()!();
    await flush;
    expect(files.get("liminalia:game:config")).toBe('{"a":1}');
    expect(errors).toEqual([]);
    // 書き込み失敗時（Windows でのファイルロックやディスク容量不足など）はエラーを通知し、連続失敗しても通知を重複させない
    fail = true;
    s.write("config", { a: 2 });
    s.write("system", { b: 1 });
    for (const p of pending.splice(0)) p();
    await flushSaveStore();
    expect(errors).toEqual([{ ok: false, code: "EPERM", message: "operation not permitted" }]);
    // 読み込みはオンメモリキャッシュを参照するため、同一セッション中は直前に書き込んだ値が維持される
    expect(s.read("config")).toEqual({ a: 2 });
  });

  it("前の版の殻（結果を返さない）でもそのまま書ける", async () => {
    const files = new Map<string, string>();
    vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal("window", { liminaliaDesktop: { platform: "test", storage: { load: () => ({}), set: (k: string, v: string) => void files.set(k, v), remove: (k: string) => void files.delete(k) } } });
    const { Storage, flushSaveStore } = await import("../src/system/storage.ts");
    const s = new Storage("game");
    s.write("config", { a: 1 });
    await flushSaveStore();
    expect(files.get("liminalia:game:config")).toBe('{"a":1}');
  });

  it("Steam Auto-Cloud 複数端末同期（*.json 競合上書き）でも既読・CG解放・回想・実績・結末が減らずに和集合で統合される", async () => {
    const req = createRequire(import.meta.url);
    const desktopSaves = req(resolve(import.meta.dirname, "../../desktop/saves.cjs")) as {
      writeSafely(file: string, value: string): Promise<{ ok: boolean }>;
      removeSafely(file: string): Promise<{ ok: boolean }>;
      fileOf(dir: string, key: string, prefix: string | null): string;
      readSaves(dir: string, prefix: string | null, o?: { onRecover?: (key: string) => void }): Record<string, string>;
      ensureDeviceId(dir: string): string;
    };
    const root = mkdtempSync(join(tmpdir(), "liminalia-cloud-sync-"));
    try {
      const pcDir = join(root, "pc-saves");
      const deckDir = join(root, "deck-saves");
      const pcId = desktopSaves.ensureDeviceId(pcDir);
      const deckId = desktopSaves.ensureDeviceId(deckDir);
      expect(pcId).not.toBe(deckId);

      const { ReadSet } = await import("../src/system/read-set.ts");
      const { Storage } = await import("../src/system/storage.ts");

      const makeDiskStore = (dir: string) => {
        const mem = new Map(Object.entries(desktopSaves.readSaves(dir, null)));
        const writes: Promise<unknown>[] = [];
        return {
          store: {
            getItem: (k: string) => mem.get(k) ?? null,
            setItem: (k: string, v: string) => {
              mem.set(k, v);
              writes.push(desktopSaves.writeSafely(desktopSaves.fileOf(dir, k, null), v));
            },
            removeItem: (k: string) => {
              mem.delete(k);
              writes.push(desktopSaves.removeSafely(desktopSaves.fileOf(dir, k, null)));
            },
            get length() {
              return mem.size;
            },
            key: (i: number) => [...mem.keys()][i] ?? null,
          },
          flush: () => Promise.all(writes),
        };
      };

      // 1. PC でオフラインプレイ（ルート A の既読、CG1、立ち絵 smile、実績 steps=5、結末 A）
      const pc1 = makeDiskStore(pcDir);
      const pcStorage = new Storage("game", pc1.store, { deviceId: pcId });
      const pcRead = new ReadSet();
      pcRead.add({ file: "ep1", line: 10, key: "p_a1" });
      pcRead.add({ file: "ep1", line: 12, key: "p_a2" });
      pcStorage.saveReadSet(pcRead);
      pcStorage.saveSystemVariables({
        cg_unlocked: { "cg/a1.png": true },
        replay_unlocked: { rep_a: true },
        bgm_heard: { "theme_a.ogg": true },
        glossary_unlocked: { term_a: true },
        chapters_unlocked: { ch1: true },
        movies_seen: { "op.mp4": true },
        movies_watched: { "op.mp4": true },
        archive_unlocked: { entry_a: true },
        sprites_seen: { hero: { uniform: { smile: true } } },
        "@endings": { "ep1#end_a\u0000good\u0000朝": "good" },
        achievements: { first_clear: "2026-12-01T10:00:00.000Z", route_a: "2026-12-01T11:00:00.000Z" },
        achievement_progress: { steps: 5, endings_seen: 8 },
        lastPlayedRoute: "A",
        pcOnlyMemo: "pc",
      });
      await pc1.flush();

      await new Promise((r) => setTimeout(r, 10));

      // 2. Steam Deck でオフラインプレイ（ルート B の既読、CG2、立ち絵 angry/casual、実績 steps=9、結末 B）
      const deck1 = makeDiskStore(deckDir);
      const deckStorage = new Storage("game", deck1.store, { deviceId: deckId });
      const deckRead = new ReadSet();
      deckRead.add({ file: "ep2", line: 5, key: "p_b1" });
      deckStorage.saveReadSet(deckRead);
      deckStorage.saveSystemVariables({
        cg_unlocked: { "cg/b1.png": true },
        replay_unlocked: { rep_b: true },
        bgm_heard: { "theme_b.ogg": true },
        sprites_seen: { hero: { uniform: { angry: true }, casual: { normal: true } } },
        "@endings": { "ep2#end_b\u0000true\u0000夜明け": "true" },
        achievements: { first_clear: "2026-12-05T18:00:00.000Z", route_b: "2026-12-05T19:00:00.000Z" },
        achievement_progress: { steps: 9, endings_seen: 3 },
        lastPlayedRoute: "B",
        deckOnlyMemo: "deck",
      });
      await deck1.flush();

      // 3. Steam Auto-Cloud（*.json のみ同期）を再現:
      //    PC の *.json を先に置き、その上から後発の Deck の *.json で上書きする（system.json と read.json は Deck 側で上書きされるが、
      //    system%40<pcId>.json と read%40<pcId>.json は別名なので消えずに両方残る。一方で .device-id は *.json 外なので各端末固有のまま）
      const syncedPcDir = join(root, "synced-pc");
      desktopSaves.ensureDeviceId(syncedPcDir);
      writeFileSync(join(syncedPcDir, ".device-id"), `${pcId}\n`);
      for (const f of readdirSync(pcDir)) {
        if (f.endsWith(".json")) copyFileSync(join(pcDir, f), join(syncedPcDir, f));
      }
      for (const f of readdirSync(deckDir)) {
        if (f.endsWith(".json")) copyFileSync(join(deckDir, f), join(syncedPcDir, f));
      }

      // 4. 同期後の PC で起動すると、両端末の既読・CG・回想・BGM・立ち絵差分・結末・実績が欠損なくマージされる
      const pcAfter = makeDiskStore(syncedPcDir);
      const mergedStorage = new Storage("game", pcAfter.store, { deviceId: pcId });
      const mergedRead = mergedStorage.loadReadSet();
      expect(mergedRead.has({ file: "ep1", line: 10, key: "p_a1" })).toBe(true);
      expect(mergedRead.has({ file: "ep1", line: 12, key: "p_a2" })).toBe(true);
      expect(mergedRead.has({ file: "ep2", line: 5, key: "p_b1" })).toBe(true);

      const mergedSys = mergedStorage.loadSystemVariables();
      expect(mergedSys.cg_unlocked).toEqual({ "cg/a1.png": true, "cg/b1.png": true });
      expect(mergedSys.replay_unlocked).toEqual({ rep_a: true, rep_b: true });
      expect(mergedSys.bgm_heard).toEqual({ "theme_a.ogg": true, "theme_b.ogg": true });
      expect(mergedSys.glossary_unlocked).toEqual({ term_a: true });
      expect(mergedSys.chapters_unlocked).toEqual({ ch1: true });
      expect(mergedSys.movies_seen).toEqual({ "op.mp4": true });
      expect(mergedSys.movies_watched).toEqual({ "op.mp4": true });
      expect(mergedSys.archive_unlocked).toEqual({ entry_a: true });
      expect(mergedSys.sprites_seen).toEqual({
        hero: { uniform: { smile: true, angry: true }, casual: { normal: true } },
      });
      expect(mergedSys["@endings"]).toEqual({
        "ep1#end_a\u0000good\u0000朝": "good",
        "ep2#end_b\u0000true\u0000夜明け": "true",
      });
      // 両端末で同じ実績を解除していた場合は早い方の解除日時を保ち、進捗数は大きい方を取る
      expect(mergedSys.achievements).toEqual({
        first_clear: "2026-12-01T10:00:00.000Z",
        route_a: "2026-12-01T11:00:00.000Z",
        route_b: "2026-12-05T19:00:00.000Z",
      });
      expect(mergedSys.achievement_progress).toEqual({ steps: 9, endings_seen: 8 });
      // 一般のシステム変数はタイムスタンプの新しいシャードが優先され、片方にしか存在しないキーも保持される
      expect(mergedSys.lastPlayedRoute).toBe("B");
      expect(mergedSys.pcOnlyMemo).toBe("pc");
      expect(mergedSys.deckOnlyMemo).toBe("deck");
      await pcAfter.flush();

      // exportAll には内部シャード（read@* / system@*）を漏らさない
      const exported = mergedStorage.exportAll();
      expect(Object.keys(exported.entries).sort()).toEqual(["read", "system"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("saves.protect 有効時の .bak 破損復旧と、同一ストア（複数タブ等）での解放減退防止・通常変数の更新両立", async () => {
    const req = createRequire(import.meta.url);
    const desktopSaves = req(resolve(import.meta.dirname, "../../desktop/saves.cjs")) as {
      writeSafely(file: string, value: string): Promise<{ ok: boolean }>;
      fileOf(dir: string, key: string, prefix: string | null): string;
      readSaves(dir: string, prefix: string | null, o?: { onRecover?: (key: string) => void }): Record<string, string>;
    };
    const root = mkdtempSync(join(tmpdir(), "liminalia-protect-bak-"));
    try {
      const { ReadSet } = await import("../src/system/read-set.ts");
      const { Storage, seal } = await import("../src/system/storage.ts");

      // 1. saves.protect (lm1:) 形式のファイルが改変・破損しても .bak から検証つきで自動復旧する
      const sysKey = "liminalia:game:system";
      const sysFile = desktopSaves.fileOf(root, sysKey, null);
      const gen1 = seal(JSON.stringify({ cg_unlocked: { "cg/1.png": true } }), "game");
      const gen2 = seal(JSON.stringify({ cg_unlocked: { "cg/1.png": true, "cg/2.png": true } }), "game");
      await desktopSaves.writeSafely(sysFile, gen1);
      await desktopSaves.writeSafely(sysFile, gen2);
      // 本体ファイルの保護ヘッダ／チェックサム対象データを破損させる
      writeFileSync(sysFile, `${gen2.slice(0, -4)}AAAA`);
      const recovered: string[] = [];
      const loaded = desktopSaves.readSaves(root, null, { onRecover: (k) => recovered.push(k) });
      expect(recovered).toEqual([sysKey]);
      expect(loaded[sysKey]).toBe(gen1);

      // 2. 複数タブ等で裏のストアに別タブの解放・既読が書かれたあと保存しても、解放は減らず通常のフラグ変更（false 化・削除）は通る
      const map = new Map<string, string>();
      const memStore = {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => void map.set(k, v),
        removeItem: (k: string) => void map.delete(k),
        get length() {
          return map.size;
        },
        key: (i: number) => [...map.keys()][i] ?? null,
      };
      const tabA = new Storage("game", memStore, { protect: true });
      const tabB = new Storage("game", memStore, { protect: true });

      const readA = new ReadSet();
      readA.add({ file: "ch1", line: 1, key: "ka" });
      tabA.saveReadSet(readA);
      tabA.saveSystemVariables({ cg_unlocked: { "cg/from_a.png": true }, customFlag: true, tempNote: "old" });

      // Tab B が古いメモリ状態から別の CG と既読を足し、customFlag を false にして tempNote を消した状態で保存する
      const readB = new ReadSet();
      readB.add({ file: "ch2", line: 3, key: "kb" });
      tabB.saveReadSet(readB);
      expect(readB.has({ file: "ch1", line: 1, key: "ka" })).toBe(true);

      const sysB: Record<string, boolean | Record<string, boolean>> = {
        cg_unlocked: { "cg/from_b.png": true },
        customFlag: false,
      };
      tabB.saveSystemVariables(sysB);
      // メモリ上の sysB にも Tab A の CG 解放が反映され、一方で customFlag=false と tempNote 削除は意図どおり通る
      expect(sysB.cg_unlocked).toEqual({ "cg/from_a.png": true, "cg/from_b.png": true });
      const reloaded = tabA.loadSystemVariables();
      expect(reloaded).toEqual({
        cg_unlocked: { "cg/from_a.png": true, "cg/from_b.png": true },
        customFlag: false,
      });

      // 体験版からの引き継ぎ（mergeProgress: true）でも本編側の先行解放を失わない
      const demoMap = new Map<string, string>();
      const demoStore = {
        getItem: (k: string) => demoMap.get(k) ?? null,
        setItem: (k: string, v: string) => void demoMap.set(k, v),
        removeItem: (k: string) => void demoMap.delete(k),
        get length() {
          return demoMap.size;
        },
        key: (i: number) => [...demoMap.keys()][i] ?? null,
      };
      const demo = new Storage("demo_game", demoStore, { protect: true });
      demo.saveSystemVariables({ cg_unlocked: { "cg/demo.png": true } });
      const demoRead = new ReadSet();
      demoRead.add({ file: "prologue", line: 1, key: "kp" });
      demo.saveReadSet(demoRead);

      expect(tabA.importAll(demo.exportAll(), ["demo_game"], { mergeProgress: true })).toBeNull();
      expect(tabA.loadSystemVariables().cg_unlocked).toEqual({
        "cg/from_a.png": true,
        "cg/from_b.png": true,
        "cg/demo.png": true,
      });
      const afterCarryRead = tabA.loadReadSet();
      expect(afterCarryRead.has({ file: "ch1", line: 1, key: "ka" })).toBe(true);
      expect(afterCarryRead.has({ file: "prologue", line: 1, key: "kp" })).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
