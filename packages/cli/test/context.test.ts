import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contextMarkdown, sceneContext } from "../src/commands/context.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe("lim context", { timeout: 60_000 }, () => {
  it("その行のシーン、話す人、届く道筋を返す", async () => {
    const c = await sceneContext(TEMPLATE, "start:34");
    expect(c.label).toBe("start");
    expect(c.scene.text).toContain("ソウ「……お客さんか。めずらしいな」");
    expect(c.speakers).toEqual(expect.arrayContaining(["アカリ", "ソウ"]));
    expect(c.route?.found).toBe(true);
    expect(contextMarkdown(c)).toContain("選択肢を選ばずに届きます");
  });

  it("選択肢の先なら、選ぶ選択肢を返す", async () => {
    const c = await sceneContext(TEMPLATE, "epilogue:5");
    expect(c.route?.found).toBe(true);
    expect(c.route!.choices.length).toBeGreaterThan(0);
  });

  it("無い場所は断る", async () => {
    await expect(sceneContext(TEMPLATE, "nothing:1")).rejects.toThrow();
  });
});
