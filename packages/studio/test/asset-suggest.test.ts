import { describe, expect, it } from "vitest";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import type { CommandSpec } from "@liminalia/lang";
import { nearText, suggest } from "../src/client/editor/complete.tsx";
import { contextExtensions, type ScriptContext } from "../src/client/editor/context.ts";
import type { AssetSuggestRequest } from "../src/plugin.ts";

/** シナリオ補完にプラグインの「場面に合う素材」提案を統合する CompletionSource（complete.tsx の suggest）のテスト。 */

const SE: CommandSpec = {
  name: "se",
  summary: "効果音",
  positional: ["file"],
  params: { file: { type: { kind: "asset", folder: "se" }, required: true }, volume: { type: { kind: "int" } } },
  example: "",
} as unknown as CommandSpec;
const WAIT: CommandSpec = { name: "wait", summary: "待つ", positional: ["time"], params: { time: { type: { kind: "duration" } } }, example: "" } as unknown as CommandSpec;
const SOUNDS = ["daily/グラス.mp3", "doors/ノック.mp3", "weather/雨.mp3"];
const DOC = ["# start", "ソウ「乾杯」", "@bg room.webp", "グラスを合わせる。", "@se ", "", "澄んだ音がした。", "ソウ「うまい」", "ソウ「もう一杯」"].join("\n");

function setup(doc: string, answer: ((r: AssetSuggestRequest) => Promise<{ path: string }[]> | null) | undefined) {
  const asked: AssetSuggestRequest[] = [];
  const ctx: ScriptContext = {
    file: "ep1",
    speakers: ["ソウ"],
    specs: new Map([
      ["se", SE],
      ["wait", WAIT],
    ]),
    cast: {},
    files: [],
    assets: { se: SOUNDS },
    assetUrl: () => "",
    ...(answer ? { suggestAssets: (r) => (asked.push(r), answer(r)) } : {}),
  };
  const state = EditorState.create({ doc, extensions: [contextExtensions(ctx)] });
  return { state, asked, at: (text: string) => new CompletionContext(state, doc.indexOf(text) + text.length, true) };
}

describe("場面に合う素材の補完", () => {
  it("素材の値の所で、前後の本文と候補を渡し、返ってきた順にいちばん上へ並べる", async () => {
    const { asked, at } = setup(DOC, async () => [{ path: "doors/ノック.mp3" }, { path: "無い.mp3" }, { path: "daily/グラス.mp3" }, { path: "doors/ノック.mp3" }]);
    const result = await suggest(at("@se "));
    expect(asked[0]).toMatchObject({ file: "ep1", line: 5, command: "se", param: "file", folder: "se", candidates: SOUNDS, before: ["ソウ「乾杯」", "グラスを合わせる。"], after: ["澄んだ音がした。", "ソウ「うまい」"] });
    // 候補一覧に存在しない素材パスと重複エントリは除外する
    expect(result!.options.map((o) => [o.label, o.boost])).toEqual([
      ["doors/ノック.mp3", 99],
      ["daily/グラス.mp3", 98],
    ]);
    expect(result!.from).toBe(DOC.indexOf("@se ") + 4);
  });

  it("名前を書いたパラメータ（file=）でも、値の頭から置き換える", async () => {
    const doc = "ソウ「乾杯」\n@se volume=50 file=da";
    const { at } = setup(doc, async () => [{ path: "daily/グラス.mp3" }]);
    const result = await suggest(at("file=da"));
    expect(result!.from).toBe(doc.indexOf("file=") + 5);
  });

  it("素材の値でない所、口を持つプラグインが無いとき、合うものが無いときは何も足さない", async () => {
    expect(suggest(setup("ソウ「乾杯」\n@wait ", async () => [{ path: "daily/グラス.mp3" }]).at("@wait "))).toBeNull();
    expect(suggest(setup(DOC, undefined).at("@se "))).toBeNull();
    expect(suggest(setup(DOC, () => null).at("@se "))).toBeNull();
    expect(await suggest(setup(DOC, async () => []).at("@se "))).toBeNull();
    expect(await suggest(setup(DOC, () => Promise.reject(new Error("落ちた"))).at("@se "))).toBeNull();
  });

  it("前後の本文は、命令と空行を飛ばして近い行から取る", () => {
    const { state } = setup(DOC, undefined);
    expect(nearText(state, 5, 1, 1)).toEqual({ before: ["グラスを合わせる。"], after: ["澄んだ音がした。"] });
  });
});
