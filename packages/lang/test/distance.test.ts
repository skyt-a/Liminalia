import { describe, expect, it } from "vitest";
import { editDistance, nearestName } from "../src/distance.ts";
import { assetNameResolver, nearestAsset, typoDistance } from "../src/index.ts";

/** 短い文字列の照合用。打ち切りも区間の省略もしない。 */
function reference(a: string, b: string, transpose: boolean): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i + j));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + Number(a[i - 1] !== b[j - 1]));
      if (transpose && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = d;
    }
  }
  return rows[a.length]![b.length]!;
}

describe("修正候補の編集距離", () => {
  it("両端の一致と距離上限を組み合わせても、全文字の DP と同じ結果になる", () => {
    const words = ["", "空", "青空", "空青", "𠮷野", "吉野", "か\u3099", "が"];
    for (let i = 0; i < 64; i++) words.push(i.toString(2));
    for (const a of words) for (const b of words) for (const transpose of [true, false]) {
      const d = reference(a, b, transpose);
      for (const limit of [0, 1, 2, 3, d, Infinity]) {
        const result = editDistance(a, b, limit, transpose);
        if (result !== (d <= limit ? d : Infinity)) throw new Error(JSON.stringify({ a, b, transpose, d, limit, result }));
      }
    }
  });

  it("長い共通部分、転置、同点、素材固有の拡張子優先と長さ制限を保つ", () => {
    const long = "あ".repeat(50_000);
    expect(typoDistance(long + "xy", long + "yx")).toBe(1);
    expect(nearestName("ac", ["ab", "ad"], 1)).toBe("ab");
    expect(nearestAsset("room.jpg", ["Room.jpG", "room.png"])).toBe("Room.jpG");
    expect(nearestAsset("room.jpg", ["rooms.jpg", "room.avi"])).toBe("room.avi");
    expect(nearestAsset(long + "123456789.a", [long + ".a"])).toBeNull();
  });

  it("大小文字の衝突、正規化とディレクトリごとの読み込み回数を保つ", () => {
    let lists = 0;
    const resolve = assetNameResolver(([folder]) => {
      lists++;
      return folder === "voice" ? ["Ab.ogg", "AB.ogg", "カ\u3099.ogg"] : null;
    });
    expect(resolve("voice", "Ab.ogg")).toBe("Ab.ogg");
    expect(resolve("voice", "ab.ogg")).toBe("Ab.ogg");
    expect(resolve("voice", "AB.ogg")).toBe("AB.ogg");
    expect(resolve("voice", "ガ.ogg")).toBe("ガ.ogg");
    expect(resolve("voice", "ガ.OGG")).toBe("カ\u3099.ogg");
    expect(resolve("other", "a")).toBeNull();
    expect(resolve("other", "b")).toBeNull();
    expect(lists).toBe(2);
  });
});
