import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** デスクトップ版シェル（packages/desktop）のうち、Electron API に依存しないモジュールのテスト。 */
const req = createRequire(import.meta.url);
const desktop = (name: string) => req(resolve(import.meta.dirname, "../../desktop", name)) as unknown;

type WriteResult = { ok: true } | { ok: false; code: string; message: string };
type FileOps = { mkdir(p: string, o: object): Promise<unknown>; writeFile(p: string, v: string): Promise<void>; rename(a: string, b: string): Promise<void>; rm(p: string, o: object): Promise<void> };
const saves = desktop("saves.cjs") as {
  isValidSaveValue(raw: unknown, key?: string): boolean;
  writeSafely(file: string, value: string, o?: { delays?: number[]; retry?: string[]; fs?: FileOps }): Promise<WriteResult>;
  removeSafely(file: string, o?: { delays?: number[]; retry?: string[]; fs?: FileOps }): Promise<WriteResult>;
  replaceSafely(dir: string, prefix: string | null, expected: Record<string, string | null>, changes: Record<string, string | null>, o?: { rename(from: string, to: string): void }): Promise<WriteResult>;
  createQueue(): { run<T>(task: () => Promise<T>): Promise<T>; idle(): Promise<void> };
  fileOf(dir: string, key: string, prefix: string | null): string;
  readSaves(dir: string, prefix: string | null, o?: { onRecover?: (key: string) => void }): Record<string, string>;
  ensureDeviceId(dir: string): string;
  carrySaves(from: { dir: string; prefix: string | null }, to: { dir: string; prefix: string | null }): number;
};
const recovery = desktop("recovery.cjs") as {
  writeCrashLog(dir: string, text: string, o?: { keep?: number; now?: Date }): string | null;
  crashCounter(o?: { limit?: number; within?: number; now?: () => number }): { record(): boolean; reset(): void };
  gpuOff(file: string, version: string): boolean;
  turnGpuOff(file: string, version: string, reason: string): boolean;
};
type Rect = { x: number; y: number; width: number; height: number };
const windowState = desktop("window-state.cjs") as {
  readWindowState(file: string): { bounds: Rect; display?: number; fullscreen?: boolean; maximized?: boolean } | null;
  writeWindowState(file: string, state: object): void;
  placeWindow(saved: { bounds: Rect; display?: number } | null, displays: { id: number; workArea: Rect }[]): { bounds: Rect; display: number; scaled: boolean } | null;
};
type MenuItem = { label?: string; role?: string; type?: string; submenu?: MenuItem[] };
const menus = desktop("menu.cjs") as {
  textLanguage(language: string, system: string[]): "ja" | "en";
  menuTemplate(title: string, o: { fullscreen: boolean }, lang: "ja" | "en"): MenuItem[];
};

