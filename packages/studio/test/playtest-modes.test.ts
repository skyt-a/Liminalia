import { buildStoryMap, CORE_COMMANDS, createRegistry, parse } from "@liminalia/lang";
import { describe, expect, it } from "vitest";
import { backGuide } from "../src/server/reader/back-guide.ts";
import { readThrough, type ReaderSession } from "../src/server/reader/run.ts";
import { solveGoalRoute } from "../src/server/reader/route-solver.ts";

/**
 * 推理アドベンチャーの詰まり構造を模した2段階複合フラグのシナリオ。
 * 1) 人物選択（B が正解 -> game.pick_b = 1）
 * 2) 無関係な雑談選択肢（どちらを選んでも同じ合流先）
 * 3) 行動選択（学院へ行く + game.pick_b == 1 -> game.evidence = 1）
 * 4) 判定イベント（game.evidence == 1 ならトゥルー、それ以外は game.bad = 1 -> バッドエンド）
 */
const COMPOUND_SCRIPT = `@set game.pick_b = 0
@set game.evidence = 0
@set game.bad = 0
誰の資料を集めるか。
@choice
- Aさん -> #picked_a
- Bさん -> #picked_b
- Cさん -> #picked_c
@end
# picked_a
Aさんを選んだ。
@jump #chat
# picked_b
@set game.pick_b = 1
Bさんを選んだ。
@jump #chat
# picked_c
Cさんを選んだ。
@jump #chat
# chat
途中で立ち話をする。
@choice
- 珈琲を飲む -> #chat_done
- 紅茶を飲む -> #chat_done
@end
# chat_done
話を終えた。
どこへ行くか。
@choice
- 公園へ行く -> #park
- 学院へ行く -> #school
@end
# park
公園には何もなかった。
@jump #judge
# school
@if game.pick_b == 1
@set game.evidence = 1
@end
学院を調べた。
@jump #judge
# judge
@if game.evidence == 1
@jump #true_end
@end
@set game.bad = 1
@jump #after_bad
# after_bad
もう手遅れだが、帰り道を選ぶ。
@choice
- 駅へ戻る -> #bad_end
- 事務所へ戻る -> #bad_end
@end
# bad_end
手がかりが足りず事件を止められなかった。
@title-screen ending=bad title="失敗"
# true_end
真相にたどり着いた。
@title-screen ending=true title="真相"
`;

function makeMap(sources: ReadonlyMap<string, string>) {
  const registry = createRegistry(CORE_COMMANDS);
  const scripts = new Map(
    [...sources].map(([file, text]) => [file, { script: parse(text, file), text }] as const),
  );
  return buildStoryMap({
    scripts,
    registry,
    entry: "start",
    hooks: new Map(),
    data: () => undefined,
  });
}

function makeSession(onAsk: (prompt: string) => string): () => Promise<ReaderSession> {
  return async () => ({
    images: false,
    tools: false,
    ask: async (prompt: string) => ({ reason: "done", text: onAsk(prompt) }),
    close: async () => undefined,
  });
}

const isChoice = (p: string) => p.includes('"choice"');
const isFinal = (p: string) => p.includes('"overall"');

