import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scoreToGrade } from "@liminalia/editor/playtest-types";
import { buildAccumulatedHandoff, buildPlaytestNotes, playtestNotePath } from "../src/server/playtest/notes.ts";
import { PlaytestRunner, type PlaytestHost } from "../src/server/playtest/runner.ts";
import { parseEvaluation } from "../src/server/reader/prompt.ts";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-pt-eval-"));
  dirs.push(dir);
  return dir;
}

describe("AI でテストプレイの評価・チャット・蓄積型読書ノート", () => {
  it("scoreToGrade は S+〜D の 6 段階へ正しく換算する", () => {
    expect(scoreToGrade(100)).toBe("S+");
    expect(scoreToGrade(95)).toBe("S+");
    expect(scoreToGrade(94)).toBe("S");
    expect(scoreToGrade(88)).toBe("S");
    expect(scoreToGrade(82)).toBe("A");
    expect(scoreToGrade(70)).toBe("B");
    expect(scoreToGrade(55)).toBe("C");
    expect(scoreToGrade(40)).toBe("D");
  });

  it("parseEvaluation は 6 観点の JSON を正しく読み、ランク省略時は点数から補う", () => {
    const json = JSON.stringify({
      score: 90,
      summary: "引きの強い構成で最後まで一気に読めた",
      axes: {
        story: { score: 96, grade: "S+", comment: "伏線の回収が見事" },
        characters: { score: 89, comment: "会話が自然" },
        writing: { score: 80, comment: "読みやすい" },
        choices: { score: 72, comment: "もう少し分岐が欲しい" },
        presentation: { score: 85, comment: "演出が効果的" },
        aftertaste: { score: 91, comment: "余韻が残る" },
      },
      strengths: ["構成が巧み", "掛け合いが自然"],
      improvements: ["中盤の選択肢を増やす"],
    });
    const ev = parseEvaluation(json, "2026-12-05T00:00:00.000Z");
    expect(ev).not.toBeNull();
    expect(ev?.grade).toBe("S");
    expect(ev?.score).toBe(90);
    expect(ev?.axes).toHaveLength(6);
    expect(ev?.axes[0]).toMatchObject({ key: "story", score: 96, grade: "S+" });
    expect(ev?.axes[1]).toMatchObject({ key: "characters", score: 89, grade: "S" });
    expect(ev?.strengths).toEqual(["構成が巧み", "掛け合いが自然"]);
    expect(ev?.improvements).toEqual(["中盤の選択肢を増やす"]);
  });

  it("buildAccumulatedHandoff は複数区間のあらすじを時系列で保持する", () => {
    const text = buildAccumulatedHandoff(
      [
        { after: 500, choices: 2, summary: "序盤の事件が発生", feeling: "先が気になる", guesses: ["犯人はA"], best: null, worst: null },
        { after: 1000, choices: 5, summary: "中盤で手がかりを発見", feeling: "盛り上がってきた", guesses: ["犯人はB"], best: { page: 820, why: "熱い展開" }, worst: null },
      ],
      1000,
    );
    expect(text).toContain("1〜500ページ");
    expect(text).toContain("序盤の事件が発生");
    expect(text).toContain("501〜1000ページ");
    expect(text).toContain("中盤で手がかりを発見");
    expect(text).toContain("犯人はB");
  });

  it("完了時に読書ノートをファイルへ書き出し、そのノートを使って多観点評価とチャットができる", async () => {
    const root = tempRoot();
    const prompts: string[] = [];
    const instructionsList: string[] = [];
    const host: PlaytestHost = {
      scripts: async () => [{ file: "start", text: "ハル「はじまりだ」\nユイカ「行こう」\n", hash: "h1", labels: [] }],
      runtime: async () => ({ speakers: ["ハル", "ユイカ"] }),
      entry: async () => "start",
      openConsult: async (_agent, o) => {
        instructionsList.push(o.instructions);
        return {
          async ask(prompt) {
            prompts.push(prompt);
            if (prompt.includes("6 つの観点")) {
              return {
                reason: "done",
                text: JSON.stringify({
                  score: 84,
                  grade: "A",
                  summary: "短いながらもテンポが良い",
                  axes: {
                    story: { score: 82, comment: "導入が明快" },
                    characters: { score: 86, comment: "二人の距離感が良い" },
                    writing: { score: 85, comment: "テンポ良好" },
                    choices: { score: 70, comment: "分岐は少なめ" },
                    presentation: { score: 80, comment: "まとまっている" },
                    aftertaste: { score: 88, comment: "続きが気になる" },
                  },
                  strengths: ["掛け合いが良い"],
                  improvements: ["選択肢を足すとより楽しい"],
                }),
              };
            }
            if (o.instructions.includes("読書ノート")) {
              return { reason: "done", text: `「${prompt.slice(0, 10)}」への返事です` };
            }
            return { reason: "done", text: JSON.stringify({ reactions: [{ page: 1, kind: "moved", text: "引き込まれた" }], interest: 3, overall: "面白かった", best: { page: 1, why: "導入が良い" }, worst: null, recommend: 3 }) };
          },
          async close() {},
        };
      },
    };
    const runner = new PlaytestRunner(root, host);
    const started = await runner.start({ persona: "ときどき遊ぶ人", personaKind: "casual", agent: { id: "claude", name: "Claude" } });
    expect(started.started).toBe(true);
    if (!started.started) return;
    await runner.settled();

    // 読書ノートファイルが .liminalia/playtest-notes/<id>.md に生成されている
    const notePath = playtestNotePath(root, started.id);
    expect(existsSync(notePath)).toBe(true);
    const noteContent = readFileSync(notePath, "utf8");
    expect(noteContent).toContain("引き込まれた");
    expect(noteContent).toContain("面白かった");

    // 多観点評価
    const ev = await runner.evaluate(started.id);
    expect(ev.grade).toBe("A");
    expect(ev.axes).toHaveLength(6);
    expect((await runner.view(started.id)).evaluation?.grade).toBe("A");

    // テストプレイ後の AI 読者チャット
    const c1 = await runner.chat(started.id, "一番良かった場面は？");
    expect(c1.chat).toHaveLength(2);
    expect(instructionsList.at(-1)).toContain("読書ノート");
    const c2 = await runner.chat(started.id, "改善点は？");
    expect(c2.chat).toHaveLength(4);

    // 永続化の確認（再生成しても評価とチャットが残る）
    const reloaded = new PlaytestRunner(root, host);
    const view = await reloaded.view(started.id);
    expect(view.evaluation?.score).toBe(84);
    expect(view.chat).toHaveLength(4);

    // リセットと削除
    reloaded.resetChat(started.id);
    expect((await reloaded.view(started.id)).chat).toBeUndefined();
    reloaded.remove(started.id);
    expect(existsSync(notePath)).toBe(false);
    await runner.close();
    await reloaded.close();
  });

  it("buildPlaytestNotes は既存記録からも読書ノートを組み立てられる", () => {
    const md = buildPlaytestNotes({
      id: "legacy1",
      start: "start",
      entry: true,
      persona: "ときどき遊ぶ人",
      status: "done",
      pages: [{ n: 1, file: "start", line: 1, speaker: "A", text: "こんにちは" }],
      reactions: [{ id: "r1", page: 1, kind: "moved", text: "良い導入", file: "start", line: 1, source: "" }],
      choices: [],
      final: { overall: "楽しかった", best: null, worst: null, recommend: 3 },
    });
    expect(md).toContain("良い導入");
    expect(md).toContain("楽しかった");
  });
});
