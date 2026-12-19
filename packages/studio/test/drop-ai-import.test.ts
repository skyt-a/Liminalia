import { describe, expect, it } from "vitest";
import { TASK_ATTACHMENTS_DIR } from "@liminalia/editor/agent-types";
import { buildDropAiImportPrompt } from "../src/client/model/drop-ai-import.ts";

describe("buildDropAiImportPrompt", () => {
  it("builds a Japanese prompt for dropped backgrounds / still variants including CG gallery, existing files, and open script", () => {
    const prompt = buildDropAiImportPrompt({
      items: [
        {
          fileName: "render-001-corridor.png",
          kind: "backgrounds",
          kindLabel: "背景",
          meta: "1920×1080",
        },
      ],
      screen: { width: 1280, height: 720 },
      currentScript: { file: "chapter1", line: 120, scene: "corridor" },
      existingAssets: {
        backgrounds: ["cg/corridor_01.webp", "room/bedroom_night.webp"],
      },
      extra: {
        cgAuto: { folder: "cg" },
        cg: [
          {
            id: "cg_corridor",
            title: "夜の廊下",
            images: ["cg/corridor_01.webp"],
          },
        ],
      },
      lang: "ja",
    });

    expect(prompt).toContain("`render-001-corridor.png`");
    expect(prompt).toContain(`\`${TASK_ATTACHMENTS_DIR}/\``);
    expect(prompt).toContain("scenario/chapter1.lim:120");
    expect(prompt).toContain("シーン: #corridor");
    expect(prompt).toContain("`assets/backgrounds/cg/`");
    expect(prompt).toContain("cg_corridor (夜の廊下)");
    expect(prompt).toContain("room/bedroom_night.webp");
    expect(prompt).toContain("既存スチル（CG）の差分であれば親スチルと同じフォルダ・命名規則");
    expect(prompt).toContain("どの場所・時間帯の背景かを判定");
    expect(prompt).toContain("`liminalia.json`");
  });

  it("builds an English prompt including sprite alignment when character sprites are dropped", () => {
    const prompt = buildDropAiImportPrompt({
      items: [
        { fileName: "gen_001.png", kind: "characters", kindLabel: "Sprite", meta: "800×1200" },
      ],
      screen: { width: 1280, height: 720 },
      characterName: "akari",
      existingAssets: {
        characters: ["akari/normal.webp", "akari/smile.webp"],
      },
      lang: "en",
    });

    expect(prompt).toContain("`gen_001.png`");
    expect(prompt).toContain("Selected character: akari");
    expect(prompt).toContain("`assets/characters/`: `akari/normal.webp`, `akari/smile.webp`");
    expect(prompt).toContain("Sprites & `cast.json`");
    expect(prompt).toContain("`check`");
  });
});
