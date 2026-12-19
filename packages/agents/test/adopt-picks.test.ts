import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { applyHunks } from "@liminalia/editor/merge3";
import { hunks } from "@liminalia/editor/line-diff";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as workcopies from "../src/workcopy.ts";
import { adopt, changedFiles, createWorkcopy, filePair, folderWriter, TaskManager, type AgentDefinition, type TaskRecord, type Workcopy } from "../src/index.ts";

/**
 * ハンク単位の部分反映（picks）のテスト。3-way マージとの整合性を検証する:
 * 選択したハンクのみをベースに適用したテキストを theirs の代わりとし、プロジェクト本体側も編集されていれば 3-way マージを行う。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FIX = resolve(import.meta.dirname, "fixtures");
const FILE = "scenario/start.lim";

/** ベースシナリオ（空行および同一行 `@end` が繰り返される構造）。 */
const BASE = ["# a", "行 1", "", "行 2", "@end", "", "# b", "行 3", "", "行 4", "@end", "", "# c", "行 5", "", "行 6", "@end", ""].join("\n");
/** 作業コピー側の変更後シナリオ（3 ハンク: 0 はシーン a への行追加、1 はシーン b の書き換え、2 はシーン c 末尾への新シーン追加）。 */
const THEIRS = ["# a", "行 1", "AI が a に足した行", "", "行 2", "@end", "", "# b", "行 3 改", "", "行 4", "@end", "", "# c", "行 5", "", "行 6", "@end", "", "# d", "行 7", "@end", ""].join("\n");

let work: string;
let root: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-picks-"));
  root = join(work, "game");
  cpSync(TEMPLATE, root, { recursive: true });
  writeFileSync(join(root, FILE), BASE);
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const mine = () => readFileSync(join(root, FILE), "utf8");
const setMine = (text: string) => writeFileSync(join(root, FILE), text);

async function copy(theirs = THEIRS, name = "w"): Promise<Workcopy> {
  const w = await createWorkcopy(root, join(work, name), { path: "" });
  writeFileSync(join(w.path, FILE), theirs);
  return w;
}

const take = (w: Workcopy, picks?: Record<string, number[]>, paths?: string[]) => adopt(w, changedFiles(w), folderWriter(root), paths, picks);

describe("applyHunks", () => {
  it("選んだまとまりだけを元に当てる（すべてなら作業コピー、何も無ければ元）", () => {
    expect(hunks(BASE.split("\n"), THEIRS.split("\n"))).toHaveLength(3);
    expect(applyHunks(BASE, THEIRS, [0, 1, 2])).toBe(THEIRS);
    expect(applyHunks(BASE, THEIRS, [])).toBe(BASE);
    const one = applyHunks(BASE, THEIRS, [1]);
    expect(one).toContain("行 3 改");
    expect(one).not.toContain("AI が a に足した行");
    expect(one).not.toContain("# d");
    // 範囲外のハンクインデックスは無視される
    expect(applyHunks(BASE, THEIRS, [7, -1])).toBe(BASE);
  });
});

