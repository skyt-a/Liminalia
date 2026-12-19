import { describe, expect, it } from "vitest";
import { assetAlwaysUsed, assetTextUses } from "../src/asset-uses.ts";

const uses = (text: string, assets: { folder: string; path: string }[]) => Object.fromEntries([...assetTextUses([{ where: "x", text }], assets)].map(([k, v]) => [k, v.map((u) => u.how)]));

describe("素材の名前を文字として探す", () => {
  it("連番部分の前後、サブフォルダ、同名の画像、文字列の組み立てを区別する", () => {
    const assets = ["fx/alpha_01.png", "fx/01_end.png", "other/alpha_01.png", "fx/1/01_end.png", "fx/1/a.png"].map((path) => ({ folder: "images", path }));
    expect(uses('fx/alpha_{n}.png\nfx/{n}_end.png\nfx/{n}/{nn}_end.png\n"alpha_" + n\nn + "_end.png"', assets)).toEqual({
      "images/fx/alpha_01.png": ["pattern", "fragment"],
      "images/other/alpha_01.png": ["fragment"],
      "images/fx/01_end.png": ["pattern", "fragment"],
      "images/fx/1/01_end.png": ["pattern", "fragment"],
    });
  });

  it("複数の照合方法や同名ファイルがあっても各素材の先頭 20 件を残す", () => {
    const assets = ["a/", "b/"].map((path) => ({ folder: "voice", path: path + "voice_01.ogg" }));
    const repeated = [{ where: "a", text: "a/voice_{n}.ogg\n".repeat(19) }, { where: "b", text: '"voice_" + n\n'.repeat(40) }];
    const result = assetTextUses(repeated, assets);
    expect(result.get("voice/a/voice_01.ogg")?.at(-1)).toEqual({ where: "b", line: 1, how: "fragment" });
    expect(result.get("voice/b/voice_01.ogg")?.at(-1)).toEqual({ where: "b", line: 20, how: "fragment" });
  });

  it("名前（拡張子つきか拡張子なし）は語の境目で、大文字と小文字、濁点などの合成の違いを問わない", () => {
    const nfd = "ガード.webp".normalize("NFD");
    expect(uses('@bg "ガード.webp"\nBG_A\nxbg_b', [{ folder: "backgrounds", path: nfd }, { folder: "backgrounds", path: "bg_a.png" }, { folder: "backgrounds", path: "bg_b.png" }])).toEqual({ [`backgrounds/${nfd}`]: ["name"], "backgrounds/bg_a.png": ["name"] });
  });

  it("連番の型と、式でつなぐ名前の一部", () => {
    const assets = [{ folder: "images", path: "fx/slash_01.png" }, { folder: "se", path: "radio_2.wav" }, { folder: "characters", path: "yui_smile.png" }, { folder: "se", path: "other.wav" }];
    expect(uses('@flipbook fx/slash_{nn}.png frames=2\n@set game.s = "radio_" + n\nconst f = face + "_smile.png";\n@se (n + ".wav")', assets)).toEqual({ "images/fx/slash_01.png": ["pattern"], "se/radio_2.wav": ["fragment"], "characters/yui_smile.png": ["fragment"] });
  });

  it("区切りの無い長い文字でも時間がかからない", () => {
    const long = `url(data:image/png;base64,${"A".repeat(2_000_000)}) "${"b".repeat(1_000_000)}" {n`;
    const started = performance.now();
    assetTextUses([{ where: "x", text: long }], [{ folder: "images", path: "a_01.png" }]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("名前が出てこなくても使っているとみなす素材", () => {
  it("選んだテーマ（言語ごとの見た目で選んだものも）の素材だけ", () => {
    const ui = { system: { preset: "night" }, languages: { en: { system: { preset: "school" } } } };
    expect(assetAlwaysUsed("images", "themes/night/frame.png", ui)).toBe(true);
    expect(assetAlwaysUsed("images", "themes/school/frame.png", ui)).toBe(true);
    expect(assetAlwaysUsed("images", "themes/mansion/frame.png", ui)).toBe(false);
    expect(assetAlwaysUsed("backgrounds", "themes/night/frame.png", ui)).toBe(false);
    expect(assetAlwaysUsed("images", "themes/night/frame.png", undefined)).toBe(false);
  });
});
