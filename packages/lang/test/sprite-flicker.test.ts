import { describe, expect, it } from "vitest";
import { applyFix, applyLinesFix, check, CORE_COMMANDS, createRegistry, englishDiagnostic, parse, withCommandDefaults, type Diagnostic, type ReplaceLinesFix } from "../src/index.ts";

import { checkSpriteFlicker } from "../src/sprite-flicker.ts";

const JAPANESE = /[぀-ヿ㐀-鿿]/;
const CODES = ["chara-reshow", "chara-hide-per-line"];
const flicker = (lines: string[], registry = createRegistry(CORE_COMMANDS)): Diagnostic[] =>
  check(parse(lines.join("\n"), "start", { speakers: ["さくら", "ゆう", "はると"] }), { registry }).filter((d) => CODES.includes(d.code));
const brief = (ds: Diagnostic[]) => ds.map((d) => `${d.line} ${d.code}`);

describe("立ち絵のちらつき", () => {
  it("独自命令の背景変更と立ち位置の既定値を検査ごとの仕様で判定する", () => {
    const base = createRegistry(CORE_COMMANDS);
    const plugin = (source: string) => createRegistry(CORE_COMMANDS, [{ ...base.get(source)!, name: "test-cut" }]);
    const bg = plugin("bg");
    const se = plugin("se");
    const scene = parse("@chara さくら normal\n@chara-hide さくら\n@test-cut sample\n@chara さくら smile", "start");
    expect(checkSpriteFlicker(scene, bg)).toEqual([]);
    expect(brief(checkSpriteFlicker(scene, se))).toEqual(["2 chara-reshow"]);
    expect(checkSpriteFlicker(scene, bg)).toEqual([]);
    const pose = parse("@chara さくら normal at=left\n@chara-hide さくら\n@chara さくら smile", "start");
    expect(checkSpriteFlicker(pose, base)[0]).not.toHaveProperty("fix");
    const left = withCommandDefaults(base, { chara: { at: "left" } });
    expect(checkSpriteFlicker(pose, left)[0]?.fix).toEqual({ kind: "delete-line", text: "@chara-hide さくら" });
    expect(checkSpriteFlicker(pose, base)[0]).not.toHaveProperty("fix");
  });

  it("同じ命令が続いても行ごとの引数と修正案を取り違えない", () => {
    const script = parse("@chara さくら normal flip\n@chara-hide さくら\n@chara さくら smile\n@chara-hide さくら\n@chara ゆう smile\n@chara さくら normal flip", "start");
    const registry = createRegistry(CORE_COMMANDS);
    const list = checkSpriteFlicker(script, registry);
    expect(brief(list)).toEqual(["2 chara-reshow", "4 chara-reshow"]);
    expect(list[0]?.fix).toEqual({ kind: "replace-lines", lines: ["@chara-hide さくら", "@chara さくら smile"], with: "@chara さくら smile flip=false" });
    expect(list[1]).not.toHaveProperty("fix");
    expect(checkSpriteFlicker(script, registry)).toStrictEqual(list);
  });

  it("消した直後に同じ人物を出し直すと、消した行に警告し、その行を削除する修正案を付ける", () => {
    const lines = ["@chara さくら normal", "さくら「おはよう」", "@chara-hide さくら time=100ms", "@chara さくら smile", "さくら「うん」"];
    const [d, ...rest] = flicker(lines);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ severity: "warning", code: "chara-reshow", line: 3, fix: { kind: "delete-line" } });
    expect(d!.message).toContain("さくら をここで消して、すぐ後（4 行目）で出し直しています");
    expect(d!.hint).toContain("@chara さくら 差分");
    expect(d!.fixes).toEqual([d!.fix]);
    expect(applyFix(lines[2]!, d!.fix!)).toEqual({ remove: true });
  });

  it("本文をはさまずに出し直したときだけ知らせ、本文を一行でもはさめば知らせない（消えて地の文に続くのは演出）", () => {
    const base = ["@chara さくら", "@chara-hide さくら"];
    expect(brief(flicker([...base, "@chara さくら"]))).toEqual(["2 chara-reshow"]);
    expect(flicker([...base, "一行目。", "@chara さくら"])).toEqual([]);
    expect(flicker([...base, "さくら「a」", "@chara さくら"])).toEqual([]);
  });

  it("全消しと直後の表示は、ほかの人物も含めて演出を保つ clear にまとめる", () => {
    // 先頭の @chara-hide-all によりステージ上に他の立ち絵がいないことが確定しているケース
    const alone = flicker(["@chara-hide-all", "@chara さくら", "さくら「a」", "@chara-hide-all", "@chara さくら smile", "さくら「b」"]);
    expect(alone).toMatchObject([{ line: 4, code: "chara-reshow", fix: { kind: "replace-lines", with: "@chara さくら smile clear=0ms" } }]);
    const two = flicker(["@chara-hide-all", "@chara さくら at=left", "@chara ゆう at=right", "さくら「a」", "@chara-hide-all time=100ms", "@chara さくら smile at=left", "さくら「b」"]);
    expect(two).toMatchObject([{ line: 5, code: "chara-reshow", fix: { kind: "replace-lines", with: "@chara さくら smile at=left clear=100ms" } }]);
  });

  it("消さずに残すと立ち位置が変わる（出し直しの行に at= が無く、前は中央以外にいた）なら、隣り合う二行だけを at= を書き足した一行にまとめ、ほかは直し方だけを書く", () => {
    // 全消去後に at= なしの @chara を呼ぶと中央配置になる（単純に全消去を他キャラ個別消去に変えるとさくらが左に残ってしまうため clear=0ms に変換する）
    const [all] = flicker(["@chara-hide-all", "@chara さくら at=left", "@chara ゆう at=right", "さくら「a」", "@chara-hide-all", "@chara さくら smile", "さくら「b」"]);
    expect(all).toMatchObject({ line: 5, code: "chara-reshow" });
    expect(all!.fix).toMatchObject({ kind: "replace-lines", with: "@chara さくら smile clear=0ms" });
    // 個別消去（@chara-hide）後に別の立ち位置（省略時の center）へ出し直す場合は、移動演出に変わってしまうため自動修正（fix）は付与せずヒントのみ出す
    const lines = ["@chara さくら normal at=left", "さくら「a」", "@chara-hide さくら time=300ms", "@chara さくら smile", "さくら「b」"];
    const [one] = flicker(lines);
    expect(one).toMatchObject({ line: 3, code: "chara-reshow" });
    expect(one).not.toHaveProperty("fix");
    // 途中に別コマンドを挟む場合も自動修正（fix）は付与しない
    expect(flicker(["@chara さくら normal at=left", "さくら「a」", "@chara-hide さくら", "@bgm-stop", "@chara さくら smile"])[0]).not.toHaveProperty("fix");
    // x, y 座標指定の立ち絵も立ち位置が変わるため自動修正（fix）は付与しない
    expect(flicker(["@chara さくら normal x=100", "さくら「a」", "@chara-hide さくら", "@chara さくら smile"])[0]).not.toHaveProperty("fix");
    // 再表示行で前回と同じ立ち位置を明示していれば、消去行を削除しても表示結果が変わらないため delete-line の fix を付与する
    expect(flicker(["@chara さくら normal at=left", "さくら「a」", "@chara-hide さくら", "@chara さくら smile at=left"])).toMatchObject([{ fix: { kind: "delete-line" } }]);
  });

  it("全消しを残る一人だけを消す行に替える直し方は、名前なしの時間を time= にして書く（@chara-hide に名前なしの時間は無い）", () => {
    for (const [hide, now] of [
      ["@chara-hide-all 100ms", "@chara-hide ゆう time=100ms"],
      ["@chara-hide-all time=100ms wait", "@chara-hide ゆう time=100ms wait=true"],
      ["@chara-hide-all", "@chara-hide ゆう"],
    ] as const) {
      const lines = ["@chara-hide-all", "@chara さくら normal at=left", "@chara ゆう normal at=right", "さくら「a」", hide, "@se chime.wav", "@chara さくら normal at=left", "さくら「b」"];
      const [d] = flicker(lines);
      expect(d).toMatchObject({ line: 5, code: "chara-reshow", fix: { kind: "replace-lines", with: now } });
      // Quick Fix 適用後のシナリオを再チェックしてもエラーが発生しないことを確認
      const fixed = applyLinesFix(lines, 4, d!.fix as ReplaceLinesFix)!;
      const after = [...lines.slice(0, 4), fixed.text, ...lines.slice(5)];
      expect(check(parse(after.join("\n"), "start", { speakers: ["さくら", "ゆう"] }), { registry: createRegistry(CORE_COMMANDS) }).filter((x) => x.severity === "error")).toEqual([]);
    }
  });

  it("中央から左右に出し直すとき、消去と表示の時間を保つ修正案を付ける", () => {
    const lines = ["@chara-hide-all", "@chara さくら at=center", "本文。", "@chara-hide-all time=300ms", "@chara さくら normal at=left time=500ms", "@chara ゆう normal at=right time=500ms"];
    const [d] = flicker(lines);
    expect(d).toMatchObject({ line: 4, code: "chara-reshow" });
    expect(d!.fix).toEqual({ kind: "replace-lines", lines: [lines[3], lines[4]], with: "@chara さくら normal at=left time=500ms clear=300ms" });
    const applied = applyLinesFix(lines, 3, d!.fix as ReplaceLinesFix)!;
    expect(applied).toEqual({ count: 2, text: "@chara さくら normal at=left time=500ms clear=300ms" });
    expect(flicker([...lines.slice(0, 3), applied.text, ...lines.slice(5)])).toEqual([]);
  });

  it("消去時間の既定値と式を保ち、待機・退場方向・スキップが異なるときは clear にまとめない", () => {
    const source = (hide: string, show = "@chara さくら at=left") => ["@chara さくら at=center", "本文。", hide, show];
    const registry = withCommandDefaults(createRegistry(CORE_COMMANDS), { "chara-hide-all": { fade: "700ms" } });
    expect(flicker(source("@chara-hide-all"), registry)[0]!.fix).toMatchObject({ with: "@chara さくら at=left clear=700ms" });
    expect(flicker(source("@chara-hide-all time=(game.time)"))[0]!.fix).toMatchObject({ with: "@chara さくら at=left clear=(game.time)" });
    for (const lines of [source("@chara-hide-all wait=true"), source("@chara-hide-all exit=left"), source("@chara-hide-all", "@chara さくら at=left skip=false")]) {
      expect(flicker(lines).every((d) => d.fix?.kind !== "replace-lines")).toBe(true);
    }
  });

  it("clear で全消しして出す場面は消して出し直す警告にしない", () => {
    expect(flicker(["@chara さくら at=center", "本文。", "@chara さくら at=left clear=300ms time=500ms", "@chara ゆう at=right time=500ms"])).toEqual([]);
  });

  it("消さずに残すと差分や反転が変わる（出し直しの行が省いている）なら、修正案は付けない", () => {
    // 消去後に差分省略で再表示するとデフォルト差分に戻るが、消去行を消すと直前の smile が残ってしまうため fix は付与しない
    expect(flicker(["@chara さくら smile", "さくら「a」", "@chara-hide さくら", "@chara さくら", "さくら「b」"])[0]).not.toHaveProperty("fix");
    // 左右反転（flip=true）状態からの再表示では、再表示側に flip=false を補って 1 行にまとめる fix を付与できる
    expect(flicker(["@chara さくら normal flip=true", "さくら「a」", "@chara-hide さくら", "@chara さくら smile", "さくら「b」"])[0]).toMatchObject({ fix: { kind: "replace-lines", with: "@chara さくら smile flip=false" } });
    // 再表示側にも同じ flip=true が明示されていれば消去行を削除する fix を付与できる
    expect(flicker(["@chara さくら smile flip=true", "さくら「a」", "@chara-hide さくら", "@chara さくら normal flip=true"])[0]).toHaveProperty("fix");
  });

  it("消してから出し直すまでの間にほかの人物を出す（一人ずつ見せる）なら、修正案は付けずに solo=true を案内する", () => {
    // 全消去 → ゆう単独 → 全消去 → さくら単独の並び（最初の全消去を消すと 2 人が同時に並んでしまうため fix は付与せず solo=true を案内する）
    const ds = flicker(["@chara-hide-all", "a", "b", "c", "@chara さくら", "さくら「a」", "@chara-hide-all", "@chara ゆう", "@chara-hide-all", "@chara さくら", "さくら「c」"]);
    expect(brief(ds)).toEqual(["7 chara-reshow"]);
    expect(ds[0]).not.toHaveProperty("fix");
    expect(ds[0]!.hint).toContain("solo=true");
    // 同時に消した 2 人を同じ立ち位置でまとめて再表示する場合は 1 人ずつの切り替えではないため clear=0ms の fix を付与する
    const both = flicker(["@chara-hide-all", "@chara さくら at=left", "@chara ゆう at=right", "さくら「a」", "@chara-hide-all", "@chara さくら smile at=left", "@chara ゆう smile at=right", "さくら「b」"]);
    expect(both).toMatchObject([{ line: 5, code: "chara-reshow", fix: { kind: "replace-lines", with: "@chara さくら smile at=left clear=0ms" } }]);
  });

  it("舞台にほかに誰がいるか分からなければ、修正案は付けずに直し方だけを書く", () => {
    const [d] = flicker(["@chara さくら", "さくら「a」", "@chara-hide-all", "@chara さくら smile"]);
    expect(d).toMatchObject({ line: 3, code: "chara-reshow" });
    expect(d!.fix).toMatchObject({ kind: "replace-lines", with: "@chara さくら smile clear=0ms" });
  });

  it("場面の替わり目、流れの分かれ目、わざとの出入り、衣装替えは知らせない", () => {
    expect(flicker(["@chara さくら", "@chara-hide さくら", "@bg room.webp", "@chara さくら"])).toEqual([]);
    expect(flicker(["@chara さくら", "@chara-hide さくら", "@wait 1s", "@chara さくら"])).toEqual([]);
    expect(flicker(["@chara さくら", "@chara-hide さくら", "# next", "@chara さくら"])).toEqual([]);
    expect(flicker(["@chara さくら", "@chara-hide さくら", "@if (game.a)", "@chara さくら", "@end"])).toEqual([]);
    expect(flicker(["@chara さくら", "@chara-hide さくら exit=left", "@chara さくら"])).toEqual([]);
    expect(flicker(["@chara さくら", "@chara-hide さくら", "@chara さくら enter=right"])).toEqual([]);
    expect(flicker(["@chara さくら", "@chara-hide さくら", "@chara さくら appearance=casual"])).toEqual([]);
    expect(flicker(["@chara さくら appearance=casual", "@chara-hide さくら", "@chara さくら appearance=school"])).toEqual([]);
    // 同じ立ち絵セット（appearance）のまま消して直後に出し直す場合は chara-reshow として警告する
    expect(brief(flicker(["@chara さくら appearance=casual", "@chara-hide さくら", "@chara さくら smile appearance=casual"]))).toEqual(["2 chara-reshow"]);
    // 消去した人物と別の人物を表示する場合は入れ替えなので警告しない
    expect(flicker(["@chara さくら", "@chara-hide さくら", "@chara ゆう"])).toEqual([]);
  });

  it("台詞の一、二行ごとの全消しが三回続けば、最初の全消しに一つだけ警告する（中の出し直しは重ねない）", () => {
    const lines = ["@chara-hide-all", "@chara さくら", "さくら「a」", "@chara-hide-all", "@chara ゆう", "ゆう「b」", "ゆう「c」", "@chara-hide-all", "@chara さくら", "さくら「d」"];
    const ds = flicker(lines);
    expect(brief(ds)).toEqual(["1 chara-hide-per-line"]);
    expect(ds[0]!.message).toContain("（3 回、8 行目まで）");
    expect(ds[0]!.hint).toContain("ui.chara.focus");
    expect(ds[0]!.hint).toContain("solo=true");
    // 2 回だけでは連続全消去パターンとはみなさない
    expect(brief(flicker(lines.slice(0, 7)))).toEqual([]);
    // 間に本文が 3 行以上挟まる場合は連続パターンが途切れるため警告しない
    expect(brief(flicker(["@chara-hide-all", "@chara さくら", "a", "b", "c", "@chara-hide-all", "@chara ゆう", "d", "@chara-hide-all", "@chara さくら", "e"]))).toEqual([]);
  });

  it("solo=true で一人ずつ出す書き方は知らせない（commandDefaults で既定にしたものも）", () => {
    expect(flicker(["@chara さくら solo=true", "さくら「a」", "@chara ゆう solo=true", "ゆう「b」", "@chara さくら solo=true", "さくら「c」"])).toEqual([]);
    const registry = withCommandDefaults(createRegistry(CORE_COMMANDS), { chara: { solo: "true" } });
    expect(flicker(["@chara さくら", "さくら「a」", "@chara ゆう", "ゆう「b」", "@chara さくら", "さくら「c」"], registry)).toEqual([]);
  });

  it("英語でも読める（文と直し方に日本語が残らない）", () => {
    const ds = [
      ...flicker(["@chara さくら", "@chara-hide さくら", "@chara さくら"]),
      ...flicker(["@chara-hide-all", "@chara さくら", "@chara ゆう", "@chara-hide-all", "@chara さくら"]),
      ...flicker(["@chara さくら", "@chara-hide-all", "@chara さくら"]),
      ...flicker(["@chara-hide-all", "@chara さくら", "a", "@chara-hide-all", "@chara ゆう", "b", "@chara-hide-all", "@chara さくら"]),
      ...flicker(["@chara さくら normal at=left", "a", "@chara-hide さくら", "@chara さくら smile"]),
      ...flicker(["@chara-hide-all", "a", "b", "c", "@chara さくら", "d", "@chara-hide-all", "@chara ゆう", "@chara-hide-all", "@chara さくら"]),
    ];
    expect(ds.map((d) => d.code)).toEqual(["chara-reshow", "chara-reshow", "chara-reshow", "chara-hide-per-line", "chara-reshow", "chara-reshow"]);
    for (const d of ds) {
      const en = englishDiagnostic(d);
      expect(en.message.replace(/さくら|ゆう/g, ""), d.message).not.toMatch(JAPANESE);
      expect(en.hint!.replace(/さくら|ゆう/g, ""), d.hint).not.toMatch(JAPANESE);
    }
  });

  it("全員を消してすぐ一人を出す行は、solo=true の一行にまとめる修正案を情報で付ける（一人ずつ見せる型をまとめて直す）", () => {
    const lines = ["@chara-hide-all", "@chara さくら", "さくら「a」", "@chara-hide-all", "@chara ゆう smile", "ゆう「b」", "@chara-hide-all time=300ms", "@chara さくら", "さくら「c」"];
    const solo = check(parse(lines.join("\n"), "start", { speakers: ["さくら", "ゆう"] }), { registry: createRegistry(CORE_COMMANDS) }).filter((d) => d.code === "chara-solo");
    // ステージ上に誰かが表示されている状態からの全消去のみ対象とする（先頭の全消去はステージ状態が不明なため除外）
    expect(solo.map((d) => [d.line, d.severity, d.fix])).toEqual([
      [4, "info", { kind: "replace-lines", lines: ["@chara-hide-all", "@chara ゆう smile"], with: "@chara ゆう smile solo=true" }],
      [7, "info", { kind: "replace-lines", lines: ["@chara-hide-all time=300ms", "@chara さくら"], with: "@chara さくら solo=true" }],
    ]);
    expect(applyLinesFix(lines, 3, solo[0]!.fix as ReplaceLinesFix)).toEqual({ count: 2, text: "@chara ゆう smile solo=true" });
    expect(englishDiagnostic(solo[0]!).message.replace(/さくら|ゆう/g, "")).not.toMatch(JAPANESE);
    // solo=true の Quick Fix 適用後は chara-solo もちらつき警告も出なくなる
    const fixed = ["@chara-hide-all", "@chara さくら", "さくら「a」", "@chara ゆう smile solo=true", "ゆう「b」", "@chara さくら solo=true", "さくら「c」"];
    expect(check(parse(fixed.join("\n"), "start", { speakers: ["さくら", "ゆう"] }), { registry: createRegistry(CORE_COMMANDS) }).filter((d) => ["chara-solo", ...CODES].includes(d.code))).toEqual([]);
  });

  it("まとめると画面が変わるもの（間に本文、動いて出入りする、消した人物を前の見た目のまま出し直す）は知らせない", () => {
    const solo = (lines: string[]) => check(parse(lines.join("\n"), "start", { speakers: ["さくら", "ゆう"] }), { registry: createRegistry(CORE_COMMANDS) }).filter((d) => d.code === "chara-solo").map((d) => d.line);
    // 全消去と再表示の間に本文や空行がある場合
    expect(solo(["@chara-hide-all", "@chara さくら", "a", "@chara-hide-all", "b", "@chara ゆう"])).toEqual([]);
    expect(solo(["@chara-hide-all", "@chara さくら", "a", "@chara-hide-all", "", "@chara ゆう"])).toEqual([]);
    // スライド退場（exit=）やスライド登場（enter=）を伴う場合
    expect(solo(["@chara-hide-all", "@chara さくら", "a", "@chara-hide-all exit=left", "@chara ゆう"])).toEqual([]);
    expect(solo(["@chara-hide-all", "@chara さくら", "a", "@chara-hide-all", "@chara ゆう enter=right"])).toEqual([]);
    // 左にいたキャラクターを at= なしで再表示する場合（全消去後なら中央に出るが solo=true だと左に残ってしまうため統合しない）
    expect(solo(["@chara-hide-all", "@chara さくら at=left", "a", "@chara-hide-all", "@chara さくら smile"])).toEqual([]);
    expect(solo(["@chara-hide-all", "@chara さくら at=left", "a", "@chara-hide-all", "@chara さくら smile at=center"])).toEqual([]);
    expect(solo(["@chara-hide-all", "@chara さくら at=center", "a", "@chara-hide-all time=300ms", "@chara さくら at=left time=500ms", "@chara ゆう at=right time=500ms"])).toEqual([]);
  });
});
