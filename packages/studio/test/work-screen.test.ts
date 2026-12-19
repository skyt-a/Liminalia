import { describe, expect, it } from "vitest";
import { popupStageSize } from "../src/client/work-screen.ts";

describe("舞台の別ウィンドウの大きさ", () => {
  it("16:9 の作品は今までどおり 1280×720", () => {
    expect(popupStageSize({ width: 1280, height: 720 }, 1000)).toEqual({ width: 1280, height: 720 });
    expect(popupStageSize({ width: 1920, height: 1080 }, 1000)).toEqual({ width: 1280, height: 720 });
  });

  it("4:3 の作品は幅 1280 で、作品の縦横比", () => {
    expect(popupStageSize({ width: 1024, height: 768 }, 1000)).toEqual({ width: 1280, height: 960 });
  });

  it("縦長の作品は画面の高さに収める", () => {
    expect(popupStageSize({ width: 720, height: 1280 }, 2000)).toEqual({ width: 720, height: 1280 });
    expect(popupStageSize({ width: 720, height: 1280 }, 900)).toEqual({ width: 456, height: 810 });
  });
});
