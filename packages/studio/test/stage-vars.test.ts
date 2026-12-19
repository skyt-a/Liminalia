import { describe, expect, it } from "vitest";
import type { SaveData } from "@liminalia/runtime";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { breakpointExtensions, breakpointLines, toggleBreakpointAt } from "../src/client/editor/breakpoints.tsx";
import { formatVarValue, parseVarInput, playedValue, StageOverrides } from "../src/client/model/stage-vars.ts";
import type { StagePlayed } from "../src/protocol.ts";

const played = (game: Record<string, unknown>, temp: Record<string, unknown> = {}, system: Record<string, unknown> = {}): StagePlayed =>
  ({ save: { game } as unknown as SaveData, temp, assigned: {}, choices: [], system }) as StagePlayed;

describe("プレビューの値を変えて試す（画面の側）", () => {
  it("字は JSON の書き方で読み、読めなければ文字にする", () => {
    expect(parseVarInput("12", 1)).toBe(12);
    expect(parseVarInput("true", 1)).toBe(true);
    expect(parseVarInput("null", 1)).toBeNull();
    expect(parseVarInput('"文字"', 1)).toBe("文字");
    expect(parseVarInput("文字", 1)).toBe("文字");
    expect(parseVarInput('{"a":1}', 1)).toEqual({ a: 1 });
  });

  it("今の値が文字なら、数に見えても文字のまま", () => {
    expect(parseVarInput("13", "12")).toBe("13");
    expect(parseVarInput("true", "x")).toBe("true");
  });

  it("欄には JSON の書き方で出す", () => {
    expect(formatVarValue("あ")).toBe('"あ"');
    expect(formatVarValue(3)).toBe("3");
    expect(formatVarValue({ a: 1 })).toBe('{"a":1}');
  });

  it("元の値を覚え、元の値へ戻したら印を外す", () => {
    const o = new StageOverrides();
    o.set("game.x", 2, 1);
    expect(o.active).toBe(true);
    expect(o.original("game.x")).toBe(1);
    o.set("game.x", 3, 2);
    expect(o.original("game.x")).toBe(1);
    o.set("game.x", 1, 3);
    expect(o.active).toBe(false);
  });

  it("組み立て直したら空にして、戻したことを覚える", () => {
    const o = new StageOverrides();
    o.rebuilt();
    expect(o.reverted).toBe(false);
    o.set("game.x", 2, 1);
    o.rebuilt();
    expect(o.active).toBe(false);
    expect(o.reverted).toBe(true);
    // 次の再構築（rebuilt）以降は reverted フラグがクリアされる
    o.rebuilt();
    expect(o.reverted).toBe(false);
  });

  it("シナリオが入れ直して別の値になったら印を外す", () => {
    const o = new StageOverrides();
    o.set("game.x", 2, 1);
    o.set("temp.y", 5, 4);
    o.set("system.z", 7, 6);
    const values = new Map([["game.x", 2], ["temp.y", 5], ["system.z", 7]]);
    o.sync(played({ x: 2 }, { y: 5 }, { z: 7 }), values);
    expect(["game.x", "temp.y", "system.z"].every((p) => o.has(p))).toBe(true);
    o.sync(played({ x: 9 }, { y: 5 }, { z: 7 }), values);
    expect(o.has("game.x")).toBe(false);
    expect(o.has("temp.y")).toBe(true);
  });

  it("入れ子の値も読める", () => {
    expect(playedValue(played({ a: { b: 1 } }), "game.a.b")).toBe(1);
    expect(playedValue(played({}), "game.a.b")).toBeUndefined();
  });
});

describe("ブロック表示のブレークポイント（コード表示と同じ状態）", () => {
  it("行を指定して付け外しでき、付け外しの知らせも同じ", () => {
    // DOM なしで検証するため、EditorView の代わりに EditorState のトランザクション適用のみを模倣する
    const view = {
      state: EditorState.create({ doc: "一\n二\n三", extensions: [breakpointExtensions("", () => {})] }),
      dispatch(spec: TransactionSpec) {
        this.state = this.state.update(spec).state;
      },
    };
    toggleBreakpointAt(view as unknown as EditorView, 2);
    expect(breakpointLines(view.state)).toEqual([2]);
    toggleBreakpointAt(view as unknown as EditorView, 2);
    expect(breakpointLines(view.state)).toEqual([]);
  });
});
