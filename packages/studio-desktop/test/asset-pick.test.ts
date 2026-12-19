import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pickStart } from "../src/shared/asset-pick.ts";

/** アセットファイル選択ダイアログの初期フォルダ解決ロジック（shared/asset-pick.ts）の単体テスト。 */
describe("素材のファイルを選ぶ画面を開く場所", () => {
  const root = join("/w", "作品");
  const assets = join(root, "assets");
  const has = (...dirs: string[]) => (p: string) => dirs.includes(p);

  it("このプロジェクトでその種類を前に選んだ場所があれば、そこで開く", () => {
    expect(pickStart({ root, assets, kind: "characters", folder: "akari", last: "/素材/立ち絵", exists: has("/素材/立ち絵", join(assets, "characters", "akari")) })).toBe("/素材/立ち絵");
  });
  it("初めては、素材の当てはまるフォルダ（無ければその上）で開く", () => {
    expect(pickStart({ root, assets, kind: "characters", folder: "akari", last: null, exists: has(join(assets, "characters", "akari"), join(assets, "characters")) })).toBe(join(assets, "characters", "akari"));
    expect(pickStart({ root, assets, kind: "characters", folder: "mio", last: null, exists: has(join(assets, "characters")) })).toBe(join(assets, "characters"));
    expect(pickStart({ root, assets, kind: "bgm", folder: "", last: "/消えた場所", exists: has(assets) })).toBe(assets);
    expect(pickStart({ root, assets, kind: "bgm", folder: "", last: null, exists: has() })).toBe(root);
  });
  it("素材のフォルダの外を指す folder は使わない", () => {
    expect(pickStart({ root, assets, kind: "characters", folder: "../../..", last: null, exists: has(join(assets, "characters"), root) })).toBe(join(assets, "characters"));
  });
});
