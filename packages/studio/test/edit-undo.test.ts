import { describe, expect, it } from "vitest";
import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorState, type Transaction } from "@codemirror/state";
import { EditUndo, type UndoEditor, type UndoStep } from "../src/client/edit-undo.ts";

/** タイムライン、ボイス、BGM ループ編集画面の Undo/Redo（edit-undo.ts）のテスト。エディタで開いているファイルは CodeMirror 履歴、それ以外はディスク書き込み履歴を使用する。 */

/** 開いているエディタのモック（実 EditorState と CodeMirror history 拡張を使用）。 */
function fakeEditor(file: string, doc: string) {
  let state = EditorState.create({ doc, extensions: [history()] });
  const dispatch = (tr: Transaction) => void (state = tr.state);
  const editor: UndoEditor = {
    file,
    text: () => state.doc.toString(),
    depth: () => undoDepth(state),
    redoDepth: () => redoDepth(state),
    undo: () => void undo({ state, dispatch }),
    redo: () => void redo({ state, dispatch }),
    replace: (text) => dispatch(state.update({ changes: { from: 0, to: state.doc.length, insert: text }, userEvent: "input.restore" })),
  };
  /** UI からの編集操作をエディタ変更として適用し、UndoStep を返すヘルパー。 */
  const change = (text: string, userEvent = "input.card"): UndoStep => {
    const before = state.doc.toString();
    dispatch(state.update({ changes: { from: 0, to: state.doc.length, insert: text }, userEvent }));
    return { file, before, after: state.doc.toString(), depth: undoDepth(state) };
  };
  return { editor, change, type: (text: string) => dispatch(state.update({ changes: { from: state.doc.length, insert: text }, userEvent: "input.type" })) };
}

function fakeDisk(files: Record<string, string>) {
  const disk = { ...files };
  const hash = (t: string) => `h:${t}`;
  return {
    disk,
    host: {
      read: async (file: string) => ({ text: disk[file]!, hash: hash(disk[file]!) }),
      write: async (file: string, text: string, baseHash: string) => {
        if (hash(disk[file]!) !== baseHash) return false;
        disk[file] = text;
        return true;
      },
    },
  };
}

describe("画面の元に戻す・やり直す", () => {
  it("開いているファイルは CodeMirror の履歴で戻す（シナリオの ⌘Z・⇧⌘Z と同じ履歴）", async () => {
    const ed = fakeEditor("start", "@bg a time=1s");
    const { host } = fakeDisk({});
    const u = new EditUndo({ ...host, editor: () => ed.editor });
    u.record([ed.change("@bg a time=1.5s")]);
    u.record([ed.change("@bg a time=2s")]);
    expect(await u.undo()).toEqual({ kind: "ok", disk: false });
    expect(ed.editor.text()).toBe("@bg a time=1.5s");
    // シナリオエディタ側の CodeMirror 履歴でも Redo 可能な位置に同期されている
    expect(ed.editor.redoDepth()).toBe(1);
    expect(await u.undo()).toEqual({ kind: "ok", disk: false });
    expect(ed.editor.text()).toBe("@bg a time=1s");
    expect(await u.undo()).toEqual({ kind: "empty" });
    expect(await u.redo()).toEqual({ kind: "ok", disk: false });
    expect(ed.editor.text()).toBe("@bg a time=1.5s");
    expect(ed.editor.depth()).toBe(1);
  });

  it("その後シナリオで打っていれば戻さない（見えない変更を消さない）", async () => {
    const ed = fakeEditor("start", "一");
    const { host } = fakeDisk({});
    const u = new EditUndo({ ...host, editor: () => ed.editor });
    u.record([ed.change("二")]);
    ed.type("三");
    expect(await u.undo()).toEqual({ kind: "stale", file: "start" });
    expect(ed.editor.text()).toBe("二三");
  });

  it("開いていないファイルは、ディスクが書いたときのままなら前の内容を書く。ほかで変わっていれば書かない", async () => {
    const { disk, host } = fakeDisk({ a: "後", b: "後" });
    const u = new EditUndo({ ...host, editor: () => null });
    u.record([{ file: "a", before: "前", after: "後", depth: null }]);
    expect(await u.undo()).toEqual({ kind: "ok", disk: true });
    expect(disk.a).toBe("前");
    expect(await u.redo()).toEqual({ kind: "ok", disk: true });
    expect(disk.a).toBe("後");
    u.record([{ file: "b", before: "前", after: "後", depth: null }]);
    disk.b = "ほかで変えた";
    expect(await u.undo()).toEqual({ kind: "stale", file: "b" });
    expect(disk.b).toBe("ほかで変えた");
  });

  it("二つのファイルを書き換えた操作は、まとめて戻す（一つでも変わっていれば何も書かない）", async () => {
    const ed = fakeEditor("start", "一");
    const { disk, host } = fakeDisk({ other: "後" });
    const u = new EditUndo({ ...host, editor: () => ed.editor });
    u.record([ed.change("二"), { file: "other", before: "前", after: "後", depth: null }]);
    disk.other = "ほかで変えた";
    expect(await u.undo()).toEqual({ kind: "stale", file: "other" });
    expect(ed.editor.text()).toBe("二");
    disk.other = "後";
    expect(await u.undo()).toEqual({ kind: "ok", disk: true });
    expect([ed.editor.text(), disk.other]).toEqual(["一", "前"]);
  });

  it("新しく書き換えたら、やり直しの並びは捨てる", async () => {
    const ed = fakeEditor("start", "一");
    const u = new EditUndo({ ...fakeDisk({}).host, editor: () => ed.editor });
    u.record([ed.change("二")]);
    await u.undo();
    u.record([ed.change("三")]);
    expect(u.canRedo).toBe(false);
    expect(await u.redo()).toEqual({ kind: "empty" });
  });

  it("名指しで戻す（お知らせの「元に戻す」）: いちばん新しくなくても、その操作のファイルがそのままなら戻す。戻したものは二度戻さない", async () => {
    const { disk, host } = fakeDisk({ a: "a後", b: "b後", c: "c後" });
    const u = new EditUndo({ ...host, editor: () => null });
    const replaced = u.record([
      { file: "a", before: "a前", after: "a後", depth: null },
      { file: "b", before: "b前", after: "b後", depth: null },
    ])!;
    u.record([{ file: "c", before: "c前", after: "c後", depth: null }]);
    expect(u.record([{ file: "c", before: "同じ", after: "同じ", depth: null }])).toBeNull();
    expect(await u.undoEntry(replaced)).toEqual({ kind: "ok", disk: true });
    expect([disk.a, disk.b, disk.c]).toEqual(["a前", "b前", "c後"]);
    expect(await u.undoEntry(replaced)).toEqual({ kind: "empty" });
    // Redo スタックに積まれ、⇧⌘Z（redo）で再適用できる
    expect(await u.redo()).toEqual({ kind: "ok", disk: true });
    expect([disk.a, disk.b]).toEqual(["a後", "b後"]);
  });

  it("開いているファイルをシナリオの ⌘Z で先に戻していたら、そのファイルは戻したものとし、残りのファイルを戻す", async () => {
    const ed = fakeEditor("start", "一");
    const { disk, host } = fakeDisk({ other: "後" });
    const u = new EditUndo({ ...host, editor: () => ed.editor });
    const op = u.record([ed.change("二", "input.replace"), { file: "other", before: "前", after: "後", depth: null }])!;
    ed.editor.undo();
    expect(ed.editor.text()).toBe("一");
    expect(await u.undoEntry(op)).toEqual({ kind: "ok", disk: true });
    expect([ed.editor.text(), disk.other]).toEqual(["一", "前"]);
  });
});

