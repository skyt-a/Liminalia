import { CORE_COMMANDS, type Cast } from "@liminalia/lang";
import type { Sprite } from "@liminalia/runtime";
import { describe, expect, it } from "vitest";
import { coverCamera } from "../../web/src/camera.ts";
import {
  applyCameraPreset,
  cameraEdits,
  cameraToFrame,
  clampCameraToStage,
  DEFAULT_CAMERA,
  focusCharacterCamera,
  parseCameraInspection,
  resolveCharacterAnchors,
  snapCameraAngle,
  snapCameraPosition,
  stageSceneViewport,
} from "../src/client/model/camera-gizmo.ts";
import { rewriteCommandLine } from "../src/client/model/rewrite.ts";

const CAMERA_SPEC = CORE_COMMANDS.find((c) => c.name === "camera")!;
const SCREEN = { width: 1280, height: 720 };

describe("camera-gizmo model", () => {
  it("省略したパラメータは直前のカメラ状態を引き継ぎ、式のパラメータはロックする", () => {
    const before = { zoom: 1.4, x: 120, y: -40, rotate: 5 };
    const parsed = parseCameraInspection("camera x=200 zoom=(game.camZoom) time=600ms ease=easeOutCubic yoyo", CAMERA_SPEC, before);
    expect(parsed.camera).toEqual({ zoom: 1.4, x: 200, y: -40, rotate: 5 });
    expect(parsed.locks).toEqual({ zoom: true, x: false, y: false, rotate: false });
    expect(parsed.hasExplicitFrom).toBe(false);
    expect(parsed.from).toEqual(before);
    expect(parsed.durationMs).toBe(600);
    expect(parsed.ease).toBe("easeOutCubic");
    expect(parsed.yoyo).toBe(true);
  });

  it("from-* が書かれていれば開始枠として読み取る", () => {
    const before = { zoom: 1.5, x: 100, y: 20, rotate: 0 };
    const parsed = parseCameraInspection("camera zoom=1.8 x=160 from-zoom=1.1 from-x=-40", CAMERA_SPEC, before);
    expect(parsed.hasExplicitFrom).toBe(true);
    expect(parsed.from).toEqual({ zoom: 1.1, x: -40, y: 0, rotate: 0 });
  });

  it("等倍舞台上のファインダー矩形へ正確に変換し、はみ出しを検出する", () => {
    const inside = cameraToFrame({ zoom: 2, x: 320, y: -180, rotate: 0 }, SCREEN);
    expect(inside).toEqual({
      cx: 960,
      cy: 180,
      width: 640,
      height: 360,
      rotate: -0,
      outOfBounds: false,
    });
    const outside = cameraToFrame({ zoom: 2, x: 340, y: 0, rotate: 0 }, SCREEN);
    expect(outside.outOfBounds).toBe(true);
  });

  it("回転なしクランプが描画側の coverCamera と完全一致し、回転時も四隅を画面内に収める", () => {
    for (const c of [
      { zoom: 1, x: 150, y: -90, rotate: 0 },
      { zoom: 1.6, x: 500, y: -300, rotate: 0 },
      { zoom: 0.8, x: 40, y: 20, rotate: 0 },
    ]) {
      const clamped = clampCameraToStage(c, SCREEN);
      const cover = coverCamera(c, SCREEN);
      expect(clamped.x).toBeCloseTo(cover.x, 5);
      expect(clamped.y).toBeCloseTo(cover.y, 5);
    }
    const rotated = clampCameraToStage({ zoom: 1.8, x: 400, y: 200, rotate: 15 }, SCREEN);
    expect(cameraToFrame(rotated, SCREEN).outOfBounds).toBe(false);
  });

  it("中央とキャラクター顔アンカーへ吸着し、角度スナップを行う", () => {
    const anchors = [
      { who: "akari", speaker: "アカリ", appearance: "default", variant: "smile", x: -220, y: -75, faceStageX: 420, faceStageY: 285 },
    ];
    expect(snapCameraPosition(4, -3, anchors, 6)).toEqual({
      x: 0,
      y: 0,
      snappedWho: null,
      snappedCenterX: true,
      snappedCenterY: true,
    });
    expect(snapCameraPosition(-216, -72, anchors, 6)).toEqual({
      x: -220,
      y: -75,
      snappedWho: "akari",
      snappedCenterX: false,
      snappedCenterY: false,
    });
    expect(snapCameraAngle(13.8, 3)).toBe(15);
    expect(snapCameraAngle(-1.5, 3)).toBe(0);
  });

  it("プリセットとキャラクターフォーカスを計算し、.lim 行を壊さずに書き換える", () => {
    const anchor = { who: "akari", speaker: "アカリ", appearance: "default", variant: "normal", x: -200, y: -80, faceStageX: 440, faceStageY: 280 };
    const focused = focusCharacterCamera(anchor, DEFAULT_CAMERA, SCREEN);
    expect(focused.zoom).toBe(1.35);
    expect(focused.x).toBe(-166);
    expect(focused.y).toBe(-80);

    // すでに 1.7 倍なら倍率を保ってパンする
    const panned = focusCharacterCamera(anchor, { zoom: 1.7, x: 150, y: 0, rotate: 0 }, SCREEN);
    expect(panned.zoom).toBe(1.7);
    expect(panned.x).toBe(-200);

    // 直前がズーム中でも「標準」プリセットは明示的に zoom=1 x=0 を出して等倍へ戻す
    const beforeZoomed = { zoom: 1.5, x: 120, y: 0, rotate: 0 };
    const resetCam = applyCameraPreset("reset", beforeZoomed, SCREEN);
    const resetEdits = cameraEdits(resetCam, beforeZoomed, "camera zoom=1.7 x=160 time=800ms", CAMERA_SPEC);
    expect(rewriteCommandLine("  @camera zoom=1.7 x=160 time=800ms", CAMERA_SPEC, resetEdits)).toBe("  @camera zoom=1 x=0 time=800ms");

    // 式のパラメータは保護して上書きしない
    const exprEdits = cameraEdits({ zoom: 1.6, x: 90, y: -20, rotate: 0 }, DEFAULT_CAMERA, "camera zoom=(game.z) x=10", CAMERA_SPEC);
    expect(rewriteCommandLine("@camera zoom=(game.z) x=10", CAMERA_SPEC, exprEdits)).toBe("@camera zoom=(game.z) x=90 y=-20");
  });

  it("表示中の立ち絵と heads / flip から顔アンカーの舞台座標を求める", () => {
    const cast: Cast = {
      shiori: {
        speaker: "栞",
        appearances: {
          default: {
            variants: {
              normal: {
                image: "shiori/normal.webp",
                frame: {
                  width: 600,
                  height: 800,
                  flipAxis: 240,
                  positions: {
                    left: { left: 80, top: 40 },
                    center: { left: 340, top: 40 },
                    right: { left: 600, top: 40 },
                  },
                },
              },
            },
          },
        },
      },
    };
    const sprites: Record<string, Sprite> = {
      shiori: { appearance: "default", variant: "normal", at: "left", flip: false },
    };
    const heads = {
      "shiori/normal.webp": { chinX: 240, chinY: 200, top: 80, width: 120, imageWidth: 600, imageHeight: 800 },
    };
    const normalAnchors = resolveCharacterAnchors(sprites, cast, SCREEN, { heads });
    expect(normalAnchors).toHaveLength(1);
    // rx = 240 / 600 = 0.4 -> faceStageX = 80 + 600 * 0.4 = 320 -> camX = 320 - 640 = -320
    // ry = (80 + 200) / 1600 = 0.175 -> faceStageY = 40 + 800 * 0.175 = 180 -> camY = 180 - 360 = -180
    expect(normalAnchors[0]).toMatchObject({ who: "shiori", speaker: "栞", x: -320, y: -180, faceStageX: 320, faceStageY: 180 });

    const flippedAnchors = resolveCharacterAnchors(
      { shiori: { appearance: "default", variant: "normal", at: "left", flip: true } },
      cast,
      SCREEN,
      { heads },
    );
    // flipAxis = 240 / 600 = 0.4 と rx = 0.4 が一致するので反転後も 320 のまま保たれる
    expect(flippedAnchors[0]?.faceStageX).toBe(320);
  });

  it("PC 横長とスマホ端末エミュレーションでの舞台表示領域を算出する", () => {
    expect(stageSceneViewport(SCREEN, { width: 1280, height: 720 })).toEqual({ left: 0, top: 0, width: 1, height: 1 });
    const phone = stageSceneViewport(SCREEN, { width: 844, height: 390 }, { phone: true });
    expect(phone.left).toBeGreaterThan(0);
    expect(phone.width).toBeLessThan(1);
    expect(phone.height).toBeLessThan(1);
  });
});
