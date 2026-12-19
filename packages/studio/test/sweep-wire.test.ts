import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { READ_KEY } from "@liminalia/lang";
import { gzipOnce } from "../src/server/workspace.ts";
import { Sweeper, sweepRange } from "../src/sweep.ts";
import { packSweep, unpackSweep } from "../src/sweep-wire.ts";

describe("長い作品のプレビュー", () => {
  it("履歴の差分を送っても全行と前後の状態を復元でき、旧形式も扱える", async () => {
    const src = Array.from({ length: 120 }, (_, i) => "# s" + i + "\n本文。\n@set game.counter += 1").join("\n");
    const s = new Sweeper({ entry: "a", loadSource: async () => src, runtime: {} });
    const sweep = { ...await s.sweep("a"), hash: "test" };
    const full = JSON.stringify(sweep);
    for (const part of [sweep, sweepRange(sweep, { from: 173, to: 271 })]) {
      const legacy = packSweep(part);
      const delta = packSweep(part, true);
      expect(delta.delta!.visits.length).toBeGreaterThan(0);
      expect(delta.delta!.read.length).toBeGreaterThan(0);
      expect(JSON.stringify(delta).length).toBeLessThan(JSON.stringify(legacy).length * 0.7);
      for (const data of [part, legacy, delta]) {
        const wire = JSON.parse(JSON.stringify(data));
        const expected = JSON.parse(JSON.stringify(part));
        expect(unpackSweep(wire)).toStrictEqual(expected);
        expect(unpackSweep(wire)).toStrictEqual(expected);
      }
    }
    expect(JSON.stringify(sweep)).toBe(full);
  });

  it("分岐で戻ったときの削除と上書き、列挙順、特殊なキーを保つ", async () => {
    const s = new Sweeper({ entry: "a", loadSource: async () => "一。\n二。\n三。\n四。", runtime: {} });
    const sweep = { ...await s.sweep("a"), hash: "test" };
    const first = Object.fromEntries(Array.from({ length: 42 }, (_, i) => ["k" + i, i]));
    const second = { ...first, k2: 12, ["__proto__"]: 7 };
    const third = { ...first, t: 2, r: 1 };
    const last = { ...first, r: 1, t: 2 };
    for (const [i, visits] of [first, second, third, last].entries()) {
      const save = sweep.lines[i + 1]!.save;
      save.visits = visits;
      save.system = { [READ_KEY]: visits, other: i };
    }
    const wire = JSON.parse(JSON.stringify(packSweep(sweep, true)));
    const restored = unpackSweep(wire);
    expect(restored).toStrictEqual(JSON.parse(JSON.stringify(sweep)));
    expect(Object.keys(restored.lines[4]!.save.visits!)).toStrictEqual(Object.keys(last));
    expect(Object.hasOwn(restored.lines[2]!.save.visits!, "__proto__")).toBe(true);
    expect(Object.hasOwn(restored.lines[3]!.save.visits!, "__proto__")).toBe(false);
  });

  it("経路キャッシュから外れたファイルを未到達とみなさず、変更にも追従する", async () => {
    let initial = 1;
    const s = new Sweeper({ entry: "f0", runtime: {}, loadSource: async (f) => {
      const n = Number(f.slice(1));
      return "@set game.n += " + (n ? 1 : initial) + "\n本文。\n" + (n < 110 ? "@jump f" + (n + 1) : "");
    } });
    expect((await s.entryOf("f110"))?.save.game.n).toBe(110);
    expect(await s.entryOf("unreachable")).toBeNull();
    expect((await s.entryOf("f85"))?.save.game.n).toBe(85);
    initial = 4;
    s.invalidateFile("f0");
    expect((await s.entryOf("f85"))?.save.game.n).toBe(88);
  });

  it("並行する取得は 1 つの圧縮処理を待つ", async () => {
    const json = JSON.stringify(Array(5000).fill("本文"));
    const get = gzipOnce(json);
    const first = get();
    expect(get()).toBe(first);
    expect(gunzipSync(await first).toString()).toBe(json);
    expect(get()).toBe(first);
  });
});
