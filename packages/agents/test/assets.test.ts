import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adopt, assetFiles, changedFiles, createWorkcopy, diffAssets, folderWriter, readAdopted, removeWorkcopy, openWorkcopy, filePair, writeAdopted, ASSET_SNAPSHOT, type Workcopy } from "../src/index.ts";

/**
 * 作業コピー内で追加・変更されたアセットの差分検出テスト（作成時スナップショットとのサイズ・mtime 比較）。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

let work: string;
let root: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-asset-diff-"));
  root = join(work, "game");
  cpSync(TEMPLATE, root, { recursive: true });
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

/** アセットをコピー方式で複製した作業コピー（作成時スナップショット付き）を作成する。 */
async function copy(name = "w"): Promise<Workcopy> {
  return createWorkcopy(root, join(work, name), { path: "", prefer: "copy" });
}

const first = (dir: string) => assetFiles(join(root, "assets", dir))[0]!;

describe("作業コピーの素材の見分け", () => {
  it("書き換えていない素材は変わっていない。増えた素材と、書き換えた素材（大きさか更新の時刻）が、変わったものとして出る", async () => {
    const w = await copy();
    expect(existsSync(join(w.path, ASSET_SNAPSHOT))).toBe(true);
    expect(diffAssets(w, root)).toEqual({ linked: false, changes: [], removed: 0 });
    const bg = first("backgrounds");
    // 新規アセットを追加する
    mkdirSync(join(w.path, "assets", "backgrounds", "night"), { recursive: true });
    writeFileSync(join(w.path, "assets", "backgrounds", "night", "cape_dawn.png"), "新しい絵");
    // 既存アセットを異なるファイルサイズで上書きする
    writeFileSync(join(w.path, "assets", "backgrounds", bg), "書き換えた絵（大きさが違う）");
    // ファイルサイズは同じまま更新時刻のみ変更する
    const other = assetFiles(join(root, "assets", "backgrounds"))[1];
    if (other) {
      const body = readFileSync(join(w.path, "assets", "backgrounds", other));
      writeFileSync(join(w.path, "assets", "backgrounds", other), body);
      utimesSync(join(w.path, "assets", "backgrounds", other), new Date(), new Date(Date.now() + 60_000));
    }
    const d = diffAssets(w, root);
    expect(d.linked).toBe(false);
    expect(d.changes.find((c) => c.path === "backgrounds/night/cape_dawn.png")).toMatchObject({ status: "added", existing: null, authorChanged: false });
    expect(d.changes.find((c) => c.path === `backgrounds/${bg}`)).toMatchObject({ status: "modified", authorChanged: false });
    expect(d.changes.find((c) => c.path === `backgrounds/${bg}`)!.existing).toBeGreaterThan(0);
    if (other) expect(d.changes.find((c) => c.path === `backgrounds/${other}`)?.status).toBe("modified");
    removeWorkcopy(root, w, "");
  });

  it("動くコードは、素材のフォルダの中でも数えない。記号リンクはたどらず、素材のフォルダの外へも出ない", async () => {
    const w = await copy();
    writeFileSync(join(w.path, "assets", "others-plugin.js"), "process.exit(1)");
    writeFileSync(join(w.path, "assets", "backgrounds", "x.ts"), "export {}");
    // エージェントが配置した外部ファイルへのシンボリックリンク（無視されるべき項目）
    writeFileSync(join(work, "secret.txt"), "秘密");
    symlinkSync(join(work, "secret.txt"), join(w.path, "assets", "backgrounds", "link.png"));
    symlinkSync(work, join(w.path, "assets", "linked-dir"));
    const names = diffAssets(w, root).changes.map((c) => c.path);
    expect(names).toEqual([]);
    expect(assetFiles(join(w.path, "assets"))).not.toContain("backgrounds/link.png");
    expect(assetFiles(join(w.path, "assets")).some((f) => f.startsWith("linked-dir/"))).toBe(false);
    expect(lstatSync(join(w.path, "assets", "backgrounds", "link.png")).isSymbolicLink()).toBe(true);
    removeWorkcopy(root, w, "");
  });

  it("作業コピーを作ったあとに、作者が同じ名前の素材を足したり変えたりしていたら、それが分かる", async () => {
    const w = await copy();
    const bg = first("backgrounds");
    // 作業コピー作成後に本体側とエージェント側の双方が同名のアセットを新規追加したケース
    writeFileSync(join(root, "assets", "backgrounds", "same.png"), "作者の絵");
    writeFileSync(join(w.path, "assets", "backgrounds", "same.png"), "エージェントの絵");
    // エージェントが変更したアセットを、本体側でも後から別内容に変更したケース
    writeFileSync(join(w.path, "assets", "backgrounds", bg), "エージェントの書き換え");
    writeFileSync(join(root, "assets", "backgrounds", bg), "作者の書き換え（別の大きさ）");
    const d = diffAssets(w, root);
    expect(d.changes.find((c) => c.path === "backgrounds/same.png")).toMatchObject({ status: "added", existing: Buffer.byteLength("作者の絵") });
    expect(d.changes.find((c) => c.path === `backgrounds/${bg}`)).toMatchObject({ status: "modified", authorChanged: true });
    removeWorkcopy(root, w, "");
  });

  it("作業コピーに無くなっていた素材は、数だけ知らせる（反映では消さない）", async () => {
    const w = await copy();
    rmSync(join(w.path, "assets", "backgrounds", first("backgrounds")));
    expect(diffAssets(w, root)).toMatchObject({ changes: [], removed: 1 });
    removeWorkcopy(root, w, "");
  });

  it("作った時点の一覧が無い（前の版の）作業コピーは、作者の素材に無いものを増えたもの、大きさが違うものを書き換えた（確かでない）ものとして出す", async () => {
    const w = await copy();
    rmSync(join(w.path, ASSET_SNAPSHOT));
    writeFileSync(join(w.path, "assets", "backgrounds", "new.png"), "新しい");
    writeFileSync(join(w.path, "assets", "backgrounds", first("backgrounds")), "大きさが違う");
    const d = diffAssets(w, root);
    expect(d.changes.find((c) => c.path === "backgrounds/new.png")).toMatchObject({ status: "added" });
    expect(d.changes.find((c) => c.path === `backgrounds/${first("backgrounds")}`)).toMatchObject({ status: "modified", unsure: true });
    removeWorkcopy(root, w, "");
  });

  it("外部の共有素材を案の内側に写し、設定の差分には作者のパスを使う", async () => {
    const shared = join(work, "shared");
    cpSync(join(root, "assets"), shared, { recursive: true });
    const cfg = join(root, "liminalia.json");
    const original = JSON.stringify({ ...JSON.parse(readFileSync(cfg, "utf8")), paths: { assets: "../shared" } });
    writeFileSync(cfg, original);
    const w = await createWorkcopy(root, join(work, "external"), { path: "", assets: "../shared" });
    const draftConfig = join(w.path, "liminalia.json");
    const staged = JSON.parse(readFileSync(draftConfig, "utf8"));
    expect(resolve(w.path, staged.paths.assets).startsWith(w.path + sep)).toBe(true);
    const file = join(w.path, staged.paths.assets, "backgrounds", "added.png");
    writeFileSync(file, "案の絵");
    expect(existsSync(join(shared, "backgrounds", "added.png"))).toBe(false);
    expect(diffAssets(w, root, "../shared").changes.map((c) => c.path)).toEqual(["backgrounds/added.png"]);
    expect(changedFiles(w, "../shared")).toEqual([]);
    writeFileSync(draftConfig, JSON.stringify({ ...staged, title: "別の題" }));
    const pair = filePair(openWorkcopy(w.path)!, "liminalia.json", folderWriter(root));
    expect(JSON.parse(pair.theirs!)).toMatchObject({ title: "別の題", paths: { assets: "../shared" } });
    expect(pair.mine).toBe(original);
  });

  it("素材をリンクにした作業コピーは、比べず、リンクのしるしだけを返す（書いた素材はもう作者の素材に入っている）", () => {
    expect(diffAssets({ path: join(work, "nothing"), assetsLinked: true }, root)).toEqual({ linked: true, changes: [], removed: 0 });
  });

  it("作業コピーを作ると、作った時点の素材の一覧を書く", async () => {
    const w = await createWorkcopy(root, join(work, "snap"), { path: "", prefer: "copy" });
    expect(existsSync(join(w.path, ASSET_SNAPSHOT))).toBe(true);
    const snap = JSON.parse(readFileSync(join(w.path, ASSET_SNAPSHOT), "utf8")) as Record<string, [number, number]>;
    expect(Object.keys(snap).sort()).toEqual(assetFiles(join(root, "assets")));
    removeWorkcopy(root, w, "");
  });
});

