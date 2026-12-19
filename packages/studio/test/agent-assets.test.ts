import { DraftCache } from "../src/server/draft-cache.ts";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adopt, changedFiles, createWorkcopy, filePair, folderWriter, readAdopted, removeWorkcopy, snapshotAssets, writeSnapshot, type Workcopy } from "@liminalia/agents";
import { hunks } from "@liminalia/editor/line-diff";
import { loadProject } from "@liminalia/project";
import { adoptAssetChanges, adoptedAssetRewrite, assetChangeCount, assetChangeFile, automaticAssetAdoptItems, listAssetChanges, openDraftPlayImage, parseAssetAdopt, restoreOverwritten, rewrittenPair, type AssetContext } from "../src/server/agent-assets.ts";
import { DataStore } from "../src/server/data-store.ts";
import { assetUsage, listTrash, restoreTrash } from "../src/server/manage.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

/**
 * 作業コピーで追加・変更された素材の一覧取得と反映・ロールバックの単体テスト（`../src/server/agent-assets.ts`）。
 * 上書き時の `.liminalia/trash` への元素材退避・復元や別名反映時のシナリオ参照書き換えを、テンプレートプロジェクトの作業コピーを用いて検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let base: string;
let dir: string;
let ws: StudioWorkspace;
let data: DataStore;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "liminalia-agent-assets-"));
  dir = join(base, "game");
  cpSync(TEMPLATE, dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
  data = new DataStore(ws.project);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** 素材を実ファイルコピーした作業コピーを作成するヘルパー。 */
async function workcopy(name = "w"): Promise<Workcopy> {
  const w = await createWorkcopy(dir, join(base, name), { path: "", prefer: "copy" });
  if (w.assetsLinked) {
    rmSync(join(w.path, "assets"), { force: true });
    cpSync(join(dir, "assets"), join(w.path, "assets"), { recursive: true, preserveTimestamps: true });
    writeSnapshot(w.path, snapshotAssets(join(dir, "assets")));
    delete w.assetsLinked;
  }
  return w;
}

const ctx = (w: Workcopy, more: Partial<AssetContext> = {}): AssetContext => ({ ws, data, workcopy: w, root: dir, assets: "assets", scenario: "scenario", ...more });

/** 指定寸法の PNG ヘッダを持つテスト用ダミー画像バッファを生成する（`tag` でバイト列を変化させる）。 */
function png(width: number, height: number, tag = ""): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "ascii");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(tag)]);
}

const put = (w: Workcopy, path: string, body: Buffer | string) => {
  mkdirSync(join(w.path, "assets", ...path.split("/").slice(0, -1)), { recursive: true });
  writeFileSync(join(w.path, "assets", ...path.split("/")), body);
};
const mine = (path: string) => join(dir, "assets", ...path.split("/"));
const lineOf = (text: string, needle: string) => text.split("\n").findIndex((l) => l.includes(needle)) + 1;
/** 作業コピー内の `start.lim` の指定行直前にシナリオ行を挿入する（エージェントによる素材参照追加を模擬）。 */
function addScenarioLines(w: Workcopy, before: string, lines: string[]): void {
  const file = join(w.path, "scenario", "start.lim");
  const text = readFileSync(file, "utf8");
  expect(text).toContain(before);
  writeFileSync(file, text.replace(before, `${lines.join("\n")}\n${before}`));
}
/** パス書き換え関数を受け取って作業コピーのシナリオ変更をプロジェクトへ反映するコールバックを生成する。 */
const scenarioAdopt = (w: Workcopy) => (rewrite: Parameters<typeof adopt>[5]) => adopt(w, changedFiles(w), folderWriter(dir), undefined, undefined, rewrite);

