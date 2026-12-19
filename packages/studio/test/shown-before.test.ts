import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { CORE_COMMANDS } from "@liminalia/lang";
import std from "@liminalia/std/commands";
import { CAST_NOT_SHOWN_PARAMS, shownBefore } from "../src/client/editor/complete.tsx";
import { setSweep, sweepField } from "../src/client/editor/context.ts";
import { textChanges } from "../src/client/model/diff.ts";
import type { AfterState, Sweep } from "../src/protocol.ts";

/** 立ち絵のみを持つテスト用ステージ状態を生成する。 */
const stage = (...who: string[]) => ({ sprites: Object.fromEntries(who.map((w) => [w, { variant: "normal", appearance: "", at: "center", flip: false }])) }) as unknown as Sweep["stages"][number];
const after = (n: number): AfterState => ({ stage: n, game: {}, temp: {}, assigned: {}, choices: { run: 0, count: 0 } });

describe("その行の直前に表示している人物（立ち絵の命令の補完）", () => {
  it("直前の命令の行を実行した直後の舞台を読み、状態の無い行は null", () => {
    const text = ["@chara アカリ", "@chara ソウ", "@chara-hide アカリ", "", "@chara-hide "].join("\n");
    const sweep = { how: "entry", base: { game: {}, assigned: {} }, runs: [[]], lines: {}, after: {}, stages: [stage("アカリ"), stage("アカリ", "ソウ"), stage("ソウ")] } as unknown as Sweep;
    const info = { sweep, byLine: new Map(), afterByLine: new Map([[1, after(0)], [2, after(1)], [3, after(2)]]), window: { from: 1, to: 5 } };
    const state = EditorState.create({ doc: text, extensions: [sweepField] }).update({ effects: setSweep.of(info) }).state;
    expect(shownBefore(state, 2)).toEqual(["アカリ"]);
    expect(shownBefore(state, 3)).toEqual(["アカリ", "ソウ"]);
    // 空行を挟んでいても、直近の実行済み行のステージ状態を参照する
    expect(shownBefore(state, 5)).toEqual(["ソウ"]);
    expect(shownBefore(state, 1)).toBeNull();
    // ルート探索結果（Sweep）が未取得の場合は null を返す（補完候補は通常の全キャラクター順になる）
    expect(shownBefore(EditorState.create({ doc: text, extensions: [sweepField] }), 5)).toBeNull();
  });

  it("ファイルの頭で前に状態の行が無ければ、前のファイルから持ち越した舞台（sweep の base.stage）を読む", () => {
    const text = ["// 頭のコメント", "@chara-hide ", "@chara ソウ", "@chara-hide "].join("\n");
    const sweep = { how: "entry", base: { game: {}, assigned: {}, stage: stage("アカリ") }, runs: [[]], lines: {}, after: {}, stages: [stage("アカリ", "ソウ")] } as unknown as Sweep;
    const info = { sweep, byLine: new Map(), afterByLine: new Map([[3, after(0)]]), window: { from: 1, to: 4 } };
    const state = EditorState.create({ doc: text, extensions: [sweepField] }).update({ effects: setSweep.of(info) }).state;
    expect(shownBefore(state, 2)).toEqual(["アカリ"]);
    expect(shownBefore(state, 1)).toEqual(["アカリ"]);
    expect(shownBefore(state, 4)).toEqual(["アカリ", "ソウ"]);
  });

  it("現在地が古いまま書き足した @chara-hide などは、補完の側で先に当てる（次の現在地が届くまで、消した人物を表示中に出さない）", () => {
    /** 保存済みテキストと各コマンド行実行直後の立ち絵一覧から、Sweep 適用済みの EditorState を作る。 */
    const swept = (saved: string[], shown: Record<number, string[]>) => {
      const stages = Object.values(shown).map((who) => stage(...who));
      const sweep = { how: "entry", base: { game: {}, assigned: {} }, runs: [[]], lines: {}, after: {}, stages } as unknown as Sweep;
      const info = { sweep, byLine: new Map(), afterByLine: new Map(Object.keys(shown).map((l, i) => [Number(l), after(i)] as const)), window: { from: 1, to: saved.length } };
      return EditorState.create({ doc: saved.join("\n"), extensions: [sweepField] }).update({ effects: setSweep.of(info) }).state;
    };
    /** 指定行のテキストを編集して更新後の EditorState を返す。 */
    const write = (state: EditorState, line: number, text: string) => {
      const l = state.doc.line(line);
      return state.update({ changes: { from: l.from, to: l.to, insert: text } }).state;
    };

    // 空行に @chara-hide アカリ を入力した直後の次行では、アカリが表示中一覧から除外される
    const a = write(swept(["@chara アカリ", "@chara ソウ", "", "@chara-hide "], { 1: ["アカリ"], 2: ["アカリ", "ソウ"] }), 3, "@chara-hide アカリ");
    expect(shownBefore(a, 4)).toEqual(["ソウ"]);
    // 追記した行と補完対象行の間に既存のコマンド行（古い Sweep 状態を持つ行）があっても追記分を反映する
    const b = write(swept(["@chara アカリ", "", "@chara ソウ", "", "@chara-hide "], { 1: ["アカリ"], 3: ["アカリ", "ソウ"] }), 2, "@chara-hide アカリ");
    expect(shownBefore(b, 5)).toEqual(["ソウ"]);
    // 既存のコマンド行を直接書き換えた場合は古い Sweep 状態を使わず新しいコマンド内容を反映する
    const c = write(swept(["@chara アカリ", "@chara ソウ", "", "@chara-hide "], { 1: ["アカリ"], 2: ["アカリ", "ソウ"] }), 2, "@chara-hide-all");
    expect(shownBefore(c, 4)).toEqual([]);
    const d = write(swept(["@chara アカリ", "", "@chara-hide "], { 1: ["アカリ"] }), 2, "@scene-change room.webp hide-who=アカリ");
    expect(shownBefore(d, 3)).toEqual([]);
    const e = write(swept(["@chara アカリ", "", "@chara-hide "], { 1: ["アカリ"] }), 2, "@chara ソウ solo=true");
    expect(shownBefore(e, 3)).toEqual(["ソウ"]);

    // 未編集の行は Sweep 状態が無くてもテキストからの推定を行わない（未通過分岐やマクロ・プラグインの効果を誤推定しないため）
    const branch = swept(["@chara アカリ", "@if game.x", "  @chara-hide アカリ", "@end", "@chara-hide "], { 1: ["アカリ"] });
    expect(shownBefore(branch, 5)).toEqual(["アカリ"]);
    // 補完対象としている現在行自体を編集中でも直前までの表示状態は変わらない
    expect(shownBefore(write(branch, 5, "@chara-hide ア"), 5)).toEqual(["アカリ"]);

    // 行末で Enter を押して改行した場合、上の行は未編集として扱い、テキストから推定できないマクロ等の Sweep 結果も維持する
    const enter = (state: EditorState, line: number, text: string) => state.update({ changes: { from: state.doc.line(line).to, insert: `\n${text}` } }).state;
    const macro = swept(["@chara アカリ", "@enter ソウ", "", "@chara-hide "], { 1: ["アカリ"], 2: ["アカリ", "ソウ"] });
    expect(shownBefore(enter(macro, 2, "@chara-hide "), 3)).toEqual(["アカリ", "ソウ"]);
    expect(shownBefore(enter(enter(macro, 2, ""), 3, "@chara-hide "), 4)).toEqual(["アカリ", "ソウ"]);
    // 前の行を行ごと削除しても、後続の未編集行の Sweep 結果は維持される
    const removed = swept(["@chara アカリ", "@wait 1s", "@enter ソウ", "", "@chara-hide "], { 1: ["アカリ"], 3: ["アカリ", "ソウ"] });
    const cut = removed.update({ changes: { from: removed.doc.line(2).from, to: removed.doc.line(3).from } }).state;
    expect(cut.doc.line(2).text).toBe("@enter ソウ");
    expect(shownBefore(cut, 4)).toEqual(["アカリ", "ソウ"]);
    // テキストから効果を推定できないマクロ呼び出し行を編集しても（引数追加など）、その行の既存の立ち絵増減は維持する
    expect(shownBefore(write(macro, 2, "@enter ソウ time=1s"), 4)).toEqual(["アカリ", "ソウ"]);

    // 未保存の編集がある状態で古い文書に対する Sweep が到着した場合（Editor.setSweep の差分マッピング経路）も、未保存の追記行を反映する
    const saved = ["@chara アカリ", "@chara ソウ", "", "@chara-hide "];
    const current = ["@chara アカリ", "@chara ソウ", "@chara-hide ソウ", "", "@chara-hide "];
    const mapped = swept(saved, { 1: ["アカリ"], 2: ["アカリ", "ソウ"] }).update({ changes: textChanges(saved.join("\n"), current.join("\n")) }).state;
    expect(mapped.doc.toString()).toBe(current.join("\n"));
    expect(shownBefore(mapped, 5)).toEqual(["アカリ"]);
  });

  it("人物を引数に取る組み込みと標準の命令の引数は、どれも「表示中の人物に効く」（型の shown）か「並べない（理由）」に分けてある", () => {
    const params = [...CORE_COMMANDS, ...std.commands].flatMap((c) =>
      Object.entries(c.params)
        .filter(([, p]) => p.type.kind === "cast")
        .map(([name, p]) => ({ key: `${c.name}.${name}`, shown: p.type.kind === "cast" && p.type.shown === true })),
    );
    expect(params.filter((p) => p.shown && p.key in CAST_NOT_SHOWN_PARAMS).map((p) => p.key)).toEqual([]);
    expect(params.filter((p) => !p.shown && !(p.key in CAST_NOT_SHOWN_PARAMS)).map((p) => p.key)).toEqual([]);
    expect(Object.keys(CAST_NOT_SHOWN_PARAMS).filter((k) => !params.some((p) => p.key === k))).toEqual([]);
    // 旧 SHOWN_SPRITE_COMMANDS テーブルで管理していたコマンド群が、すべて型定義上の shown パラメータと一致することを確認する
    expect(params.filter((p) => p.shown).map((p) => p.key).sort()).toEqual(
      ["chara-act.who", "chara-act-off.who", "chara-hide.who", "chara-move.who", "chara-shake.who", "emote.who", "emote-off.who", "dof.who", "tone.who", "scene-change.hide-who"].sort(),
    );
  });
});
