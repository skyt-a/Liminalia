import { describe, expect, it } from "vitest";
import type { Cast } from "@liminalia/lang";
import { TASK_ATTACHMENTS_DIR } from "@liminalia/editor/agent-types";
import {
  buildAssetAiReplacePrompt,
  buildCharacterAiReplacePrompt,
  findCastMatches,
} from "../src/client/model/asset-ai-replace.ts";

describe("findCastMatches", () => {
  const cast: Cast = {
    アカリ: {
      speaker: "アカリ",
      defaultAppearance: "default",
      appearances: {
        default: {
          label: "制服",
          variants: {
            normal: { image: "akari/normal.webp" },
            smile: { image: "/akari/smile.webp" },
          },
        },
      },
    },
    ソウ: {
      appearances: {
        default: {
          variants: {
            normal: { image: "sou/normal.webp" },
          },
        },
      },
    },
  };

  it("finds all character/appearance/variant entries matching a characters/ path", () => {
    const matches = findCastMatches(cast, "akari/smile.webp");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      characterId: "アカリ",
      displayName: "アカリ",
      appearanceKey: "default",
      appearanceLabel: "制服",
      variantKey: "smile",
    });
  });

  it("handles leading slashes and missing cast", () => {
    expect(findCastMatches(cast, "/akari/normal.webp")).toHaveLength(1);
    expect(findCastMatches(null, "akari/normal.webp")).toEqual([]);
    expect(findCastMatches(undefined, "akari/normal.webp")).toEqual([]);
  });
});

describe("buildCharacterAiReplacePrompt", () => {
  it("builds a Japanese replacement prompt with current frame, reference frame, and tasks", () => {
    const prompt = buildCharacterAiReplacePrompt({
      characterId: "akari",
      displayName: "アカリ",
      appearanceKey: "uniform",
      appearanceLabel: "制服",
      variantKey: "smile",
      variant: {
        image: "akari/smile.webp",
        frame: {
          width: 467,
          height: 700,
          positions: {
            left: { left: 60, top: 30 },
            center: { left: 407, top: 30 },
            right: { left: 753, top: 30 },
          },
        },
      },
      folder: "akari",
      screen: { width: 1280, height: 720 },
      appearance: {
        label: "制服",
        variants: {
          normal: {
            image: "akari/normal.webp",
            frame: {
              width: 467,
              height: 700,
              positions: { center: { left: 407, top: 30 } },
            },
          },
          smile: {
            image: "akari/smile.webp",
          },
        },
      },
      fileNames: ["akari_smile_v2.png"],
      lang: "ja",
    });

    expect(prompt).toContain("キャラクター: akari（表示名: アカリ）");
    expect(prompt).toContain("立ち絵セット: uniform（制服）");
    expect(prompt).toContain("差分キー: `smile`");
    expect(prompt).toContain("現在の画像: `assets/characters/akari/smile.webp`");
    expect(prompt).toContain("## 現在の `frame`");
    expect(prompt).toContain('"width": 467');
    expect(prompt).toContain("## 位置合わせの基準差分: `normal`（`akari/normal.webp`）");
    expect(prompt).toContain("`akari_smile_v2.png`");
    expect(prompt).toContain(`\`${TASK_ATTACHMENTS_DIR}/\``);
    expect(prompt).toContain("cast.json");
    expect(prompt).toContain("scenario/*.lim");
  });

  it("builds an English replacement prompt", () => {
    const prompt = buildCharacterAiReplacePrompt({
      characterId: "nina",
      displayName: "Nina",
      appearanceKey: "default",
      variantKey: "normal",
      variant: { image: "nina/normal.png" },
      folder: "nina",
      screen: { width: 1280, height: 720 },
      appearance: {
        variants: {
          normal: { image: "nina/normal.png" },
          happy: { image: "nina/happy.png" },
        },
      },
      fileNames: ["new_normal.png"],
      lang: "en",
    });

    expect(prompt).toContain("Character ID: nina (display name: Nina)");
    expect(prompt).toContain("Variant key: `normal`");
    expect(prompt).toContain("Current image: `assets/characters/nina/normal.png`");
    expect(prompt).toContain("`new_normal.png`");
    expect(prompt).toContain("Naming & placement");
    expect(prompt).toContain("Position & scale alignment");
    expect(prompt).toContain("cast.json");
    expect(prompt).toContain("scenario/*.lim");
    expect(prompt).toContain("`check`");
  });
});

