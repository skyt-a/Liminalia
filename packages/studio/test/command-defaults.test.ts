import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { commandDefaultsHash, readCommandDefaults, setCommandDefaults } from "../src/server/command-defaults.ts";
import { savedDefaults, settableParams, standardDefault } from "../src/client/command-defaults-view.tsx";

/** ゲーム設定の「コマンドの既定値」（liminalia.json の commandDefaults）の読み書きテスト。テンプレートのコピー上で検証する。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;
let ws: StudioWorkspace;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-defaults-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const config = () => JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;

describe("コマンドの既定値の読み取りと書き込み", () => {
  it("書くと liminalia.json に入り、コマンドの仕様（補完・フォーム・検査が読む）に重なる。空にすると外す", () => {
    // テンプレートの初期状態では scene-change の既定時間が設定されている
    expect(readCommandDefaults(ws)).toEqual({ "scene-change": { time: "1200ms" } });
    setCommandDefaults(ws, {});
    expect("commandDefaults" in config()).toBe(false);
    setCommandDefaults(ws, { chara: { time: "400ms" }, bg: {} });
    expect(config().commandDefaults).toEqual({ chara: { time: "400ms" } });
    // 既存キーの順序を維持し、未設定時は variables、ui、extra の直後に挿入する
    const keys = Object.keys(config());
    const last = Math.max(...["variables", "ui", "extra"].map((k) => keys.indexOf(k)));
    expect(keys.indexOf("commandDefaults")).toBe(last < 0 ? keys.length - 1 : last + 1);
    expect(ws.commands.get("chara")!.params.time).toMatchObject({ default: "400ms", projectDefault: true, standardDefault: "0ms" });
    expect(ws.baseCommands.get("chara")!.params.time!.default).toBe("0ms");
    setCommandDefaults(ws, {});
    expect("commandDefaults" in config()).toBe(false);
    expect(ws.commands.get("chara")!.params.time!.default).toBe("0ms");
  });

  it("無いコマンド・パラメータ・型の誤りは書かない（400）", () => {
    expect(() => setCommandDefaults(ws, { chara: { time: "400" } })).toThrow(/@chara の time: 時間には単位が必要です/);
    expect(() => setCommandDefaults(ws, { nope: { time: "1s" } })).toThrow(/@nope はありません/);
    expect(config().commandDefaults).toEqual({ "scene-change": { time: "1200ms" } });
  });

  it("読んだあとにほかで変わっていれば書かずに今の中身を返す（古い画面のまま保存しても、外の変更を上書きしない）", () => {
    const base = commandDefaultsHash(ws);
    // 画面での読み込み後に外部で liminalia.json の既定値が書き換えられた状況を再現する
    const raw = config();
    raw.commandDefaults = { "scene-change": { time: "800ms" } };
    writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify(raw, null, 2)}\n`);
    const r = setCommandDefaults(ws, { "scene-change": { time: "1200ms" }, chara: { time: "400ms" } }, base);
    expect(r).toEqual({ ok: false, current: { value: { "scene-change": { time: "800ms" } }, hash: commandDefaultsHash(ws) } });
    expect(config().commandDefaults).toEqual({ "scene-change": { time: "800ms" } });
    // 最新のハッシュ値を渡せば保存が成功する
    const ok = setCommandDefaults(ws, { "scene-change": { time: "800ms" }, chara: { time: "400ms" } }, commandDefaultsHash(ws));
    expect(ok).toEqual({ ok: true, hash: commandDefaultsHash(ws) });
    expect(config().commandDefaults).toEqual({ "scene-change": { time: "800ms" }, chara: { time: "400ms" } });
  });

  it("構文チェックに既定値の誤りが出る", () => {
    setCommandDefaults(ws, { chara: { time: "1s" } });
    expect(ws.check().diagnostics.filter((d) => d.code === "bad-command-defaults")).toEqual([]);
  });
});

describe("コマンドの既定値の画面の中身", () => {
  it("標準の既定値・決められるパラメータ・保存するもの", () => {
    const chara = ws.commands.get("chara")!;
    expect(settableParams(chara)).not.toContain("who");
    expect(settableParams(chara)).toContain("time");
    expect(standardDefault(chara.params.time!)).toBe("0ms");
    expect(standardDefault({ type: { kind: "duration" }, default: "400ms", projectDefault: true, standardDefault: "0ms", doc: "" })).toBe("0ms");
    expect(savedDefaults([{ command: "chara", param: "time", value: " 400ms " }, { command: "bg", param: "time", value: "" }])).toEqual({ chara: { time: "400ms" } });
  });
});