describe("素材の変更の一覧", () => {
  it("増えた素材と書き換えた素材を、種類、大きさ、使われ方、置き場の選び、別の名前つきで出し、変わっていないものと動くコードは出さない", async () => {
    const w = await workcopy();
    mkdirSync(join(dir, "assets", "backgrounds", "night"), { recursive: true });
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    put(w, "se/wind_soft.wav", Buffer.from("RIFF----WAVEfmt "));
    put(w, "backgrounds/hill_dusk.webp", png(640, 360, "darker"));
    put(w, "backgrounds/hook.js", "process.exit(1)");
    put(w, "x.ts", "export {}");
    put(w, ".hidden/secret.png", png(1, 1));
    addScenarioLines(w, "@bg hill_dusk.webp", ["@bg cape_dawn.png", "@se wind_soft.wav"]);
    const text = readFileSync(join(w.path, "scenario", "start.lim"), "utf8");

    const list = listAssetChanges(ctx(w));
    expect(list).toMatchObject({ linked: false, removed: 0, touched: [] });
    expect(list.items.map((i) => i.path)).toEqual(["backgrounds/cape_dawn.png", "se/wind_soft.wav", "backgrounds/hill_dusk.webp"]);
    const [dawn, wind, dusk] = list.items as [(typeof list.items)[0], (typeof list.items)[0], (typeof list.items)[0]];
    expect(dawn).toMatchObject({ kind: "backgrounds", name: "cape_dawn.png", status: "added", media: "image", width: 1280, height: 720, existing: null, alt: "cape_dawn_2.png", authorChanged: false });
    expect(dawn.size).toBe(png(1280, 720, "dawn").length);
    expect(dawn.stamp).toBeGreaterThan(0);
    // 保存先フォルダ候補には同一カテゴリのルートとサブフォルダのみが含まれ、別カテゴリは含まれないことを確認
    expect(dawn.folders).toEqual(expect.arrayContaining(["backgrounds", "backgrounds/night"]));
    expect(dawn.folders.every((f) => f === "backgrounds" || f.startsWith("backgrounds/"))).toBe(true);
    // 新規追加素材の使用箇所は作業コピー側シナリオの行番号で集計されることを確認
    expect(dawn.uses).toEqual({ first: { in: "script", file: "start", line: lineOf(text, "@bg cape_dawn.png") }, more: 0 });
    expect(wind).toMatchObject({ kind: "se", status: "added", media: "audio", existing: null });
    expect(wind.width).toBeUndefined();
    expect(wind.uses).toEqual({ first: { in: "script", file: "start", line: lineOf(text, "@se wind_soft.wav") }, more: 0 });
    // 同名既存ありの更新素材はデフォルト動作が上書きとなり、既存プロジェクト側での使用箇所が付与されることを確認
    expect(dusk).toMatchObject({ status: "modified", media: "image", existing: { size: readFileSync(mine("backgrounds/hill_dusk.webp")).length }, alt: "hill_dusk_2.webp", width: 640, height: 360 });
    const now = assetUsage(ws)["backgrounds/hill_dusk.webp"]!;
    expect(dusk.uses).toEqual({ first: now[0], more: now.length - 1 });
    // 作業コピー側シナリオでの使用箇所（`draft`）が新規素材・更新素材の双方に付与されることを確認
    expect(dawn.draft).toEqual(dawn.uses);
    expect(dusk.draft?.first).toMatchObject({ in: "script", file: "start" });
    expect(list.draftUses?.["backgrounds/cape_dawn.png"]).toBe(1);
    expect(list.draftUses?.["backgrounds/hill_dusk.webp"]).toBe(1 + (dusk.draft?.more ?? 0));
    // `uses: false`（反映前検証用の高速モード）ではシナリオ内の使用箇所集計が省略されることを確認
    expect(listAssetChanges(ctx(w), false).draftUses).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain("hook.js");
    removeWorkcopy(dir, w, "");
  });

  it("監視通知が届かない場合も、参照を続けたまま古い素材の差分を破棄する", async () => {
    const w = await workcopy();
    const cache = new DraftCache();
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      const first = cache.read(w, "ready");
      if (!first) return; // OS が再帰監視を提供しない場合は最初からキャッシュしない
      expect(assetChangeCount(ctx(w), first)).toBe(0);
      put(w, "backgrounds/nested/new.png", png(2, 2, "追加"));
      now.mockReturnValue(2000);
      expect(cache.read(w, "ready")).toBe(first);
      now.mockReturnValue(3100);
      expect(assetChangeCount(ctx(w), cache.read(w, "ready"))).toBe(1);
    } finally {
      now.mockRestore();
      cache.close();
      removeWorkcopy(dir, w, "");
    }
  });

  it("件数を読み直すと、作業コピーに後から加えた変更も出る", async () => {
    const w = await workcopy();
    const cache = new DraftCache();
    try {
      const count = () => assetChangeCount(ctx(w), cache.read(w, "ready"));
      expect(count()).toBe(0);
      put(w, "backgrounds/nested/new.png", png(2, 2, "追加"));
      await expect.poll(count, { timeout: 5000 }).toBe(1);
      rmSync(join(w.path, "assets/backgrounds/nested/new.png"));
      await expect.poll(count, { timeout: 5000 }).toBe(0);
    } finally {
      cache.close();
      removeWorkcopy(dir, w, "");
    }
  });

  it("別の名前は、置き場の空いている名前（_2 が空いていなければ _3）。すでに _2 の名前なら次の番号", async () => {
    const w = await workcopy();
    writeFileSync(mine("backgrounds/hill_dusk_2.webp"), "別の素材");
    put(w, "backgrounds/hill_dusk.webp", png(2, 2, "a"));
    put(w, "backgrounds/hill_night_2.webp", png(2, 2, "b"));
    writeFileSync(mine("backgrounds/hill_night_2.webp"), "作者が足した同じ名前");
    const list = listAssetChanges(ctx(w));
    expect(list.items.find((i) => i.path === "backgrounds/hill_dusk.webp")!.alt).toBe("hill_dusk_3.webp");
    expect(list.items.find((i) => i.path === "backgrounds/hill_night_2.webp")!.alt).toBe("hill_night_3.webp");
    removeWorkcopy(dir, w, "");
  });

  it("書けない素材（拡張子、種類のフォルダと合わない中身、空）は、理由つきで出す", async () => {
    const w = await workcopy();
    put(w, "backgrounds/wrong.wav", Buffer.from("RIFF"));
    put(w, "backgrounds/note.txt", "メモ");
    put(w, "backgrounds/empty.png", Buffer.alloc(0));
    const list = listAssetChanges(ctx(w));
    expect(Object.fromEntries(list.items.map((i) => [i.path, i.refused]))).toEqual({ "backgrounds/wrong.wav": "folder", "backgrounds/note.txt": "type", "backgrounds/empty.png": "empty" });
    removeWorkcopy(dir, w, "");
  });

  it("記号リンクと、素材のフォルダの外へ出るものは出さない", async () => {
    const w = await workcopy();
    writeFileSync(join(base, "secret.png"), png(9, 9, "secret"));
    symlinkSync(join(base, "secret.png"), join(w.path, "assets", "backgrounds", "link.png"));
    symlinkSync(base, join(w.path, "assets", "linked-dir"));
    expect(listAssetChanges(ctx(w)).items).toEqual([]);
    removeWorkcopy(dir, w, "");
  });

  it("作業コピーを作ったあとに作者が同じ素材を変えていたら、それが分かる。作業コピーで無くなっていた素材は数だけ", async () => {
    const w = await workcopy();
    put(w, "backgrounds/hill_dusk.webp", png(2, 2, "ai"));
    writeFileSync(mine("backgrounds/hill_dusk.webp"), "作者の書き換え（大きさが違う）");
    rmSync(join(w.path, "assets", "backgrounds", "hill_night.webp"));
    const list = listAssetChanges(ctx(w));
    expect(list.items.map((i) => [i.path, i.authorChanged])).toEqual([["backgrounds/hill_dusk.webp", true]]);
    expect(list.removed).toBe(1);
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/hill_dusk.webp", conflict: "replace-original" }] });
    expect(r.skipped).toEqual([{ path: "backgrounds/hill_dusk.webp", reason: "changed" }]);
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"), "utf8")).toBe("作者の書き換え（大きさが違う）");
    removeWorkcopy(dir, w, "");
  });

  it("素材を作者の素材へのリンクにした作業コピーは、選ぶ一覧を出さず、リンクのしるしと書き換えられた素材を返す", async () => {
    const w = await workcopy();
    const linked = { ...w, assetsLinked: true as const };
    expect(listAssetChanges(ctx(linked))).toMatchObject({ linked: true, items: [], removed: 0 });
    expect(() => adoptAssetChanges(ctx(linked), { id: "t", items: [{ path: "backgrounds/x.png" }] })).toThrow(/リンク/);
    removeWorkcopy(dir, w, "");
  });
});

