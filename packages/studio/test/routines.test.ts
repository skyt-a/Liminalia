import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConsultSession } from "@liminalia/agents";
import { ROUTINE_RUNS_KEEP, type AiRoutine } from "@liminalia/editor/routine-types";
import { newRoutine } from "../src/model/ai-routines.ts";
import { cleanAiFindings, findingId, reviewPrompt, REVIEW_INSTRUCTIONS, ROUTINE_RUNS_FILE, RoutineRunner, type RoutineDiagnostic, type RoutineHost } from "../src/server/routines/runner.ts";

/** 定期実行タスクの実行制御と履歴記録のテスト。AI レビューは読み取り専用セッションを開くモックホストで検証する。 */

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "liminalia-routines-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const START = ["アカリ「こんにちは」", "ハル「明日からは、もうだれもここをのぼらない」", "地の文。", "@jump #end", "未到達の行"];
const diag = (over: Partial<RoutineDiagnostic>): RoutineDiagnostic => ({ file: "start", line: 1, severity: "error", code: "x", message: "m", ...over });

interface Fake {
  host: RoutineHost;
  calls: string[];
  clock: { now: number };
  asked: string[];
  opened: { agent: string; instructions: string; options?: Record<string, string> }[];
}

function fake(routines: AiRoutine[], over: Partial<RoutineHost> & { answer?: string | (() => Promise<string>); ask?: ConsultSession["ask"] } = {}): Fake {
  const calls: string[] = [];
  const asked: string[] = [];
  const opened: Fake["opened"] = [];
  const clock = { now: Date.UTC(2026, 10, 29, 2, 0) };
  const host: RoutineHost = {
    canAutoReview: () => true,
    routines: () => routines,
    instructions: () => "口調は丁寧に。",
    scripts: async () => [{ file: "start", text: START.join("\n") }],
    check: async () => {
      calls.push("check");
      return [diag({ line: 1, severity: "warning", message: "立ち位置の指定が揺れています", code: "pos" }), diag({ line: 4, severity: "error", message: "飛び先 #end がありません", hint: "#end を作る" }), diag({ line: 2, severity: "info", message: "提案", code: "info" })];
    },
    coverage: async () => {
      calls.push("coverage");
      return { diagnostics: [diag({ line: 4, severity: "error", message: "飛び先 #end がありません" })], files: [{ file: "start", unreached: [5, 6] }, { file: "other", unreached: [] }] };
    },
    variants: async () => ["出来る／できる（出来る 2、できる 5）"],
    openConsult: async (agent, o) => {
      calls.push("openConsult");
      opened.push({ agent, ...o });
      const session: ConsultSession = {
        ask:
          over.ask ??
          (async (prompt) => {
            asked.push(prompt);
            const answer = typeof over.answer === "function" ? await over.answer() : (over.answer ?? JSON.stringify({ findings: [] }));
            return { text: answer, reason: "done" };
          }),
        close: async () => undefined,
      };
      return session;
    },
    now: () => clock.now,
    ...over,
  };
  return { host, calls, clock, asked, opened };
}

const routine = (extra: Partial<AiRoutine> = {}): AiRoutine => ({ ...newRoutine("night", "毎晩の全ルート確認"), run: ["routeTest", "check", "unreached", "aiReview"], agent: { id: "claude", options: { model: "opus" } }, ...extra });

async function runOnce(r: RoutineRunner, id = "night", trigger: "manual" | "schedule" | "save" | "open" = "manual") {
  const started = r.start(id, trigger);
  await r.settled();
  return { started, state: r.state() };
}

