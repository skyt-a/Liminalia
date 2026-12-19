import { describe, expect, it } from "vitest";
import { checkUi } from "@liminalia/lang";
import { formatEm, formatShadow, formatStroke, parseEm, parseShadow, parseStroke, voiceRows, voiceValue } from "../src/client/game-fields.tsx";

/** 文字影（text-shadow）、縁取り（-webkit-text-stroke）、字間（letter-spacing）を CSS 生文字列ではなく個別フィールドで編集するための変換処理のテスト。 */
describe("文字の影、縁、字間の欄", () => {
  it("影は横、縦のずれ、ぼかし、色に分け、書き戻すと同じ形になる", () => {
    expect(parseShadow("0 2px 6px rgba(0, 0, 0, 0.9)")).toEqual({ x: 0, y: 2, blur: 6, color: "rgba(0, 0, 0, 0.9)" });
    expect(parseShadow("#000 1px 1px")).toEqual({ x: 1, y: 1, blur: 0, color: "#000" });
    expect(formatShadow({ x: 1, y: 2, blur: 3, color: "#112233" })).toBe("1px 2px 3px #112233");
    expect(formatShadow({ x: 1, y: 2, blur: 0, color: "" })).toBe("1px 2px");
    // 複数重ねた text-shadow やパース不能な値は分解せず null を返す（CSS 直接編集に委ねる）
    expect(parseShadow("0 0 2px #000, 0 0 4px #000")).toBeNull();
    expect(parseShadow("none")).toBeNull();
  });

  it("縁は太さと色、字間は em の数に分ける", () => {
    expect(parseStroke("0.35px rgba(0, 0, 0, 0.7)")).toEqual({ width: 0.35, color: "rgba(0, 0, 0, 0.7)" });
    expect(formatStroke({ width: 0.5, color: "#000000" })).toBe("0.5px #000000");
    expect(parseEm("0.04em")).toBe(0.04);
    expect(parseEm("0")).toBe(0);
    expect(parseEm("1.6px")).toBeNull();
    expect(formatEm(0.05)).toBe("0.05em");
  });

  it("ゲームの設定の文字の影、縁、字間は、CSS の文字の欄でなく分けた欄で出す", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const types = Object.fromEntries(SECTIONS.flatMap((s) => s.fields).map((f) => [f.path.join("."), f.type]));
    expect(types).toMatchObject({ "text.shadow": "shadow", "text.stroke": "stroke", "text.letterSpacing": "em", "name.shadow": "shadow", "name.letterSpacing": "em", "choice.shadow": "shadow", "choice.letterSpacing": "em" });
  });
});

/** ゲーム設定のネストされたオブジェクト項目（JSON 直接編集を不要にするシステムボイス欄など）のデータ変換ロジックのテスト。 */
describe("システムボイスの欄", () => {
  const value = { title: ["sys/title.ogg", { file: "sys/title2.ogg", if: "(system.cleared)" }], actions: { save: ["sys/save.ogg"], start: [{ file: "sys/start.ogg", character: "ユイ" }] }, confirm: ["sys/ok.ogg"], volume: 80 };

  it("場面ごとの候補の並びにして、書き戻すと同じ値になる（ui の形の確かめも通る）", () => {
    const { rows, volume } = voiceRows(value);
    expect(rows.map((r) => r.scene)).toEqual(["title", "title", "confirm", "action:save", "action:start"]);
    expect(volume).toBe(80);
    const back = voiceValue(rows, volume);
    expect(back).toEqual(value);
    expect(checkUi({ systemVoice: back })).toEqual([]);
  });

  it("ファイルの無い行は書かず、何も無ければ外す", () => {
    expect(voiceValue([{ scene: "title" }, { scene: "action:save", file: "a.ogg" }], undefined)).toEqual({ actions: { save: ["a.ogg"] } });
    expect(voiceValue([{ scene: "title" }], undefined)).toBeUndefined();
  });
});

