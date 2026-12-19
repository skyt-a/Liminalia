import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import { canCompressAsset, compressionDelta, computeImageDiff, defaultImageOptions, replacedAssetPath, targetDimensions } from "../src/client/model/asset-compress.ts";
import { resetThumbsForTest, thumbUrl } from "../src/client/thumbs.ts";
import { compressAudioPreview } from "../src/server/asset-compress.ts";
import { assetUsage, listAssets, replaceAsset } from "../src/server/manage.ts";
import { listAssetsJson } from "../src/server/assets.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    // ffmpeg 未導入の環境では音声実圧縮テストをスキップする
    return false;
  }
}

/** 幅 w、高さ h を持つ最小限の PNG ヘッダを生成する（imageHeadSize 検証用）。 */
function fakePng(w: number, h: number, extra = 0): Buffer {
  const buf = Buffer.alloc(32 + extra);
  buf.write("\x89PNG\r\n\x1a\n", 0, "latin1");
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "latin1");
  buf.writeUInt32BE(w, 16);
  buf.writeUInt32BE(h, 20);
  return buf;
}

describe("素材圧縮のモデル（asset-compress.ts）", () => {
  const screen = { width: 1280, height: 720 };

  it("圧縮対象の画像・音声と対象外を正しく判定する", () => {
    expect(canCompressAsset("bg.png")).toBe("image");
    expect(canCompressAsset("sub/bg.JPG")).toBe("image");
    expect(canCompressAsset("fg.webp")).toBe("image");
    expect(canCompressAsset("bgm.wav")).toBe("audio");
    expect(canCompressAsset("voice/001.ogg")).toBe("audio");
    expect(canCompressAsset("icon.svg")).toBeNull();
    expect(canCompressAsset("anim.gif")).toBeNull();
    expect(canCompressAsset("op.mp4")).toBeNull();
  });

  it("拡張子の差し替えパスを正しく組み立てる", () => {
    expect(replacedAssetPath("sub/bg.png", ".webp")).toBe("sub/bg.webp");
    expect(replacedAssetPath("bg.webp", ".webp")).toBe("bg.webp");
    expect(replacedAssetPath("photo.jpeg", ".jpg")).toBe("photo.jpeg");
    expect(replacedAssetPath("bgm/theme.wav", ".ogg")).toBe("bgm/theme.ogg");
  });

  it("リサイズ後の解像度をアスペクト比維持かつ拡大なしで計算する", () => {
    expect(targetDimensions(3840, 2160, "screen", screen)).toEqual({ width: 1280, height: 720 });
    expect(targetDimensions(3840, 2160, "screen2x", screen)).toEqual({ width: 2560, height: 1440 });
    expect(targetDimensions(800, 600, "screen", screen)).toEqual({ width: 800, height: 600 });
    expect(targetDimensions(1000, 500, "50", screen)).toEqual({ width: 500, height: 250 });
    expect(targetDimensions(1000, 500, "75", screen)).toEqual({ width: 750, height: 375 });
    expect(targetDimensions(1000, 500, "keep", screen)).toEqual({ width: 1000, height: 500 });
  });

  it("背景の過大解像度では screen リサイズを既定提案し、立ち絵は元のままにする", () => {
    expect(defaultImageOptions("backgrounds", 4000, 2250, screen)).toEqual({ format: "webp", quality: 82, resize: "screen" });
    expect(defaultImageOptions("characters", 4000, 2250, screen)).toEqual({ format: "webp", quality: 82, resize: "keep" });
    expect(defaultImageOptions("backgrounds", 1920, 1080, screen)).toEqual({ format: "webp", quality: 82, resize: "keep" });
  });

  it("サイズ差分と削減率を計算する", () => {
    expect(compressionDelta(1000, 250)).toEqual({ savedBytes: 750, percent: 75, smaller: true });
    expect(compressionDelta(1000, 1200)).toEqual({ savedBytes: -200, percent: -20, smaller: false });
    expect(compressionDelta(1000, 1000)).toEqual({ savedBytes: 0, percent: 0, smaller: false });
  });

  it("圧縮前後のピクセル差分画像と統計値を算出する", () => {
    const a = new Uint8ClampedArray([100, 100, 100, 255, 200, 50, 50, 255]);
    const same = new Uint8ClampedArray(a);
    const out = new Uint8ClampedArray(8);
    expect(computeImageDiff(a, same, out)).toEqual({ meanDiff: 0, maxDiff: 0, changedPercent: 0 });

    const b = new Uint8ClampedArray([100, 100, 100, 255, 160, 50, 50, 255]);
    const stats = computeImageDiff(a, b, out);
    expect(stats).toEqual({ meanDiff: 20, maxDiff: 40, changedPercent: 50 });
    // 変化した 2 番目の画素は赤系で強調される
    expect(out[4]).toBe(255);
    expect(out[7]).toBe(255);
  });
});

