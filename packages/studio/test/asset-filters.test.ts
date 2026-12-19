import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { HEAVY_BGM_BYTES, HEAVY_IMAGE_BYTES, HEAVY_SOUND_BYTES, heavyAssets, heavyReason } from "../src/client/model/assets.ts";
import { assetUsage, listAssets, restoreTrash, trashAssets } from "../src/server/manage.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const screen = { width: 1280, height: 720 };

describe("重い素材の基準", () => {
  it("画像は 5MB 超か、辺がゲーム画面の 3 倍超", () => {
    expect(heavyReason("backgrounds", { path: "a.png", bytes: HEAVY_IMAGE_BYTES }, screen)).toBeNull();
    expect(heavyReason("backgrounds", { path: "a.png", bytes: HEAVY_IMAGE_BYTES + 1 }, screen)).toBe("bytes");
    expect(heavyReason("characters", { path: "a.webp", bytes: 10, width: 3840, height: 100 }, screen)).toBeNull();
    expect(heavyReason("characters", { path: "a.webp", bytes: 10, width: 3841, height: 100 }, screen)).toBe("pixels");
    expect(heavyReason("characters", { path: "a.webp", bytes: 10, width: 100, height: 2161 }, screen)).toBe("pixels");
    // 画像寸法を取得できない形式（SVG など）はバイト数のみで判定する
    expect(heavyReason("image", { path: "a.svg", bytes: 10 }, screen)).toBeNull();
  });

  it("音は BGM が 30MB 超、効果音が 5MB 超。ボイスと動画は見ない", () => {
    expect(heavyReason("bgm", { path: "a.ogg", bytes: HEAVY_BGM_BYTES }, screen)).toBeNull();
    expect(heavyReason("bgm", { path: "a.ogg", bytes: HEAVY_BGM_BYTES + 1 }, screen)).toBe("bytes");
    expect(heavyReason("se", { path: "a.wav", bytes: HEAVY_SOUND_BYTES + 1 }, screen)).toBe("bytes");
    expect(heavyReason("se", { path: "a.wav", bytes: HEAVY_SOUND_BYTES }, screen)).toBeNull();
    expect(heavyReason("voice", { path: "a.wav", bytes: 1e9 }, screen)).toBeNull();
    expect(heavyReason("video", { path: "a.mp4", bytes: 1e10 }, screen)).toBeNull();
  });

  it("フォルダごとの一覧から集める", () => {
    const list = [
      { kind: "video", files: [{ path: "a.mp4", bytes: 1e10 }], dirs: [] },
      { kind: "bgm", files: [{ path: "a.ogg", bytes: 1 }, { path: "b.ogg", bytes: 4e7 }], dirs: [] },
      { kind: "backgrounds", files: [{ path: "c.png", bytes: 1, width: 5000, height: 10 }], dirs: [] },
    ];
    expect(heavyAssets(list, screen)).toEqual([
      { kind: "bgm", path: "b.ogg", bytes: 4e7, reason: "bytes" },
      { kind: "backgrounds", path: "c.png", bytes: 1, reason: "pixels" },
    ]);
  });
});