describe("起動の演出の欄", () => {
  it("欄の道筋は ui.splash の形の確かめを通る（欄ごとに見本の値を入れて書いた形）", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const sec = SECTIONS.find((s) => s.id === "splash")!;
    expect(sec.fields.length).toBeGreaterThan(5);
    let ui: Record<string, unknown> = {};
    const at = (o: Record<string, unknown>, ks: readonly string[], v: unknown): Record<string, unknown> => {
      const [a, ...b] = ks as [string, ...string[]];
      return { ...o, [a]: b.length === 0 ? v : at((o[a] as Record<string, unknown>) ?? {}, b, v) };
    };
    for (const f of sec.fields) {
      let v: unknown = "見出し";
      if (f.type === "list") v = [Object.fromEntries(f.fields.map((sub) => [sub.key, sub.kind === "number" ? 1000 : sub.kind === "color" ? "#ffffff" : "a"]))];
      else if (f.type === "number") v = 500;
      else if (f.type === "bool") v = !f.default;
      else if (f.type === "color") v = "#101010";
      ui = at(ui, f.path, v);
    }
    expect(ui.splash).toMatchObject({ logos: [{ image: "a", background: "#ffffff", time: 1000 }], notice: { title: "見出し", blocks: [{ label: "a", text: "a" }], auto: false }, skip: false, fade: 500 });
    expect(checkUi(ui)).toEqual([]);
  });
});

describe("エンディングの名前の欄", () => {
  it("ui.ending の項目をすべて欄に出し、エンディングの見本で確かめる。書いた形は ui の確かめを通る", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const { ENDING_MARK_PLACES } = await import("@liminalia/lang");
    const sec = SECTIONS.find((s) => s.id === "ending");
    expect(sec?.preview).toBe("ending");
    const ending: Record<string, unknown> = {};
    for (const f of sec!.fields) {
      expect(f.path[0]).toBe("ending");
      ending[f.path[1]!] = f.type === "select" ? f.options.at(-1)![0] : f.type === "number" ? 40 : f.type === "color" ? "#ffeeaa" : f.type === "asset" ? "end.webp" : "a";
    }
    // packages/lang の UiEnding 型のプロパティ一覧と一致することを確認する
    expect(Object.keys(ending).sort()).toEqual(["background", "color", "font", "image", "kindColor", "letterSpacing", "mark", "markColor", "markSize", "rule", "size"]);
    const mark = sec!.fields.find((f) => f.path[1] === "mark");
    expect(new Set(mark?.type === "select" ? mark.options.map(([v]) => v).filter(Boolean) : [])).toEqual(new Set(ENDING_MARK_PLACES));
    expect(checkUi({ ending })).toEqual([]);
  });
});

describe("章の扉と章末の欄", () => {
  it("ui.chapter の項目をすべて欄に出し、章の扉の見本で確かめる。色は色の欄、大きさは数の欄で、書いた形は ui の確かめを通る", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const sec = SECTIONS.find((s) => s.id === "chapter");
    expect(sec?.preview).toBe("chapter");
    const chapter: Record<string, unknown> = {};
    const types: Record<string, string> = {};
    for (const f of sec!.fields) {
      expect(f.path[0]).toBe("chapter");
      types[f.path[1]!] = f.type;
      chapter[f.path[1]!] = f.type === "number" ? 40 : f.type === "color" ? "#ffeeaa" : f.type === "asset" ? "chapter.webp" : f.type === "em" ? "0.1em" : "a";
    }
    // packages/lang の UiChapter 型のプロパティ一覧と一致することを確認する
    expect(Object.keys(chapter).sort()).toEqual(["accent", "background", "color", "endColor", "endSize", "font", "image", "letterSpacing", "numberSize", "rule", "size", "subtitleColor", "subtitleSize"]);
    expect(types).toMatchObject({ color: "color", accent: "color", subtitleColor: "color", endColor: "color", rule: "color", size: "number", numberSize: "number", subtitleSize: "number", endSize: "number", letterSpacing: "em", font: "font", image: "asset" });
    expect(checkUi({ chapter })).toEqual([]);
  });
});

describe("話者強調の欄", () => {
  it("欄の道筋と選択肢は ui.chara の形の確かめを通り、選択肢はすべての見せ方を出す", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const { SPRITE_FOCUS_MODES } = await import("@liminalia/lang");
    const sec = SECTIONS.find((s) => s.id === "chara")!;
    const focus = sec.fields.find((f) => f.path.join(".") === "chara.focus");
    expect(new Set(focus?.type === "select" ? focus.options.map(([v]) => v).filter(Boolean) : [])).toEqual(new Set(SPRITE_FOCUS_MODES));
    const chara: Record<string, unknown> = {};
    for (const f of sec.fields) {
      expect(f.path[0]).toBe("chara");
      chara[f.path[1]!] = f.type === "select" ? "dim-lower" : f.type === "number" ? 0.5 : f.type === "bool" ? !f.default : "";
    }
    expect(Object.keys(chara).sort()).toEqual(["dim", "focus", "jump", "keepText", "lower"]);
    expect(checkUi({ chara })).toEqual([]);
    expect(checkUi({ chara: { focus: "dark" } })).toMatchObject([{ code: "bad-ui" }]);
  });
});