describe("サムネイル生成の高速化（thumbs.ts）", () => {
  afterEach(() => {
    resetThumbsForTest();
  });

  it("元画像が指定サイズ以下または SVG ならネットワーク取得を省いて元 URL を返す", async () => {
    const origFetch = globalThis.fetch;
    let called = 0;
    globalThis.fetch = (() => {
      called++;
      throw new Error("should not fetch");
    }) as typeof fetch;
    try {
      expect(await thumbUrl("/assets/images/small.png", 256, { width: 128, height: 96 })).toBe("/assets/images/small.png");
      expect(await thumbUrl("/assets/images/icon.svg", 256)).toBe("/assets/images/icon.svg");
      expect(called).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("素材一覧・使用箇所のキャッシュと圧縮差し替え（server）", () => {
  const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
  let dir: string;
  let ws: StudioWorkspace;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-asset-compress-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    ws = await StudioWorkspace.open(loadProject(dir));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("監視有効時は listAssets をキャッシュし、forgetAssets / assetsChanged で無効化する", () => {
    ws.enableAssetListCache();
    const first = listAssets(ws);
    const second = listAssets(ws);
    expect(second).toBe(first);
    expect(first.find((f) => f.kind === "backgrounds")?.files[0]?.mtime).toBeTypeOf("number");

    writeFileSync(join(dir, "assets/backgrounds/added.png"), fakePng(800, 600));
    expect(listAssets(ws)).toBe(first);
    ws.assetsChanged(join(dir, "assets/backgrounds/added.png"));
    const third = listAssets(ws);
    expect(third).not.toBe(first);
    expect(third[0]?.revision).toBe(ws.assetRevision);
    expect(third[0]?.revision).not.toBe(first[0]?.revision);
    expect(third.find((f) => f.kind === "backgrounds")?.files.some((x) => x.path === "added.png")).toBe(true);
  });

  it("HTTP の一覧を走査中に素材が増えても、古い結果が新しいキャッシュに戻らない", async () => {
    ws.enableAssetListCache();
    for (let i = 0; i < 65; i++) writeFileSync(join(dir, `assets/backgrounds/old-${i}.txt`), "");
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now += 10);
    try {
      const first = listAssetsJson(ws);
      const file = join(dir, "assets/backgrounds/new.png");
      writeFileSync(file, fakePng(64, 32));
      ws.assetsChanged(file);
      const fresh = listAssetsJson(ws);
      expect(JSON.parse(await first)[0].revision).not.toBe(ws.assetRevision);
      const joined = listAssetsJson(ws);
      const json = await fresh;
      expect(await joined).toBe(json);
      expect(JSON.parse(json).find((f: { kind: string }) => f.kind === "backgrounds").files).toContainEqual(expect.objectContaining({ path: "new.png", width: 64, height: 32 }));
      expect(JSON.stringify(listAssets(ws))).toBe(json);
      expect(await listAssetsJson(ws)).toBe(json);
    } finally {
      clock.mockRestore();
    }
  });

  it("assetUsage はファイルに変化が無ければキャッシュを返し、シナリオ変更で再計算する", () => {
    // テスト直後の mtime を少し過去へずらして racy-clean 判定を抜けさせる
    const old = new Date(Date.now() - 5000);
    for (const p of [join(dir, "liminalia.json"), join(dir, "cast.json"), join(dir, "scenario/start.lim")]) {
      if (existsSync(p)) utimesSync(p, old, old);
    }
    const u1 = assetUsage(ws);
    const u2 = assetUsage(ws);
    expect(u2).toBe(u1);

    const startPath = join(dir, "scenario/start.lim");
    writeFileSync(startPath, `${readFileSync(startPath, "utf8")}\n@bg hill_night.webp\n`);
    const u3 = assetUsage(ws);
    expect(u3).not.toBe(u1);
    expect(u3["backgrounds/hill_night.webp"]?.length).toBeGreaterThan(0);
  });

  it("同名差し替え（replaceAsset）で中身を更新し、Undo / Redo で元に戻せる", () => {
    const original = fakePng(3840, 2160, 4096);
    const compressed = fakePng(1920, 1080, 128);
    const file = join(dir, "assets/backgrounds/heavy.png");
    writeFileSync(file, original);

    const r = replaceAsset(ws, "backgrounds", "heavy.png", "heavy.png", compressed);
    expect(r.from).toBe("heavy.png");
    expect(r.to).toBe("heavy.png");
    expect(r.bytes).toBe(compressed.length);
    expect(r.width).toBe(1920);
    expect(r.height).toBe(1080);
    expect(r.undo).toBeTruthy();
    expect(readFileSync(file).equals(compressed)).toBe(true);

    expect(ws.journals.apply(r.undo!, "undone")).toEqual({ ok: true });
    expect(readFileSync(file).equals(original)).toBe(true);

    expect(ws.journals.apply(r.undo!, "applied")).toEqual({ ok: true });
    expect(readFileSync(file).equals(compressed)).toBe(true);
  });

  it("拡張子変更を伴う差し替え（.png → .webp）でシナリオ参照も書き換え、1 回の Undo で全て元に戻せる", () => {
    const original = fakePng(2000, 1200, 2048);
    const compressed = readFileSync(join(dir, "assets/backgrounds/hill_dusk.webp"));
    const fromFile = join(dir, "assets/backgrounds/scene_big.png");
    const toFile = join(dir, "assets/backgrounds/scene_big.webp");
    writeFileSync(fromFile, original);
    const scenarioPath = join(dir, "scenario/compress_ref.lim");
    writeFileSync(scenarioPath, "# start\n@bg scene_big.png\nテスト\n");

    const r = replaceAsset(ws, "backgrounds", "scene_big.png", "scene_big.webp", compressed);
    expect(r.from).toBe("scene_big.png");
    expect(r.to).toBe("scene_big.webp");
    expect(r.files).toEqual(["compress_ref"]);
    expect(r.undo).toBeTruthy();
    expect(existsSync(fromFile)).toBe(false);
    expect(existsSync(toFile)).toBe(true);
    expect(readFileSync(scenarioPath, "utf8")).toContain("@bg scene_big.webp");

    // 1 回の Undo で変換後ファイル、元ファイル、シナリオ参照がすべて元に戻る
    expect(ws.journals.apply(r.undo!, "undone")).toEqual({ ok: true });
    expect(existsSync(fromFile)).toBe(true);
    expect(existsSync(toFile)).toBe(false);
    expect(readFileSync(fromFile).equals(original)).toBe(true);
    expect(readFileSync(scenarioPath, "utf8")).toContain("@bg scene_big.png");
  });

  it("変換先の同名ファイルが既にあるときは 409 で拒否し、元ファイルを壊さない", () => {
    writeFileSync(join(dir, "assets/backgrounds/hill_dusk.png"), fakePng(800, 600));
    expect(() => replaceAsset(ws, "backgrounds", "hill_dusk.png", "hill_dusk.webp", fakePng(400, 300))).toThrow("すでにあります");
    expect(existsSync(join(dir, "assets/backgrounds/hill_dusk.png"))).toBe(true);
  });

  it.skipIf(!hasFfmpeg())("音声素材を ffmpeg で一時圧縮して元より小さい OGG プレビューを得られる", async () => {
    const r = await compressAudioPreview(ws, "se", "radio.wav", "opus", "96k");
    expect(r.ext).toBe(".ogg");
    expect(r.mime).toBe("audio/ogg");
    expect(r.data.length).toBeGreaterThan(0);
    expect(r.data.length).toBeLessThan(r.originalBytes);
    // 元の WAV はそのまま残る
    expect(existsSync(join(dir, "assets/se/radio.wav"))).toBe(true);
  });
});
