import { describe, expect, it } from "vitest";
import type { Cast } from "@liminalia/lang";
import { resolveFolderCovers } from "../src/client/model/folder-cover.ts";

describe("resolveFolderCovers", () => {
  it("characters では cast.json の既定立ち絵セットの通常差分（normal）を最優先で選ぶ", () => {
    const cast: Cast = {
      akari: {
        appearances: {
          default: {
            variants: {
              smile: { image: "akari/a_smile.png" },
              normal: { image: "akari/z_normal.png" },
            },
          },
          casual: {
            variants: {
              normal: { image: "akari/casual/normal.png" },
            },
          },
        },
      },
    };
    const paths = ["akari/a_smile.png", "akari/z_normal.png", "akari/casual/normal.png"];
    const covers = resolveFolderCovers("characters", ["akari"], paths, cast);
    expect(covers.get("akari")).toBe("akari/z_normal.png");

    // 衣装サブフォルダを開いたときは、その衣装セットの normal を選ぶ
    const subCovers = resolveFolderCovers("characters", ["akari/casual"], paths, cast);
    expect(subCovers.get("akari/casual")).toBe("akari/casual/normal.png");
  });

  it("cast.json に未登録のフォルダや backgrounds/images でも代表名 → 浅い階層 → 名前順で選ぶ", () => {
    const paths = [
      "hero/angry.png",
      "hero/sub/normal.png",
      "hero/normal_01.png",
      "bg/ep1/scene_b.png",
      "bg/ep1/scene_a.png",
      "voice/ep1/001.ogg",
    ];
    const charCovers = resolveFolderCovers("characters", ["hero"], paths, null);
    // "normal" 完全一致は接頭辞一致より優先
    expect(charCovers.get("hero")).toBe("hero/sub/normal.png");

    const bgCovers = resolveFolderCovers("backgrounds", ["bg/ep1"], paths, null);
    expect(bgCovers.get("bg/ep1")).toBe("bg/ep1/scene_a.png");

    // 音声のみのフォルダにはカバーを付けない
    const seCovers = resolveFolderCovers("se", ["voice/ep1"], paths, null);
    expect(seCovers.has("voice/ep1")).toBe(false);
  });

  it("cast.json が指す画像が実在しない場合は実在するファイルへフォールバックする", () => {
    const cast: Cast = {
      akari: {
        appearances: {
          default: {
            variants: {
              normal: { image: "akari/missing.png" },
            },
          },
        },
      },
    };
    const paths = ["akari/smile.png", "akari/normal_alt.png"];
    const covers = resolveFolderCovers("characters", ["akari"], paths, cast);
    expect(covers.get("akari")).toBe("akari/normal_alt.png");
  });
});