describe("buildAssetAiReplacePrompt", () => {
  it("builds a prompt for backgrounds / stills including screen size, uses, siblings, and CG gallery settings", () => {
    const prompt = buildAssetAiReplacePrompt({
      kind: "backgrounds",
      kindLabel: "背景",
      path: "hill_dusk.webp",
      size: { width: 1280, height: 720 },
      screen: { width: 1280, height: 720 },
      siblings: ["hill_morning.webp", "hill_dusk.webp", "hill_night.webp"],
      uses: [
        { in: "script", file: "start", line: 12 },
        { in: "config", where: "extra.cg" },
      ],
      fileNames: ["new_sunset.png"],
      lang: "ja",
    });

    expect(prompt).toContain("種類: 背景（`backgrounds`）");
    expect(prompt).toContain("現在のパス: `assets/backgrounds/hill_dusk.webp`");
    expect(prompt).toContain("現在の画像サイズ: 1280×720");
    expect(prompt).toContain("画面サイズ: 1280×720");
    expect(prompt).toContain("`new_sunset.png`");
    expect(prompt).toContain("scenario/start.lim:12");
    expect(prompt).toContain("liminalia.json (extra.cg)");
    expect(prompt).toContain("hill_morning.webp");
    expect(prompt).toContain("`liminalia.json`");
    expect(prompt).toContain("`scenario/*.lim`");
  });

  it("includes linked cast.json variant and alignment guidance when replacing a character sprite from Assets view", () => {
    const appearance = {
      label: "制服",
      variants: {
        normal: {
          image: "akari/normal.webp",
          frame: { width: 467, height: 700, positions: { center: { left: 407, top: 30 } } },
        },
        smile: {
          image: "akari/smile.webp",
          frame: { width: 467, height: 700, positions: { center: { left: 407, top: 30 } } },
        },
      },
    };
    const prompt = buildAssetAiReplacePrompt({
      kind: "characters",
      kindLabel: "立ち絵",
      path: "akari/smile.webp",
      screen: { width: 1280, height: 720 },
      uses: [{ in: "cast", who: "アカリ / default / smile" }],
      castMatches: [
        {
          characterId: "アカリ",
          displayName: "アカリ",
          appearanceKey: "default",
          appearanceLabel: "制服",
          variantKey: "smile",
          variant: appearance.variants.smile,
          appearance,
        },
      ],
      fileNames: ["smile_hd.png"],
      lang: "ja",
    });

    expect(prompt).toContain("## `cast.json` で紐付いている立ち絵差分");
    expect(prompt).toContain("- アカリ / default / `smile`");
    expect(prompt).toContain("- 基準差分 `normal`（`akari/normal.webp`）の `frame`:");
    expect(prompt).toContain("立ち絵の位置とサイズ合わせ");
    expect(prompt).toContain("`cast.json`");
  });

  it("builds an English prompt for audio assets", () => {
    const prompt = buildAssetAiReplacePrompt({
      kind: "bgm",
      kindLabel: "BGM",
      path: "quiet_night.wav",
      uses: [{ in: "script", file: "start", line: 4 }],
      fileNames: ["quiet_night_remaster.ogg"],
      lang: "en",
    });

    expect(prompt).toContain("Kind: BGM (`bgm`)");
    expect(prompt).toContain("Current path: `assets/bgm/quiet_night.wav`");
    expect(prompt).toContain("`quiet_night_remaster.ogg`");
    expect(prompt).toContain("scenario/start.lim:4");
    expect(prompt).toContain("Settings & metadata");
    expect(prompt).toContain("Scenario integration");
  });
});