describe("背景ごとの色調の欄", () => {
  it("立ち絵の色調のまとまりに、背景の絵 → 色調の名前の組として出し、書いた形は ui の確かめを通る", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const field = SECTIONS.find((s) => s.id === "tones")!.fields.find((f) => f.path.join(".") === "backgroundTones");
    expect(field).toMatchObject({ type: "record", keyField: { kind: "asset", folder: "backgrounds" }, valueField: { kind: "text" } });
    expect(checkUi({ backgroundTones: { "room_night.webp": "night" } })).toEqual([]);
  });
});

describe("NVL の見た目の欄", () => {
  /** liminalia.schema.json の ui セクション定義を読み込む（フォーム項目定義との一致検証用）。 */
  const schema = async () => {
    const { readFileSync } = await import("node:fs");
    const s = JSON.parse(readFileSync(new URL("../../project/schemas/liminalia.schema.json", import.meta.url), "utf8")) as { properties: { ui: { properties: Record<string, { properties?: Record<string, unknown>; additionalProperties?: { properties: Record<string, unknown> } }> } } };
    return s.properties.ui.properties;
  };
  const sample = (kind: string, key: string): unknown => {
    if (key === "padding") return [80, 200, 60, 220];
    if (key === "align") return "center";
    if (key === "valign") return "top";
    if (key === "font") return "serif";
    if (key === "names") return false;
    if (kind === "number") return 30;
    if (kind === "bool") return false;
    if (kind === "color") return "#ffeeaa";
    if (kind === "asset") return "paper.webp";
    return "rgb(240, 230, 210)";
  };

  it("ui.nvl の項目をすべて欄に出し、NVL の見本で確かめる。書いた形は ui の確かめを通る", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const { NVL_VALIGNS } = await import("@liminalia/lang");
    const sec = SECTIONS.find((s) => s.id === "nvl");
    expect(sec?.preview).toBe("nvl");
    const nvl: Record<string, unknown> = {};
    for (const f of sec!.fields.filter((f) => f.path[0] === "nvl")) nvl[f.path[1]!] = sample(f.type, f.path[1]!);
    expect(Object.keys(nvl).sort()).toEqual(Object.keys((await schema()).nvl!.properties!).sort());
    const types = Object.fromEntries(sec!.fields.map((f) => [f.path.join("."), f.type]));
    expect(types).toMatchObject({ "nvl.background": "text", "nvl.image": "asset", "nvl.padding": "slice", "nvl.color": "color", "nvl.font": "font", "nvl.size": "number", "nvl.names": "bool" });
    const valign = sec!.fields.find((f) => f.path.join(".") === "nvl.valign");
    expect(new Set(valign?.type === "select" ? valign.options.map(([v]) => v).filter(Boolean) : [])).toEqual(new Set(NVL_VALIGNS));
    expect(checkUi({ nvl })).toEqual([]);
  });

  it("名前を付けた見た目（ui.nvlStyles）は名前ごとの欄で、ui.nvl と同じ項目を出す。書いた形は ui の確かめを通る", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const f = SECTIONS.find((s) => s.id === "nvl")?.fields.find((f) => f.path.join(".") === "nvlStyles");
    expect(f?.type).toBe("record");
    if (f?.type !== "record") return;
    const style = Object.fromEntries((f.fields ?? []).map((sub) => [sub.key, sample(sub.kind, sub.key)]));
    expect(Object.keys(style).sort()).toEqual(Object.keys((await schema()).nvlStyles!.additionalProperties!.properties).sort());
    expect(checkUi({ nvlStyles: { letter: style } })).toEqual([]);
  });

  it("コンフィグの範囲に、話者ごとの声の音量に並べる人物の欄がある", async () => {
    const { SECTIONS } = await import("../src/client/game-view.tsx");
    const f = SECTIONS.find((s) => s.id === "settings")!.fields.find((f) => f.path.join(".") === "settings.voiceSpeakers");
    expect(f?.type).toBe("select");
    const values = f?.type === "select" ? f.options.map(([v]) => v).filter(Boolean) : [];
    expect(new Set(values)).toEqual(new Set(((await schema()).settings!.properties!.voiceSpeakers as { enum: string[] }).enum));
    for (const v of values) expect(checkUi({ settings: { voiceSpeakers: v } })).toEqual([]);
  });
});
