import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { castIdFor } from "../src/client/model/cast-id.ts";
import { acceptExtensions } from "../src/client/file-pick.ts";
import { renameCast } from "../src/server/manage.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

/** 表示名からのキャラクター ID 自動生成、ID と表示名の同時リネーム、および素材選択ダイアログの許可拡張子のテスト。 */

describe("表示名からキャラクター ID を作る", () => {
  const none = new Set<string>();
  it("かなと英数字はローマ字に（プロジェクト ID と同じ作り方）", () => {
    expect(castIdFor("アカリ", none)).toBe("akari");
    expect(castIdFor("しおり", none)).toBe("shiori");
    expect(castIdFor("Mio", none)).toBe("mio");
    expect(castIdFor("ジョン・スミス", none)).toBe("jon_sumisu");
  });
  it("ローマ字にできない名前は表示名のまま。重なれば番号を付ける", () => {
    expect(castIdFor("栞", none)).toBe("栞");
    expect(castIdFor("栞", new Set(["栞"]))).toBe("栞_2");
    expect(castIdFor("アカリ", new Set(["akari", "akari_2"]))).toBe("akari_3");
  });
  it("名前として使えない表示名（空白、記号）は作らない", () => {
    expect(castIdFor("", none)).toBeNull();
    expect(castIdFor("a b", none)).toBeNull();
    expect(castIdFor("@x", none)).toBeNull();
  });
});

describe("ID と表示名を一緒に変える", () => {
  const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
  let dir: string;
  let ws: StudioWorkspace;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-cast-add-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    ws = await StudioWorkspace.open(loadProject(dir));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("ID を変えてから表示名も同じ名前に変えると、表示名を ID と別に書かない（ID と表示名が同じ形に戻る）", () => {
    renameCast(ws, { kind: "cast", from: "アカリ", to: "明里" });
    // ID のみ変更した場合、speaker（表示名）には旧名が保持される
    let cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, { speaker?: string }> };
    expect(cast.cast["明里"]!.speaker).toBe("アカリ");
    renameCast(ws, { kind: "speaker", from: "アカリ", to: "明里" });
    cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8"));
    expect(cast.cast["明里"]!.speaker).toBeUndefined();
    expect(cast.speakers).toContain("明里");
    expect(cast.speakers).not.toContain("アカリ");
    expect(readFileSync(join(dir, "scenario/start.lim"), "utf8")).toMatch(/^明里「/m);
  });

  it("speakerToo なら、ID と表示名を一つの頼みで変える", () => {
    const r = renameCast(ws, { kind: "cast", from: "アカリ", to: "明里", speakerToo: true });
    expect(r.undo).toBeTypeOf("string");
    const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, { speaker?: string }> };
    expect(Object.keys(cast.cast)).toContain("明里");
    expect(cast.cast["明里"]!.speaker).toBeUndefined();
    expect(cast.speakers).toContain("明里");
    expect(readFileSync(join(dir, "scenario/start.lim"), "utf8")).toMatch(/^@chara 明里 /m);
    // 変更先の表示名が既存の話者名と衝突する場合は、ID も変更せずエラーにする
    const before = readFileSync(join(dir, "cast.json"), "utf8");
    expect(() => renameCast(ws, { kind: "cast", from: "ソウ", to: "ラジオ", speakerToo: true })).toThrow(/話者 ラジオ はすでにあります/);
    expect(readFileSync(join(dir, "cast.json"), "utf8")).toBe(before);
  });
});

describe("素材のファイルを選ぶ画面の拡張子", () => {
  it("ファイルの欄の accept から作る。読めない書き方があればすべてのファイル", () => {
    expect(acceptExtensions("image/png,image/jpeg,image/webp,image/gif,.psd,.psb")).toEqual(["png", "jpg", "jpeg", "webp", "gif", "psd", "psb"]);
    expect(acceptExtensions("")).toEqual([]);
    expect(acceptExtensions(undefined)).toEqual([]);
    expect(acceptExtensions("image/*")).toEqual([]);
  });
});