describe("素材の反映", () => {
  it("確認カードの「すべて反映」では、新しい素材を足し、作者が変えていない立ち絵の差し替えは同じパスへ上書きし、競合が絡むものは残す", async () => {
    const w = await workcopy();
    const normalBefore = readFileSync(mine("characters/akari/normal.webp"));
    put(w, "characters/akari/normal.webp", png(640, 900, "ai-normal"));
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    put(w, "characters/akari/smile.webp", png(640, 900, "ai-smile"));
    writeFileSync(mine("characters/akari/smile.webp"), "作者の書き換え");
    put(w, "characters/akari/surprised.webp", png(640, 900, "ai-surprised"));
    rmSync(mine("characters/akari/surprised.webp"));
    put(w, "backgrounds/hill_new.png", png(1280, 720, "ai-new"));
    writeFileSync(mine("backgrounds/hill_new.png"), "作者が足した同じ名前");

    const items = automaticAssetAdoptItems(ctx(w));
    expect(items).toEqual([{ path: "backgrounds/cape_dawn.png" }, { path: "characters/akari/normal.webp", conflict: "replace-original" }]);
    const r = adoptAssetChanges(ctx(w), { id: "t", items });
    expect(r).toMatchObject({ written: ["backgrounds/cape_dawn.png", "characters/akari/normal.webp"], skipped: [] });
    expect(readFileSync(mine("characters/akari/normal.webp"))).toEqual(png(640, 900, "ai-normal"));
    expect(r.overwritten).toEqual([{ path: "characters/akari/normal.webp", trash: expect.any(String) }]);
    const trash = r.overwritten[0]!.trash!;
    expect(readFileSync(join(dir, ".liminalia", "trash", trash, "characters", "akari", "normal.webp"))).toEqual(normalBefore);
    expect(readFileSync(mine("backgrounds/cape_dawn.png"))).toEqual(png(1280, 720, "dawn"));
    expect(readFileSync(mine("characters/akari/smile.webp"), "utf8")).toBe("作者の書き換え");
    expect(existsSync(mine("characters/akari/surprised.webp"))).toBe(false);
    expect(readFileSync(mine("backgrounds/hill_new.png"), "utf8")).toBe("作者が足した同じ名前");
    removeWorkcopy(dir, w, "");
  });

  it("増えた素材を作者の素材に書き、案の側は変えず、反映済みにする", async () => {
    const w = await workcopy();
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    put(w, "se/wind_soft.wav", Buffer.from("RIFF----WAVEfmt "));
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/cape_dawn.png" }, { path: "se/wind_soft.wav" }] });
    expect(r).toMatchObject({ written: ["backgrounds/cape_dawn.png", "se/wind_soft.wav"], renamed: [], overwritten: [], skipped: [] });
    expect(readFileSync(mine("backgrounds/cape_dawn.png"))).toEqual(png(1280, 720, "dawn"));
    expect(existsSync(mine("se/wind_soft.wav"))).toBe(true);
    expect(readFileSync(join(w.path, "assets", "backgrounds", "cape_dawn.png"))).toEqual(png(1280, 720, "dawn"));
    expect(readAdopted(w.path)["backgrounds/cape_dawn.png"]).toMatchObject({ to: "backgrounds/cape_dawn.png" });
    const again = listAssetChanges(ctx(w)).items;
    expect(again.find((i) => i.path === "backgrounds/cape_dawn.png")!.adopted).toMatchObject({ to: "backgrounds/cape_dawn.png" });
    // 既に反映済みの素材を再度反映しようとした場合は `already` としてスキップされることを確認
    expect(adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/cape_dawn.png" }] }).skipped).toEqual([{ path: "backgrounds/cape_dawn.png", reason: "adopted" }]);
    // 反映後に StudioWorkspace の素材インデックスキャッシュが更新され新素材が含まれることを確認
    expect(JSON.stringify(ws.assets())).toContain("cape_dawn.png");
    removeWorkcopy(dir, w, "");
  });

  it("置き場を選んで反映すると、案の台本で変えた行の指定も、その置き場の名前に書き換えて取り込む", async () => {
    const w = await workcopy();
    mkdirSync(join(dir, "assets", "backgrounds", "night"), { recursive: true });
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    addScenarioLines(w, "@bg hill_dusk.webp", ["@bg cape_dawn.png"]);
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/cape_dawn.png", dest: "backgrounds/night" }], scenario: true }, scenarioAdopt(w));
    expect(r.renamed).toEqual([{ from: "backgrounds/cape_dawn.png", to: "backgrounds/night/cape_dawn.png" }]);
    expect(existsSync(mine("backgrounds/night/cape_dawn.png"))).toBe(true);
    expect(existsSync(mine("backgrounds/cape_dawn.png"))).toBe(false);
    expect(r.scenario).toMatchObject({ written: ["scenario/start.lim"], conflicts: [] });
    const adopted = readFileSync(join(dir, "scenario", "start.lim"), "utf8");
    expect(adopted).toContain("@bg night/cape_dawn.png");
    expect(adopted).toContain("@bg hill_dusk.webp");
    // 別名反映後も作業コピー側のシナリオファイル自体は書き換えられないことを確認
    expect(readFileSync(join(w.path, "scenario", "start.lim"), "utf8")).toContain("@bg cape_dawn.png");
    removeWorkcopy(dir, w, "");
  });

  it("素材を先に反映し、台本をあとで反映しても（確認の面の「反映」を含む）、台本の指定は反映した置き場の名前になる。素材を反映していなければ書き換えない", async () => {
    const w = await workcopy();
    mkdirSync(join(dir, "assets", "backgrounds", "night"), { recursive: true });
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    addScenarioLines(w, "@bg hill_dusk.webp", ["@bg cape_dawn.png"]);
    // 素材未反映の段階ではシナリオ参照リライタが undefined になることを確認
    expect(adoptedAssetRewrite(ctx(w))).toBeUndefined();
    // 先に素材のみをサブフォルダ指定で反映する（シナリオはまだ反映しない）
    adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/cape_dawn.png", dest: "backgrounds/night" }] });
    expect(readFileSync(join(dir, "scenario", "start.lim"), "utf8")).not.toContain("cape_dawn");
    // 後からシナリオを反映した際、保存済みの素材反映記録から参照パス書き換えが適用されることを確認
    const rewrite = adoptedAssetRewrite(ctx(w));
    expect(rewrite).toBeTypeOf("function");
    const r = adopt(w, changedFiles(w), folderWriter(dir), undefined, undefined, rewrite);
    expect(r.written).toEqual(["scenario/start.lim"]);
    expect(readFileSync(join(dir, "scenario", "start.lim"), "utf8")).toContain("@bg night/cape_dawn.png");
    removeWorkcopy(dir, w, "");
  });

  it("素材を別の名前で反映し、台本を二回に分けて一部だけ反映するとき、差分も取り込みと同じ書き換えで見せると、まとまりの番号が合う", async () => {
    const w = await workcopy();
    mkdirSync(join(dir, "assets", "backgrounds", "night"), { recursive: true });
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    // 離れた 2 箇所に新規素材参照行を追加し、2 ハンクの差分を作る
    addScenarioLines(w, "@bg hill_dusk.webp", ["@bg cape_dawn.png"]);
    addScenarioLines(w, "# menu", ["@bg cape_dawn.png time=300ms"]);
    adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/cape_dawn.png", dest: "backgrounds/night" }] });
    const rewrite = adoptedAssetRewrite(ctx(w));
    expect(rewrite).toBeTypeOf("function");
    const path = "scenario/start.lim";
    const lines = (text: string) => text.split("\n");
    // 1 回目: `rewrittenPair` でパス書き換え後の 2 ハンクが取得でき、先頭ハンクのみを部分反映する
    const first = rewrittenPair(filePair(w, path, folderWriter(dir)), path, rewrite);
    expect(hunks(lines(first.taken ?? first.base!), lines(first.theirs!))).toHaveLength(2);
    const r1 = adopt(w, changedFiles(w), folderWriter(dir), [path], { [path]: [0] }, rewrite);
    expect(r1.partial).toEqual([path]);
    expect(readFileSync(join(dir, "scenario", "start.lim"), "utf8")).toContain("@bg night/cape_dawn.png");
    // 2 回目: パス書き換えなしの生ペアでは既反映ハンクまで再度差分として現れてしまうことを確認
    const raw = filePair(w, path, folderWriter(dir));
    expect(raw.taken).toBeDefined();
    expect(hunks(lines(raw.taken!), lines(raw.theirs!))).toHaveLength(2);
    // `rewrittenPair` を通せば未反映の残り 1 ハンクのみになり、取り込み側のハンク番号と一致することを確認
    const second = rewrittenPair(raw, path, rewrite);
    expect(hunks(lines(second.taken!), lines(second.theirs!))).toHaveLength(1);
    const r2 = adopt(w, changedFiles(w), folderWriter(dir), [path], { [path]: [0] }, rewrite);
    expect(r2.partial).toBeUndefined();
    const adopted = readFileSync(join(dir, "scenario", "start.lim"), "utf8");
    expect(adopted.match(/@bg night\/cape_dawn\.png/g)).toHaveLength(2);
    // 別名・別フォルダ反映がない（`rewrite === undefined`）場合は元のペアオブジェクトがそのまま返ることを確認
    expect(rewrittenPair(raw, path, undefined)).toBe(raw);
    removeWorkcopy(dir, w, "");
  });

  it("同じ名前がある素材は、既定で別の名前で足す。元の素材と、案で変えていない行の指定は変えず、案で変えた行だけ新しい名前にする", async () => {
    const w = await workcopy();
    const original = readFileSync(mine("backgrounds/hill_dusk.webp"));
    put(w, "backgrounds/hill_dusk.webp", png(640, 360, "darker"));
    addScenarioLines(w, "# menu", ["@bg hill_dusk.webp time=300ms"]);
    const before = readFileSync(join(dir, "scenario", "start.lim"), "utf8");
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/hill_dusk.webp" }], scenario: true }, scenarioAdopt(w));
    expect(r.renamed).toEqual([{ from: "backgrounds/hill_dusk.webp", to: "backgrounds/hill_dusk_2.webp" }]);
    expect(r.overwritten).toEqual([]);
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(original);
    expect(readFileSync(mine("backgrounds/hill_dusk_2.webp"))).toEqual(png(640, 360, "darker"));
    const adopted = readFileSync(join(dir, "scenario", "start.lim"), "utf8");
    // 既存行の素材参照は維持されたまま、提案で変更・追加された行の参照のみが別名ファイルへ書き換わることを確認
    expect(adopted).toContain("@bg hill_dusk_2.webp time=300ms");
    expect(adopted.split("\n").filter((l) => l === "@bg hill_dusk.webp")).toHaveLength(1);
    expect(adopted.split("\n")).toHaveLength(before.split("\n").length + 1);
    expect(listTrash(ws)).toEqual([]);
    removeWorkcopy(dir, w, "");
  });

  it("上書きすると、元の素材はごみ箱に残す。ごみ箱から直接は戻せない（新しい素材がそこにある）が、「元に戻す」で元の素材が戻り、新しい素材もごみ箱に残る", async () => {
    const w = await workcopy();
    const original = readFileSync(mine("backgrounds/hill_dusk.webp"));
    put(w, "backgrounds/hill_dusk.webp", png(640, 360, "darker"));
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/hill_dusk.webp", conflict: "overwrite" }] });
    expect(r.written).toEqual(["backgrounds/hill_dusk.webp"]);
    expect(r.overwritten).toHaveLength(1);
    const trash = r.overwritten[0]!.trash!;
    expect(r.overwritten[0]!.path).toBe("backgrounds/hill_dusk.webp");
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(png(640, 360, "darker"));
    // 上書き前の元素材が Studio のゴミ箱に退避されていることを確認
    expect(listTrash(ws).find((e) => e.id === trash)!.items).toEqual([{ kind: "backgrounds", path: "hill_dusk.webp" }]);
    expect(readFileSync(join(dir, ".liminalia", "trash", trash, "backgrounds", "hill_dusk.webp"))).toEqual(original);
    // 通常のゴミ箱復元（`restoreTrash`）は復元先に同名の新素材が存在するため拒否されることを確認
    expect(() => restoreTrash(ws, trash)).toThrow(/同じ名前/);
    expect(readdirSync(join(dir, ".liminalia", "trash", trash, "backgrounds"))).toEqual(["hill_dusk.webp"]);
    // `restoreOverwritten` では新素材をゴミ箱へ退避したうえで元素材を元のパスへ復元できることを確認
    expect(restoreOverwritten(ctx(w), "backgrounds/hill_dusk.webp")).toEqual({ restored: "backgrounds/hill_dusk.webp" });
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(original);
    const trashed = listTrash(ws);
    expect(trashed).toHaveLength(1);
    expect(readFileSync(join(dir, ".liminalia", "trash", trashed[0]!.id, "backgrounds", "hill_dusk.webp"))).toEqual(png(640, 360, "darker"));
    // 復元後は反映済み記録が解除され、再度反映可能になることを確認
    expect(readAdopted(w.path)["backgrounds/hill_dusk.webp"]).toBeUndefined();
    expect(() => restoreOverwritten(ctx(w), "backgrounds/hill_dusk.webp")).toThrow(/記録がありません/);
    removeWorkcopy(dir, w, "");
  });

  it("元の素材を残さない指定なら、ごみ箱を使わずに上書きする（戻せないので「元に戻す」は断る）", async () => {
    const w = await workcopy();
    put(w, "backgrounds/hill_dusk.webp", png(640, 360, "darker"));
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/hill_dusk.webp", conflict: "overwrite" }], keepOriginals: false });
    expect(r.overwritten).toEqual([{ path: "backgrounds/hill_dusk.webp", trash: null }]);
    expect(listTrash(ws)).toEqual([]);
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(png(640, 360, "darker"));
    expect(() => restoreOverwritten(ctx(w), "backgrounds/hill_dusk.webp")).toThrow(/残さず/);
    removeWorkcopy(dir, w, "");
  });

  it("ごみ箱から元の素材が消えていたら、新しい素材には触らずに断る", async () => {
    const w = await workcopy();
    put(w, "backgrounds/hill_dusk.webp", png(640, 360, "darker"));
    const r = adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/hill_dusk.webp", conflict: "overwrite" }] });
    rmSync(join(dir, ".liminalia", "trash", r.overwritten[0]!.trash!), { recursive: true, force: true });
    expect(() => restoreOverwritten(ctx(w), "backgrounds/hill_dusk.webp")).toThrow(/ごみ箱に元の素材がありません/);
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(png(640, 360, "darker"));
    removeWorkcopy(dir, w, "");
  });

  it("書けなかった上書きは、ごみ箱へ入れた元の素材を元の場所へ戻す", async () => {
    const w = await workcopy();
    const original = readFileSync(mine("backgrounds/hill_dusk.webp"));
    // 反映途中で作業コピー側のファイルがサイズ超過等の不正ファイルに差し替わった場合のロールバックを確認
    put(w, "backgrounds/hill_dusk.webp", png(640, 360, "darker"));
    const failing = ctx(w, { data: Object.assign(Object.create(data) as DataStore, { upload: () => { throw new Error("ディスクがいっぱいです"); } }) });
    const r = adoptAssetChanges(failing, { id: "t", items: [{ path: "backgrounds/hill_dusk.webp", conflict: "overwrite" }] });
    expect(r.skipped).toEqual([{ path: "backgrounds/hill_dusk.webp", reason: "write" }]);
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(original);
    expect(listTrash(ws)).toEqual([]);
    expect(readAdopted(w.path)).toEqual({});
    removeWorkcopy(dir, w, "");
  });

  it("反映しないもの: 変わった素材の中に無いパス、動くコード、外を指す置き場、別の種類の置き場、隠しフォルダ、種類のフォルダと合わない中身、記号リンク", async () => {
    const w = await workcopy();
    put(w, "backgrounds/ok.png", png(2, 2, "ok"));
    put(w, "backgrounds/hook.js", "process.exit(1)");
    put(w, "backgrounds/wrong.wav", Buffer.from("RIFF"));
    writeFileSync(join(base, "secret.png"), png(9, 9, "secret"));
    symlinkSync(join(base, "secret.png"), join(w.path, "assets", "backgrounds", "link.png"));
    const r = adoptAssetChanges(ctx(w), {
      id: "t",
      items: [
        { path: "../cast.json" },
        { path: "backgrounds/hill_night.webp" },
        { path: "backgrounds/hook.js" },
        { path: "backgrounds/link.png" },
        { path: "backgrounds/wrong.wav" },
        { path: "backgrounds/ok.png", dest: "../../.liminalia/trash" },
        { path: "backgrounds/ok.png", dest: "characters" },
        { path: "backgrounds/ok.png", dest: "backgrounds/.liminalia" },
        { path: "backgrounds/ok.png", dest: "backgrounds/a\\b" },
      ],
    });
    expect(r.written).toEqual([]);
    expect(r.skipped).toEqual([
      { path: "../cast.json", reason: "unchanged" },
      { path: "backgrounds/hill_night.webp", reason: "unchanged" },
      { path: "backgrounds/hook.js", reason: "unchanged" },
      { path: "backgrounds/link.png", reason: "unchanged" },
      { path: "backgrounds/wrong.wav", reason: "folder" },
      { path: "backgrounds/ok.png", reason: "dest" },
      { path: "backgrounds/ok.png", reason: "dest" },
      { path: "backgrounds/ok.png", reason: "dest" },
      { path: "backgrounds/ok.png", reason: "dest" },
    ]);
    expect(existsSync(join(dir, ".liminalia", "trash"))).toBe(false);
    expect(existsSync(join(base, "cast.json"))).toBe(false);
    expect(existsSync(mine("backgrounds/ok.png"))).toBe(false);
    expect(existsSync(mine("backgrounds/hook.js"))).toBe(false);
    removeWorkcopy(dir, w, "");
  });

  it("途中の仕事（動いている、承認待ち）には反映しない", async () => {
    const w = await workcopy();
    put(w, "backgrounds/ok.png", png(2, 2, "ok"));
    expect(() => adoptAssetChanges(ctx(w, { busy: true }), { id: "t", items: [{ path: "backgrounds/ok.png" }] })).toThrow(/途中/);
    expect(existsSync(mine("backgrounds/ok.png"))).toBe(false);
    removeWorkcopy(dir, w, "");
  });

  it("書き換えは、台本の素材の参照だけを替える（台本でないファイルは替えない）", async () => {
    const w = await workcopy();
    mkdirSync(join(dir, "assets", "backgrounds", "night"), { recursive: true });
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    const seen: string[] = [];
    // シナリオ以外に `cast.json` や `liminalia.json` の変更が含まれる場合も同時反映されることを確認
    writeFileSync(join(w.path, "cast.json"), `${readFileSync(join(w.path, "cast.json"), "utf8")}\n`);
    adoptAssetChanges(ctx(w), { id: "t", items: [{ path: "backgrounds/cape_dawn.png", dest: "backgrounds/night" }], scenario: true }, (rewrite) => {
      for (const f of changedFiles(w)) seen.push(`${f.path}:${rewrite!(f.path, "cape_dawn.png", null)}`);
      return { written: [], conflicts: [], merged: [] };
    });
    expect(seen).toEqual(["cast.json:cape_dawn.png"]);
    removeWorkcopy(dir, w, "");
  });
});

describe("案の素材の見本", () => {
  it("作業コピーの画像と音のファイルを返す（種類は拡張子から）", async () => {
    const w = await workcopy();
    put(w, "backgrounds/cape_dawn.png", png(1280, 720, "dawn"));
    put(w, "se/wind_soft.wav", Buffer.from("RIFF----WAVEfmt "));
    expect(assetChangeFile(ctx(w), "backgrounds/cape_dawn.png")).toMatchObject({ file: join(w.path, "assets", "backgrounds", "cape_dawn.png"), type: "image/png" });
    expect(assetChangeFile(ctx(w), "se/wind_soft.wav").type).toMatch(/^audio\//);
    const image = await openDraftPlayImage(ctx(w), "backgrounds/cape_dawn.png");
    if (!("handle" in image)) throw new Error("案の画像がありません");
    try {
      expect(await image.handle.readFile()).toEqual(png(1280, 720, "dawn"));
    } finally {
      await image.handle.close();
    }
    await expect(openDraftPlayImage(ctx(w), "se/wind_soft.wav")).rejects.toThrow();
    expect(await openDraftPlayImage(ctx({ ...w, assetsLinked: true }), "backgrounds/海 岸.png"))
      .toEqual({ location: `/assets/backgrounds/${encodeURIComponent("海 岸.png")}` });
    removeWorkcopy(dir, w, "");
  });

  it("外を指すパス、隠しフォルダ、記号リンク、画像と音のほかの種類、無いファイルは断る", async () => {
    const w = await workcopy();
    writeFileSync(join(base, "secret.png"), png(9, 9, "secret"));
    symlinkSync(join(base, "secret.png"), join(w.path, "assets", "backgrounds", "link.png"));
    symlinkSync(base, join(w.path, "assets", "linked-dir"));
    put(w, "backgrounds/hook.js", "process.exit(1)");
    put(w, ".hidden/x.png", png(1, 1));
    for (const bad of ["../cast.json", "../../game/cast.json", "backgrounds/../../cast.json", "/etc/passwd", "backgrounds/link.png", "linked-dir/secret.png", "backgrounds/hook.js", ".hidden/x.png", "backgrounds/none.png", "", "backgrounds", "backgrounds\\x.png"]) {
      expect(() => assetChangeFile(ctx(w), bad), bad).toThrow();
      await expect(openDraftPlayImage(ctx(w), bad), bad).rejects.toThrow();
    }
    expect(lstatSync(join(w.path, "assets", "backgrounds", "link.png")).isSymbolicLink()).toBe(true);
    removeWorkcopy(dir, w, "");
  });
});

describe("反映の頼みの形", () => {
  it("決まった形だけを受ける（id、items の数と長さ、conflict の値）", () => {
    expect(parseAssetAdopt({ id: "t1", items: [{ path: "backgrounds/a.png", dest: "backgrounds/night", conflict: "overwrite" }, { path: "se/b.wav" }], scenario: true, keepOriginals: false })).toEqual({
      id: "t1",
      items: [{ path: "backgrounds/a.png", dest: "backgrounds/night", conflict: "overwrite" }, { path: "se/b.wav" }],
      scenario: true,
      keepOriginals: false,
    });
    expect(parseAssetAdopt({ id: "t1", items: [] })).toEqual({ id: "t1", items: [] });
    for (const bad of [null, "x", { items: [] }, { id: "../x", items: [] }, { id: "t", items: "no" }, { id: "t", items: [{}] }, { id: "t", items: [{ path: 3 }] }, { id: "t", items: [{ path: "a", conflict: "delete" }] }, { id: "t", items: [{ path: "a", dest: 5 }] }, { id: "t", items: [{ path: "x".repeat(600) }] }, { id: "t", items: Array.from({ length: 501 }, () => ({ path: "a" })) }, { id: "t", items: [], scenario: "yes" }, { id: "t", items: [], keepOriginals: 0 }]) {
      expect(() => parseAssetAdopt(bad), JSON.stringify(bad)?.slice(0, 60)).toThrow();
    }
  });
});
