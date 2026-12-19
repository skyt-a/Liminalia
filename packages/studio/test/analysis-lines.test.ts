import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { analysisField } from "../src/client/editor/context.ts";

it("行解析で空文書・末尾空行・改行の正規化を保持する", () => {
  for (const doc of ["", "\n", "\n\n", "　本文。\n", "甲\r\n乙\r\n", "a\rb", "🙂\nま\u3099\n", "x\n\ny\n".repeat(150)]) {
    const state = EditorState.create({ doc, extensions: [analysisField] });
    const next = state.update({ changes: { from: 0, insert: "追記\n" } }).state;
    for (const s of [state, next]) {
      const data = s.field(analysisField);
      expect(data.lines).toStrictEqual(s.doc.toString().split("\n"));
      expect(data.table).toHaveLength(s.doc.lines);
    }
  }
});
