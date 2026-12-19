import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, createRegistry, parse, projectMacros, type CommandSpec } from "../src/index.ts";

/** マクロの cast 型パラメータが「ステージ上に表示中のキャラクターを対象とするか」（Studio の候補欄で表示中キャラクターを優先表示するか）をマクロ本体から推論するテスト。 */

/** テスト用のダミープラグインコマンド仕様（shown: true のパラメータを持つコマンドと持たないコマンド）。 */
const NOD: CommandSpec = { name: "nod", summary: "うなずく", positional: ["who"], params: { who: { type: { kind: "cast", shown: true }, required: true, doc: "" } }, example: "" };
const CALL: CommandSpec = { name: "call-out", summary: "呼ぶ", positional: ["who"], params: { who: { type: { kind: "cast" }, required: true, doc: "" } }, example: "" };
const registry = createRegistry(CORE_COMMANDS, [NOD, CALL]);
const specOf = (name: string) => registry.get(name);

const macros = (source: string) => projectMacros(new Map([["common", parse(source, "common", { speakers: ["ユイ"] })]]), specOf);
const shown = (source: string, name: string, param = "who") => {
  const type = macros(source).get(name)!.params[param]!.type;
  return type.kind === "cast" && type.shown === true;
};

describe("マクロの人物の引数（表示中の人物に効くか）", () => {
  it("本文で最初にその引数を渡す先が、表示中の人物に効く引数なら効く", () => {
    expect(shown("@define a(who: cast)\n@chara-hide (who)\n@end", "a")).toBe(true);
    expect(shown("@define a(who: cast)\n@nod who=(who)\n@chara (who) smile\n@end", "a")).toBe(true);
    // 先に @chara（これから登場させるコマンド）や shown でないパラメータへ渡される場合は false とする
    expect(shown("@define a(who: cast)\n@chara (who) smile\n@chara-hide (who)\n@end", "a")).toBe(false);
    expect(shown("@define a(who: cast)\n@call-out (who)\n@nod (who)\n@end", "a")).toBe(false);
    // どのコマンドパラメータにも渡されない場合は false
    expect(shown("@define a(who: cast)\nユイ「{= who}」\n@end", "a")).toBe(false);
  });

  it("@scene-change の hide-who のように、名前で書いた引数と、名前に - のある引数（式では _）も読む", () => {
    expect(shown("@define a(first-who: cast)\n@scene-change hide-who=(first_who)\n@end", "a", "first-who")).toBe(true);
  });

  it("分岐の中、本文の中の命令（{@…}）、式の一部として渡すものも順に見る", () => {
    expect(shown("@define a(who: cast)\n@if game.x\n  @nod (who)\n@end\n@chara (who)\n@end", "a")).toBe(true);
    expect(shown("@define a(who: cast)\nユイ「はい{@nod (who)}」\n@chara (who)\n@end", "a")).toBe(true);
    // 文字列連結などの複合式（(who + "2") など）は同一キャラクターとは限らないためスキップし、後続の渡し先から判定する
    expect(shown('@define a(who: cast)\n@chara (who + "2")\n@nod (who)\n@end', "a")).toBe(true);
  });

  it("ほかのマクロの人物の引数へ渡すときは、そのマクロの決め方に従う（先に書いたマクロでなくても）", () => {
    const source = ["@define outer(who: cast)", "@inner who=(who)", "@end", "@define inner(who: cast)", "@nod (who)", "@end", "@define loop(who: cast)", "@loop (who)", "@end"].join("\n");
    const specs = macros(source);
    const isShown = (name: string) => {
      const type = specs.get(name)!.params.who!.type;
      return type.kind === "cast" && type.shown === true;
    };
    expect(isShown("inner")).toBe(true);
    expect(isShown("outer")).toBe(true);
    // 再帰呼び出しするマクロは循環して確定しないため false とする
    expect(isShown("loop")).toBe(false);
  });

  it("命令の仕様を渡さなければ、前と同じく決めない", () => {
    const type = projectMacros(new Map([["common", parse("@define a(who: cast)\n@chara-hide (who)\n@end", "common")]])).get("a")!.params.who!.type;
    expect(type).toEqual({ kind: "cast" });
  });
});
