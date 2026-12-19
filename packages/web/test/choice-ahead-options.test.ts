import { describe, expect, it, vi } from "vitest";
import { HeadlessHost, Runtime, type RuntimeOptions, type Translator, type WalkOptions } from "@liminalia/runtime";

// 先読み用ランタイムに渡された WalkOptions を記録するモック（実際の先読み走査は行わない）
const walked = vi.hoisted(() => [] as WalkOptions[]);
vi.mock("@liminalia/runtime", async (importOriginal) => {
  const real = await importOriginal<typeof import("@liminalia/runtime")>();
  return {
    ...real,
    walk: async (o: WalkOptions) => {
      walked.push(o);
      return { result: { reason: "end", at: { unit: "a", index: 0 } }, walk: { runtime: null, choices: [], assigned: {} } };
    },
  };
});

const { AHEAD_RUNTIME_OPTIONS, findChoiceAhead, hasChoiceAhead, unreadAhead } = await import("../src/system/choice-history.ts");

const translator = (name: string): Translator => ({ line: () => null, option: () => null, speaker: () => name });

/**
 * RuntimeOptions の全項目を網羅したテスト用設定（Required 型のため、RuntimeOptions に新規項目が追加されたら型チェックで検出できる）。
 * 各値は識別できれば任意でよい。
 */
const full: Required<RuntimeOptions> = {
  speakers: ["アカリ"],
  commands: [],
  commandDefaults: { chara: { "auto-layout": true } },
  seed: 7,
  maxSteps: 123,
  loadData: () => "遊ぶ側のデータ",
  onError: "stop",
  returnWithoutCall: "error",
  onAssign: () => undefined,
  onStep: () => undefined,
  beforeStep: () => undefined,
  variables: { "game.x": 1 },
  language: "ja",
  translator: translator("作ったとき"),
  platform: { device: "pc", app: false },
  chapters: [{ id: "c1", title: "一章", files: ["a"] }],
  achievementGoals: { a: 3 },
  endingAchievements: { e: { endings: "*", goal: 2 } },
  endingKinds: { bad: "バッド" },
  cast: {},
  autoLayout: { enter: "start" },
  voiceLock: { version: 1, lines: {} } as unknown as NonNullable<RuntimeOptions["voiceLock"]>,
  cg: () => true,
  chatDialogue: { me: "わたし" },
  inlineChoices: true,
  stripQuotes: () => true,
  gameVersion: "1.2.0",
  saveMigrations: [],
  programCache: new Map(),
  fastHeadless: false,
};

describe("「次の選択肢へ」「次の未読へ」の先流しの実行器の設定", () => {
  it("遊んでいる実行器の設定を、分けたとおりに渡す（copy は同じ値、play は渡さない、ahead は今の言語と訳と上限）", async () => {
    // AHEAD_RUNTIME_OPTIONS のキー一覧と全オプション項目が一致していることを確認する
    expect(Object.keys(AHEAD_RUNTIME_OPTIONS).sort()).toEqual(Object.keys(full).sort());
    const runtime = new Runtime(new HeadlessHost({ loadSource: async () => "" }), full);
    expect(runtime.options).toBe(full);
    // インスタンス生成後に変更される言語・翻訳・プラットフォーム設定（プレイ中に動的に切り替わる項目）
    const now = translator("今");
    runtime.language = "en";
    runtime.translator = now;
    runtime.platform = { device: "mobile", app: true };
    const loadData = () => "先流しのデータ";
    walked.length = 0;
    const base = { runtime, loadSource: async () => "" };
    await unreadAhead({ ...base, loadData, isRead: () => true });
    await hasChoiceAhead({ ...base, loadData });
    await findChoiceAhead({ ...base, loadData });
    // loadData を個別指定しない場合は、プレイ中ランタイム生成時の loadData が引き継がれる
    await hasChoiceAhead(base);
    expect(walked).toHaveLength(4);
    for (const [i, o] of walked.entries()) {
      const given = o.runtime as Record<string, unknown>;
      for (const [key, use] of Object.entries(AHEAD_RUNTIME_OPTIONS)) {
        const live = full[key as keyof RuntimeOptions];
        if (use === "copy") expect(given[key], key).toBe(live);
        else if (use === "play") expect(key in given, key).toBe(false);
      }
      expect({ language: given.language, translator: given.translator, platform: given.platform, onError: given.onError }).toEqual({ language: "en", translator: now, platform: { device: "mobile", app: true }, onError: "continue" });
      expect(given.translator).toBe(now);
      expect(given.maxSteps).toBeGreaterThan(full.maxSteps);
      expect(given.loadData).toBe(i < 3 ? loadData : full.loadData);
    }
  });

  it("訳は実行器の設定でも渡せる", () => {
    const tr = translator("設定");
    expect(new Runtime(new HeadlessHost({ loadSource: async () => "" }), { translator: tr }).translator).toBe(tr);
    expect(new Runtime(new HeadlessHost({ loadSource: async () => "" })).translator).toBeNull();
  });
});
