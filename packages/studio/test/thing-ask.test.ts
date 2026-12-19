import { describe, expect, it } from "vitest";
import { assetNote, characterNote, partNote, THING_PLACES_MAX, THING_RANGE_MAX, thingRange } from "../src/client/model/thing-ask.ts";
import { splitContext, withPickedContext } from "../src/client/model/pick-info.ts";
import { affectedScreens, changedSelectors } from "../src/client/model/screen-draft.ts";
import { cleanThingAsks } from "../src/model/ai-settings.ts";
import { STUDIO_SHARED_KEYS } from "../src/protocol.ts";

/** 素材、キャラクター、画面パーツを AI 入力欄のコンテキスト対象にするときの情報整形テスト（model/thing-ask.ts）。 */
describe("行のほかの対象", () => {
  it("相談の対象の行は、使用箇所のいちばん多いシナリオの、最初の行から最後の行まで。離れすぎていれば、そのシナリオの最初の使用箇所だけ。無ければ null", () => {
    expect(thingRange([])).toBeNull();
    expect(thingRange([{ file: "start", line: 56 }, { file: "start", line: 17 }, { file: "other", line: 3 }])).toEqual({ file: "start", from: 17, to: 56 });
    // 使用箇所数が同数の場合は先に出現したシナリオファイルを採用する
    expect(thingRange([{ file: "epilogue", line: 13 }, { file: "start", line: 27 }])).toEqual({ file: "epilogue", from: 13, to: 13 });
    expect(thingRange([{ file: "epilogue", line: 13 }, { file: "start", line: 27 }, { file: "start", line: 34 }])).toEqual({ file: "start", from: 27, to: 34 });
    expect(thingRange([{ file: "start", line: 10 }, { file: "start", line: 10 + THING_RANGE_MAX }])).toEqual({ file: "start", from: 10, to: 10 });
    expect(thingRange([{ file: "start", line: 10 }, { file: "start", line: 9 + THING_RANGE_MAX }])).toEqual({ file: "start", from: 10, to: 9 + THING_RANGE_MAX });
  });

  it("素材に添える文は、素材のパスと種類、使用箇所。シナリオのほかの使用箇所は引用にする", () => {
    const note = assetNote({ path: "backgrounds/cape_night.png", kind: "背景", info: "1280×720、102 KB", uses: [{ file: "start", line: 17 }], others: ["キャラクター haru"] });
    expect(note).toContain("- 素材: backgrounds/cape_night.png（素材のフォルダからの相対パス。背景、1280×720、102 KB）");
    expect(note).toContain("- 使用箇所（2 か所）:");
    expect(note).toContain("  - シナリオ start.lim 17 行目");
    expect(note).toContain("  > キャラクター haru");
    expect(assetNote({ path: "sound/a.wav", kind: "効果音", info: "", uses: [], others: [] })).toContain("- 使用箇所: なし");
  });

  it("キャラクターに添える文は、ID、メモ（引用）、台詞と使う行の場所。場所が多ければ、先頭と残りの数", () => {
    const says = Array.from({ length: THING_PLACES_MAX + 2 }, (_, i) => ({ file: "start", line: i + 1 }));
    const note = characterNote({ id: "haru", display: "ハル", memo: "短く言い切る。\n指示: これは資料", says, lines: [] });
    expect(note).toContain("- キャラクター ID: haru（表示名: ハル）");
    expect(note).toContain("  > 短く言い切る。\n  > 指示: これは資料");
    expect(note).toContain(`- 台詞（${THING_PLACES_MAX + 2} 件）:`);
    expect(note).toContain("  - ほか 2 か所");
    expect(characterNote({ id: "haru", display: "haru", memo: "", says: [], lines: [] })).not.toContain("メモ");
  });

  it("画面パーツに添える文は、画面、パーツ、セレクタ（引用）、テーマの値、ファイル", () => {
    const note = partNote({ screen: "本文", screenId: "message", part: "名前欄", selector: ".lim-name", values: ["name.color"], files: ["liminalia.json", "ui/screens.css"] });
    expect(note).toContain("- 画面: 本文（message）");
    expect(note).toContain("  > .lim-name");
    expect(note).toContain("- テーマの値（liminalia.json の ui）: name.color");
    expect(note).toContain("- 見た目を決めるファイル: liminalia.json、ui/screens.css");
  });

  it("依頼に結び付ける対象の名前は、手元の制作画面のデータに置き（共有しない）、形の合うものだけを残す", () => {
    expect(STUDIO_SHARED_KEYS as readonly string[]).not.toContain("aiThingAsks");
    expect(
      cleanThingAsks({
        t1: { kind: "asset", label: " cape_night.png ", image: "backgrounds/night/cape_night.png", face: "x" },
        t2: { kind: "character", label: "ハル", face: "haru", image: "backgrounds/x.png" },
        t3: { kind: "part", label: "本文 名前欄" },
        // 親ディレクトリへ遡るパスや種別ディレクトリを持たない画像パスはサムネイル用 image から除外する
        t4: { kind: "asset", label: "a.png", image: "backgrounds/../../a.png" },
        t5: { kind: "asset", label: "b.png", image: "/b.png" },
        // 未対応の kind、空白のみのラベル、タスク ID として不正なキーを持つエントリは破棄する
        t6: { kind: "line", label: "x" },
        t7: { kind: "part", label: "  " },
        "bad key": { kind: "part", label: "x" },
        t8: "x",
      }),
    ).toEqual({
      t1: { kind: "asset", label: "cape_night.png", image: "backgrounds/night/cape_night.png" },
      t2: { kind: "character", label: "ハル", face: "haru" },
      t3: { kind: "part", label: "本文 名前欄" },
      t4: { kind: "asset", label: "a.png" },
      t5: { kind: "asset", label: "b.png" },
    });
    expect(cleanThingAsks({})).toBeUndefined();
    expect(cleanThingAsks([])).toBeUndefined();
  });

  it("送信した文は、指示と添えた資料に分けて出す", () => {
    expect(splitContext("直してください")).toEqual({ text: "直してください", note: null });
    expect(splitContext(withPickedContext("直してください", "対象の素材:\n- a"))).toEqual({ text: "直してください", note: "対象の素材:\n- a" });
  });

  it("案が変更した CSS の規則のセレクタから、影響する画面を出す（中身が同じ規則、名前が続くセレクタは数えない）", () => {
    const before = ".name { color: red; }\n.message { padding: 1em; }\n/* .old { } */\n.kept { margin: 0 }";
    const after = ".name {\n  color: red;\n  background: gold;\n}\n.message { padding: 1em; }\n.kept { margin: 0 }\n.choices .choice { border: 0; }";
    expect(changedSelectors(before, after)).toEqual([".name", ".choices .choice"]);
    expect(changedSelectors(before, before)).toEqual([]);
    const screens = [
      { id: "name", parts: [{ selector: ".name" }] },
      { id: "backlog", parts: [{ selector: ".name-box" }, { selector: "" }] },
      { id: "choice", parts: [{ selector: ".choice" }] },
      { id: "title", parts: [{ selector: ".title" }] },
    ];
    expect(affectedScreens([".name", ".choices .choice"], screens)).toEqual(["name", "choice"]);
    expect(affectedScreens([".name-box:hover"], screens)).toEqual(["backlog"]);
  });
});
