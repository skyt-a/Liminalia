import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import type { CastEntry, CommandSpec } from "@liminalia/lang";
import { spritePreviewUrls } from "../src/client/editor/complete.tsx";
import { contextExtensions, type ScriptContext } from "../src/client/editor/context.ts";

/** コマンドの差分（variant）パラメータ上にポップアップ表示する立ち絵プレビューのテスト。 */

const CHARA: CommandSpec = {
  name: "chara",
  summary: "立ち絵",
  positional: ["who", "variant"],
  params: { who: { type: { kind: "cast" }, required: true }, variant: { type: { kind: "variant" } }, appearance: { type: { kind: "appearance" } } },
  example: "",
} as unknown as CommandSpec;

const cast = {
  ミオ: {
    defaultAppearance: "uniform",
    appearances: {
      uniform: { variants: { normal: { image: "mio/uniform_normal.png" }, sad: { image: "mio/uniform_sad.png", cacheKey: "k1" } } },
      casual: { variants: { normal: { image: "mio/casual_normal.png" }, sad: { image: "mio/casual_sad.png" } } },
      parts: {
        layers: [{ name: "body", options: { b: "mio/body.png" }, default: "b" }, { name: "face", options: { n: "mio/face_normal.png", s: "mio/face_sad.png" } }, { name: "extra", options: { blush: "mio/blush.png" } }],
        variants: { normal: { image: "", parts: { face: "n" } }, sad: { image: "", parts: { face: "s" } } },
      },
    },
  },
} as unknown as Record<string, CastEntry>;

const state = EditorState.create({ doc: "", extensions: [contextExtensions({ file: "start", speakers: ["ミオ"], specs: new Map([["chara", CHARA]]), cast, files: [], assets: {}, assetUrl: (folder, path) => `/assets/${folder}/${path}` } satisfies ScriptContext)] });
const url = (given: Record<string, string>) => spritePreviewUrls(state, CHARA, new Map(Object.entries(given)))?.join(" ") ?? null;

describe("差分の上の立ち絵", () => {
  it("立ち絵セットを書いていなければ標準のものから、その差分の絵を引く（差し替えの印も付ける）", () => {
    expect(url({ who: "ミオ", variant: "sad" })).toBe("/assets/characters/mio/uniform_sad.png?v=k1");
  });

  it("appearance= を書いていれば、その立ち絵セットの差分", () => {
    expect(url({ who: "ミオ", variant: "sad", appearance: "casual" })).toBe("/assets/characters/mio/casual_sad.png");
  });

  it("パーツ合成の差分は、層の絵を下から重ねる（差分ごとに表情が見分けられる）", () => {
    expect(url({ who: "ミオ", variant: "normal", appearance: "parts" })).toBe("/assets/characters/mio/body.png /assets/characters/mio/face_normal.png");
    expect(url({ who: "ミオ", variant: "sad", appearance: "parts" })).toBe("/assets/characters/mio/body.png /assets/characters/mio/face_sad.png");
    expect(url({ who: "ミオ", variant: "sad+blush", appearance: "parts" })).toBe("/assets/characters/mio/body.png /assets/characters/mio/face_sad.png /assets/characters/mio/blush.png");
  });

  it("人物や差分が見つからなければ出さない", () => {
    expect(url({ who: "ミオ", variant: "angry" })).toBeNull();
    expect(url({ who: "だれか", variant: "sad" })).toBeNull();
    expect(url({ variant: "sad" })).toBeNull();
  });
});
