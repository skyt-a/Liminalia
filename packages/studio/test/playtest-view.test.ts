import { describe, expect, it } from "vitest";
import type { PlaytestChoice, PlaytestHandoff, PlaytestPage, PlaytestReaction, PlaytestRetry, PlaytestRun } from "@liminalia/editor/playtest-types";
import { findingsOf, keptChoices, lineReactions, listMetaOf, listTimeOf, playtestDot, reactionCounts, reactionPill, recordItems, reuseItems, reuseParts, routeNames, sameJson, sceneRows, startName } from "../src/client/model/playtest-view.ts";

const page = (n: number, line: number, text = `p${n}`, file = "start"): PlaytestPage => ({ n, file, line, speaker: null, text });
const reaction = (id: string, p: PlaytestPage, kind: PlaytestReaction["kind"], over: Partial<PlaytestReaction> = {}): PlaytestReaction => ({ id, page: p.n, kind, text: id, file: p.file, line: p.line, source: p.text, ...over });
const choice = (after: number, line: number, options: string[], picked: number, file = "start"): PlaytestChoice => ({ after, file, line, options, picked, reason: "r" });
const handoff = (after: number, choices: number): PlaytestHandoff => ({ after, choices, summary: `${after} まで`, feeling: "", guesses: [], best: null, worst: null });
const retry = (after: number, choices: number, back: number, title: string): PlaytestRetry => ({ after, choices, ending: { kind: "bad", title, bad: true }, at: { file: "start", line: 40 }, back });

/** 実行中状態のテストプレイ記録フィクスチャ（既読 9 ページ、反応 4 件、選択肢 1 件、10〜17 ページを送信して応答待機中）。 */
const pages = [21, 22, 23, 25, 27, 29, 31, 33, 34].map((line, i) => page(i + 1, line));
const running: Pick<PlaytestRun, "pages" | "reactions" | "choices" | "turns"> & { pending: NonNullable<PlaytestRun["pending"]> } = {
  pages,
  reactions: [reaction("a", pages[2]!, "moved"), reaction("b", pages[4]!, "moved"), reaction("c", pages[6]!, "guess"), reaction("d", pages[7]!, "odd")],
  choices: [choice(9, 37, ["灯りをつけるのを手伝う", "外で海を見ている"], 0)],
  turns: [{ from: 1, to: 9, interest: 3 }],
  pending: { from: 10, to: 17, places: [{ file: "start", from: 44, to: 69 }], choice: { file: "start", line: 72 } },
};

