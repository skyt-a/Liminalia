import { describe, expect, it } from "vitest";
import { tourPlan } from "../src/client/model/tour.ts";
import { S } from "../src/client/strings.ts";
import { S_EN } from "../src/client/strings-en.ts";

/** 初回ガイドツアーのステップ構成の単体テスト（model/tour.ts）。 */
describe("はじめての案内の段", () => {
  it("AI を使うときは八段（プレビューのコメント、AI に相談と依頼、案の確認と反映が、プレビューとテストプレイの間に入る）", () => {
    expect(tourPlan({ ai: true })).toEqual(["parts", "script", "stage", "comment", "ask", "review", "play", "drop"]);
  });

  it("AI を使わないときは、AI の二段を省いて六段（ほかの段の並びは変わらない）", () => {
    const plan = tourPlan({ ai: false });
    expect(plan).toEqual(["parts", "script", "stage", "comment", "play", "drop"]);
    expect(tourPlan({ ai: true }).filter((id) => id !== "ask" && id !== "review")).toEqual(plan);
  });

  it("どの段にも、日本語と英語の見出しと本文がある（中点で区切らない）", () => {
    for (const id of tourPlan({ ai: true })) {
      for (const steps of [S.tour.steps, S_EN.tour.steps]) {
        const step = steps[id];
        expect(step.title.length, id).toBeGreaterThan(0);
        expect(step.body.length, id).toBeGreaterThan(0);
        expect(`${step.title}${step.body}`, id).not.toMatch(/[・·]/);
      }
    }
  });

  it("AI を使わないときに出す段の文に、AI の入口の名前を出さない", () => {
    for (const id of tourPlan({ ai: false })) {
      expect(`${S.tour.steps[id].title}${S.tour.steps[id].body}`, id).not.toMatch(/AI/);
      expect(`${S_EN.tour.steps[id].title}${S_EN.tour.steps[id].body}`, id).not.toMatch(/\bAI\b/);
    }
  });
});
