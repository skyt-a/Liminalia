import { describe, expect, it } from "vitest";
import { oldVersions } from "../scripts/clean-out.ts";
import { hostMacApp } from "../scripts/install.ts";

const app = (dir: string) => `/out/1.0.0/${dir}/Liminalia Studio.app`;

describe("パッケージ化のあとに置くアプリ", () => {
  it("この CPU の版を選ぶ", () => {
    const made = [app("mac-x64"), "/out/1.0.0/a.zip", app("mac-arm64")];
    expect(hostMacApp(made, "arm64")).toBe(app("mac-arm64"));
    expect(hostMacApp(made, "x64")).toBe(app("mac-x64"));
  });

  it("CPU ごとの版が無ければ universal を選ぶ", () => {
    expect(hostMacApp([app("mac")], "arm64")).toBe(app("mac"));
  });

  it("この CPU で動くアプリが無ければ置かない", () => {
    expect(hostMacApp([app("mac-x64")], "arm64")).toBeNull();
    expect(hostMacApp(["/out/1.0.0/windows/Liminalia Studio"], "arm64")).toBeNull();
  });
});

describe("古い配布物を消す（clean-out.ts）", () => {
  it("版の名前のフォルダだけを、新しい順に keep 個残して選ぶ", () => {
    const names = ["0.1.9", "0.1.10", "0.1.2", "smoke", "previous-20261028", "0.1.17", ".DS_Store"];
    expect(oldVersions(names, 2)).toEqual(["0.1.9", "0.1.2"]);
    expect(oldVersions(names, 5)).toEqual([]);
  });
});