describe("反映した素材の記録", () => {
  it("作業コピーの中に書き、読み直せる。読めない記録や形の違う項目は捨てる", async () => {
    const w = await copy();
    expect(readAdopted(w.path)).toEqual({});
    writeAdopted(w.path, {
      "backgrounds/a.png": { to: "backgrounds/a_2.png", at: "2026-11-29T00:00:00.000Z" },
      "backgrounds/b.png": { to: "backgrounds/b.png", at: "2026-11-29T00:00:00.000Z", overwrote: { trash: "20261129-000000-000" } },
    });
    expect(readAdopted(w.path)["backgrounds/b.png"]).toEqual({ to: "backgrounds/b.png", at: "2026-11-29T00:00:00.000Z", overwrote: { trash: "20261129-000000-000" } });
    expect(Object.keys(readAdopted(w.path))).toEqual(["backgrounds/a.png", "backgrounds/b.png"]);
    // スキーマに合わない不正なエントリのみ除外し、正常なエントリは維持する
    writeFileSync(join(w.path, ".liminalia-task", "assets-adopted.json"), JSON.stringify({ ok: { to: "x/y.png", at: "t" }, bad: { to: 3 }, worse: "text", trash: { to: "a/b.png", at: "t", overwrote: { trash: 5 } } }));
    expect(Object.keys(readAdopted(w.path))).toEqual(["ok"]);
    writeFileSync(join(w.path, ".liminalia-task", "assets-adopted.json"), "{壊れた");
    expect(readAdopted(w.path)).toEqual({});
    removeWorkcopy(root, w, "");
  });
});

