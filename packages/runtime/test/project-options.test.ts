import { describe, expect, it } from "vitest";
import { projectRuntimeOptions, RUNTIME_OPTION_OWNERS, type ProjectRuntimeSource, type RuntimeOptions, type Translator } from "../src/index.ts";

/**
 * `projectRuntimeOptions` と設定責務マップ `RUNTIME_OPTION_OWNERS` の整合性テスト。
 * Web プレイヤーとヘッドレス実行で同一ファクトリを共有することで設定の渡し漏れを防ぐ。
 * `RuntimeOptions` に新規項目が追加された場合、分類マップへの追加と `"project"` 項目の実装が揃うまで型チェックまたは本テストが失敗する。
 */

/** `RuntimeOptions` の全項目を網羅したダミー定義（`Required` により新規オプション追加時のテスト更新漏れを型エラーで検知する）。 */
const full: Required<RuntimeOptions> = {
  speakers: [],
  commands: [],
  commandDefaults: {},
  seed: 1,
  maxSteps: 1,
  loadData: () => undefined,
  onError: "continue",
  returnWithoutCall: "error",
  onAssign: () => undefined,
  onStep: () => undefined,
  beforeStep: () => undefined,
  variables: {},
  language: "",
  translator: null,
  platform: { device: "pc", app: false },
  chapters: [],
  achievementGoals: {},
  endingAchievements: {},
  endingKinds: {},
  cast: {},
  autoLayout: {},
  voiceLock: null,
  cg: () => false,
  chatDialogue: {},
  inlineChoices: true,
  stripQuotes: () => false,
  gameVersion: "",
  saveMigrations: [],
  programCache: new Map(),
  fastHeadless: false,
};

const translator: Translator = { line: () => null, option: () => null, speaker: () => null };

/** 全設定項目を網羅したテスト用 `ProjectRuntimeSource`。 */
const source: ProjectRuntimeSource = {
  config: {
    version: "1.2.0",
    saves: { migrations: [] },
    variables: { "game.x": 1 },
    commandDefaults: { chara: { "auto-layout": true } },
    chapters: [{ id: "c1", title: "一章", files: ["a"] }],
    extra: {
      cg: [{ id: "n", images: ["night.webp"] }],
      achievements: [
        { id: "star", title: "星", goal: 3 },
        { id: "ends", title: "終わり", endings: "*", goal: 2 },
      ],
    },
    endingKinds: { special: "特別" },
    autoLayout: { enter: "start" },
    ui: { chat: { dialogue: true, me: "わたし" }, text: { quotes: "strip" }, choice: { position: "inline" }, languages: { en: { text: { quotes: "keep" } } } },
    languages: ["ja", "en"],
  },
  speakers: ["アカリ"],
  commands: [{ name: "x", run: () => undefined } as never],
  cast: { アカリ: { appearances: {} } },
  voiceLock: { lines: {} },
  loadData: () => "データ",
  language: "ja",
  translator,
};

describe("作品の設定から作る実行器の設定", () => {
  it("分け方は実行器の設定の項目をすべて持ち、呼ぶ側が決める項目には理由がある", () => {
    expect(Object.keys(RUNTIME_OPTION_OWNERS).sort()).toEqual(Object.keys(full).sort());
    for (const [key, owner] of Object.entries(RUNTIME_OPTION_OWNERS)) if (owner !== "project") expect(owner.caller.length, key).toBeGreaterThan(10);
  });

  it("関数が埋める項目は、分け方の project とちょうど同じ（呼ぶ側が決める項目は埋めない）", () => {
    const project = Object.entries(RUNTIME_OPTION_OWNERS).flatMap(([key, owner]) => (owner === "project" ? [key] : []));
    expect(Object.keys(projectRuntimeOptions(source)).sort()).toEqual(project.sort());
  });

  it("作品の設定を、遊ぶ側と同じ読み方で読む", () => {
    const o = projectRuntimeOptions(source);
    expect(o).toMatchObject({
      speakers: ["アカリ"],
      variables: { "game.x": 1 },
      gameVersion: "1.2.0",
  saveMigrations: [],
      commandDefaults: { chara: { "auto-layout": true } },
      chapters: [{ id: "c1", title: "一章", files: ["a"] }],
      achievementGoals: { star: 3 },
      endingAchievements: { ends: { endings: "*", goal: 2 } },
      endingKinds: { special: "特別" },
      autoLayout: { enter: "start" },
      voiceLock: { lines: {} },
      chatDialogue: { me: "わたし" },
      inlineChoices: true,
      language: "ja",
    });
    expect(o.translator).toBe(translator);
    expect(o.loadData?.("a")).toBe("データ");
    expect(o.cg?.("backgrounds", "night.webp")).toBe(true);
    expect(o.cg?.("backgrounds", "day.webp")).toBe(false);
    // 台詞括弧の除去設定には実行言語別の `ui.languages` オーバーライドが反映される
    expect(o.stripQuotes?.()).toBe(true);
    expect(projectRuntimeOptions({ ...source, language: "en" }).stripQuotes?.()).toBe(false);
  });

  it("言語を渡さなければ原文の言語（languages の先頭。無ければ空）で、訳は無し", () => {
    const { language: _l, translator: _t, ...rest } = source;
    expect(projectRuntimeOptions(rest)).toMatchObject({ language: "ja", translator: null });
    expect(projectRuntimeOptions({ ...rest, config: {} })).toMatchObject({ language: "", translator: null, voiceLock: { lines: {} } });
  });

  it("形の違う値は使わない（lim check が知らせる）", () => {
    const o = projectRuntimeOptions({ config: { version: 3, variables: [1], commandDefaults: "x", chapters: { a: 1 }, extra: [], endingKinds: ["a"], autoLayout: 1, ui: "x", languages: "ja" }, speakers: [], commands: [], cast: {} });
    expect(o).toEqual({ speakers: [], commands: [], cast: {}, achievementGoals: {}, endingAchievements: {}, voiceLock: null, stripQuotes: expect.any(Function), language: "", translator: null });
    expect(o.stripQuotes?.()).toBe(false);
  });
});
