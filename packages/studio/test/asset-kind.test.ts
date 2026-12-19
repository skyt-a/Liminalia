import { describe, expect, it } from "vitest";
import { acceptFor, guessKind, kindsFor, mediaOf, modelFiles } from "../src/client/model/asset-kind.ts";

/** ドロップされたファイルの格納先アセット種別を推定するロジックのテスト。 */

const screen = { width: 1280, height: 720 };

describe("素材の見立て", () => {
  it("拡張子で中身の種類を分け、素材にできないものは null", () => {
    expect(mediaOf("a.PNG")).toBe("image");
    expect(mediaOf("a.opus")).toBe("audio");
    expect(mediaOf("a.mov")).toBe("video");
    expect(mediaOf("a.vtt")).toBe("subtitle");
    expect(mediaOf("a.woff2")).toBe("font");
    // ビルド出力対象と同じ拡張子定義（@liminalia/lang の MEDIA_EXTENSIONS）を参照する
    expect(mediaOf("a.avif")).toBe("image");
    expect(mediaOf("shaders/glow.frag")).toBe("shader");
    expect(mediaOf("a.psd")).toBeNull();
    expect(mediaOf("notes.txt")).toBeNull();
  });

  it("画像: 透明があって縦長なら立ち絵、画面と同じ縦横比なら背景、ほかは画像", () => {
    expect(guessKind("yui_smile.png", { image: { width: 800, height: 1400, alpha: true } }, screen)).toBe("characters");
    expect(guessKind("room.jpg", { image: { width: 1920, height: 1080, alpha: false } }, screen)).toBe("backgrounds");
    expect(guessKind("room.png", { image: { width: 1280, height: 720, alpha: true } }, screen)).toBe("backgrounds");
    // アルファチャンネルが無ければ縦長画像でも立ち絵とはみなさない
    expect(guessKind("poster.jpg", { image: { width: 800, height: 1400, alpha: false } }, screen)).toBe("images");
    expect(guessKind("icon.png", { image: { width: 256, height: 256, alpha: true } }, screen)).toBe("images");
    // 画像メタデータを読み取れない場合は汎用画像（images）にフォールバックする
    expect(guessKind("x.png", {}, screen)).toBe("images");
  });

  it("音: 名前の手がかり、長さ（長ければ BGM）、連番（ボイス）の順で決め、ほかは効果音", () => {
    expect(guessKind("yui_001.ogg", { duration: 2.4 }, screen)).toBe("voice");
    expect(guessKind("door.wav", { duration: 1.2 }, screen)).toBe("se");
    expect(guessKind("town.mp3", { duration: 140 }, screen)).toBe("bgm");
    // 連番付きのファイル名でも再生時間が長ければ BGM と判定する
    expect(guessKind("track_01.ogg", { duration: 180 }, screen)).toBe("bgm");
    expect(guessKind("bgm_01.ogg", { duration: 3 }, screen)).toBe("bgm");
    expect(guessKind("se_001.wav", { duration: 1 }, screen)).toBe("se");
    expect(guessKind("voice-yui.m4a", {}, screen)).toBe("voice");
    // 数字のみのファイル名は連番命名とはみなさない
    expect(guessKind("01.wav", { duration: 1 }, screen)).toBe("se");
  });

  it("動画と字幕は動画、書体は others、素材にできないものは null", () => {
    expect(guessKind("op.mp4", {}, screen)).toBe("video");
    expect(guessKind("op.vtt", {}, screen)).toBe("video");
    expect(guessKind("main.otf", {}, screen)).toBe("others");
    expect(guessKind("glow.frag", {}, screen)).toBe("others");
    expect(guessKind("a.psd", {}, screen)).toBeNull();
  });

  it("選び直せるフォルダは、開発サーバーが受けるものだけ", () => {
    expect(kindsFor("image")).toEqual(["backgrounds", "characters", "images", "others"]);
    expect(kindsFor("audio")).toEqual(["bgm", "se", "voice", "others"]);
    expect(kindsFor("subtitle")).toEqual(["video", "others"]);
    expect(kindsFor("font")).toEqual(["others"]);
    expect(kindsFor("shader")).toEqual(["others"]);
    // 立ち絵モデル（Live2D / Spine）は characters フォルダ、ランタイムスクリプトは others に分類する
    expect(kindsFor("model")).toEqual(["characters", "others"]);
    expect(kindsFor("script")).toEqual(["others"]);
    expect(guessKind("yui.moc3", {}, screen)).toBe("characters");
    expect(guessKind("live2dcubismcore.min.js", {}, screen)).toBe("others");
    // キャラクターのモデルファイル候補（Live2D は .model3.json のみ、Spine は Cubism 出力以外の .json と .skel）を抽出する
    expect(modelFiles(["yui/yui.model3.json", "yui/yui.moc3", "yui/m/idle.motion3.json", "yui/yui.physics3.json", "hero/hero.skel", "hero/hero.json", "hero/hero.atlas", "a.png"])).toEqual({
      live2d: ["yui/yui.model3.json"],
      spine: ["hero/hero.skel", "hero/hero.json"],
    });
    expect(acceptFor("backgrounds")).toBe(".png,.jpg,.jpeg,.webp,.gif,.svg,.avif");
    expect(acceptFor("bgm")).toContain(".opus");
    expect(acceptFor("video")).toContain(".vtt");
    expect(acceptFor("others")).toBe("");
    expect(acceptFor("gallery")).toBe("");
  });
});
