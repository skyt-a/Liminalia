import { describe, expect, it } from "vitest";
import { pickedValue, pickStart } from "../src/client/path-picker.tsx";

describe("フォルダから選ぶ（OS の選択の読み替え）", () => {
  it("素材の欄は、種類のフォルダの中の値だけを受け付ける", () => {
    const source = { under: "backgrounds", paths: () => ["room.png", "night/street.png"] };
    expect(pickedValue(source, "backgrounds/room.png")).toBe("room.png");
    expect(pickedValue(source, "backgrounds/night/street.png")).toBe("night/street.png");
    // 対象外のアセット種別フォルダや候補リストに存在しないファイルは null を返して拒否する
    expect(pickedValue(source, "characters/room.png")).toBeNull();
    expect(pickedValue(source, "backgrounds/other.png")).toBeNull();
  });

  it("候補の無い素材の欄は、種類のフォルダからの相対パスにする", () => {
    expect(pickedValue({ under: "backgrounds" }, "backgrounds/a/b.png")).toBe("a/b.png");
    expect(pickedValue({ under: "backgrounds" }, "backgrounds")).toBe(".");
    expect(pickedValue({}, "plugins/my")).toBe("plugins/my");
  });

  it("シナリオの欄は、作品のフォルダからのパスを、拡張子を外した名前に合わせる", () => {
    const source = { ext: ".lim", paths: () => ["ch1", "part/ch1"] };
    expect(pickedValue(source, "scenario/ch1.lim")).toBe("ch1");
    expect(pickedValue(source, "scenario/part/ch1.lim")).toBe("part/ch1");
    expect(pickedValue(source, "scenario/ch2.lim")).toBeNull();
  });

  it("開く場所は、いまの値の場所か、選べるフォルダ", () => {
    expect(pickStart({ under: "backgrounds" }, "room.png")).toBe("backgrounds/room.png");
    // ファイル選択ダイアログは指定パスの親ディレクトリを開くため、未入力時は対象フォルダ配下のダミーファイル名を渡す
    expect(pickStart({ under: "backgrounds" }, "")).toBe("backgrounds/_");
    expect(pickStart({ under: "backgrounds", directories: true }, "")).toBe("backgrounds");
    expect(pickStart({}, "plugins/my")).toBe("plugins/my");
    // シナリオのサブフォルダ名が未定の場合はプロジェクトルートから開く
    expect(pickStart({ ext: ".lim" }, "ch1")).toBe("");
  });
});
