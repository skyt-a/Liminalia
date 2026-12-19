import { describe, expect, it } from "vitest";
import { resolveVariant, variantLayers, type CastAppearance } from "@liminalia/lang";
import { addLayer, addOptions, addPartsVariant, moveLayer, partOf, removeLayer, removeOption, renameLayer, setDefaultOption, setPart } from "../src/client/model/parts.ts";

function sample(): CastAppearance {
  return {
    layers: [
      { name: "body", options: { base: "mina/body.png" }, default: "base" },
      { name: "mouth", options: { close: "mina/mouth_close.png", open: "mina/mouth_open.png" }, default: "close" },
    ],
    variants: { normal: { image: "", parts: {} }, still: { image: "mina/still.png" } },
  };
}

describe("パーツ合成の編集", () => {
  it("レイヤーを足す・並べ替える・名前を変える・外す（差分の parts も合わせる）", () => {
    const set = sample();
    expect(addLayer(set, "頬 染め")).toBe("頬_染め");
    expect(() => addLayer(set, "body")).toThrow();
    expect(set.layers!.map((l) => l.name)).toEqual(["body", "mouth", "頬_染め"]);
    moveLayer(set, "頬_染め", 1);
    expect(set.layers!.map((l) => l.name)).toEqual(["body", "頬_染め", "mouth"]);
    setPart(set.variants.normal!, "mouth", "open");
    expect(renameLayer(set, "mouth", "口")).toBe("口");
    expect(set.variants.normal!.parts).toEqual({ 口: "open" });
    removeLayer(set, "口");
    expect(set.layers!.map((l) => l.name)).toEqual(["body", "頬_染め"]);
    expect(set.variants.normal!.parts).toEqual({});
  });

  it("画像を足す・外す・既定にする", () => {
    const set = sample();
    expect(addOptions(set, "mouth", [{ name: "open", path: "mina/open2.png" }, { name: "smile", path: "mina/smile.png" }])).toEqual(["open_2", "smile"]);
    setPart(set.variants.normal!, "mouth", "smile");
    setDefaultOption(set, "mouth", "smile");
    removeOption(set, "mouth", "smile");
    expect(set.layers![1]!.default).toBeUndefined();
    expect(set.variants.normal!.parts).toEqual({});
    setDefaultOption(set, "mouth", "none-such");
    expect(set.layers![1]!.default).toBeUndefined();
  });

  it("差分ごとの画像（既定・なし・選んだもの）と、重ねた画像", () => {
    const set = sample();
    const v = set.variants.normal!;
    expect(partOf(set, v, "mouth")).toBe("close");
    setPart(v, "mouth", "open");
    expect(partOf(set, v, "mouth")).toBe("open");
    expect(variantLayers(set, v)).toEqual(["mina/body.png", "mina/mouth_open.png"]);
    setPart(v, "mouth", "");
    expect(variantLayers(set, v)).toEqual(["mina/body.png"]);
    setPart(v, "mouth", undefined);
    expect(v.parts).toEqual({});
  });

  it("差分を足すと parts と枠を写し、@chara の「差分+画像」でも引ける", () => {
    const set = sample();
    set.variants.normal!.frame = { width: 400, height: 600 };
    setPart(set.variants.normal!, "mouth", "open");
    expect(addPartsVariant(set, "talk", set.variants.normal)).toBe("talk");
    expect(set.variants.talk).toEqual({ image: "", parts: { mouth: "open" }, frame: { width: 400, height: 600 } });
    set.variants.talk!.parts!.mouth = "close";
    expect(set.variants.normal!.parts).toEqual({ mouth: "open" });
    expect(() => addPartsVariant(set, "talk")).toThrow();
    const resolved = resolveVariant({ appearances: { default: set } }, "default", "talk+open").variant!;
    expect(variantLayers(set, resolved)).toEqual(["mina/body.png", "mina/mouth_open.png"]);
  });
});
