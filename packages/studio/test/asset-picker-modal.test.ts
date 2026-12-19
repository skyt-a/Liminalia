import { describe, expect, it } from "vitest";
import { filterAssetPaths } from "../src/client/asset-picker-modal.tsx";

describe("素材選択モーダルの検索と並び順", () => {
  const paths = [
    "school/classroom_day.jpg",
    "school/hallway.jpg",
    "street_night.jpg",
    "station/夜道.png",
    "カフェ_夕方.png",
  ];

  it("空の検索語では使用中を先頭にし、残りを名前順で返す", () => {
    expect(filterAssetPaths(paths, "", new Set(["street_night.jpg"]))).toEqual([
      "street_night.jpg",
      "school/classroom_day.jpg",
      "school/hallway.jpg",
      "station/夜道.png",
      "カフェ_夕方.png",
    ]);
  });

  it("大文字・小文字とひらがな・カタカナを区別せずに検索し、ファイル名先頭一致を優先する", () => {
    expect(filterAssetPaths(paths, "CLASS", new Set())).toEqual(["school/classroom_day.jpg"]);
    expect(filterAssetPaths(paths, "かふぇ", new Set())).toEqual(["カフェ_夕方.png"]);
    expect(filterAssetPaths(paths, "school", new Set())).toEqual([
      "school/classroom_day.jpg",
      "school/hallway.jpg",
    ]);
  });

  it("同じ一致度なら使用中の素材を先頭にする", () => {
    const res = filterAssetPaths(
      ["a/room_a.jpg", "b/room_b.jpg"],
      "room",
      new Set(["b/room_b.jpg"]),
    );
    expect(res).toEqual(["b/room_b.jpg", "a/room_a.jpg"]);
  });
});