describe("素材の管理（まとめてごみ箱へ・大きさ・使用箇所）", () => {
  const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
  let dir: string;
  let ws: StudioWorkspace;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-asset-filters-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    ws = await StudioWorkspace.open(loadProject(dir));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("まとめて一つの id に入り、一度で戻せる（種類をまたいでも）", () => {
    const r = trashAssets(ws, [
      { kind: "bgm", path: "quiet_night.wav" },
      { kind: "se", path: "radio.wav" },
      { kind: "characters", path: "akari/normal.webp" },
      { kind: "se", path: "radio.wav" },
    ]);
    expect(r.moved).toEqual(["bgm/quiet_night.wav", "se/radio.wav", "characters/akari/normal.webp"]);
    expect(existsSync(join(dir, "assets/bgm/quiet_night.wav"))).toBe(false);
    expect(existsSync(join(dir, ".liminalia/trash", r.id, "characters/akari/normal.webp"))).toBe(true);
    expect(readdirSync(join(dir, ".liminalia/trash"))).toEqual([r.id]);
    expect(restoreTrash(ws, r.id).restored.sort()).toEqual(["bgm/quiet_night.wav", "characters/akari/normal.webp", "se/radio.wav"]);
    expect(existsSync(join(dir, "assets/bgm/quiet_night.wav"))).toBe(true);
    expect(existsSync(join(dir, "assets/characters/akari/normal.webp"))).toBe(true);
  });

  it("ごみ箱の上限より多くても、途中で消えない", () => {
    mkdirSync(join(dir, "assets/se/many"), { recursive: true });
    const items = Array.from({ length: 120 }, (_, i) => ({ kind: "se", path: `many/${i}.wav` }));
    for (const it of items) writeFileSync(join(dir, "assets", it.kind, it.path), "x");
    const r = trashAssets(ws, items);
    expect(readdirSync(join(dir, ".liminalia/trash", r.id, "se/many"))).toHaveLength(120);
  });

  it("どれかが無ければ、何も動かさない。フォルダは受けない", () => {
    expect(() => trashAssets(ws, [{ kind: "se", path: "radio.wav" }, { kind: "se", path: "無い.wav" }])).toThrow("ありません");
    expect(existsSync(join(dir, "assets/se/radio.wav"))).toBe(true);
    expect(() => trashAssets(ws, [{ kind: "characters", path: "akari" }])).toThrow("ファイルではありません");
    expect(() => trashAssets(ws, [{ kind: "se", path: "../../liminalia.json" }])).toThrow();
    expect(() => trashAssets(ws, [])).toThrow();
  });

  it("一覧に画像の大きさを添える（読めなければ付けない）", () => {
    // 幅 4000、高さ 3000 の PNG ヘッダ
    const png = Buffer.alloc(32);
    png.write("\x89PNG\r\n\x1a\n", 0, "latin1");
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(4000, 16);
    png.writeUInt32BE(3000, 20);
    writeFileSync(join(dir, "assets/backgrounds/big.png"), png);
    writeFileSync(join(dir, "assets/backgrounds/broken.png"), "x");
    const files = listAssets(ws).find((f) => f.kind === "backgrounds")!.files;
    expect(files.find((f) => f.path === "big.png")).toMatchObject({ width: 4000, height: 3000 });
    expect(files.find((f) => f.path === "broken.png")?.width).toBeUndefined();
    expect(files.find((f) => f.path === "hill_dusk.webp")?.width).toBeGreaterThan(0);
  });

  describe("名前が文字として現れる素材は未使用にしない", () => {
    const place = (...paths: string[]) => {
      for (const p of paths) {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), "x");
      }
    };
    const scene = (text: string) => writeFileSync(join(dir, "scenario/words.lim"), text);

    it("マクロの引数・変数へ入れる文字列・条件式の文字列", () => {
      place("assets/backgrounds/macro.jpg", "assets/backgrounds/var.jpg", "assets/backgrounds/cond1.jpg", "assets/backgrounds/cond2.jpg");
      scene('@define scene(img: string)\n@bg (img)\n@end\n@scene img=macro.jpg\n@set game.bg = "var.jpg"\n@bg (game.bg)\n@bg (game.x == 1 ? "cond1.jpg" : "cond2.jpg")\n');
      const usage = assetUsage(ws);
      expect(usage["backgrounds/macro.jpg"]).toEqual([{ in: "text", where: "words", line: 4, scenario: true }]);
      expect(usage["backgrounds/var.jpg"]).toEqual([{ in: "text", where: "words", line: 5, scenario: true }]);
      expect(usage["backgrounds/cond1.jpg"]?.[0]).toMatchObject({ in: "text", line: 7 });
      expect(usage["backgrounds/cond2.jpg"]?.[0]).toMatchObject({ in: "text", line: 7 });
    });

    it("拡張子を省いた名前（式で拡張子を足すものなど）と、フォルダつきのパス", () => {
      place("assets/backgrounds/sub/night_sky.png", "assets/backgrounds/hill_a.png");
      scene('@set game.bg = "night_sky"\n@set game.other = "backgrounds/hill_a.png"\n');
      const usage = assetUsage(ws);
      expect(usage["backgrounds/sub/night_sky.png"]?.[0]).toMatchObject({ in: "text", line: 1 });
      expect(usage["backgrounds/hill_a.png"]?.[0]).toMatchObject({ in: "text", line: 2 });
    });

    it("テーマ・データ・設定（build.winIcon など）の中の名前", () => {
      place("assets/images/saved-theme.png", "assets/images/from-data.png", "assets/images/win-icon.ico");
      mkdirSync(join(dir, "themes/my"), { recursive: true });
      writeFileSync(join(dir, "themes/my/theme.json"), JSON.stringify({ name: "my", ui: { message: { image: "saved-theme.png" } } }));
      mkdirSync(join(dir, "data/deep"), { recursive: true });
      writeFileSync(join(dir, "data/deep/items.json"), '{\n  "a": "from-data.png"\n}\n');
      const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { build?: Record<string, unknown> };
      config.build = { ...config.build, winIcon: "assets/images/win-icon.ico" };
      writeFileSync(join(dir, "liminalia.json"), JSON.stringify(config));
      const usage = assetUsage(ws);
      expect(usage["images/saved-theme.png"]).toEqual([{ in: "text", where: "themes/my/theme.json", line: 1, scenario: false }]);
      expect(usage["images/from-data.png"]).toEqual([{ in: "text", where: "data/deep/items.json", line: 2, scenario: false }]);
      expect(usage["images/win-icon.ico"]).toEqual([{ in: "text", where: "liminalia.json", line: 1, scenario: false }]);
    });

    it("語の途中には一致しない。別の拡張子のファイルにも一致しない", () => {
      place("assets/backgrounds/sky.png", "assets/backgrounds/moon.png", "assets/backgrounds/rain.png", "assets/backgrounds/snow.png");
      scene('# sky_high\n@set game.moon = 1\n@bg rain.webp\n@bg blue-snow.png\n＿天気はskyです\n');
      const usage = assetUsage(ws);
      for (const name of ["sky", "moon", "rain", "snow"]) expect(usage[`backgrounds/${name}.png`], name).toBeUndefined();
    });

    it("大文字と小文字、合成の違いでは見落とさない", () => {
      place("assets/backgrounds/Bright.PNG", "assets/backgrounds/ガード.png".normalize("NFD"));
      scene('@set game.a = "bright.png"\n@set game.b = "ガード.png"\n');
      const usage = assetUsage(ws);
      expect(usage["backgrounds/Bright.PNG"]?.[0]).toMatchObject({ in: "text", line: 1 });
      expect(usage[`backgrounds/${"ガード.png".normalize("NFD")}`] ?? usage["backgrounds/ガード.png"]).toBeTruthy();
    });

    it("構文で見つかった素材には足さず、文字の一致は上限までにする", () => {
      place("assets/backgrounds/found.png", "assets/backgrounds/many.png");
      scene(`@bg found.png\n${Array.from({ length: 50 }, () => '@set game.a = "many.png"').join("\n")}\n`);
      const usage = assetUsage(ws);
      expect(usage["backgrounds/found.png"]).toEqual([{ in: "script", file: "words", line: 1 }]);
      expect(usage["backgrounds/many.png"]).toHaveLength(20);
    });
  });

  it("使用箇所に本文の中の命令と書き出しのアイコンも入る", () => {
    const start = readFileSync(join(dir, "scenario/start.lim"), "utf8");
    writeFileSync(join(dir, "scenario/inline.lim"), "# a\nアカリ「鳴らす{@se gust.wav}」\n");
    writeFileSync(join(dir, "scenario/start.lim"), start);
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { build?: { icon?: string } };
    config.build = { ...config.build, icon: "assets/images/icon.png" };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(config));
    mkdirSync(join(dir, "assets/images"), { recursive: true });
    writeFileSync(join(dir, "assets/images/icon.png"), "x");
    const usage = assetUsage(ws);
    expect(usage["se/gust.wav"]).toContainEqual({ in: "script", file: "inline", line: 2 });
    expect(usage["images/icon.png"]).toEqual([{ in: "config", where: "build.icon" }]);
  });

  it("背景ごとの色調（ui.backgroundTones）に書いた背景は、その設定を使用箇所に出す", () => {
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { ui?: Record<string, unknown> };
    config.ui = { ...config.ui, backgroundTones: { "hill_night.webp": "night" } };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(config));
    expect(assetUsage(ws)["backgrounds/hill_night.webp"]).toContainEqual({ in: "config", where: "ui.backgroundTones.hill_night.webp" });
  });
});