describe("AI テストプレイの 2 モード（初見 / 指定エンディング）", () => {
  const sources = new Map([["start", COMPOUND_SCRIPT]]);
  const map = makeMap(sources);

  it("初見モード（blind）は maxRetries でやり直し上限を制御できる", async () => {
    const alwaysFirst = (prompt: string) => {
      if (isFinal(prompt)) return JSON.stringify({ reactions: [], interest: 2, overall: "詰まった", best: null, worst: null, recommend: 2 });
      if (isChoice(prompt)) return JSON.stringify({ reactions: [], interest: 2, choice: { pick: 1, reason: "まず最初を選ぶ" } });
      return JSON.stringify({ reactions: [], interest: 2 });
    };

    const zero = await readThrough({
      open: makeSession(alwaysFirst),
      loadSource: async (f) => sources.get(f) ?? "",
      runtime: {},
      start: "start",
      map,
      sources,
      mode: "blind",
      maxRetries: 0,
    });
    expect(zero.status).toBe("done");
    expect(zero.ending?.bad).toBe(true);
    expect(zero.retries).toHaveLength(0);

    const once = await readThrough({
      open: makeSession(alwaysFirst),
      loadSource: async (f) => sources.get(f) ?? "",
      runtime: {},
      start: "start",
      map,
      sources,
      mode: "blind",
      maxRetries: 1,
    });
    expect(once.status).toBe("done");
    expect(once.ending?.bad).toBe(true);
    expect(once.retries).toHaveLength(1);

    // maxRetries 省略時も無制限ループにならず PLAYTEST_DEFAULT_MAX_RETRIES（3 回）で打ち切る
    const fiveWayScript = [
      "道を選ぶ。",
      "@choice",
      "- A -> #bad1",
      "- B -> #bad2",
      "- C -> #bad3",
      "- D -> #bad4",
      "- E -> #good",
      "@end",
      "# bad1",
      "失敗1。",
      '@title-screen ending=bad title="失敗1"',
      "# bad2",
      "失敗2。",
      '@title-screen ending=bad title="失敗2"',
      "# bad3",
      "失敗3。",
      '@title-screen ending=bad title="失敗3"',
      "# bad4",
      "失敗4。",
      '@title-screen ending=bad title="失敗4"',
      "# good",
      "成功。",
      '@title-screen ending=true title="成功"',
    ].join("\n");
    const fiveSources = new Map([["start", fiveWayScript]]);
    const defaulted = await readThrough({
      open: makeSession(alwaysFirst),
      loadSource: async (f) => fiveSources.get(f) ?? "",
      runtime: {},
      start: "start",
      map: makeMap(fiveSources),
      sources: fiveSources,
      mode: "blind",
    });
    expect(defaulted.status).toBe("done");
    expect(defaulted.retries).toHaveLength(3);
  });

  it("ヘッドレス探索（solveGoalRoute）が 2 段階複合フラグの到達ルートを解ける", async () => {
    const route = await solveGoalRoute({
      loadSource: async (f) => sources.get(f) ?? "",
      runtime: {},
      start: "start",
      goal: "start#true_end",
      map,
      sources,
    });
    expect(route).not.toBeNull();
    // 人物選択は Bさん (index 1)、行動選択は 学院へ行く (index 1)
    const picks = route!.steps.map((s) => s.options[s.picked]);
    expect(picks).toContain("Bさん");
    expect(picks).toContain("学院へ行く");
    // 合流する雑談選択肢は essential: false
    const chatStep = route!.steps.find((s) => s.options.includes("珈琲を飲む"));
    expect(chatStep?.essential).toBe(false);
    // 必須の人物選択・行動選択は essential: true
    const personStep = route!.steps.find((s) => s.options.includes("Bさん"));
    const moveStep = route!.steps.find((s) => s.options.includes("学院へ行く"));
    expect(personStep?.essential).toBe(true);
    expect(moveStep?.essential).toBe(true);
  });

  it("指定エンディングモード（fixed）は外れを選ぶ読者でもリトライ 0 回で到達し感想を取る", async () => {
    const askedChoices: string[] = [];
    const askedReads: string[] = [];
    const reader = (prompt: string) => {
      if (isFinal(prompt)) return JSON.stringify({ reactions: [], interest: 4, overall: "真相まで読めた", best: null, worst: null, recommend: 4 });
      if (isChoice(prompt)) {
        askedChoices.push(prompt);
        return JSON.stringify({ reactions: [], interest: 2, choice: { pick: 1, reason: "外れを選ぶ" } });
      }
      askedReads.push(prompt);
      return JSON.stringify({ reactions: [], interest: 3 });
    };

    const res = await readThrough({
      open: makeSession(reader),
      loadSource: async (f) => sources.get(f) ?? "",
      runtime: {},
      start: "start",
      goal: "start#true_end",
      mode: "goal",
      goalStrategy: "fixed",
      map,
      sources,
    });
    expect(res.status).toBe("done");
    expect(res.ending?.title).toBe("真相");
    expect(res.retries).toHaveLength(0);
    expect(askedChoices).toHaveLength(0);
    expect(askedReads.length).toBeGreaterThan(0);
    expect(res.choices.every((c) => c.guided === true)).toBe(true);
    expect(res.final?.overall).toBe("真相まで読めた");
  });

  it("指定エンディングモード（hybrid）は必須分岐だけ誘導し雑談選択肢は読者に選ばせる", async () => {
    const askedChoices: string[] = [];
    const reader = (prompt: string) => {
      if (isFinal(prompt)) return JSON.stringify({ reactions: [], interest: 4, overall: "ハイブリッドで真相到達", best: null, worst: null, recommend: 4 });
      if (isChoice(prompt)) {
        askedChoices.push(prompt);
        // 雑談選択肢で 2 番目（紅茶を飲む）を選ぶ
        return JSON.stringify({ reactions: [], interest: 3, choice: { pick: 2, reason: "紅茶が好き" } });
      }
      return JSON.stringify({ reactions: [], interest: 3 });
    };

    const res = await readThrough({
      open: makeSession(reader),
      loadSource: async (f) => sources.get(f) ?? "",
      runtime: {},
      start: "start",
      goal: "start#true_end",
      mode: "goal",
      goalStrategy: "hybrid",
      map,
      sources,
    });
    expect(res.status).toBe("done");
    expect(res.ending?.title).toBe("真相");
    expect(res.retries).toHaveLength(0);
    // 読者に聞かれたのは雑談選択肢だけ
    expect(askedChoices).toHaveLength(1);
    expect(askedChoices[0]).toContain("紅茶を飲む");
    const chatChoice = res.choices.find((c) => c.options.includes("紅茶を飲む"));
    expect(chatChoice?.picked).toBe(1);
    expect(chatChoice?.guided).toBeUndefined();
    const personChoice = res.choices.find((c) => c.options.includes("Bさん"));
    expect(personChoice?.guided).toBe(true);
  });

  it("backGuide の静的依存解析は罠確定後の選択肢へ戻さず確定前の関連選択肢を指す", () => {
    const g = backGuide(map, (_ending, scene) => scene !== "start#true_end", sources);
    expect(g).not.toBeNull();
  });
});