describe("AI でテストプレイの読んだ順の記録", () => {
  it("反応の無いページだけを薄く出し、反応はそのページの下、選択肢はその前のページの下に置く", () => {
    const items = recordItems(running);
    expect(items.filter((i) => i.kind === "page" && i.quiet).map((i) => (i.kind === "page" ? i.page.n : 0))).toEqual([1, 2, 4, 6, 9]);
    expect(items.map((i) => i.kind)).toEqual(["turn", "page", "page", "page", "reaction", "page", "page", "reaction", "page", "page", "reaction", "page", "reaction", "page", "choice", "pending"]);
  });

  it("鍵は読み直しても変わらず、重ならない", () => {
    const twice = { ...running, reactions: [...running.reactions, reaction("a", pages[2]!, "moved")] };
    const keys = recordItems(twice).map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(recordItems(running).map((i) => i.key)).toEqual(recordItems(structuredClone(running)).map((i) => i.key));
  });

  it("ページを渡さなかった区切りは見出しを出さず、選択肢から始めたときは、その選択肢を先頭に置く", () => {
    const items = recordItems({ pages: [page(1, 5)], reactions: [], choices: [choice(0, 2, ["x", "y"], 1)], turns: [{ from: 1, to: 0, interest: null }, { from: 1, to: 1, interest: 2 }] });
    expect(items.map((i) => i.kind)).toEqual(["choice", "turn", "page"]);
  });

  it("会話の引き継ぎは、読み終えていたページと、そのときまでの選択肢のあとに出す", () => {
    const ps = [1, 2, 3, 4].map((n) => page(n, n + 1));
    const items = recordItems({
      pages: ps,
      reactions: [reaction("a", ps[1]!, "moved")],
      // 3 ページ目の直後に選択肢が 2 つ連続し、その前、中間、直後の各タイミングでセッション引き継ぎが発生したケース
      choices: [choice(3, 6, ["x", "y"], 0), choice(3, 11, ["p", "q"], 1)],
      turns: [
        { from: 1, to: 2, interest: 2 },
        { from: 3, to: 3, interest: 2 },
        { from: 4, to: 3, interest: 2 },
        { from: 4, to: 4, interest: 2 },
      ],
      handoffs: [handoff(2, 0), handoff(3, 1), handoff(3, 2)],
      pending: { from: 5, to: 4, places: [], handoff: true },
    });
    const at = items.map((i) => (i.kind === "page" ? `p${i.page.n}` : i.kind === "choice" ? `c${i.choice.line}` : i.kind === "handoff" ? `h${i.handoff.after}/${i.handoff.choices}` : i.kind));
    expect(at).toEqual(["turn", "p1", "p2", "reaction", "h2/0", "turn", "p3", "c6", "h3/1", "c11", "h3/2", "turn", "p4", "pending"]);
    // 各行アイテムのキーが一意であり、応答待ちの引き継ぎ行にも識別用キーが付与される
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.at(-1)).toBe("w:5:handoff");
  });

  it("バッドエンドから選択肢に戻ったことは、そのときまでのページと選択肢のあと、選び直した選択肢の前に出す（同じ所の引き継ぎより先）", () => {
    // 1 ページ目後の選択で森へ進んでバッドエンドとなり、巻き戻し直後にセッションを引き継いで海を選び、再びバッドエンドになったケース
    const ps = [page(1, 2), page(2, 9), page(3, 12)];
    const items = recordItems({
      pages: ps,
      reactions: [],
      choices: [choice(1, 3, ["森へ", "海へ", "丘へ"], 0), choice(2, 3, ["森へ", "海へ", "丘へ"], 1)],
      turns: [
        { from: 1, to: 1, interest: 2 },
        { from: 2, to: 2, interest: 2 },
      ],
      handoffs: [handoff(2, 1)],
      retries: [retry(2, 1, 0, "迷子"), retry(3, 2, 1, "高波")],
      pending: { from: 3, to: 3, places: [{ file: "start", from: 12, to: 12 }], choice: { file: "start", line: 3 } },
    });
    const at = items.map((i) => (i.kind === "page" ? `p${i.page.n}` : i.kind === "choice" ? `c${i.choice.picked}` : i.kind === "handoff" ? `h${i.handoff.after}` : i.kind === "retry" ? `b${i.retry.ending.title}` : i.kind));
    expect(at).toEqual(["turn", "p1", "c0", "turn", "p2", "b迷子", "h2", "c1", "b高波", "pending"]);
    // バックトラック項目（retry）には巻き戻し先の選択肢レコードが紐付けられる
    const back = items.find((i) => i.kind === "retry");
    expect(back?.kind === "retry" ? back.choice : null).toMatchObject({ line: 3, picked: 0 });
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("ページの見出しの無い所で引き継いだものも落とさず、答えを待っている区切りの前に出す", () => {
    const items = recordItems({ pages: [page(1, 2)], reactions: [], choices: [], turns: [{ from: 1, to: 1, interest: 2 }], handoffs: [handoff(1, 0), handoff(7, 3)] });
    expect(items.map((i) => i.kind)).toEqual(["turn", "page", "handoff", "handoff"]);
  });
});

describe("AI でテストプレイの指摘", () => {
  const run = {
    reactions: [reaction("late", page(13, 58), "odd"), reaction("ok", page(3, 23), "moved"), reaction("early", page(8, 33), "bored"), reaction("gone", page(20, 94), "confused")],
    moved: { early: 35 },
    stale: ["gone"],
  };

  it("指摘になる反応だけを読んだ順に並べ、動いた行を直し、中身の変わった行に印を付ける", () => {
    const { shown, hidden } = findingsOf(run, new Set());
    expect(shown.map((f) => [f.reaction.id, f.line, f.stale])).toEqual([
      ["early", 35, false],
      ["late", 58, false],
      ["gone", 94, true],
    ]);
    expect(hidden).toEqual([]);
  });

  it("無視したものは hidden へ分ける", () => {
    const { shown, hidden } = findingsOf(run, new Set(["late"]));
    expect(shown.map((f) => f.reaction.id)).toEqual(["early", "gone"]);
    expect(hidden.map((f) => f.reaction.id)).toEqual(["late"]);
  });

  it("反応の数は最初に出た順で数え、答え合わせは外れた数も数える", () => {
    const p = page(1, 1);
    expect(reactionCounts([reaction("1", p, "odd"), reaction("2", p, "guessed", { hit: false }), reaction("3", p, "moved"), reaction("4", p, "guessed", { hit: true }), reaction("5", p, "odd")])).toEqual([
      { kind: "odd", n: 2, miss: 0 },
      { kind: "guessed", n: 2, miss: 1 },
      { kind: "moved", n: 1, miss: 0 },
    ]);
    expect([reactionPill("moved"), reactionPill("funny"), reactionPill("odd"), reactionPill("bored"), reactionPill("guess"), reactionPill("guessed")]).toEqual(["ok", "ok", "warn", "warn", "ac", "ac"]);
  });
});

describe("シナリオの反応の印", () => {
  const p58 = page(13, 58);
  const p63 = page(15, 63);
  const p94 = page(30, 94);
  const run = {
    reactions: [
      reaction("odd58", p58, "odd"),
      reaction("guess63", p63, "guess"),
      reaction("moved94", p94, "moved"),
      reaction("guessed94", p94, "guessed", { hit: true }),
      reaction("odd94", p94, "odd"),
      reaction("guessed94b", page(31, 94), "guessed", { hit: false }),
      reaction("other", page(2, 5, "x", "epilogue"), "funny"),
      reaction("gone", page(20, 70), "bored"),
      reaction("ignored", page(21, 71), "confused"),
      reaction("up", page(22, 80), "surprised"),
    ],
    moved: { up: 81 },
    stale: ["gone"],
  };

  it("行ごとにまとめ、無視したものと中身の変わったものは出さず、動いた行を直す", () => {
    const marks = lineReactions(run, new Set(["ignored"]));
    expect(marks.map((m) => [m.file, m.line, m.reactions.length, m.tone])).toEqual([
      ["epilogue", 5, 1, "ok"],
      ["start", 58, 1, "warn"],
      ["start", 63, 1, "ac"],
      ["start", 81, 1, "ok"],
      ["start", 94, 4, "warn"],
    ]);
  });

  it("同じ行の数は、指摘、予想と答え合わせ、心が動いた反応の順に並べる", () => {
    const m = lineReactions(run, new Set()).find((x) => x.line === 94)!;
    expect(m.counts).toEqual([
      { kind: "odd", n: 1, miss: 0 },
      { kind: "guessed", n: 2, miss: 1 },
      { kind: "moved", n: 1, miss: 0 },
    ]);
    // 同一 ID の重複反応は 1 件に集約する
    expect(lineReactions({ reactions: [reaction("a", p58, "odd"), reaction("a", p58, "odd")] }, new Set())[0]!.reactions.length).toBe(1);
  });
});

describe("AI でテストプレイのシーンごとの反応", () => {
  const labels = [
    { name: "start", line: 20 },
    { name: "choice", line: 36 },
    { name: "help", line: 40 },
    { name: "watch", line: 50 },
    { name: "night", line: 60 },
  ];
  const ps = [page(1, 21), page(2, 23), page(3, 41), page(4, 61)];
  const base = {
    pages: ps,
    reactions: [reaction("a", ps[0]!, "moved"), reaction("b", ps[1]!, "odd"), reaction("c", ps[2]!, "funny")],
    choices: [choice(2, 37, ["手伝う", "見ている"], 0)],
  };

  it("最後まで読んだ記録は、読まなかったシーンを未到達として出す", () => {
    const rows = sceneRows({ ...base, status: "done" }, () => labels);
    expect(rows.map((r) => [r.name, r.reached, r.counts.map((c) => `${c.kind}${c.n}`).join(" "), r.picked.join("")])).toEqual([
      ["start", true, "moved1 odd1", ""],
      ["choice", true, "", "手伝う"],
      ["help", true, "funny1", ""],
      ["watch", false, "", ""],
      ["night", true, "", ""],
    ]);
    expect(rows.find((r) => r.name === "night")!.pages).toEqual({ from: 4, to: 4 });
  });

  it("繰り返しで中止、上限で中止、中止、失敗の記録には、未到達の行を出さない", () => {
    for (const status of ["loop", "limit", "cancelled", "failed", "running"] as const) expect(sceneRows({ ...base, status }, () => labels).map((r) => r.name)).toEqual(["start", "choice", "help", "night"]);
  });

  it("反応と選択肢の両方があるシーンは両方を持ち、ラベルより前のページはファイルの行にする", () => {
    const rows = sceneRows({ pages: [page(1, 2), page(2, 21)], reactions: [reaction("x", page(2, 21), "surprised")], choices: [choice(2, 25, ["a", "b"], 1)], status: "done" }, () => [{ name: "start", line: 20 }]);
    expect(rows.map((r) => [r.name, r.counts.length, r.picked])).toEqual([
      [null, 0, []],
      ["start", 1, ["b"]],
    ]);
  });

  it("バッドエンドから選択肢に戻ったときは、戻って選び直す前に選んだものを、選んだ選択肢に出さない（読んだページは残す）", () => {
    const rows = sceneRows({ ...base, choices: [choice(2, 37, ["手伝う", "見ている"], 0), choice(3, 37, ["手伝う", "見ている"], 1)], retries: [retry(3, 1, 0, "けが")], status: "done" }, () => labels);
    expect(rows.map((r) => [r.name, r.reached, r.picked.join("")])).toEqual([
      ["start", true, ""],
      ["choice", true, "見ている"],
      ["help", true, ""],
      ["watch", false, ""],
      ["night", true, ""],
    ]);
  });
});

describe("AI でテストプレイの一覧", () => {
  it("しるしの色は状態から決める", () => {
    expect((["running", "done", "loop", "limit", "failed", "cancelled", "new"] as const).map((s) => playtestDot(s, s === "done" ? {} : undefined))).toEqual(["ready", "ok", "wait", "wait", "fail", "off", "off"]);
    // バックトラックを尽くしてもバッドエンドで終了した実行はループ停止などと同じ警告色（wait）にする
    expect(playtestDot("done", { bad: true })).toBe("wait");
    // エンディング指定コマンドを通過せず終端に達した実行も同じく wait 色にする
    expect(playtestDot("done", null)).toBe("wait");
  });

  it("二行目は状態ごとに、どこまでを言う", () => {
    expect(listMetaOf({ status: "running", pages: 17, findings: 1 })).toEqual({ kind: "running", pages: 17 });
    expect(listMetaOf({ status: "done", pages: 22, findings: 3 })).toEqual({ kind: "open", pages: 22, findings: 3 });
    expect(listMetaOf({ status: "done", pages: 22, findings: 3, ending: { kind: "bad", bad: true } })).toEqual({ kind: "bad", pages: 22, findings: 3 });
    expect(listMetaOf({ status: "done", pages: 22, findings: 0, ending: { kind: "good" } })).toEqual({ kind: "done", pages: 22, findings: 0 });
    expect(listMetaOf({ status: "limit", pages: 30, findings: 0, upto: { scene: "night", next: "start#promise" } })).toEqual({ kind: "limitScene", scene: "night" });
    expect(listMetaOf({ status: "limit", pages: 30, findings: 0 })).toEqual({ kind: "limit", pages: 30 });
    expect(listMetaOf({ status: "loop", pages: 1906, findings: 2, upto: { scene: "hub", next: null } })).toEqual({ kind: "loopScene", scene: "hub" });
    expect(listMetaOf({ status: "loop", pages: 1906, findings: 2 })).toEqual({ kind: "loop", pages: 1906 });
    expect(listMetaOf({ status: "failed", pages: 9, findings: 0 })).toEqual({ kind: "failed", pages: 9 });
  });

  it("時刻は、きょうは時と分、きのうは昨日、それより前は月日", () => {
    const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime();
    expect(listTimeOf(at(4, 13, 11), at(4, 15, 0))).toEqual({ kind: "today", time: "13:11" });
    expect(listTimeOf(at(3, 23, 59), at(4, 0, 5))).toEqual({ kind: "yesterday" });
    expect(listTimeOf(at(1, 9, 0), at(4, 9, 0))).toEqual({ kind: "date", month: 12, day: 1 });
  });

  it("始めた場所とルート", () => {
    expect(startName({ start: "start", entry: true })).toBeNull();
    expect(startName({ start: "start#promise", entry: false })).toBe("promise");
    expect(startName({ start: "ep2", entry: false })).toBe("ep2");
    expect(routeNames({ choices: [choice(1, 2, ["手伝う", "見ている"], 0), choice(3, 4, ["言う", "うなずく"], 1)] }, "はじめから")).toEqual(["はじめから", "手伝う", "うなずく"]);
    // バッドエンドからの巻き戻し区間で選んだ選択肢は、多段バックトラック時も含めて最終ルート表示から除外する
    const tree = {
      choices: [choice(1, 2, ["手伝う", "見ている"], 0), choice(3, 4, ["言う", "うなずく"], 0), choice(4, 4, ["言う", "うなずく"], 1), choice(5, 2, ["手伝う", "見ている"], 1)],
      retries: [retry(4, 2, 1, "けんか"), retry(5, 3, 0, "別れ")],
    };
    expect(routeNames(tree, "はじめから")).toEqual(["はじめから", "見ている"]);
    expect(keptChoices(tree).map((c) => c.after)).toEqual([5]);
  });
});

describe("AI でテストプレイの読んだ順の記録の読み直し", () => {
  it("JSON として同じかを、配列とオブジェクトの中まで比べる", () => {
    expect(sameJson({ a: [1, { b: "x" }], c: null }, { c: null, a: [1, { b: "x" }] })).toBe(true);
    expect(sameJson({ a: [1, 2] }, { a: [1, 2, 3] })).toBe(false);
    expect(sameJson({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameJson([1], { 0: 1 })).toBe(false);
    expect(sameJson(null, {})).toBe(false);
  });

  it("読み直しても中身の同じ行は前の物を使い、増えた行と変わった行だけ新しい物にする", () => {
    const before = recordItems(running);
    // JSON から再デシリアライズされた更新記録（10 ページ目が追加され、5 ページ目の反応テキストが変更された状態）
    const again = structuredClone({ ...running, pages: [...pages, page(10, 44)], turns: [{ from: 1, to: 10, interest: 3 }] });
    again.reactions[1] = { ...again.reactions[1]!, text: "変わった" };
    const next = recordItems(again);
    const reused = reuseItems(before, next);
    expect(reused.map((i) => i.key)).toEqual(next.map((i) => i.key));
    const kept = reused.filter((i) => before.includes(i)).map((i) => i.key);
    expect(kept).toContain("p:1");
    expect(kept).toContain("r:a");
    // 範囲が「1〜10」に広がったターン見出し、テキストが変わった反応、新規追加ページの 3 件のみ新しい参照に差し替わる
    expect(kept).not.toContain("t:1");
    expect(kept).not.toContain("r:b");
    expect(kept).not.toContain("p:10");
    expect(reused.find((i) => i.key === "r:b")).toBe(next.find((i) => i.key === "r:b"));
  });

  it("前が無ければ、新しい並びをそのまま使う", () => {
    const next = recordItems(running);
    expect(reuseItems([], next)).toEqual(next);
  });

  it("reuseParts は中身の変わらない過去のまとまりの配列参照をそのまま使い回す", () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      key: `p:${i + 1}`,
      kind: "page" as const,
      page: page(i + 1, i + 2),
      quiet: true,
    }));
    const first = reuseParts([], items, 50);
    expect(first).toHaveLength(3);
    expect(first[0]).toHaveLength(50);
    expect(first[1]).toHaveLength(50);
    expect(first[2]).toHaveLength(20);

    // 末尾に 10 行増えても、先頭の 2 まとまりは全く同じ配列参照のまま
    const more = [
      ...items,
      ...Array.from({ length: 10 }, (_, i) => ({
        key: `p:${121 + i}`,
        kind: "page" as const,
        page: page(121 + i, 122 + i),
        quiet: true,
      })),
    ];
    const second = reuseParts(first, more, 50);
    expect(second).toHaveLength(3);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).not.toBe(first[2]);
    expect(second[2]).toHaveLength(30);
  });

  it("一時停止中（paused）のしるしと一覧の二行目を返す", () => {
    expect(playtestDot("paused")).toBe("wait");
    expect(listMetaOf({ status: "paused", pages: 12, findings: 1 })).toEqual({ kind: "paused", pages: 12 });
  });
});