describe("定期実行の実行", () => {
  it("チェック、全ルートテスト、未到達の行、AI の読み直しを順に動かし、指摘を重いものから並べて記録する", async () => {
    const f = fake([routine()], {
      answer: JSON.stringify({
        findings: [
          { kind: "contradiction", file: "start", line: 2, message: "階段をのぼるシーンがありません", detail: "#watch を通る流れでは出ません" },
          { kind: "variant", file: "start", line: 3, more: 2, message: "文末の揺れ" },
        ],
      }),
    });
    const r = new RoutineRunner(root, f.host);
    const { started, state } = await runOnce(r);
    expect(started).toEqual({ started: true });
    const run = state.runs[0]!;
    expect(run.status).toBe("ok");
    expect(run.ran).toEqual(["check", "routeTest", "unreached", "aiReview"]);
    expect(run.skipped).toEqual([]);
    expect(run.findings.map((x) => [x.kind, x.file, x.line, x.more])).toEqual([
      ["error", "start", 4, 0],
      ["warning", "start", 1, 0],
      ["contradiction", "start", 2, 0],
      ["variant", "start", 3, 2],
      ["unreached", "start", 5, 1],
    ]);
    // info レベルの提案は指摘に含めず、静的チェックと全ルートテストで重複した同一診断は 1 件に集約する
    expect(run.findings.filter((x) => x.kind === "error")).toHaveLength(1);
    // 指摘対象行の原文テキスト（UI 側で話者名とセリフに分割表示するための quote）が付与される
    expect(run.findings.find((x) => x.kind === "contradiction")?.quote).toBe("ハル「明日からは、もうだれもここをのぼらない」");
    expect(run.findings.find((x) => x.kind === "error")?.detail).toBe("#end を作る");
    // 実行完了後は running が null に戻る
    expect(state.running).toBeNull();
    expect(state.last.night?.trigger).toBe("manual");
    // 全ルートテストと未到達行検出は 1 回のカバレッジ実行結果からまとめて取得する
    expect(f.calls.filter((c) => c === "coverage")).toHaveLength(1);
  });

  it("結果は .liminalia/routine-runs.json に覚え、新しく作った実行側でも読める", async () => {
    const f = fake([routine({ run: ["check"] })]);
    await runOnce(new RoutineRunner(root, f.host));
    expect(existsSync(join(root, ROUTINE_RUNS_FILE))).toBe(true);
    const again = new RoutineRunner(root, f.host).state();
    expect(again.runs).toHaveLength(1);
    expect(again.runs[0]?.name).toBe("毎晩の全ルート確認");
    expect(again.last.night).toBeDefined();
  });

  it("AI の読み直しは読み取りだけの会話に、シナリオを文として渡す（プロジェクトの指示と選んだ項目を添える。コマンドや書き込みの口は渡さない）", async () => {
    const f = fake([routine({ run: ["aiReview"] })]);
    await runOnce(new RoutineRunner(root, f.host));
    expect(f.opened).toHaveLength(1);
    expect(f.opened[0]!.agent).toBe("claude");
    expect(f.opened[0]!.options).toEqual({ model: "opus" });
    expect(f.opened[0]!.instructions).toContain("読み取りだけ");
    expect(f.opened[0]!.instructions).toContain("口調は丁寧に。");
    expect(f.asked[0]).toContain("1: アカリ「こんにちは」");
    expect(f.asked[0]).toContain("出来る／できる");
  });

  it("エージェントを決めていない、起こせない、答えが読めない、失敗したときは、その部分だけを飛ばして理由を残す。ほかは実行する", async () => {
    // エージェント未設定の場合は aiReview のみスキップして理由を記録し、他のチェック項目は実行する
    const none = fake([routine({ run: ["check", "aiReview"] })]);
    delete (none.host.routines()[0] as { agent?: unknown }).agent;
    const a = (await runOnce(new RoutineRunner(root, none.host))).state.runs[0]!;
    expect(a.status).toBe("partial");
    expect(a.ran).toEqual(["check"]);
    expect(a.skipped).toEqual([{ kind: "aiReview", reason: "agent" }]);
    // エージェントセッションの起動に失敗した場合
    rmSync(join(root, ROUTINE_RUNS_FILE), { force: true });
    const cannot = fake([routine({ run: ["check", "aiReview"] })], {
      openConsult: async () => {
        throw new Error("エージェント claude が見つかりません");
      },
    });
    const b = (await runOnce(new RoutineRunner(root, cannot.host))).state.runs[0]!;
    expect(b.skipped).toEqual([{ kind: "aiReview", reason: "agent" }]);
    // エージェント応答を JSON としてパースできない場合
    rmSync(join(root, ROUTINE_RUNS_FILE), { force: true });
    const odd = fake([routine({ run: ["check", "aiReview"] })], { answer: "お答えします。" });
    const c = (await runOnce(new RoutineRunner(root, odd.host))).state.runs[0]!;
    expect(c.skipped).toEqual([{ kind: "aiReview", reason: "unreadable" }]);
    expect(c.ran).toEqual(["check"]);
    // エージェント問い合わせの途中で例外が発生した場合
    rmSync(join(root, ROUTINE_RUNS_FILE), { force: true });
    const broken = fake([routine({ run: ["check", "aiReview"] })], {
      ask: async () => {
        throw new Error("切れました");
      },
    });
    const d = (await runOnce(new RoutineRunner(root, broken.host))).state.runs[0]!;
    expect(d.skipped).toEqual([{ kind: "aiReview", reason: "failed" }]);
  });

  it("実行するものがすべて失敗したら、失敗として残す（理由つき）", async () => {
    const f = fake([routine({ run: ["check"] })], {
      check: async () => {
        throw new Error("読めませんでした");
      },
    });
    const run = (await runOnce(new RoutineRunner(root, f.host))).state.runs[0]!;
    expect(run.status).toBe("failed");
    expect(run.error).toBe("読めませんでした");
    expect(run.ran).toEqual([]);
  });

  it("全ルートテストが失敗しても、チェックの結果は残る", async () => {
    const f = fake([routine({ run: ["check", "routeTest", "unreached"] })], {
      coverage: async () => {
        throw new Error("流せませんでした");
      },
    });
    const run = (await runOnce(new RoutineRunner(root, f.host))).state.runs[0]!;
    expect(run.status).toBe("partial");
    expect(run.ran).toEqual(["check"]);
    expect(run.skipped.map((s) => s.kind)).toEqual(["routeTest", "unreached"]);
    expect(run.findings.length).toBeGreaterThan(0);
  });
});

