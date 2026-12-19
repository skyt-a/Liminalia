import { join } from "node:path";
import { expect, test } from "vitest";
import { unusedVideoOutput } from "../src/shared/video-output.ts";

test("動画と分割フォルダの重複に連番を付ける", () => {
  const existing = new Set([join("out", "video.mp4"), join("out", "video-2.mp4"), join("out", "parts")]);
  expect(unusedVideoOutput("out", "video", false, (p) => existing.has(p))).toBe(join("out", "video-3.mp4"));
  expect(unusedVideoOutput("out", "parts", true, (p) => existing.has(p))).toBe(join("out", "parts-2"));
  expect(unusedVideoOutput("out", "other.mp4", false, (p) => existing.has(p))).toBe(join("out", "other.mp4"));
});