it("後続ファイルの競合時に先行書き込みを戻し、分割側の履歴は成功時だけ動かす", async () => {
  const { disk, host } = fakeDisk({ a: "後", b: "後" });
  const split = fakeEditor("right", "前");
  const u = new EditUndo({ ...host, editor: (file) => file === "right" ? split.editor : null,
    write: async (file, text, hash) => {
      if (file === "a" && disk.a === "後") disk.a = "外部";
      return host.write(file, text, hash);
    } });
  u.record([...["a", "b"].map((file) => ({ file, before: "前", after: "後", depth: null })), split.change("後")]);
  expect(await u.undo()).toEqual({ kind: "stale", file: "a" });
  expect(disk).toEqual({ a: "外部", b: "後" });
  expect(split.editor.text()).toBe("後");
  disk.a = "前";
  expect((await u.undo()).kind).toBe("ok");
  expect(split.editor.text()).toBe("前");
  expect((await u.redo()).kind).toBe("ok");
  expect(split.editor.text()).toBe("後");
});

it("復元中の外部編集も保護してファイル名を返す", async () => {
  const { disk, host } = fakeDisk({ a: "後", b: "後" });
  const u = new EditUndo({ ...host, editor: () => null, write: async (file, text, hash) => {
    if (file === "a") { disk.b = "外部"; return false; }
    return host.write(file, text, hash);
  } });
  u.record(["a", "b"].map((file) => ({ file, before: "前", after: "後", depth: null })));
  expect(await u.undo()).toEqual({ kind: "partial", files: ["b"] });
  expect(disk.b).toBe("外部");
});

it("通信中に分割側が編集禁止になった場合も進行中の書き戻しを取り消す", async () => {
  const { disk, host } = fakeDisk({ a: "後" });
  const split = fakeEditor("right", "前");
  const u = new EditUndo({ ...host, editor: (file) => file === "right" ? split.editor : null,
    write: async (file, text, hash) => {
      split.editor.readOnly = true;
      return host.write(file, text, hash);
    } });
  u.record([{ file: "a", before: "前", after: "後", depth: null }, split.change("後")]);
  expect(await u.undo()).toEqual({ kind: "stale", file: "right" });
  expect(split.editor.text()).toBe("後");
  expect(disk.a).toBe("後");
});
