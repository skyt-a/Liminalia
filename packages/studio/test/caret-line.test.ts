import { EditorSelection, EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { caretLine } from "../src/client/editor/caret-line.ts";

const doc = "一行目。\n二行目。\n三行目。";
const at = (anchor: number, head: number) => EditorState.create({ doc, selection: EditorSelection.single(anchor, head) });

it("行ごと選んで終わりが次の行の頭にあるときは、選んだ行を返す", () => {
  const s = at(0, 0);
  const two = s.doc.line(2);
  expect(caretLine(at(two.from, s.doc.line(3).from))).toBe(2);
});

it("カーソルだけのときや、上向きに選んだときは、その位置の行を返す", () => {
  const s = at(0, 0);
  expect(caretLine(at(s.doc.line(2).from, s.doc.line(2).from))).toBe(2);
  expect(caretLine(at(s.doc.line(3).from, s.doc.line(2).from))).toBe(2);
  expect(caretLine(at(s.doc.line(2).from, s.doc.line(2).from + 2))).toBe(2);
});