describe("AI の答えを信用しない", () => {
  const scripts = new Map([["start", START]]);

  it("渡していないファイル、行の外、種類の違うもの、中身の無いものは捨てる。数と長さを区切る", () => {
    const out = cleanAiFindings(
      JSON.stringify({
        findings: [
          { kind: "contradiction", file: "start", line: 2, message: "ok" },
          { kind: "contradiction", file: "../secret", line: 1, message: "道筋" },
          { kind: "contradiction", file: "other", line: 1, message: "渡していない" },
          { kind: "contradiction", file: "start", line: 99, message: "行の外" },
          { kind: "contradiction", file: "start", line: 0, message: "行の外" },
          { kind: "error", file: "start", line: 1, message: "種類が違う" },
          { kind: "variant", file: "start", line: 1, message: "" },
          { kind: "variant", file: "start", line: 1, message: "x".repeat(500), detail: "y".repeat(900), more: 100_000 },
        ],
      }),
      scripts,
    )!;
    expect(out.map((f) => f.message.length)).toEqual([2, 120]);
    expect(out[1]!.detail).toHaveLength(300);
    expect(out[1]!.more).toBe(999);
    expect(out[0]!.quote).toBe("ハル「明日からは、もうだれもここをのぼらない」");
    const many = cleanAiFindings(JSON.stringify({ findings: Array.from({ length: 80 }, (_, i) => ({ kind: "variant", file: "start", line: 1, message: `m${i}` })) }), scripts)!;
    expect(many).toHaveLength(30);
  });

  it("説明の文に囲まれた JSON（コードの囲みつき）も読み、JSON でなければ null", () => {
    expect(cleanAiFindings('```json\n{"findings":[{"kind":"variant","file":"start","line":1,"message":"a"}]}\n```', scripts)).toHaveLength(1);
    expect(cleanAiFindings("お答えします。", scripts)).toBeNull();
    expect(cleanAiFindings('{"other":1}', scripts)).toBeNull();
    expect(cleanAiFindings("[]", scripts)).toEqual([]);
  });

  it("頼みの文には、行番号つきのシナリオを字数の上限まで入れる（越える分のファイルは渡さない）", () => {
    const big = [{ file: "a", text: "あ".repeat(60) }, { file: "b", text: "い".repeat(60) }, { file: "c", text: "う".repeat(60) }];
    const { prompt, files } = reviewPrompt(big, [], 150);
    expect(files).toEqual(["a", "b"]);
    expect(prompt).toContain("### a.lim");
    expect(prompt).not.toContain("### c.lim");
    expect(REVIEW_INSTRUCTIONS).toContain("読み取りだけ");
  });

  it("指摘の鍵は行の番号が動いても同じ（種類、ファイル、中身から決まる）", () => {
    expect(findingId("warning", "start", "m", "q")).toBe(findingId("warning", "start", "m", "q"));
    expect(findingId("warning", "start", "m", "q")).not.toBe(findingId("error", "start", "m", "q"));
  });
});

