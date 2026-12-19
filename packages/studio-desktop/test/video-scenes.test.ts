import { expect, test } from "vitest";
import { videoStoryOrder } from "../src/shared/video-scenes.ts";

test("はじめから移り先をたどった物語順にし、未到達を名前順に末尾へ置く", () => {
  const files = ["episode10", "unused10", "episode2", "start", "unused2"].map((file) => ({ file, labels: [] }));
  const map = { entry: "s", nodes: [{ id: "s", file: "start" }, { id: "a", file: "episode2" }, { id: "b", file: "episode10" }], edges: [{ from: "s", to: "a", line: 3 }, { from: "a", to: "b", line: 10 }] };
  expect(videoStoryOrder(files, map).map((s) => s.file)).toEqual(["start", "episode2", "episode10", "unused2", "unused10"]);
});
