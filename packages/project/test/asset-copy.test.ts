import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assetCopyReport, copyAssetFolders, copyAssets, fileImageSize } from "../src/asset-copy.ts";

let work: string;
let source: string;
let assets: string;
it("短い PNG と長いメタデータの後にサイズを持つ JPEG をどちらも読める", () => {
  const path = join(source, "image");
  const png = Buffer.alloc(24);
  png.write("PNG", 1);
  png.writeUInt32BE(1920, 16);
  png.writeUInt32BE(1080, 20);
  writeFileSync(path, png);
  expect(fileImageSize(path)).toEqual({ width: 1920, height: 1080 });
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x20, 0x02]),
    Buffer.alloc(8192),
    Buffer.from([0xff, 0xc0, 0, 17, 8, 0x02, 0xd0, 0x05, 0, 3]),
  ]);
  writeFileSync(path, jpeg);
  expect(fileImageSize(path)).toEqual({ width: 1280, height: 720 });
  writeFileSync(path, jpeg.subarray(0, 5000));
  expect(fileImageSize(path)).toBeNull();
});

const put = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-asset-copy-"));
  source = join(work, "tyrano");
  assets = join(work, "game", "assets");
  put(join(source, "data/backgrounds/room.jpg"), "room");
  put(join(source, "data/backgrounds/sub/night.png"), "night");
  put(join(source, "data/backgrounds/.DS_Store"), "x");
  put(join(source, "data/backgrounds/notes.psd"), "psd");
  put(join(source, "data/bgm/main.ogg"), "music");
  put(join(work, "secret.png"), "outside");
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("ほかのエンジンの作品から素材を写す", () => {
  it("フォルダの中身を同じ形で写し、素材の種類でないものと . で始まるものは写さない", () => {
    const r = copyAssetFolders(source, assets, { "data/backgrounds": "backgrounds", "data/bgm": "bgm" });
    expect(r.copied.sort()).toEqual(["backgrounds/room.jpg", "backgrounds/sub/night.png", "bgm/main.ogg"]);
    expect(r.skipped).toEqual(["data/backgrounds/notes.psd"]);
    expect(readFileSync(join(assets, "backgrounds/sub/night.png"), "utf8")).toBe("night");
    expect(existsSync(join(assets, "backgrounds/.DS_Store"))).toBe(false);
  });

  it("写す先にあるものは上書きしない（大きさが同じなら同じもの、違えば残したものに数える）", () => {
    put(join(assets, "backgrounds/room.jpg"), "mine, edited");
    put(join(assets, "bgm/main.ogg"), "MUSIC");
    const r = copyAssetFolders(source, assets, { "data/backgrounds": "backgrounds", "data/bgm": "bgm" });
    expect(r.kept).toEqual(["backgrounds/room.jpg"]);
    expect(r.same).toBe(1);
    expect(readFileSync(join(assets, "backgrounds/room.jpg"), "utf8")).toBe("mine, edited");
    expect(assetCopyReport(r)).toContain("上書きしなかった素材");
  });

  it("取り込み元の外を指すリンクと、素材のフォルダの外へ出る名前は写さない。無いものは数える", () => {
    symlinkSync(join(work, "secret.png"), join(source, "data/backgrounds/link.png"));
    const r = copyAssets(source, assets, [
      { from: "data/backgrounds/link.png", to: "backgrounds/link.png" },
      { from: "data/backgrounds/room.jpg", to: "../escape.jpg" },
      { from: "data/backgrounds/none.png", to: "backgrounds/none.png" },
    ]);
    expect(r.outside).toEqual(["data/backgrounds/link.png", "data/backgrounds/room.jpg"]);
    expect(r.missing).toEqual(["data/backgrounds/none.png"]);
    expect(existsSync(join(assets, "backgrounds/link.png"))).toBe(false);
    expect(existsSync(join(work, "game", "escape.jpg"))).toBe(false);
  });

  it("報告に名前の対応表を出す", () => {
    const r = copyAssets(source, assets, [{ from: "data/backgrounds/room.jpg", to: "backgrounds/bg room.jpg" }]);
    const md = assetCopyReport(r, [{ name: "bg room", to: "backgrounds/bg room.jpg" }]);
    expect(md).toContain("| bg room | backgrounds/bg room.jpg |");
    expect(md).toContain("素材 1 件をコピーしました");
  });
});
