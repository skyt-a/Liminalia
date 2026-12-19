import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { contextExtensions } from "../src/client/editor/context.ts";
import { placeSelectionMenu, selectionMenuInfo } from "../src/client/editor/selection-menu.ts";
import { emphasisText } from "../src/client/model/ruby.ts";

function makeState(doc: string, from: number, to: number, readOnly = false): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.range(from, to),
    extensions: [
      contextExtensions({ file: "start.lim", speakers: ["アカリ"], specs: new Map(), cast: {}, files: [], assets: {}, assetUrl: () => "" }),
      EditorState.readOnly.of(readOnly),
    ],
  });
}

describe("傍点の記法", () => {
  it("選んだ文字を {dot …} で囲む", () => {
    expect(emphasisText("ここ")).toBe("{dot ここ}");
  });
});

describe("選択クイックメニューの対象判定", () => {
  it("選択が空のときは null を返す", () => {
    const st = makeState("アカリ「おはよう」", 3, 3);
    expect(selectionMenuInfo(st)).toBeNull();
  });

  it("単一行の台詞本文なら canMarkup が true になる", () => {
    const doc = "アカリ「おはよう」";
    const from = doc.indexOf("おはよう");
    const info = selectionMenuInfo(makeState(doc, from, from + 4));
    expect(info).toMatchObject({ startLine: 1, endLine: 1, singleLine: true, canMarkup: true, text: "おはよう", readOnly: false });
  });

  it("話者名や記法の中やコマンド行では canMarkup が false になる", () => {
    const say = "アカリ「{r 漢字|かんじ}」";
    expect(selectionMenuInfo(makeState(say, 0, 3))?.canMarkup).toBe(false);
    const inRuby = say.indexOf("漢字");
    expect(selectionMenuInfo(makeState(say, inRuby, inRuby + 2))?.canMarkup).toBe(false);
    const cmd = "@bg room.png";
    expect(selectionMenuInfo(makeState(cmd, 4, 8))?.canMarkup).toBe(false);
  });

  it("複数行選択と行末の改行を含む行選択を正しく数える", () => {
    const doc = "一行目。\n二行目。\n三行目。";
    const oneLine = selectionMenuInfo(makeState(doc, 0, doc.indexOf("二行目")));
    expect(oneLine).toMatchObject({ startLine: 1, endLine: 1, singleLine: true, canMarkup: false });
    const multi = selectionMenuInfo(makeState(doc, 0, doc.length));
    expect(multi).toMatchObject({ startLine: 1, endLine: 3, singleLine: false, canMarkup: false });
  });
});

describe("選択クイックメニューの配置計算", () => {
  it("選択範囲の上に収まれば上へ置き、右端からはみ出さないように寄せる", () => {
    const pos = placeSelectionMenu({ left: 700, top: 120, bottom: 140 }, { width: 240, height: 34 }, { width: 800, height: 600 });
    expect(pos).toEqual({ left: 552, top: 78 });
  });

  it("上に空きが無ければ下へ回り込む", () => {
    const pos = placeSelectionMenu({ left: 100, top: 20, bottom: 40 }, { width: 240, height: 34 }, { width: 800, height: 600 });
    expect(pos).toEqual({ left: 100, top: 48 });
  });
});
