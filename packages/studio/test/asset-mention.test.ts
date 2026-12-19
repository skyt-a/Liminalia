import { describe, expect, it } from "vitest";
import { resolveAssetMention } from "../src/client/model/asset-mention.ts";
import { inlineParts } from "../src/client/agent-text.tsx";

const index = {
  backgrounds: ["room/day.png", "room/night.png", "street/day.png", "hall.jpg", "images/inner.png"],
  characters: ["hero/smile.png"],
  images: ["inner.png"],
  bgm: ["theme.ogg"],
  se: [],
};

describe("文の中の素材の名前を素材に結びつける", () => {
  it("種類からのパス", () => {
    expect(resolveAssetMention("backgrounds/room/day.png", index)).toEqual({ kind: "backgrounds", path: "room/day.png" });
    expect(resolveAssetMention("bgm/theme.ogg", index)).toEqual({ kind: "bgm", path: "theme.ogg" });
  });

  it("前に assets/ や作業コピーの場所が付いていても当てる", () => {
    expect(resolveAssetMention("assets/backgrounds/room/day.png", index)).toEqual({ kind: "backgrounds", path: "room/day.png" });
    expect(resolveAssetMention("/work/copy/assets/characters/hero/smile.png", index)).toEqual({ kind: "characters", path: "hero/smile.png" });
    expect(resolveAssetMention("./assets/backgrounds/hall.jpg", index)).toEqual({ kind: "backgrounds", path: "hall.jpg" });
  });

  it("中に種類と同じ名前のフォルダがあっても、長いほうで当てる", () => {
    expect(resolveAssetMention("assets/backgrounds/images/inner.png", index)).toEqual({ kind: "backgrounds", path: "images/inner.png" });
    expect(resolveAssetMention("assets/images/inner.png", index)).toEqual({ kind: "images", path: "inner.png" });
  });

  it("ファイル名だけや種類の中のパスは、一つに当たるときだけ", () => {
    expect(resolveAssetMention("night.png", index)).toEqual({ kind: "backgrounds", path: "room/night.png" });
    expect(resolveAssetMention("room/day.png", index)).toEqual({ kind: "backgrounds", path: "room/day.png" });
    expect(resolveAssetMention("smile.png", index)).toEqual({ kind: "characters", path: "hero/smile.png" });
    // day.png は複数フォルダに存在するため一意に解決できない
    expect(resolveAssetMention("day.png", index)).toBeNull();
  });

  it("無いもの、フォルダ、素材でないもの、別の場所のパスは結びつけない", () => {
    expect(resolveAssetMention("missing.png", index)).toBeNull();
    expect(resolveAssetMention("assets/backgrounds/room/", index)).toBeNull();
    expect(resolveAssetMention("start.lim", index)).toBeNull();
    expect(resolveAssetMention("backgrounds", index)).toBeNull();
    expect(resolveAssetMention("other/night.png", index)).toBeNull();
    expect(resolveAssetMention("room day.png", index)).toBeNull();
  });

  it("言語ごとの差し替えがあっても、名前だけなら元の素材に当てる", () => {
    const withLang = { backgrounds: ["room/dawn.png", "@en/room/dawn.png"] };
    expect(resolveAssetMention("dawn.png", withLang)).toEqual({ kind: "backgrounds", path: "room/dawn.png" });
    expect(resolveAssetMention("backgrounds/@en/room/dawn.png", withLang)).toEqual({ kind: "backgrounds", path: "@en/room/dawn.png" });
  });

  it("Windows の区切りでも当てる", () => {
    expect(resolveAssetMention("assets\\backgrounds\\hall.jpg", index)).toEqual({ kind: "backgrounds", path: "hall.jpg" });
  });
});

describe("返事の行の中のリンク", () => {
  it("リンクはコードとして出し、先を href に持つ", () => {
    expect(inlineParts("見本は [昼](assets/backgrounds/hall.jpg) と `night.png`")).toEqual([
      { kind: "text", text: "見本は " },
      { kind: "code", text: "昼", href: "assets/backgrounds/hall.jpg" },
      { kind: "text", text: " と " },
      { kind: "code", text: "night.png" },
    ]);
  });
});
