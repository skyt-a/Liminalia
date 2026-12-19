import { describe, expect, it } from "vitest";
import type { CastAppearance } from "@liminalia/lang";
import { buildCharacterAiImportPrompt, pickReferenceVariant } from "../src/client/model/character-ai-import.ts";

describe("character-ai-import", () => {
  const sampleAppearance: CastAppearance = {
    label: "演奏会の衣装",
    variants: {
      normal: {
        image: "chara/星野ニナ/normal.png",
        frame: {
          width: 540,
          height: 810,
          positions: {
            center: { left: 370, top: 60 },
            left: { left: 90, top: 60 },
          },
        },
      },
      smile: {
        image: "chara/星野ニナ/smile.png",
      },
    },
  };

  it("picks base variant when it has a frame, otherwise falls back to framed variant", () => {
    expect(pickReferenceVariant(sampleAppearance)?.key).toBe("normal");

    const noBaseFrame: CastAppearance = {
      variants: {
        normal: { image: "chara/test/normal.png" },
        angry: { image: "chara/test/angry.png", frame: { width: 500, height: 750, positions: { center: { left: 390, top: 70 } } } },
      },
    };
    expect(pickReferenceVariant(noBaseFrame)?.key).toBe("angry");
  });

  it("builds a Japanese prompt with character, folder, existing variants, and reference frame", () => {
    const prompt = buildCharacterAiImportPrompt({
      characterId: "星野ニナ",
      displayName: "ニナ",
      appearanceKey: "concert_outfit",
      appearanceLabel: "演奏会の衣装",
      folder: "chara/星野ニナ",
      screen: { width: 1280, height: 720 },
      appearance: sampleAppearance,
      fileNames: ["render-001-照れ笑い.png"],
      lang: "ja",
    });

    expect(prompt).toContain("星野ニナ（表示名: ニナ）");
    expect(prompt).toContain("concert_outfit（演奏会の衣装）");
    expect(prompt).toContain("`assets/characters/chara/星野ニナ/`");
    expect(prompt).toContain("1280×720");
    expect(prompt).toContain("`render-001-照れ笑い.png`");
    expect(prompt).toContain("- normal: chara/星野ニナ/normal.png");
    expect(prompt).toContain("- smile: chara/星野ニナ/smile.png");
    expect(prompt).toContain('"width": 540');
    expect(prompt).toContain(".liminalia-task/attachments/");
  });

  it("builds an English prompt when lang is en", () => {
    const prompt = buildCharacterAiImportPrompt({
      characterId: "nina",
      displayName: "Nina",
      appearanceKey: "default",
      folder: "",
      screen: { width: 1280, height: 720 },
      appearance: { variants: {} },
      fileNames: ["raw-1.png", "raw-2.png"],
      lang: "en",
    });

    expect(prompt).toContain("Character ID: nina (display name: Nina)");
    expect(prompt).toContain("`assets/characters/`");
    expect(prompt).toContain("`raw-1.png`, `raw-2.png`");
    expect(prompt).toContain("Position & scale alignment");
  });

  it("prefers the appearance's own subfolder over the character's top folder", () => {
    const prompt = buildCharacterAiImportPrompt({
      characterId: "星野ニナ",
      displayName: "ニナ",
      appearanceKey: "concert_outfit",
      appearanceLabel: "演奏会の衣装",
      folder: "chara/星野ニナ",
      appearance: {
        variants: {
          normal: { image: "chara/星野ニナ/concert_outfit/normal.png" },
        },
      },
      fileNames: ["pout.png"],
      lang: "ja",
    });

    expect(prompt).toContain("`assets/characters/chara/星野ニナ/concert_outfit/`");
  });
});
