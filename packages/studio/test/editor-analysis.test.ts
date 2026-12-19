import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { analysisField } from "../src/client/editor/context.ts";

it("本文だけを打ち替えたときは札の位置を使い回し、命令を足したときは調べ直す", () => {
  const start = EditorState.create({ doc: "@bg room.png\n本文。", extensions: [analysisField] });
  const initial = start.field(analysisField);
  const edit = start.update({ changes: { from: start.doc.line(2).from, insert: "長い" } }).state;
  const edited = edit.field(analysisField);
  expect(edited.lines[1]).toBe("長い本文。");
  expect(edited.groups).toBe(initial.groups);

  const appended = edit.update({ changes: { from: edit.doc.line(2).from, insert: "@wait 1s\n" } }).state;
  expect(appended.field(analysisField).groups).toEqual([{ lines: [1, 2], host: 3 }]);
});

it("改行しない入力は舞台の行番号を保ち、改行や行削除では正しく移す", async () => {
  const { mapLines } = await import("../src/client/editor/context.ts");
  const state = EditorState.create({ doc: "一行目\n二行目\n三行目" });
  const lines = new Map([[1, "a"], [2, "b"], [3, "c"]]);
  const type = state.update({ changes: { from: state.doc.line(2).from + 1, insert: "追記" } });
  expect(mapLines(lines, type)).toBe(lines);
  const split = state.update({ changes: { from: state.doc.line(2).from + 1, insert: "\n" } });
  expect([...mapLines(lines, split)]).toEqual([[1, "a"], [2, "b"], [4, "c"]]);
  const remove = state.update({ changes: { from: state.doc.line(2).from, to: state.doc.line(3).from } });
  expect([...mapLines(lines, remove)]).toEqual([[1, "a"], [2, "c"]]);
});

it("本文の打鍵で演出の帯を作り直さず、構造の変更や新しい舞台の状態では更新する", async () => {
  const { contextExtensions, setTrack, trackField } = await import("../src/client/editor/context.ts");
  const { bandsField } = await import("../src/client/editor/bands.tsx");
  const stage = { background: "room.png", bgm: null, loopingSe: {}, sprites: {} };
  const track = { file: "start", hash: "test", how: "entry" as const, states: [stage], lines: { 2: 0 } };
  const context = { file: "start", speakers: [], specs: new Map(), cast: {}, files: [], assets: {}, assetUrl: () => "" };
  const initial = EditorState.create({ doc: "@bg room.png\n本文です。\n続き。", extensions: [contextExtensions(context), bandsField] }).update({ effects: setTrack.of({ track, byLine: new Map([[2, stage]]) }) }).state;
  const typed = initial.update({ changes: { from: initial.doc.line(2).to, insert: "追加" } }).state;
  expect(typed.field(trackField)).toBe(initial.field(trackField));
  expect(typed.field(bandsField)).toBe(initial.field(bandsField));
  const split = typed.update({ changes: { from: typed.doc.line(2).to, insert: "\n新しい行" } }).state;
  expect(split.field(bandsField)).not.toBe(typed.field(bandsField));
  const replaced = typed.update({ effects: setTrack.of({ track: { ...track, hash: "new" }, byLine: new Map([[2, stage]]) }) }).state;
  expect(replaced.field(bandsField)).not.toBe(typed.field(bandsField));
});