describe("始めるときの断り", () => {
  it("動いているあいだは別の定期実行を始めない（busy）。保存していない定期実行は 404", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const f = fake([routine({ run: ["check"] }), { ...routine({ run: ["check"] }), id: "other", name: "別" }], {
      check: async () => {
        await gate;
        return [];
      },
    });
    const r = new RoutineRunner(root, f.host);
    expect(r.start("night", "manual")).toEqual({ started: true });
    expect(r.state().running?.routine).toBe("night");
    expect(r.start("other", "manual")).toEqual({ started: false, reason: "busy" });
    expect(r.start("night", "manual")).toEqual({ started: false, reason: "busy" });
    expect(() => r.start("nothing", "manual")).toThrow(/ありません/);
    release();
    await r.settled();
    expect(r.state().running).toBeNull();
  });

  it("同じ定期実行を近すぎる間隔で、時計の引き金から続けて始めない。今すぐ実行は、いつでも", async () => {
    const f = fake([routine({ run: ["check"] })]);
    const r = new RoutineRunner(root, f.host);
    expect((await runOnce(r, "night", "open")).started).toEqual({ started: true });
    // 画面リロード直後など同一の open トリガーが短時間で重なった場合は recent としてスキップする
    f.clock.now += 60_000;
    expect(r.start("night", "open")).toEqual({ started: false, reason: "recent" });
    // スケジュール実行も直前の実行から最小間隔未満であればスキップする
    expect(r.start("night", "schedule")).toEqual({ started: false, reason: "recent" });
    // 手動実行（manual）はクールダウン間隔にかかわらず即座に開始できる
    expect(r.start("night", "manual")).toEqual({ started: true });
    await r.settled();
    // クールダウン間隔が経過した後は再び自動トリガーで開始できる
    f.clock.now += 11 * 60_000;
    expect(r.start("night", "open")).toEqual({ started: true });
    await r.settled();
    // 最終実行時刻はディスクに永続化されるため、サーバー再起動直後も同一トリガーでの重複実行を防げる
    expect(new RoutineRunner(root, f.host).start("night", "open")).toEqual({ started: false, reason: "recent" });
  });

  it("切にした定期実行は、時計の引き金からは始めない。今すぐ実行はできる", async () => {
    const f = fake([routine({ run: ["check"], enabled: false })]);
    const r = new RoutineRunner(root, f.host);
    expect(r.start("night", "schedule")).toEqual({ started: false, reason: "disabled" });
    expect(r.start("night", "manual")).toEqual({ started: true });
    await r.settled();
  });
});