describe("取り込みでの台本の書き換え", () => {
  it("書き換えを渡すと、案の台本を書き換えたものを書く（渡さなければ今までどおり）", async () => {
    const w = await copy();
    const start = readFileSync(join(w.path, "scenario", "start.lim"), "utf8");
    writeFileSync(join(w.path, "scenario", "start.lim"), start.replace("@bg hill_dusk.webp", "@bg hill_dusk.webp\n@bg hill_morning.webp"));
    const seen: { path: string; base: string | null }[] = [];
    const r = adopt(w, changedFiles(w), folderWriter(root), undefined, undefined, (path, text, base) => {
      seen.push({ path, base });
      return text.replace("@bg hill_morning.webp", "@bg hill_morning_2.webp");
    });
    expect(r.written).toEqual(["scenario/start.lim"]);
    expect(seen).toEqual([{ path: "scenario/start.lim", base: start }]);
    const adopted = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    expect(adopted).toContain("@bg hill_morning_2.webp");
    // 作業コピー上の元ファイル自体は書き換えない
    expect(readFileSync(join(w.path, "scenario", "start.lim"), "utf8")).toContain("@bg hill_morning.webp");
    removeWorkcopy(root, w, "");
  });

  it("作者も同じファイルを変えていれば、書き換えたものを案の側にして三者マージする", async () => {
    const w = await copy();
    const start = readFileSync(join(w.path, "scenario", "start.lim"), "utf8");
    writeFileSync(join(w.path, "scenario", "start.lim"), start.replace("@bg hill_dusk.webp", "@bg hill_dusk.webp\n@bg hill_morning.webp"));
    // プロジェクト本体側では別箇所（先頭コメント）を編集して 3-way マージを発生させる
    writeFileSync(join(root, "scenario", "start.lim"), start.replace("// 星を待つ丘", "// 星を待つ丘（作者の追記）"));
    const r = adopt(w, changedFiles(w), folderWriter(root), undefined, undefined, (_p, text) => text.replace("@bg hill_morning.webp", "@bg hill_morning_2.webp"));
    expect(r.merged).toEqual(["scenario/start.lim"]);
    const adopted = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    expect(adopted).toContain("星を待つ丘（作者の追記）");
    expect(adopted).toContain("@bg hill_morning_2.webp");
    removeWorkcopy(root, w, "");
  });
});
