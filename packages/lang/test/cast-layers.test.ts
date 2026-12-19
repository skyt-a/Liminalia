import { describe, expect, it } from "vitest";
import { castAssetReferences, castProblems, resolveVariant, spriteProblem, variantLayers, variantPlacements, variantPreview, type CastEntry } from "../src/index.ts";

const yui: CastEntry = {
  appearances: {
    uniform: {
      layers: [
        { name: "body", options: { uniform: "yui/body_uniform.png" }, default: "uniform" },
        { name: "eyes", options: { open: "yui/eyes_open.png", closed: "yui/eyes_closed.png" }, default: "open" },
        { name: "mouth", options: { smile: "yui/mouth_smile.png", open: "yui/mouth_open.png" } },
        { name: "cheek", options: { blush: "yui/cheek_blush.png" } },
      ],
      variants: {
        normal: { image: "", parts: {} },
        smile: { image: "", parts: { mouth: "smile" } },
        sleep: { image: "", parts: { eyes: "closed", mouth: "" } },
      },
    },
  },
};

describe("パーツ合成の立ち絵", () => {
  it("差分の parts と層の default から、下から重ねる絵を決める", () => {
    const set = yui.appearances.uniform!;
    expect(variantLayers(set, set.variants.smile!)).toEqual(["yui/body_uniform.png", "yui/eyes_open.png", "yui/mouth_smile.png"]);
    expect(variantLayers(set, set.variants.sleep!)).toEqual(["yui/body_uniform.png", "yui/eyes_closed.png"]);
    expect(variantPreview(set, set.variants.normal!)).toBe("yui/body_uniform.png");
    expect(variantLayers(undefined, { image: "a.png" })).toBeNull();
  });

  it("@chara の差分に「smile+blush」と書くと層の絵を足し、無い絵なら差分なし", () => {
    const r = resolveVariant(yui, "", "smile+blush");
    expect(variantLayers(yui.appearances.uniform, r.variant!)).toEqual(["yui/body_uniform.png", "yui/eyes_open.png", "yui/mouth_smile.png", "yui/cheek_blush.png"]);
    // ベース差分名を省略した "+パーツ" 指定（デフォルト差分 normal への追加合成）
    expect(variantLayers(yui.appearances.uniform, resolveVariant(yui, "", "+closed").variant!)).toEqual(["yui/body_uniform.png", "yui/eyes_closed.png"]);
    expect(resolveVariant(yui, "", "smile+nope").variant).toBeNull();
    expect(spriteProblem({ yui }, "yui", "", "smile+nope", "")?.code).toBe("unknown-variant");
    expect(spriteProblem({ yui }, "yui", "", "smile+blush", "")).toBeNull();
  });

  it("定義の形を確かめ、層の絵を素材に入れる", () => {
    expect(castProblems({ yui })).toEqual([]);
    const bad = structuredClone(yui);
    bad.appearances.uniform!.variants.smile!.parts = { mouth: "grin", hat: "x" };
    bad.appearances.uniform!.layers![1]!.default = "half";
    expect(castProblems({ yui: bad }).map((p) => p.message)).toEqual([
      expect.stringContaining("default half"),
      expect.stringContaining("絵 grin"),
      expect.stringContaining("層 hat"),
    ]);
    expect(castAssetReferences({ yui }).map((r) => r.path)).toContain("yui/cheek_blush.png");
  });

  it("人物ごとの台詞の文字の見た目（text）と、名前の欄と枠の画像（nameImage、windowImage）の形を確かめ、画像を素材に入れる", () => {
    const styled: CastEntry = { appearances: {}, text: { color: "#e8b4c8", font: "serif", italic: true }, nameImage: "ui/yui_name.png", windowImage: "ui/yui_window.png" };
    expect(castProblems({ yui: styled })).toEqual([]);
    expect(castAssetReferences({ yui: styled })).toEqual([
      { who: "yui", path: "ui/yui_name.png", folder: "images" },
      { who: "yui", path: "ui/yui_window.png", folder: "images" },
    ]);
    const bad = { appearances: {}, text: { color: 3, italic: "yes", size: 20 }, nameImage: "" } as unknown as CastEntry;
    expect(castProblems({ yui: bad }).map((p) => p.message)).toEqual([
      "キャラクター yui の text の color は文字列で書きます",
      "キャラクター yui の text の italic は true か false で書きます",
      "キャラクター yui の text に size は書けません",
      "キャラクター yui の nameImage は image からのパスで書きます",
    ]);
    expect(castProblems({ yui: { appearances: {}, text: "red" } as unknown as CastEntry }).map((p) => p.message)).toEqual(["キャラクター yui の text は { color, font, italic } で書きます"]);
  });
});
describe("パーツの位置（層の絵の x・y）", () => {
  const placed: CastEntry = {
    appearances: {
      uniform: {
        layers: [
          { name: "body", options: { uniform: "yui/body_uniform.png" }, default: "uniform" },
          { name: "face", options: { smile: { image: "yui/face_smile.png", x: 120, y: 80 }, plain: { image: "yui/face_plain.png" } } },
        ],
        variants: {
          normal: { image: "", parts: {} },
          smile: { image: "", parts: { face: "smile" } },
        },
      },
    },
  };

  it("層の絵の置き場を下から順に返す。パスだけの絵は (0, 0)", () => {
    const set = placed.appearances.uniform!;
    expect(variantPlacements(set, set.variants.smile!)).toEqual([
      { path: "yui/body_uniform.png", x: 0, y: 0 },
      { path: "yui/face_smile.png", x: 120, y: 80 },
    ]);
    // x, y 省略時は (0, 0) として扱う
    expect(variantPlacements(set, resolveVariant(placed, "", "+plain").variant!)).toEqual([
      { path: "yui/body_uniform.png", x: 0, y: 0 },
      { path: "yui/face_plain.png", x: 0, y: 0 },
    ]);
    // パス文字列のみの配列を返す variantLayers も引き続き動作する
    expect(variantLayers(set, set.variants.smile!)).toEqual(["yui/body_uniform.png", "yui/face_smile.png"]);
  });

  it("形を確かめ、絵を素材に入れる", () => {
    expect(castProblems({ yui: placed })).toEqual([]);
    expect(castAssetReferences({ yui: placed }).map((r) => r.path)).toContain("yui/face_smile.png");
    const bad = structuredClone(placed);
    const face = bad.appearances.uniform!.layers![1]!;
    face.options.smile = { image: "" } as never;
    face.options.plain = { image: "yui/face_plain.png", x: "left" } as never;
    expect(castProblems({ yui: bad }).map((p) => p.message)).toEqual([
      expect.stringContaining("layers の 2 番目"),
    ]);
  });
});