describe("まとまりを選んで反映", () => {
  it("(a) すべて選ぶと、picks なしと同じ結果", async () => {
    const w = await copy();
    const r = take(w, { [FILE]: [0, 1, 2] });
    expect(r).toEqual({ written: [FILE], conflicts: [], merged: [] });
    expect(mine()).toBe(THEIRS);
  });

  it("(b) 一つも選ばないと、何も書かない（残す）", async () => {
    const w = await copy();
    const r = take(w, { [FILE]: [] });
    expect(r).toEqual({ written: [], conflicts: [], merged: [], skipped: [FILE] });
    expect(mine()).toBe(BASE);
  });

  it("(c) 一部だけ選ぶと、その部分だけ入り、一部だけの印が付く", async () => {
    const w = await copy();
    const r = take(w, { [FILE]: [0, 2] });
    expect(r.written).toEqual([FILE]);
    expect(r.partial).toEqual([FILE]);
    expect(mine()).toContain("AI が a に足した行");
    expect(mine()).toContain("# d");
    expect(mine()).toContain("行 3\n");
    expect(mine()).not.toContain("行 3 改");
  });

  it("(d) 作者が作業のあとに別の行を変えていても、部分選びで作者の変更は消えず、三者マージされる", async () => {
    const w = await copy();
    setMine(BASE.replace("行 6", "作者が直した行 6"));
    const r = take(w, { [FILE]: [1] });
    expect(r.written).toEqual([FILE]);
    expect(r.merged).toEqual([FILE]);
    expect(r.partial).toEqual([FILE]);
    expect(mine()).toContain("作者が直した行 6");
    expect(mine()).toContain("行 3 改");
    expect(mine()).not.toContain("AI が a に足した行");
  });

  it("(e) 選んだまとまりが作者の変更とぶつかれば書かない。選ばなかったまとまりが重なっても衝突にしない", async () => {
    const w = await copy();
    setMine(BASE.replace("行 3", "作者の行 3"));
    // ハンク 1（行 3 の書き換え）を選択すると本体側の編集と競合する
    const clash = take(w, { [FILE]: [1] });
    expect(clash.conflicts).toEqual([FILE]);
    expect(clash.written).toEqual([]);
    expect(mine()).toContain("作者の行 3");
    // 競合するハンク 1 を除外すれば残りのハンクは正常に反映される
    const r = take(w, { [FILE]: [0, 2] });
    expect(r.conflicts).toEqual([]);
    expect(r.written).toEqual([FILE]);
    expect(r.partial).toEqual([FILE]);
    expect(mine()).toContain("作者の行 3");
    expect(mine()).toContain("AI が a に足した行");
    expect(mine()).toContain("# d");
  });

  it("(f) 二回に分けて取り込むと、一回で全部取り込んだ結果と同じ（同じ変更は三者マージが一つにする）", async () => {
    const once = await copy(THEIRS, "once");
    take(once);
    const all = mine();
    expect(all).toBe(THEIRS);

    setMine(BASE);
    const w = await copy(THEIRS, "twice");
    const first = take(w, { [FILE]: [2] });
    expect(first.partial).toEqual([FILE]);
    // 残りの未反映ハンクは最終反映内容（taken）と作業コピー（theirs）の差分で再計算され、2 件になる
    const pair = filePair(w, FILE, folderWriter(root));
    expect(pair.taken).toBe(mine());
    expect(hunks(pair.taken!.split("\n"), THEIRS.split("\n"))).toHaveLength(2);
    const second = take(w, { [FILE]: [0, 1] });
    expect(second.partial).toBeUndefined();
    expect(second.conflicts).toEqual([]);
    expect(mine()).toBe(all);
    expect(filePair(w, FILE, folderWriter(root)).taken).toBeUndefined();
    // 全反映後に再度 adopt を呼んでも結果が変わらない（冪等性）
    take(w, { [FILE]: [0, 1, 2] });
    expect(mine()).toBe(all);
    take(w);
    expect(mine()).toBe(all);
  });

  it("(f) 作者が別の所を変えていても、二回に分けた結果は一回の結果と同じ", async () => {
    const edited = BASE.replace("行 2", "作者の行 2");
    const once = await copy(THEIRS, "once");
    setMine(edited);
    take(once);
    const all = mine();
    expect(all).toContain("作者の行 2");
    expect(all).toContain("# d");

    setMine(BASE);
    const w = await copy(THEIRS, "twice");
    setMine(edited);
    expect(take(w, { [FILE]: [2] }).partial).toEqual([FILE]);
    const second = take(w, { [FILE]: [0, 1] });
    expect(second.partial).toBeUndefined();
    expect(mine()).toBe(all);
    // 残りの変更を picks 指定なしで一括反映しても、反映済みハンクが二重適用されない
    setMine(BASE);
    const w3 = await copy(THEIRS, "plain");
    setMine(edited);
    take(w3, { [FILE]: [2] });
    take(w3);
    expect(mine()).toBe(all);
  });

  it("(h) コード（.js、.ts）はファイル単位のまま反映せず、シナリオでないファイルは picks を無視する", async () => {
    const w = await copy();
    mkdirSync(join(w.path, "plugins"), { recursive: true });
    writeFileSync(join(w.path, "plugins", "x.js"), "export default 1;\n");
    writeFileSync(join(w.path, "plugins", "y.ts"), "export default 2;\n");
    const settings = readFileSync(join(w.path, "liminalia.json"), "utf8");
    writeFileSync(join(w.path, "liminalia.json"), settings.replace("{", '{\n  "x": 1,'));
    const r = take(w, { "plugins/x.js": [0], "plugins/y.ts": [], "liminalia.json": [] });
    expect(r.conflicts.sort()).toEqual(["plugins/x.js", "plugins/y.ts"]);
    // liminalia.json（非 .lim ファイル）は空の picks 指定を無視してファイル全体が反映される
    expect(r.written).toContain("liminalia.json");
    expect(r.skipped).toBeUndefined();
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toContain('"x": 1');
  });

  it("足したシナリオは、まとまりに分けない（空なら残し、ほかはファイルごと）", async () => {
    const w = await copy();
    writeFileSync(join(w.path, "scenario", "new.lim"), "# n\n新しい。\n");
    const r = take(w, { "scenario/new.lim": [] }, ["scenario/new.lim"]);
    expect(r.skipped).toEqual(["scenario/new.lim"]);
    const r2 = take(w, { "scenario/new.lim": [0] }, ["scenario/new.lim"]);
    expect(r2.written).toEqual(["scenario/new.lim"]);
    expect(r2.partial).toBeUndefined();
  });
});

