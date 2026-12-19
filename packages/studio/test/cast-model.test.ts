import { describe, expect, it } from "vitest";
import type { CastVariant } from "@liminalia/lang";
import { live2dNames, modelChoice, setVariantModel, spineNames, variantModel } from "../src/client/model/cast-model.ts";

/** キャラクター画面の「立ち絵の動き」選択に応じて cast.json の model フィールドを構築する処理（character-view.tsx）のテスト。 */
describe("立ち絵の動きの選び方", () => {
  const files = { live2d: ["hero/hero.model3.json"], spine: [] as string[] };

  it("Live2D と Spine は、プラグインが無ければ書かずに、入れ方を知らせる", () => {
    expect(modelChoice("live2d", { installed: new Set(), files })).toEqual({ write: null, notice: "no-plugin" });
    expect(modelChoice("spine", { installed: new Set(["live2d"]), files })).toEqual({ write: null, notice: "no-plugin" });
  });

  it("プラグインがあってもモデルのファイルが無ければ書かない（src の無い model を残さない）", () => {
    expect(modelChoice("spine", { installed: new Set(["spine"]), files })).toEqual({ write: null, notice: "no-model" });
  });

  it("プラグインとモデルのファイルがあれば、最初のモデルで書く", () => {
    expect(modelChoice("live2d", { installed: new Set(["live2d"]), files })).toEqual({ write: { type: "live2d", src: "hero/hero.model3.json" }, notice: null });
  });

  it("なしは外し、揺らすはプラグインが要らない", () => {
    expect(modelChoice("", { installed: new Set(), files })).toEqual({ write: "remove", notice: null });
    expect(modelChoice("sway", { installed: new Set(), files })).toEqual({ write: { type: "sway" }, notice: null });
  });
});

/** 立ち絵差分ごとの表情、モーション、アニメーション、スキンの候補抽出と差分の model フィールドへの書き込み処理のテスト。 */
describe("差分の Live2D と Spine の設定", () => {
  it("Live2D は .model3.json の Expressions の名前と、Motions のグループ（二つ以上ならグループ:番号も）を候補にする", () => {
    const model3 = { FileReferences: { Moc: "a.moc3", Expressions: [{ Name: "f01", File: "f01.exp3.json" }, { Name: "f02", File: "f02.exp3.json" }], Motions: { Idle: [{ File: "i.motion3.json" }], Angry: [{ File: "a0.motion3.json" }, { File: "a1.motion3.json" }] } } };
    expect(live2dNames(model3)).toEqual({ expressions: ["f01", "f02"], motions: ["Idle", "Angry", "Angry:0", "Angry:1"] });
    expect(live2dNames({})).toEqual({ expressions: [], motions: [] });
    expect(live2dNames(null)).toEqual({ expressions: [], motions: [] });
  });

  it("Spine の骨格の .json は animations の名前と skins（4.x の配列と 3.x の辞書）を候補にする", () => {
    expect(spineNames({ animations: { idle: {}, smile: {} }, skins: [{ name: "default" }, { name: "winter" }] })).toEqual({ animations: ["idle", "smile"], skins: ["default", "winter"] });
    expect(spineNames({ animations: { run: {} }, skins: { default: {}, summer: {} } })).toEqual({ animations: ["run"], skins: ["default", "summer"] });
    expect(spineNames({ skins: ["default"] })).toEqual({ animations: [], skins: ["default"] });
  });

  it("差分の model は人物の model と同じ種類で書き、項目を外して type だけになれば model ごと外す", () => {
    const v: CastVariant = { image: "a.png" };
    setVariantModel(v, "live2d", "expression", "f01");
    expect(v.model).toEqual({ type: "live2d", expression: "f01" });
    setVariantModel(v, "live2d", "motion", "");
    expect(v.model).toEqual({ type: "live2d", expression: "f01", motion: "" });
    setVariantModel(v, "live2d", "expression", undefined);
    setVariantModel(v, "live2d", "motion", undefined);
    expect(v.model).toBeUndefined();
    setVariantModel(v, "spine", "loop", false);
    expect(v.model).toEqual({ type: "spine", loop: false });
  });

  it("差分で使うモデルは、人物の model に差分の model を重ねたもの（違う種類なら差分のもの）", () => {
    const own = { type: "live2d", src: "yui/yui.model3.json" };
    expect(variantModel(own, { image: "a.png" })).toEqual(own);
    expect(variantModel(own, { image: "a.png", model: { type: "live2d", expression: "f01" } })).toEqual({ type: "live2d", src: "yui/yui.model3.json", expression: "f01" });
    expect(variantModel(own, { image: "a.png", model: { type: "spine", src: "yui/yui.json" } })).toEqual({ type: "spine", src: "yui/yui.json" });
    expect(variantModel(undefined, { image: "a.png" })).toBeNull();
    expect(variantModel({ type: "sway" }, { image: "a.png" })).toBeNull();
  });
});
