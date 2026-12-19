import { describe, expect, it } from "vitest";
import type { DataField } from "@liminalia/lang";
import { assetChoices, assetFolderOf } from "../src/client/data-assets.ts";

/** データフォームのアセット選択テスト。旧配置フォルダ（also）のアセットも候補一覧に含め、実在するフォルダから画像を解決する。 */

const map = { kind: "asset", folder: "backgrounds", also: ["images"] } as Extract<DataField, { kind: "asset" }>;
const assets = { backgrounds: ["maps/new.png", "room.png"], images: ["maps/old.png", "room.png"] };

describe("データの欄の素材", () => {
  it("一覧は folder のあとに also の素材を並べ、同じパスは一つにする", () => {
    expect(assetChoices(map, assets)).toEqual(["maps/new.png", "room.png", "maps/old.png"]);
    expect(assetChoices({ kind: "asset", folder: "images" }, assets)).toEqual(["maps/old.png", "room.png"]);
  });

  it("絵は folder にあれば folder、無ければ also から出す", () => {
    expect(assetFolderOf(map, "room.png", assets)).toBe("backgrounds");
    expect(assetFolderOf(map, "maps/old.png", assets)).toBe("images");
    expect(assetFolderOf(map, "missing.png", assets)).toBe("backgrounds");
  });
});