describe("履歴と無視", () => {
  it("履歴は定期実行ごとに新しい ROUTINE_RUNS_KEEP 件まで残し、新しい順に返す", async () => {
    const f = fake([routine({ run: ["check"] })]);
    const r = new RoutineRunner(root, f.host);
    for (let i = 0; i < ROUTINE_RUNS_KEEP + 5; i++) {
      f.clock.now += 1000;
      await runOnce(r);
    }
    const runs = r.state().runs;
    expect(runs).toHaveLength(ROUTINE_RUNS_KEEP);
    expect(runs[0]!.at > runs[1]!.at).toBe(true);
  });

  it("指摘を無視でき、外せる。覚える数に上限がある", async () => {
    const f = fake([routine({ run: ["check"] })]);
    const r = new RoutineRunner(root, f.host);
    r.ignore("abc123", true);
    expect(r.state().ignored).toEqual(["abc123"]);
    r.ignore("abc123", true);
    expect(r.state().ignored).toEqual(["abc123"]);
    r.ignore("abc123", false);
    expect(r.state().ignored).toEqual([]);
    expect(() => r.ignore("../x", true)).toThrow();
    for (let i = 0; i < 600; i++) r.ignore(`k${i}`, true);
    expect(r.state().ignored).toHaveLength(500);
    expect(r.state().ignored.at(-1)).toBe("k599");
    // 無視リスト（ignored）の上限切り詰め結果がディスクにも永続化されていることを確認する
    expect(new RoutineRunner(root, f.host).state().ignored).toHaveLength(500);
  });

  it("壊れた記録のファイル、形の合わない実行は、無いものとして始める（制作画面を止めない）", () => {
    mkdirSync(join(root, ".liminalia"), { recursive: true });
    writeFileSync(join(root, ROUTINE_RUNS_FILE), "{ これは JSON ではない");
    expect(new RoutineRunner(root, fake([]).host).state()).toMatchObject({ runs: [], ignored: [], last: {}, running: null });
    writeFileSync(join(root, ROUTINE_RUNS_FILE), JSON.stringify({ runs: [{ id: "x" }, null, "y"], ignored: [1, "ok", "x".repeat(100)], last: { a: { at: "bad", trigger: "manual" }, b: { at: "2026-11-29T02:00:00.000Z", trigger: "open" } } }));
    const state = new RoutineRunner(root, fake([]).host).state();
    expect(state.runs).toEqual([]);
    expect(state.ignored).toEqual(["ok"]);
    expect(Object.keys(state.last)).toEqual(["b"]);
    expect(JSON.parse(readFileSync(join(root, ROUTINE_RUNS_FILE), "utf8")).ignored).toBeDefined();
  });

  it("AI の読み直しを含む自動実行は 15 分未満の連続起動を断り、本文が未変更なら AI を再起動せず前回の指摘を再利用する（手動実行は毎回問い合わせる）", async () => {
    let scripts = [{ file: "start", text: START.join("\n") }];
    const f = fake([routine({ run: ["aiReview"] })], {
      scripts: async () => scripts,
      answer: JSON.stringify({
        findings: [{ kind: "variant", file: "start", line: 3, more: 1, message: "表記の揺れ" }],
      }),
    });
    const r = new RoutineRunner(root, f.host);
    expect((await runOnce(r, "night", "save")).started).toEqual({ started: true });
    expect(f.opened).toHaveLength(1);
    expect(r.state().runs[0]?.findings).toHaveLength(1);

    // 10 分経過時点では AI 自動実行の最小間隔（15 分）に満たないため recent でスキップされる
    f.clock.now += 10 * 60_000;
    expect(r.start("night", "save")).toEqual({ started: false, reason: "recent" });

    // 16 分後に自動実行しても、本文が変わっていなければ AI セッションを開かずに前回の指摘を返す
    f.clock.now += 6 * 60_000;
    expect((await runOnce(r, "night", "save")).started).toEqual({ started: true });
    expect(f.opened).toHaveLength(1);
    expect(r.state().runs[0]?.findings).toHaveLength(1);

    // 手動実行（今すぐ実行）は未変更でも AI に問い合わせ直す
    expect((await runOnce(r, "night", "manual")).started).toEqual({ started: true });
    expect(f.opened).toHaveLength(2);

    // 本文が変わったあとの自動実行は新しく AI に問い合わせる
    scripts = [{ file: "start", text: `${START.join("\n")}\nアカリ「新しい行」` }];
    f.clock.now += 16 * 60_000;
    expect((await runOnce(r, "night", "save")).started).toEqual({ started: true });
    expect(f.opened).toHaveLength(3);
  });
});

describe("自動実行と手動実行の分離", () => {
  it.each(["open", "save", "schedule"] as const)("%s で未許可の AI だけを省き、構文チェックと手動の読み直しを残す", async (trigger) => {
    const f = fake([routine({ run: ["check", "aiReview"] })], { canAutoReview: () => false });
    const r = new RoutineRunner(root, f.host);
    const { state } = await runOnce(r, "night", trigger);
    expect(state.runs[0]).toMatchObject({ ran: ["check"], skipped: [{ kind: "aiReview", reason: "approval" }] });
    expect(f.opened).toHaveLength(0);
    await runOnce(r);
    expect(f.asked).toHaveLength(1);
  });
  it("許可していない AI だけの予定では準備も開始しない", async () => {
    const f = fake([routine({ run: ["aiReview"] })], { canAutoReview: () => false });
    const r = new RoutineRunner(root, f.host);
    expect(r.start("night", "open")).toEqual({ started: false, reason: "disabled" });
    expect(f.calls).toEqual([]);
  });
  it("準備中に取り消されたら本文を送らない", async () => {
    let allowed = true;
    const f = fake([routine()], { canAutoReview: () => allowed, variants: async () => { allowed = false; return []; } });
    const r = new RoutineRunner(root, f.host);
    await runOnce(r, "night", "open");
    expect(f.opened).toHaveLength(0);
    expect(f.asked).toHaveLength(0);
  });
  it("variants 待機中に承認が取り消された場合、キャッシュがあっても aiReview を成功させず approval でスキップする", async () => {
    let allowed = true;
    let revokeInVariants = false;
    const f = fake([routine({ run: ["check", "aiReview"] })], {
      canAutoReview: () => allowed,
      answer: JSON.stringify({ findings: [{ kind: "variant", file: "start", line: 3, more: 0, message: "表記の揺れ" }] }),
      variants: async () => {
        if (revokeInVariants) allowed = false;
        return [];
      },
    });
    const r = new RoutineRunner(root, f.host);
    expect((await runOnce(r, "night", "save")).started).toEqual({ started: true });
    expect(f.opened).toHaveLength(1);

    // キャッシュが作られた後、次回の variants 待機中に承認が取り消されるケース
    f.clock.now += 16 * 60_000;
    revokeInVariants = true;
    const second = await runOnce(r, "night", "save");
    expect(second.started).toEqual({ started: true });
    expect(second.state.runs[0]).toMatchObject({ ran: ["check"], skipped: [{ kind: "aiReview", reason: "approval" }] });
    expect(f.opened).toHaveLength(1);
  });
  it("close 後は新しい定期実行を開始しない", async () => {
    const f = fake([routine({ run: ["check"] })]);
    const r = new RoutineRunner(root, f.host);
    await r.close();
    expect(r.start("night", "manual")).toEqual({ started: false, reason: "disabled" });
    expect(f.calls).toEqual([]);
  });
});

