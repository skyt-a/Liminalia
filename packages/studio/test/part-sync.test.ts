import { describe, expect, it } from "vitest";
import type { PartWrite } from "../src/protocol.ts";
import { PartSync } from "../src/client/part-sync.ts";

/** 設定および翻訳パートの保存同期（読み込み時のハッシュを送信し、外部変更があれば 3-way マージして再保存する処理）のテスト。 */

type Ui = Record<string, unknown>;

/** ディスク書き込み API のモック。現在の JSON データと書き込み回数ベースのハッシュを保持する。 */
function fakeDisk(initial: Ui) {
  let disk = structuredClone(initial);
  let version = 0;
  const writes: { value: Ui; baseHash: string | null }[] = [];
  return {
    get disk() {
      return disk;
    },
    hash: () => `h${version}`,
    /** 外部プロセスによるファイル変更をシミュレートする。 */
    external(next: Ui) {
      disk = structuredClone(next);
      version++;
    },
    write: async (value: Ui, baseHash: string | null): Promise<PartWrite<Ui>> => {
      writes.push({ value, baseHash });
      if (baseHash !== `h${version}`) return { ok: false, current: { value: structuredClone(disk), hash: `h${version}` } };
      disk = structuredClone(value);
      version++;
      return { ok: true, hash: `h${version}` };
    },
    writes,
  };
}

describe("PartSync", () => {
  it("読んだときの hash を添えて書き、書いたあとの hash を次に使う", async () => {
    const d = fakeDisk({ text: { color: "#111" } });
    const merged: Ui[] = [];
    const sync = new PartSync<Ui>({ name: "liminalia.json", write: d.write, describe: (p) => p.join("."), merged: (v) => merged.push(v) }, d.disk, d.hash());
    await sync.save({ text: { color: "#222" } });
    await sync.save({ text: { color: "#333" } });
    expect(d.writes.map((w) => w.baseHash)).toEqual(["h0", "h1"]);
    expect(d.disk).toEqual({ text: { color: "#333" } });
    expect(merged).toEqual([]);
  });

  it("ほかで変わっていたら、重ならない変更を合わせて書き直し、画面に知らせる", async () => {
    const d = fakeDisk({ text: { color: "#111" }, keys: {} });
    const merged: Ui[] = [];
    const sync = new PartSync<Ui>({ name: "liminalia.json", write: d.write, describe: (p) => p.join("."), merged: (v) => merged.push(v) }, d.disk, d.hash());
    // ファイルを開いた後、外部で別のプロパティが変更された状態を作る
    d.external({ text: { color: "#111" }, keys: { save: ["s"] } });
    await sync.save({ text: { color: "#222" }, keys: {} });
    expect(d.disk).toEqual({ text: { color: "#222" }, keys: { save: ["s"] } });
    expect(merged).toEqual([{ text: { color: "#222" }, keys: { save: ["s"] } }]);
    // 次回の保存ではマージ完了後の新しいハッシュが baseHash として送信される
    await sync.save({ text: { color: "#333" }, keys: { save: ["s"] } });
    expect(d.writes.at(-1)!.baseHash).toBe("h2");
    expect(d.disk).toEqual({ text: { color: "#333" }, keys: { save: ["s"] } });
  });
});
