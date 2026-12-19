import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, createRegistry } from "@liminalia/lang";
import { HeadlessHost, Runtime } from "@liminalia/runtime";
import { replaySpriteLine, SPRITE_LINE_COMMANDS } from "../src/client/model/shown-replay.ts";

/**
 * Sweep 到着前に編集された行をエディタ補完側で先行反映する処理（shownBefore / replaySpriteLine）の整合性テスト。
 * テキストから推定した表示中キャラクター一覧が、HeadlessHost ランタイムで実際にコマンドを実行した後の
 * ステージ上の立ち絵（stage.sprites）と一致することを各記法について検証する。
 */

const registry = createRegistry(CORE_COMMANDS);
const BEFORE = ["@chara アカリ", "@chara ソウ"];

/** BEFORE の後に line を 1 行実行した時点でのステージ上の立ち絵一覧（表示順）を返す。 */
async function played(line: string): Promise<string[]> {
  const source = [...BEFORE, line, "本文。"].join("\n");
  const runtime = new Runtime(new HeadlessHost({ loadSource: async () => source }), {});
  await runtime.start("a");
  return Object.keys(runtime.state.stage.sprites);
}

const LINES = [
  "@chara-hide アカリ",
  "@chara-hide ハル",
  "@chara-hide ソウ time=300ms",
  "@chara ハル",
  "@chara アカリ smile",
  "@chara ハル solo=true",
  "@chara ハル solo",
  "@chara ハル clear=300ms",
  "@chara ハル replace=アカリ",
  "@chara ハル replace=ソウ time=300ms",
  "@chara アカリ replace=ソウ",
  "@chara アカリ if-hidden=true",
  "@chara ハル if-hidden=true",
  "@chara-hide-all",
  "@chara-hide-all 300ms",
  "@scene-change room.webp",
  "@scene-change room.webp hide-who=ソウ",
  "@scene-change room.webp hide-chara=false",
  "@scene-change room.webp hide-chara=false hide-who=ソウ",
];

describe("書き足した立ち絵の命令を文字から当てる（実行器と突き合わせ）", () => {
  it.each(LINES)("%s", async (line) => {
    const name = /^@(\S+)/.exec(line)![1]!;
    expect(replaySpriteLine(BEFORE.map((l) => l.split(" ")[1]!), line, registry.get(name))).toEqual(await played(line));
  });

  it("文字から当てる命令は、どれも上の書き方で突き合わせてある", () => {
    expect([...SPRITE_LINE_COMMANDS].filter((n) => !LINES.some((l) => l.startsWith(`@${n} `) || l === `@${n}`))).toEqual([]);
  });

  it("当てないもの: ほかの命令、条件つきの行、人物を式で書いた行、マクロ", () => {
    expect(replaySpriteLine(["アカリ"], "@bg room.webp", registry.get("bg"))).toBeNull();
    expect(replaySpriteLine(["アカリ"], "@chara-hide アカリ if=(game.x)", registry.get("chara-hide"))).toBeNull();
    expect(replaySpriteLine(["アカリ"], "@chara-hide (temp.who)", registry.get("chara-hide"))).toBeNull();
    expect(replaySpriteLine(["アカリ"], "@chara-hide アカリ", { ...registry.get("chara-hide")!, macro: true })).toBeNull();
  });
});