it("長編では変更行と未確認範囲を優先し、1回に1セッションだけ使う", async () => {
  const scripts = [{ file: "first", text: "文".repeat(65_000) }, { file: "second", text: "文".repeat(60_000) }, { file: "last", text: "初稿" }];
  const f = fake([routine({ run: ["aiReview"] })], { scripts: async () => scripts });
  const run = async () => {
    f.clock.now += 16 * 60_000;
    return (await runOnce(new RoutineRunner(root, f.host), "night", "schedule")).state.runs[0]!;
  };
  expect(await run()).toMatchObject({ status: "partial", omitted: ["second.lim:1–1"] });
  scripts[2]!.text = "変更後";
  await run();
  expect(f.asked[1]).toContain("変更後");
  expect(f.asked[1]).toContain("### second.lim");
  expect(f.asked).toHaveLength(2);
  await run();
  expect(f.asked).toHaveLength(2);
});

it("単一ファイルの後半にも元の行番号で到達する", () => {
  const scripts = [{ file: "long", text: ["あ", "い", "う"].map((v) => v.repeat(80)).join("\n") }];
  const first = reviewPrompt(scripts, [], 108);
  const next = reviewPrompt(scripts, [], 108, first);
  expect(next.prompt).toContain("2: い");
  expect(next.omitted).toEqual(["long.lim:1–1", "long.lim:3–3"]);
});

describe("長編の AI 校閲の指摘", () => {
  function longReview() {
    const scripts = [{ file: "story", text: ["前", "後"].map((v) => v.repeat(70_000)).join("\n") }];
    let answer = "[]";
    let instructions = "初期設定";
    const f = fake([routine({ run: ["aiReview"] })], {
      scripts: async () => scripts, answer: async () => answer, instructions: () => instructions,
    });
    return {
      asked: f.asked,
      scripts,
      changeInstructions: () => { instructions = "指示変更"; },
      async review(numbers: number[], trigger: "schedule" | "manual" | "save" = "schedule") {
        answer = JSON.stringify(numbers.map((line) => ({ file: "story", line, kind: "variant", message: "要確認" })));
        f.clock.now += 16 * 60_000;
        // 毎回保存ファイルから復元し、メモリにだけ残る実装も検出する。
        const run = (await runOnce(new RoutineRunner(root, f.host), "night", trigger)).state.runs[0]!;
        return run.findings.map((f) => f.line);
      },
    };
  }

  it("後半に指摘がなくても前半の指摘を残し、確認完了後は再送しない", async () => {
    const f = longReview();
    expect(await f.review([1])).toEqual([1]);
    expect(await f.review([])).toEqual([1]);
    expect(await f.review([])).toEqual([1]);
    expect(f.asked).toHaveLength(2);
    expect(f.asked[1]).toContain("2: 後");
  });

  it("確認した範囲だけ置き換え、別の範囲の誤った回答を除外する", async () => {
    const f = longReview();
    await f.review([1]);
    expect(await f.review([2])).toEqual([1, 2]);
    expect(await f.review([2], "manual")).toEqual([2]);
    expect(await f.review([])).toEqual([]);
  });

  it("変更、削除、校閲指示の変更で古い指摘を無効にする", async () => {
    const f = longReview();
    await f.review([1]);
    await f.review([2]);
    f.scripts[0]!.text = f.scripts[0]!.text.replace("前", "新");
    expect(await f.review([], "save")).toEqual([2]);
    f.changeInstructions();
    expect(await f.review([1])).toEqual([1]);
    f.scripts.splice(0, 1, { file: "other", text: "別のファイル" });
    expect(await f.review([])).toEqual([]);
  });
});