describe("TaskManager の反映", { timeout: 30_000 }, () => {
  const cli: AgentDefinition = { id: "cli:fake", name: "fake", protocol: "cli", command: process.execPath, args: [join(FIX, "fake-cli.mjs")], source: "local", prompt: "argv" };

  function manager(assetLimit = 256 * 1024 * 1024): TaskManager {
    return new TaskManager({
      assetLimit,
      root,
      title: "見本",
      store: join(work, "store"),
      env: process.env,
      gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }),
      writer: folderWriter(root),
      changed: () => undefined,
    });
  }

  async function readyTask(): Promise<{ m: TaskManager; t: TaskRecord }> {
    const m = manager();
    const [t] = m.start({ prompt: "足して", agents: [cli] });
    const end = Date.now() + 20_000;
    while (m.get(t!.id)!.status !== "ready") {
      if (Date.now() > end) throw new Error(`待ちきれません: ${m.get(t!.id)!.status} ${m.get(t!.id)!.error ?? ""}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    // 作業コピーのシナリオを 3 ハンクの変更内容に書き換える
    writeFileSync(join(m.workcopyPath(t!.id)!, FILE), THEIRS);
    await m.recheck(t!.id);
    return { m, t: m.get(t!.id)! };
  }

  it("削除できなかった作業コピーは確認済みの案として反映できる", async () => {
    const { m, t } = await readyTask();
    const copy = m.workcopyPath(t.id);
    const remove = vi.spyOn(workcopies, "removeWorkcopy").mockImplementationOnce(() => {
      throw Object.assign(new Error("workcopy busy"), { code: "EACCES" });
    });
    try {
      await expect(m.discard(t.id)).rejects.toMatchObject({ code: "EACCES" });
      expect(m.workcopyPath(t.id)).toBe(copy);
      expect(m.get(t.id)?.status).toBe("ready");
      expect(m.adopt(t.id).status).toBe("adopted");
      expect(mine()).toBe(THEIRS);
    } finally {
      remove.mockRestore();
      await m.closeAll();
    }
  });

  it.each(["一括", "個別", "再起動後に残りを一括"] as const)("隣接する作者の編集とマージした案を反映済みにする（%s）", async (mode) => {
    const { m, t } = await readyTask();
    const w = m.workcopyPath(t.id)!;
    const second = "scenario/second.lim";
    writeFileSync(join(w, FILE), BASE.replace("行 3", "行 3 改"));
    writeFileSync(join(w, second), "# second\n追加。\n");
    await m.recheck(t.id);
    setMine(BASE.replace("# b", "# b2"));
    let current = m;
    try {
      if (mode !== "一括") {
        expect(m.adopt(t.id, [FILE]).status).toBe("ready");
        if (mode === "再起動後に残りを一括") {
          await m.closeAll();
          current = manager();
        }
      }
      const result = current.adopt(t.id, mode === "個別" ? [second] : undefined);
      expect(mine()).toBe(BASE.replace("# b", "# b2").replace("行 3", "行 3 改"));
      expect(result.adopted?.conflicts).toEqual([]);
      expect(result.status).toBe("adopted");
    } finally {
      await current.closeAll();
    }
  });

  it("マージ済みの本文が外部で元に戻されたときは、残りを反映しても完了にしない", async () => {
    const { m, t } = await readyTask();
    const w = m.workcopyPath(t.id)!;
    const second = "scenario/second.lim";
    writeFileSync(join(w, FILE), BASE.replace("行 3", "行 3 改"));
    writeFileSync(join(w, second), "# second\n追加。\n");
    await m.recheck(t.id);
    const author = BASE.replace("# b", "# b2");
    setMine(author);
    expect(m.adopt(t.id, [FILE]).status).toBe("ready");
    setMine(author);
    expect(m.adopt(t.id, [second]).status).toBe("ready");
    expect(mine()).toBe(author);
    await m.closeAll();
  });

  it("再チェックに別の再チェックを重ねず、反映済みの案もそのままにする", async () => {
    const { m, t } = await readyTask();
    const first = m.recheck(t.id);
    await expect(m.recheck(t.id)).rejects.toMatchObject({ status: 409 });
    expect((await first).status).toBe("ready");
    expect(m.adopt(t.id).status).toBe("adopted");
    await expect(m.recheck(t.id)).rejects.toMatchObject({ status: 409 });
    expect(m.get(t.id)?.status).toBe("adopted");
    await m.closeAll();
  });

  it("照合印のない旧記録は表示だけでき、再チェック後は再起動しても確認した案を反映できる", async () => {
    const { m, t } = await readyTask();
    await m.closeAll();
    // UI 用のレコードにはディスク保存専用の照合印がない。旧形式の保存データとして使用する。
    expect(t).not.toHaveProperty("proposalReview");
    writeFileSync(join(work, "store", "tasks", `${t.id}.json`), JSON.stringify(t));
    const legacy = manager();
    expect(legacy.pair(t.id, FILE).theirs).toBe(THEIRS);
    expect(() => legacy.adopt(t.id)).toThrowError(expect.objectContaining({ status: 409 }));
    expect(mine()).toBe(BASE);
    const checked = await legacy.recheck(t.id);
    expect(checked.updated).not.toBe(t.updated);
    await legacy.closeAll();
    const reopened = manager();
    expect(reopened.adopt(t.id).status).toBe("adopted");
    expect(mine()).toBe(THEIRS);
    await reopened.closeAll();
  });

  it("素材が選択後に消えたり上限を超えたりしたときは再確認に戻す", async () => {
    const { m, t } = await readyTask();
    await m.closeAll();
    const limited = manager(16);
    const asset = "backgrounds/review.png";
    const path = join(t.workcopy!.path, "assets", asset);
    mkdirSync(join(t.workcopy!.path, "assets", "backgrounds"), { recursive: true });
    writeFileSync(path, Buffer.alloc(16));
    await limited.recheck(t.id);
    expect(() => limited.checkAssets(t.id, [asset])).not.toThrow();
    expect(() => limited.checkAssets(t.id, [asset, asset])).toThrowError(expect.objectContaining({ status: 409 }));
    rmSync(path);
    expect(() => limited.checkAssets(t.id, [asset])).toThrowError(expect.objectContaining({ status: 409 }));
    writeFileSync(path, Buffer.alloc(17));
    await limited.recheck(t.id);
    expect(() => limited.checkAssets(t.id, [asset])).toThrowError(expect.objectContaining({ status: 409 }));
    expect(mine()).toBe(BASE);
    await limited.closeAll();
  });

  it("行数の等しい別の版は再チェックまで反映しない。照合後はその時点の文字列だけを使う", async () => {
    const { m, t } = await readyTask();
    const path = join(t.workcopy!.path, FILE);
    const next = THEIRS.replace("行 3 改", "行 3 続");
    writeFileSync(path, next);
    expect(() => m.pair(t.id, FILE)).toThrowError(expect.objectContaining({ status: 409 }));
    expect(() => m.adopt(t.id, [FILE], { [FILE]: [1] })).toThrowError(expect.objectContaining({ status: 409 }));
    expect(mine()).toBe(BASE);
    await m.recheck(t.id);
    const apply = m.prepareAdopt(t.id);
    writeFileSync(path, THEIRS);
    expect(apply().status).toBe("adopted");
    expect(mine()).toBe(next);
    expect(apply).toThrowError(expect.objectContaining({ status: 409 }));
    await m.closeAll();
  });

  it("表示したあとに増えたファイルや、変わった参照名にそのまま反映しない", async () => {
    const { m, t } = await readyTask();
    expect(() => m.adopt(t.id, [FILE], { [FILE]: [0] }, (_p, text) => text.replace("行 3 改", "行 3 続"))).toThrowError(expect.objectContaining({ status: 409 }));
    writeFileSync(join(t.workcopy!.path, "scenario", "new.lim"), "# n\n追加。\n");
    expect(() => m.adopt(t.id)).toThrowError(expect.objectContaining({ status: 409 }));
    expect(mine()).toBe(BASE);
    expect(t.status).toBe("ready");
    await m.closeAll();
  });

  it("一部だけ取り込んだうちは反映済みにせず、残りを取り込むと反映済みになる。記録は取り込んだファイルを重ねる", async () => {
    const { m, t } = await readyTask();
    const one = m.adopt(t.id, undefined, { [FILE]: [1] });
    expect(one.status).toBe("ready");
    expect(one.adopted).toEqual({ written: [FILE], conflicts: [], merged: [], partial: [FILE] });
    // 残りの 2 ハンク（再計算後の 0 始まりインデックス）を反映する
    const two = m.adopt(t.id, undefined, { [FILE]: [0, 1] });
    expect(two.status).toBe("adopted");
    expect(two.adopted).toEqual({ written: [FILE], conflicts: [], merged: [] });
    expect(mine()).toBe(THEIRS);
  });

  it("ぶつかったファイルが、続けて頼んだあとに元へ戻れば、前のぶつかった印は残らない", async () => {
    const { m, t } = await readyTask();
    setMine(BASE.replace("行 3", "作者の行 3"));
    expect(m.adopt(t.id).adopted?.conflicts).toEqual([FILE]);
    // 追加指示で作業コピー側の start.lim が元に戻り、別ファイルが新規追加された状況を再現する
    const w = m.workcopyPath(t.id)!;
    writeFileSync(join(w, FILE), BASE);
    writeFileSync(join(w, "scenario", "new.lim"), "# n\n新しい。\n");
    await m.recheck(t.id);
    const r = m.adopt(t.id);
    expect(r.adopted?.conflicts).toEqual([]);
    expect(r.status).toBe("adopted");
  });

  it("一つも選ばなかったファイルがあるうちは反映済みにしない", async () => {
    const { m, t } = await readyTask();
    const r = m.adopt(t.id, undefined, { [FILE]: [] });
    expect(r.status).toBe("ready");
    expect(r.adopted).toEqual({ written: [], conflicts: [], merged: [] });
    expect(mine()).toBe(BASE);
    expect(m.adopt(t.id).status).toBe("adopted");
  });

  it("複数の変更ファイルを 1 ファイルずつ順に反映し終えたら adopted になる", async () => {
    const { m, t } = await readyTask();
    const w = m.workcopyPath(t.id)!;
    const second = "scenario/second.lim";
    writeFileSync(join(w, second), "*second\n追加ファイル。\n");
    await m.recheck(t.id);

    const first = m.adopt(t.id, [FILE]);
    expect(first.status).toBe("ready");
    expect(first.adopted?.written).toEqual([FILE]);

    const done = m.adopt(t.id, [second]);
    expect(done.status).toBe("adopted");
    expect(done.adopted?.written).toEqual([FILE, second]);
    expect(mine()).toBe(THEIRS);
    expect(readFileSync(join(root, second), "utf8")).toBe("*second\n追加ファイル。\n");
    await m.closeAll();
  });

  it("過去に反映済みのファイルが再変更された後に別ファイルだけを反映しても、未反映の変更が残るうちは adopted にしない", async () => {
    const { m, t } = await readyTask();
    const w = m.workcopyPath(t.id)!;
    const second = "scenario/second.lim";
    writeFileSync(join(w, second), "*second\n追加ファイル。\n");
    await m.recheck(t.id);

    // 1 回目で FILE を反映（t.adopted.written に FILE が記録される）
    const first = m.adopt(t.id, [FILE]);
    expect(first.status).toBe("ready");
    expect(first.adopted?.written).toEqual([FILE]);

    // その後、作業コピー上の FILE に新しい変更が加わった（追加指示相当）
    const updated = THEIRS.replace("行 5", "行 5 改");
    writeFileSync(join(w, FILE), updated);
    await m.recheck(t.id);

    // second だけを反映しても、FILE の新しい変更が未反映なので ready のまま維持する
    const afterSecond = m.adopt(t.id, [second]);
    expect(afterSecond.status).toBe("ready");
    expect(mine()).toBe(THEIRS);

    // FILE の新しい変更まで反映して初めて adopted になる
    const done = m.adopt(t.id, [FILE]);
    expect(done.status).toBe("adopted");
    expect(mine()).toBe(updated);
    await m.closeAll();
  });
});

describe("反映の直前に入った外部編集", () => {
  it.each(["write", "delete"] as const)("%s では作業コピーとの比較後に内容が変わったファイルを残す", async (kind) => {
    const w = await copy();
    if (kind === "delete") rmSync(join(w.path, FILE));
    const writer = folderWriter(root);
    let edited = false;
    const r = adopt(w, changedFiles(w), {
      ...writer,
      read(path) {
        const value = writer.read(path);
        if (path === FILE && !edited) {
          edited = true;
          setMine("別の画面で追記した本文");
        }
        return value;
      },
    });
    expect(r.conflicts).toEqual([FILE]);
    expect(r.written).toEqual([]);
    expect(mine()).toBe("別の画面で追記した本文");
  });
});