describe("デスクトップ版の殻の部品", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-desktop-"));
  });
  afterEach(() => {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });

  it("セーブの書き込み: 掴まれているあいだは試し直し、書けなければ理由を返す", async () => {
    const file = join(dir, "saves", "slot%3A0.json");
    expect(await saves.writeSafely(file, '{"a":1}')).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toBe('{"a":1}');
    // リネームが 2 回 EBUSY で失敗した後にリトライで成功するケース（Windows でウイルス対策ソフトが一時ロックしている場合など）
    const real = await import("node:fs/promises");
    let busy = 2;
    const flaky: FileOps = {
      mkdir: (p, o) => real.mkdir(p, o),
      writeFile: (p, v) => real.writeFile(p, v),
      rename: async (a, b) => {
        if (busy-- > 0) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        await real.rename(a, b);
      },
      rm: (p, o) => real.rm(p, o),
    };
    expect(await saves.writeSafely(file, '{"a":2}', { fs: flaky, delays: [1, 1, 1], retry: ["EBUSY"] })).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toBe('{"a":2}');
    // リトライ上限までロックされ続けた場合: エラーコードを返し、一時ファイル（.tmp）を残さない
    busy = 10;
    const r = await saves.writeSafely(file, '{"a":3}', { fs: flaky, delays: [1, 1], retry: ["EBUSY"] });
    expect(r).toMatchObject({ ok: false, code: "EBUSY" });
    expect(readFileSync(file, "utf8")).toBe('{"a":2}');
    expect(existsSync(`${file}.tmp`)).toBe(false);
    // 書き込み権限のないディレクトリではリトライせず即座にエラーコードを返す
    const locked = join(dir, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    try {
      expect(await saves.writeSafely(join(locked, "x.json"), "{}", { retry: ["EBUSY"] })).toMatchObject({ ok: false, code: "EACCES" });
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("書き込みは送られた順に一つずつ（試し直しの間に後のものが先に済まない）", async () => {
    const q = saves.createQueue();
    const order: string[] = [];
    const slow = q.run(async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push("first");
      return 1;
    });
    const fast = q.run(async () => {
      order.push("second");
      return 2;
    });
    // 途中で例外を投げるタスクがあっても後続のキュー処理が止まらないこと
    const bad = q.run(async () => {
      throw new Error("x");
    });
    const after = q.run(async () => order.push("third"));
    expect(await slow).toBe(1);
    expect(await fast).toBe(2);
    await expect(bad).rejects.toThrow("x");
    await after;
    await q.idle();
    expect(order).toEqual(["first", "second", "third"]);
  });

  it("前の版の既定（実行ファイルの横）のセーブを、今の標準の場所へ名前を直して写す（写すのは一度、前の場所は残す）", () => {
    const prefix = "liminalia:game:";
    const old = join(dir, "savedata");
    mkdirSync(old, { recursive: true });
    writeFileSync(saves.fileOf(old, `${prefix}slot:0`, prefix), '{"s":0}');
    writeFileSync(saves.fileOf(old, `${prefix}read_set`, prefix), "[]");
    expect(readdirSync(old).sort()).toEqual(["read%5Fset.json", "slot_0.json"]);
    const now = join(dir, "user", "saves");
    expect(saves.carrySaves({ dir: old, prefix }, { dir: now, prefix: null })).toBe(2);
    expect(saves.readSaves(now, null)).toEqual({ [`${prefix}slot:0`]: '{"s":0}', [`${prefix}read_set`]: "[]" });
    expect(existsSync(join(old, "slot_0.json"))).toBe(true);
    // 移行先にすでにセーブデータが存在する場合はコピーしない
    writeFileSync(saves.fileOf(old, `${prefix}slot:1`, prefix), "{}");
    expect(saves.carrySaves({ dir: old, prefix }, { dir: now, prefix: null })).toBe(0);
  });

  it("止まったときの記録は新しいものから決めた数だけ残す", () => {
    const logs = join(dir, "logs");
    for (let i = 0; i < 5; i++) recovery.writeCrashLog(logs, `log ${i}`, { keep: 3, now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
    const names = readdirSync(logs).sort();
    expect(names).toHaveLength(3);
    expect(names.map((n) => readFileSync(join(logs, n), "utf8"))).toEqual(["log 2", "log 3", "log 4"]);
  });

  it("描画のプロセスが 1 分の間に 3 回落ちたら諦め、次の起動から GPU を使わない（版が変われば使い直す）", () => {
    let t = 0;
    const c = recovery.crashCounter({ limit: 3, within: 60_000, now: () => t });
    expect(c.record()).toBe(false);
    t = 70_000;
    expect(c.record()).toBe(false);
    t = 80_000;
    expect(c.record()).toBe(false);
    t = 90_000;
    expect(c.record()).toBe(true);
    const mark = join(dir, "gpu.json");
    expect(recovery.gpuOff(mark, "1.0.0")).toBe(false);
    expect(recovery.turnGpuOff(mark, "1.0.0", "crashed")).toBe(true);
    expect(recovery.gpuOff(mark, "1.0.0")).toBe(true);
    expect(recovery.gpuOff(mark, "1.1.0")).toBe(false);
    expect(existsSync(mark)).toBe(false);
  });

  it("ウィンドウの位置と大きさ: 同じ画面ならそのまま、外した画面や画面の外なら真ん中、大きすぎれば縮める", () => {
    const file = join(dir, "window.json");
    expect(windowState.readWindowState(file)).toBeNull();
    windowState.writeWindowState(file, { bounds: { x: 100, y: 80, width: 1280, height: 748 }, display: 2, fullscreen: true });
    const saved = windowState.readWindowState(file);
    expect(saved).toEqual({ bounds: { x: 100, y: 80, width: 1280, height: 748 }, display: 2, fullscreen: true });
    const main = { id: 1, workArea: { x: 0, y: 25, width: 1920, height: 1055 } };
    const right = { id: 2, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };
    // メインディスプレイ内に収まっていればそのまま配置する（再起動でディスプレイ ID が変わる場合があるため座標ベースで所属ディスプレイを判定）
    expect(windowState.placeWindow(saved, [main, right])).toEqual({ bounds: { x: 100, y: 80, width: 1280, height: 748 }, display: 1, scaled: false });
    // サブディスプレイ（右側）に配置されていたケース
    expect(windowState.placeWindow({ bounds: { x: 2100, y: 200, width: 1280, height: 748 }, display: 2 }, [main, right])).toEqual({ bounds: { x: 2100, y: 200, width: 1280, height: 748 }, display: 2, scaled: false });
    // サブディスプレイ取り外し時: どのディスプレイとも重ならないためメインディスプレイ中央へ戻す
    expect(windowState.placeWindow({ bounds: { x: 2100, y: 200, width: 1280, height: 748 }, display: 2 }, [main])).toEqual({ bounds: { x: 320, y: 179, width: 1280, height: 748 }, display: 1, scaled: false });
    // 上端が画面外（タイトルバーを掴めない位置）にある場合: 該当ディスプレイの中央へ戻す
    expect(windowState.placeWindow({ bounds: { x: 100, y: -500, width: 1280, height: 748 } }, [main])?.bounds).toEqual({ x: 320, y: 179, width: 1280, height: 748 });
    // 一部が画面外にはみ出しているだけなら、画面内に収まる位置へクランプする
    expect(windowState.placeWindow({ bounds: { x: 1000, y: 600, width: 1280, height: 748 } }, [main])?.bounds).toEqual({ x: 656, y: 348, width: 1280, height: 748 });
    // 画面の作業領域より大きいウィンドウ: アスペクト比を保ったまま縮小する
    const small = { id: 3, workArea: { x: 0, y: 0, width: 1280, height: 720 } };
    const big = windowState.placeWindow({ bounds: { x: 0, y: 0, width: 2560, height: 1440 }, display: 3 }, [small]);
    expect(big).toMatchObject({ scaled: true, bounds: { width: 1280, height: 720 } });
  });

  it("Mac のメニュー: 編集のメニューに役目の付いた項目を置き、遊ぶ言語（無ければ OS の言語）の文言にする", () => {
    expect(menus.textLanguage("", ["ja-JP"])).toBe("ja");
    expect(menus.textLanguage("en", ["ja-JP"])).toBe("en");
    expect(menus.textLanguage("ja", ["en-US"])).toBe("ja");
    expect(menus.textLanguage("fr", ["ja-JP"])).toBe("en");
    const roles = (items: MenuItem[]): string[] => items.flatMap((i) => [...(i.role ? [i.role] : []), ...roles(i.submenu ?? [])]);
    const en = menus.menuTemplate("Star Hill", { fullscreen: true }, "en");
    expect(roles(en)).toEqual(expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll", "togglefullscreen", "quit"]));
    expect(en.map((m) => m.label)).toEqual(["Star Hill", "Edit", "View", "Window"]);
    expect(en[0]!.submenu!.at(-1)!.label).toBe("Quit Star Hill");
    const ja = menus.menuTemplate("星を待つ丘", { fullscreen: false }, "ja");
    expect(ja.map((m) => m.label)).toEqual(["星を待つ丘", "編集", "ウインドウ"]);
    expect(ja[1]!.submenu!.map((i) => i.label).filter(Boolean)).toEqual(["元に戻す", "やり直す", "切り取り", "コピー", "貼り付け", "すべて選択"]);
  });

  it("一括復元がどの切り替えで失敗しても原本と .bak を保ち、成功時だけ削除と書き込みを反映する", async () => {
    const prefix = "liminalia:g:";
    const one = prefix + "slot:1", two = prefix + "slot:2", three = prefix + "slot:3";
    const file = saves.fileOf(dir, one, prefix);
    const removed = saves.fileOf(dir, two, prefix);
    const created = saves.fileOf(dir, three, prefix);
    const expected = { [one]: '{"id":1}', [two]: '{"id":2}', [three]: null };
    const changes = { [one]: '{"id":4}', [two]: null, [three]: '{"id":3}' };
    writeFileSync(file, expected[one]!);
    writeFileSync(file + ".bak", '{"old":1}');
    writeFileSync(removed, expected[two]!);
    writeFileSync(removed + ".bak", '{"old":2}');
    const device = saves.ensureDeviceId(dir);
    mkdirSync(join(dir, "system"));
    writeFileSync(join(dir, "system", "state"), "keep");
    const before = () => {
      expect(saves.readSaves(dir, prefix)).toEqual({ [one]: expected[one], [two]: expected[two] });
      expect(readFileSync(file + ".bak", "utf8")).toBe('{"old":1}');
      expect(readFileSync(removed + ".bak", "utf8")).toBe('{"old":2}');
      expect(existsSync(created)).toBe(false);
    };
    expect(await saves.replaceSafely(dir, prefix, { ...expected, [two]: null }, changes)).toMatchObject({ ok: false, code: "CONFLICT" });
    before();
    // 準備完了、4 個の原本退避、3 個の本体・控えの公開、確定の各段階。
    for (let failAt = 1; failAt <= 9; failAt++) {
      let attempts = 0;
      const result = await saves.replaceSafely(dir, prefix, expected, changes, {
        rename(from, to) {
          if (++attempts === failAt) throw Object.assign(new Error("locked"), { code: "EBUSY" });
          renameSync(from, to);
        },
      });
      expect(result).toMatchObject({ ok: false, code: "EBUSY" });
      before();
    }
    expect(await saves.replaceSafely(dir, prefix, expected, changes)).toEqual({ ok: true });
    expect(saves.readSaves(dir, prefix)).toEqual({ [one]: changes[one], [three]: changes[three] });
    expect(readFileSync(file + ".bak", "utf8")).toBe(expected[one]);
    expect(existsSync(removed + ".bak")).toBe(false);
    expect(saves.ensureDeviceId(dir)).toBe(device);
    expect(readFileSync(join(dir, "system", "state"), "utf8")).toBe("keep");
    expect(readdirSync(dir).filter((n) => n.startsWith(".liminalia-"))).toEqual([]);
  });

  it("切り替え中に別の編集があればそれを壊さず、競合が解消するまで復元前の原本を残す", async () => {
    const key = "liminalia:g:slot:1", other = "liminalia:g:slot:2";
    const file = saves.fileOf(dir, key, null), second = saves.fileOf(dir, other, null);
    writeFileSync(file, "1");
    const result = await saves.replaceSafely(dir, null, { [key]: "1", [other]: null }, { [key]: "2", [other]: "3" }, {
      rename(from, to) {
        if (to === second) {
          writeFileSync(file, "4");
          throw new Error("interrupted");
        }
        renameSync(from, to);
      },
    });
    expect(result.ok).toBe(false);
    expect(await saves.writeSafely(file, "5")).toMatchObject({ ok: false });
    expect(readFileSync(file, "utf8")).toBe("4");
    // 競合が解消された次の起動で未確定の復元だけを取り消す。
    writeFileSync(file, "2");
    expect(saves.readSaves(dir, null)).toEqual({ [key]: "1" });
    expect(existsSync(file + ".bak")).toBe(false);
  });

  it("セーブの .bak 世代保護: JSON 破損・空ファイル・本体欠損時に直前世代から自動復旧し、削除時は .bak も消す", async () => {
    const savesDir = join(dir, "saves");
    const sysKey = "liminalia:game:system";
    const readKey = "liminalia:game:read";
    const configKey = "liminalia:game:config";
    const sysFile = saves.fileOf(savesDir, sysKey, null);
    const readFile = saves.fileOf(savesDir, readKey, null);
    const configFile = saves.fileOf(savesDir, configKey, null);

    // 初回書き込み（まだ .bak は無い）→ 2 回目の書き込みで 1 世代目が .bak に退避される
    expect(await saves.writeSafely(sysFile, '{"cg_unlocked":{"cg1.png":true}}')).toEqual({ ok: true });
    expect(existsSync(`${sysFile}.bak`)).toBe(false);
    expect(await saves.writeSafely(sysFile, '{"cg_unlocked":{"cg1.png":true,"cg2.png":true}}')).toEqual({ ok: true });
    expect(readFileSync(`${sysFile}.bak`, "utf8")).toBe('{"cg_unlocked":{"cg1.png":true}}');

    // read.json と config.json も 2 世代分書き込む
    await saves.writeSafely(readFile, '{"version":2,"pages":{"ch1":["p1"]}}');
    await saves.writeSafely(readFile, '{"version":2,"pages":{"ch1":["p1","p2"]}}');
    await saves.writeSafely(configFile, '{"bgm":80}');
    await saves.writeSafely(configFile, '{"bgm":60}');

    // 1. system.json が途中で切れた不正 JSON になり、さらにその状態で次の writeSafely が呼ばれても壊れた値で .bak を上書きしない
    writeFileSync(sysFile, '{"cg_unlocked":{"broken');
    expect(readFileSync(`${sysFile}.bak`, "utf8")).toBe('{"cg_unlocked":{"cg1.png":true}}');

    // 2. read.json が電源断で NUL 埋めになり、config.json 本体ファイルが消えて .bak だけ残った状態を模す
    writeFileSync(readFile, "\u0000\u0000\u0000\u0000");
    rmSync(configFile);

    const recovered: string[] = [];
    const loaded = saves.readSaves(savesDir, null, { onRecover: (k) => recovered.push(k) });
    expect(recovered.sort()).toEqual([configKey, readKey, sysKey].sort());
    expect(loaded[sysKey]).toBe('{"cg_unlocked":{"cg1.png":true}}');
    expect(loaded[readKey]).toBe('{"version":2,"pages":{"ch1":["p1"]}}');
    expect(loaded[configKey]).toBe('{"bgm":80}');

    // 本体ファイルもディスク上で修復されているため、次の読み込みでは復旧警告が出ない
    expect(readFileSync(sysFile, "utf8")).toBe('{"cg_unlocked":{"cg1.png":true}}');
    expect(readFileSync(configFile, "utf8")).toBe('{"bgm":80}');
    const recoveredAgain: string[] = [];
    saves.readSaves(savesDir, null, { onRecover: (k) => recoveredAgain.push(k) });
    expect(recoveredAgain).toEqual([]);

    // 明示的に削除（removeSafely）した場合は本体と .bak の両方を消し、次回起動で復活しない
    expect(await saves.removeSafely(configFile)).toEqual({ ok: true });
    expect(existsSync(configFile)).toBe(false);
    expect(existsSync(`${configFile}.bak`)).toBe(false);
    expect(saves.readSaves(savesDir, null)[configKey]).toBeUndefined();

    // 端末固有の識別子（.device-id）は .json ではないので readSaves に混ざらず、再取得しても同じ値を保つ
    const id1 = saves.ensureDeviceId(savesDir);
    const id2 = saves.ensureDeviceId(savesDir);
    expect(id1).toMatch(/^[a-z0-9]{16}$/);
    expect(id2).toBe(id1);
    expect(Object.keys(saves.readSaves(savesDir, null)).sort()).toEqual([readKey, sysKey].sort());
  });
});
