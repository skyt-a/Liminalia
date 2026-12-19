import { describe, expect, it } from "vitest";
import type { CharacterRef } from "../src/client/agents-shared.ts";
import { filterCharacters } from "../src/client/model/character-picker.ts";

const CHARS: CharacterRef[] = [
  { id: "alice", name: "アリス", speakers: ["アリス"] },
  { id: "bob", name: "ボブ", speakers: ["ボブ", "少年"] },
  { id: "carol", name: "キャロル", speakers: ["キャロル"] },
  { id: "dave", name: "デイブ", speakers: ["デイブ"] },
  { id: "aria", name: "アリア", speakers: ["アリア"] },
];

describe("filterCharacters", () => {
  it("検索なし・優先なしなら全員を rest に元の順で返す", () => {
    const res = filterCharacters(CHARS, "");
    expect(res.primary).toEqual([]);
    expect(res.rest.map((c) => c.id)).toEqual(["alice", "bob", "carol", "dave", "aria"]);
  });

  it("検索なし・優先 ID ありなら優先順に primary と rest へ分ける", () => {
    const res = filterCharacters(CHARS, "  ", ["dave", "bob", "missing", "dave"]);
    expect(res.primary.map((c) => c.id)).toEqual(["dave", "bob"]);
    expect(res.rest.map((c) => c.id)).toEqual(["alice", "carol", "aria"]);
  });

  it("検索時は表示名・話者名・ID の一致を先頭一致と優先順で並べる", () => {
    const res = filterCharacters(CHARS, "アリ", ["aria"]);
    expect(res.primary).toEqual([]);
    // 両方とも先頭一致なので、このシーンの優先 ID（aria）が先に来る
    expect(res.rest.map((c) => c.id)).toEqual(["aria", "alice"]);
  });

  it("別名の話者名や ID（大文字小文字無視）でも絞り込める", () => {
    expect(filterCharacters(CHARS, "少年").rest.map((c) => c.id)).toEqual(["bob"]);
    expect(filterCharacters(CHARS, "CAROL").rest.map((c) => c.id)).toEqual(["carol"]);
  });

  it("一致しない場合は空を返す", () => {
    const res = filterCharacters(CHARS, "存在しない", ["alice"]);
    expect(res.primary).toEqual([]);
    expect(res.rest).toEqual([]);
  });
});
