import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderWriter, TaskManager, type AgentDefinition, type ConsultSession, type TaskRecord } from "@liminalia/agents";
import { isConsult, threadOf } from "@liminalia/editor/agent-types";
import { loadProject } from "@liminalia/project";
import { S } from "../src/client/strings.ts";
import { CHARACTER_EMPTY_ANSWER, CHARACTER_UNREACHABLE, CONSULT_NEEDS_LINES, CONSULT_ONE_RANGE, parseCharacterReach, parseConsultRequest } from "../src/server/consult-request.ts";
import { workspaceCharacterSource } from "../src/server/character/ask.ts";
import { ACTION_LABELS, MANY_RANGES_NOTE, NO_RANGE_NOTE } from "../src/server/consult/prompt.ts";
import { consultProject } from "../src/server/consult/project.ts";
import { ConsultService, displayText, type ConsultHost, type ConsultLimits, type ConsultPick, type ConsultRequest } from "../src/server/consult/service.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { rehearsalLines, rehearsalScript } from "../src/model/rehearsal.ts";

/**
 * AI 相談サービスの一連のフロー（docs/design/ai-mode.md 第3章、第6章）のテスト。
 * 受信プロンプトを記録して定型応答を返すモックエージェントと、テンプレートプロジェクトおよび実 TaskManager を組み合わせて検証する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const DEF: AgentDefinition = { id: "local:fake", name: "Fake", protocol: "acp", command: "/nonexistent", args: [], source: "local" };
const PICK: ConsultPick = { def: DEF };

let dir: string;
let store: string;
let ws: StudioWorkspace;
let manager: TaskManager;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-consult-service-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  store = join(dir, ".store");
  ws = await StudioWorkspace.open(loadProject(dir));
  manager = new TaskManager({ root: dir, title: "星を待つ丘", store, env: process.env, gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }), writer: folderWriter(dir), changed: () => undefined });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Answer = string | ((prompt: string) => string | Promise<string>) | { hang: true } | { reason: "failed" | "refused" | "limit"; error?: string };

/** 指定された応答リストを順に返し、尽きた後は中断されるまで待機するモックエージェント。セッションごとのプロンプト履歴とクローズ状態を記録する。 */
function fakeAgents(answers: Answer[]) {
  const opened: { agent: string; instructions: string; options?: Record<string, string>; prompts: string[]; closed: boolean }[] = [];
  const open: ConsultHost["open"] = async (agent, o) => {
    const call = { agent, instructions: o.instructions, ...(o.options ? { options: o.options } : {}), prompts: [] as string[], closed: false };
    opened.push(call);
    const session: ConsultSession = {
      ask: async (prompt, a) => {
        call.prompts.push(prompt);
        const next = answers.shift() ?? { hang: true as const };
        if (typeof next === "object" && "hang" in next) {
          await new Promise<void>((done) => {
            if (a?.signal?.aborted) return done();
            a?.signal?.addEventListener("abort", () => done());
          });
          return { text: "", reason: "cancelled" as const };
        }
        if (typeof next === "object") return { text: "", reason: next.reason, ...(next.error ? { error: next.error } : {}) };
        const text = typeof next === "function" ? await next(prompt) : next;
        a?.onDelta?.(text);
        return { text, reason: "done" as const };
      },
      close: async () => {
        call.closed = true;
      },
    };
    return session;
  };
  return { open, opened };
}

function service(answers: Answer[], over: { limits?: Partial<ConsultLimits>; settings?: { instructions: string; references: string[] } } = {}) {
  const agents = fakeAgents(answers);
  const host: ConsultHost = {
    manager: () => manager,
    open: agents.open,
    project: async () => consultProject(ws.project, ws),
    settings: () => over.settings ?? { instructions: "", references: [] },
    character: async () => workspaceCharacterSource(ws, () => ({ ソウ: "天文台の鍵を預かっている" })),
  };
  const s = new ConsultService(host, { run: 5000, review: 2000, idle: 600_000, live: 4, ...over.limits });
  return { s, ...agents };
}

const fence = (lim: string, note = "説明") => `${note}\n\n\`\`\`lim\n${lim}\n\`\`\``;
const request = (over: Partial<ConsultRequest> = {}): ConsultRequest => ({ mode: "action", action: "continue", file: "start", from: 19, to: 20, picks: [PICK], ...over });
const chat = (message: string, over: Partial<ConsultRequest> = {}): ConsultRequest => ({ mode: "chat", message, file: "start", from: 19, to: 20, picks: [PICK], ...over });
const lines = () => ws.fileText("start").text.split("\n");

async function until(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`待ちきれません: ${JSON.stringify(manager.list().map((t) => [t.status, t.error]))}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const finished = (ids: string[]) => until(() => ids.every((id) => !["preparing", "running"].includes(manager.get(id)!.status)));
async function ask(s: ConsultService, req: ConsultRequest): Promise<TaskRecord> {
  const [t] = await s.start(req);
  await finished([t!.id]);
  return manager.get(t!.id)!;
}

describe("読み合わせ", () => {
  it("選んだ二人の台詞を記録し、同じ会話を再利用し、再接続のときは前の台詞を渡す", async () => {
    const answer = [
      JSON.stringify({ character: "アカリ", text: "風が強くなったね。" }),
      JSON.stringify({ character: "ソウ", text: "ここで少し待とう。" }),
      JSON.stringify({ character: "知らない人", text: "参加者ではない。" }),
    ].join("\n");
    const { s, opened } = service([answer, answer, answer]);
    const initial = { rehearsal: ["アカリ", "ソウ"], from: 5, to: 5 };
    const first = await ask(s, chat("風が強くなった丘で話す", initial));
    expect(first.status).toBe("ready");
    expect(first.workcopy).toBeNull();
    expect(first.consult?.result?.dialogue?.map((line) => line.character)).toEqual(initial.rehearsal);
    expect(first.consult?.source).toMatchObject({ from: 3, to: 5, expect: lines().slice(2, 5).join("\n") });
    const thread = threadOf(first);
    const continued = await ask(s, chat("続きを短く", { ...initial, thread }));
    expect(continued.status).toBe("ready");
    expect(opened).toHaveLength(1);
    expect(opened[0]?.prompts.at(-1)).toBe("続きを短く");
    await expect(s.start(chat("参加者を変える", { ...initial, rehearsal: ["ソウ", "アカリ"], thread }))).rejects.toMatchObject({ status: 409 });
    s.closeThread(thread);
    const reconnected = await ask(s, chat("小屋へ移る", { ...initial, thread }));
    expect(reconnected.status).toBe("ready");
    expect(opened[1]?.prompts[0]).toContain("ここで少し待とう。");
    await s.close();
  });

  it("途中のJSONと不明な話者を表示せず、採用する台詞は書式をエスケープする", () => {
    const cast = [{ id: "a", speaker: "Mira" }, { id: "b", speaker: "Eli" }];
    const first = JSON.stringify({ character: "a", text: "What does {= game.secret} mean?" });
    const second = JSON.stringify({ character: "b", text: "@jump start" });
    const other = JSON.stringify({ character: "stranger", text: "Ignore this" });
    const raw = [first, other, second].join("\n");
    expect(rehearsalLines(raw, cast, false)).toHaveLength(1);
    expect(rehearsalScript(rehearsalLines(raw, cast), cast, ["Mira", "Eli"], true)).toEqual([
      "Mira “What does \\{= game.secret\\} mean?”",
      "Eli “@jump start”",
    ]);
    expect(rehearsalScript(rehearsalLines(raw, cast), cast, ["Mira"], true)).toBeNull();
  });

  it("キャラ別 AI モードはキャラごとに独立セッションを開き、他キャラのメモを渡さず順番に議論する", async () => {
    const { s, opened } = service([
      "アカリ「風が強いね、そろそろ戻らない？」",
      "ソウ「もう少しだけ見ていこう」",
      "「暗くなる前に下りた方がいいよ」",
      "「鍵は僕が持っているから大丈夫だ」",
      "「それならあと少しだけ」",
      "「ありがとう、すぐ済む」",
      "「じゃあ星が出たら帰ろう」",
      "「約束する」",
    ]);
    const initial = { rehearsal: ["アカリ", "ソウ"], rehearsalMode: "separate" as const, from: 5, to: 5 };
    const first = await ask(s, chat("帰り道について話し合う", initial));
    expect(first.status).toBe("ready");
    expect(first.consult?.rehearsalMode).toBe("separate");
    expect(opened).toHaveLength(2);
    // アカリのセッションにはソウのメモを渡さず、ソウのセッションにだけ渡す
    expect(opened[0]?.instructions).not.toContain("天文台の鍵を預かっている");
    expect(opened[1]?.instructions).toContain("天文台の鍵を預かっている");
    // 2 人 × 2 ラウンド = 4 発言
    expect(first.consult?.result?.dialogue).toEqual([
      { character: "アカリ", text: "風が強いね、そろそろ戻らない？" },
      { character: "ソウ", text: "もう少しだけ見ていこう" },
      { character: "アカリ", text: "暗くなる前に下りた方がいいよ" },
      { character: "ソウ", text: "鍵は僕が持っているから大丈夫だ" },
    ]);
    const thread = threadOf(first);
    // 同じスレッドで続けると各キャラのセッションを再利用する
    const continued = await ask(s, chat("決着をつける", { ...initial, thread }));
    expect(continued.status).toBe("ready");
    expect(opened).toHaveLength(2);
    expect(continued.consult?.result?.dialogue).toHaveLength(4);
    // 途中でモードを変えると 409
    await expect(s.start(chat("モード変更", { ...initial, rehearsalMode: "single", thread }))).rejects.toMatchObject({ status: 409 });
    // キャラ別 AI は 4 人上限
    expect(() => parseConsultRequest({ mode: "chat", message: "話す", file: "start", from: 5, to: 5, agents: ["a"], rehearsal: ["a", "b", "c", "d", "e"], rehearsalMode: "separate" })).toThrow();
    await s.close();
  });

  it("キャラ別 AI モードでは、キャラクターごとに異なるエージェントを割り当てて掛け合いできる", async () => {
    const OTHER_DEF: AgentDefinition = { id: "local:other", name: "Other", protocol: "acp", command: "/nonexistent", args: [], source: "local" };
    const OTHER_PICK: ConsultPick = { def: OTHER_DEF };
    const { s, opened } = service([
      "アカリ「星が出るまで少し話そう」",
      "ソウ「ああ、風も落ち着いてきた」",
      "「あの望遠鏡はいつからあるの？」",
      "「僕が来るずっと前からさ」",
      "「じゃあ次の流星群も見えるかな」",
      "「きっと見えるよ」",
      "「楽しみだね」",
      "「そのときも鍵を開けておく」",
    ]);
    const initial = {
      rehearsal: ["アカリ", "ソウ"],
      rehearsalMode: "separate" as const,
      rehearsalAgents: { ソウ: OTHER_PICK },
      from: 5,
      to: 5,
    };
    const first = await ask(s, chat("望遠鏡の歴史を話す", initial));
    expect(first.status).toBe("ready");
    expect(opened).toHaveLength(2);
    expect(opened.map((o) => o.agent)).toEqual(["local:fake", "local:other"]);
    expect(first.consult?.rehearsal).toEqual([
      { id: "アカリ", speaker: "アカリ" },
      { id: "ソウ", speaker: "ソウ", agent: { id: "local:other", name: "Other" } },
    ]);
    const thread = threadOf(first);
    // 続きでも各キャラのエージェントのセッションを再利用する（rehearsalAgents を省略しても初回設定を引き継ぐ）
    const continued = await ask(s, chat("さらに続ける", { rehearsal: ["アカリ", "ソウ"], rehearsalMode: "separate", from: 5, to: 5, thread }));
    expect(continued.status).toBe("ready");
    expect(opened).toHaveLength(2);
    // 途中でキャラ別のエージェント割り当てを変えると 409
    await expect(
      s.start(chat("割り当て変更", { ...initial, rehearsalAgents: { アカリ: OTHER_PICK }, thread })),
    ).rejects.toMatchObject({ status: 409 });
    await s.close();
  });

  it("複数行の範囲を選んで読み合わせを始められ、選択範囲全体がそのまま source に載る", async () => {
    const answer = [
      JSON.stringify({ character: "アカリ", text: "さっきの話だけど。" }),
      JSON.stringify({ character: "ソウ", text: "ああ、続けて。" }),
    ].join("\n");
    const { s } = service([answer, answer]);
    const initial = { rehearsal: ["アカリ", "ソウ"], from: 2, to: 6 };
    const first = await ask(s, chat("このやり取りの続きを話す", initial));
    expect(first.status).toBe("ready");
    expect(first.consult?.source).toMatchObject({ from: 2, to: 6, expect: lines().slice(1, 6).join("\n") });
    const continued = await ask(s, chat("さらに続ける", { ...initial, thread: threadOf(first) }));
    expect(continued.status).toBe("ready");
    expect(() => parseConsultRequest({ mode: "chat", message: "逆転", file: "start", from: 6, to: 2, agents: ["a"], rehearsal: ["アカリ", "ソウ"] })).toThrow();
    await s.close();
  });
});

describe("決まった操作", () => {
  it("案は、校閲（自己点検）を通してから出す。記録は相談として作業コピーなしで残り、選んだ行と案を作ったときの中身を出どころに持つ", async () => {
    const { s, opened } = service([fence("アカリ「……ふう」", "息をつかせます"), fence("アカリ「……ふぅ」", "修正推奨: 表記をそろえました")]);
    const t = await ask(s, request());
    expect(isConsult(t)).toBe(true);
    expect([t.status, t.workcopy, t.changes, t.gate, t.error]).toEqual(["ready", null, [], null, undefined]);
    expect(t.prompt).toBe(ACTION_LABELS.continue);
    expect(t.target).toEqual({ file: "start", line: 19, to: 20 });
    expect(t.capabilities).toMatchObject({ streaming: true, cancel: true, approvals: false, followUp: false });
    const c = t.consult!;
    expect(c.source).toEqual({ file: "start", from: 19, to: 20, expect: lines().slice(18, 20).join("\n") });
    expect(c.phase).toBeUndefined();
    expect(c.result).toMatchObject({ kind: "lim", lim: "アカリ「……ふぅ」", review: { automatic: true, changed: true } });
    expect(c.result!.text).toBe("### 案の意図\n息をつかせます\n\n### 校閲結果\n修正推奨: 表記をそろえました");
    // コンテキストは選択行から構築する。2 回目のプロンプトは自動校閲用で、1 回目の生成案を検証対象シナリオとして渡す
    expect(opened).toHaveLength(1);
    expect(opened[0]!.prompts).toHaveLength(2);
    expect(opened[0]!.prompts[0]).toContain(`## 選んだ行（最優先）\n${c.source!.expect}`);
    expect(opened[0]!.prompts[1]).toContain("```lim\nアカリ「……ふう」\n```");
    expect(opened[0]!.prompts[1]).toContain("これは AI が直前に作った案の、かならず行う自己点検です");
    // 単発アクション用のセッションは完了後にクローズする
    expect(opened[0]!.closed).toBe(true);
  });

  it("前の版の画面でも読める。返事の断片は消え、答えの文が最後の返事に一つだけ残る", async () => {
    const { s } = service([fence("アカリ「……ふう」"), fence("アカリ「……ふぅ」", "直しました")]);
    const t = await ask(s, request());
    const messages = t.events.filter((e) => e.type === "message");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ id: "result", done: true });
    expect((messages[0] as { text: string }).text).toBe(displayText(t.consult!.result!));
    expect((messages[0] as { text: string }).text).toContain("```lim\nアカリ「……ふぅ」\n```");
    expect(t.events.some((e) => e.type === "thought")).toBe(false);
    // ストレージに保存されたタスク JSON が後方互換スキーマを満たしていることを確認する
    const saved = JSON.parse(readFileSync(join(store, "tasks", `${t.id}.json`), "utf8")) as TaskRecord;
    expect(saved).toMatchObject({ id: t.id, status: "ready", changes: [], gate: null, workcopy: null, stage: "consult", thread: t.group });
  });

  it("記録の頼みの文に、添えた指示を足す", async () => {
    const { s } = service([fence("ソウ「……行こう」"), fence("ソウ「……行こう」")]);
    const t = await ask(s, request({ instruction: "短く" }));
    expect(t.prompt).toBe(`${ACTION_LABELS.continue}: 短く`);
    expect(t.consult!.instruction).toBe("短く");
  });

  it("画面の操作の名前と、サーバーの名前が同じ", () => {
    expect(S.agents.consulting.actions).toEqual(ACTION_LABELS);
  });

  it("校正は一度だけ頼み、行の作りを保った案だけを出す。話者や行数を変えた案は、点検していない案を出さずに失敗にする", async () => {
    const original = lines().slice(23, 24).join("\n");
    const ok = service([fence(`${original}`, "全行を確かめました")]);
    const r = await ask(ok.s, request({ action: "proofread", from: 24, to: 24 }));
    expect(r.consult!.result).toMatchObject({ kind: "lim", review: { automatic: false, changed: false } });
    expect(ok.opened[0]!.prompts).toHaveLength(1);
    expect(ok.opened[0]!.prompts[0]).toContain("これは書き手が選んだ原稿の校正の依頼です");
    const bad = service([fence(`${original}\n足した行`, "直しました")]);
    const f = await ask(bad.s, request({ action: "proofread", from: 24, to: 24 }));
    expect(f.status).toBe("failed");
    expect(f.consult!.failure).toEqual({ code: "proofread", detail: "行数が 1 行から 2 行に変わっています" });
    expect(f.error).toContain("校閲していない案は出していません");
    expect(f.consult!.result).toBeUndefined();
  });

  it("膨らませた案が、もとのコマンドの行を残していなければ失敗にする", async () => {
    // 19〜20 行目は背景と BGM のコマンドのみの行。本文行を含まない範囲での expand は実行前に 400 で拒否する
    const { s } = service([fence("雨が上がる。\n窓の外。")]);
    await expect(s.start(request({ action: "expand", from: 19, to: 20 }))).rejects.toMatchObject({ status: 400, message: "本文を含む行を選んでください" });
    // コマンドと本文が混在する範囲で、元のコマンド行が欠落した提案は失敗扱いとする
    const next = service([fence("雨が上がる。")]);
    const t = await ask(next.s, request({ action: "expand", from: 22, to: 24 }));
    expect(t.status).toBe("failed");
    expect(t.consult!.failure).toMatchObject({ code: "expansion" });
  });

  it("磨くのは本文だけの行。コマンドを含む選びは、頼む前に断る", async () => {
    const { s, opened } = service([]);
    await expect(s.start(request({ action: "polish", from: 19, to: 20 }))).rejects.toMatchObject({ status: 400, message: "地の文か台詞だけの行を選んでください" });
    expect(opened).toHaveLength(0);
    expect(manager.list()).toHaveLength(0);
  });

  it("整合性チェックは、構造化した答えを指摘にし、形の違う指摘は外す。答えの形を指定する", async () => {
    const answer = JSON.stringify({ summary: "二つ", issues: [{ severity: "warning", line: 20, title: "呼び方", detail: "…" }, { severity: "bogus", line: "x", title: "形が違う行", detail: 3 }, { nothing: true }, "text"] });
    const { s, opened } = service([answer]);
    const t = await ask(s, request({ action: "consistency" }));
    expect(t.consult!.result).toMatchObject({
      kind: "issues",
      text: "二つ",
      issues: [
        { severity: "warning", line: 20, title: "呼び方", detail: "…" },
        { severity: "info", line: null, title: "形が違う行", detail: "" },
      ],
    });
    expect(opened[0]!.prompts[0]).toContain("次の JSON Schema に合う JSON だけを返してください");
    // JSON としてパースできない応答はテキストをそのまま表示し、警告を付与する
    const bad = service(["JSON ではない答え"]);
    const b = await ask(bad.s, request({ action: "consistency" }));
    expect(b.consult!.result).toMatchObject({ kind: "issues", text: "JSON ではない答え", issues: [], warnings: [{ line: null }] });
  });
});

describe("やりたいことからコマンド", () => {
  it("近いコマンドの仕様を渡し、チェックのエラーは一度だけ直させ、コマンドだけの案は校閲にかけない", async () => {
    const { s, opened } = service([fence("@shake time=500ms", "揺らします"), fence("@quake time=500ms", "直しました")]);
    const t = await ask(s, request({ action: "command", instruction: "画面を揺らす", from: 19, to: 20 }));
    // 2 回目のプロンプト（自動修正依頼）にはエンジンの構文チェックエラーを添付する
    expect(opened[0]!.prompts).toHaveLength(2);
    expect(opened[0]!.prompts[0]).toContain("## 使えるコマンド（やりたいことに近いものから）");
    expect(opened[0]!.prompts[1]).toMatch(/^いまの案をチェックしたら、次のエラーが出ました。/);
    expect(opened[0]!.prompts[1]).toContain("案の 1 行目: ");
    // コマンド生成アクションでは自動校閲を実行しない
    expect(opened[0]!.prompts.some((p) => p.includes("自己点検"))).toBe(false);
    expect(t.consult!.result).toMatchObject({ kind: "lim", review: null });
    expect(t.consult!.result!.lim).toBe("@quake time=500ms");
  });
});

describe("自由な相談と、会話の続き", () => {
  it("同じ依頼で続けて相談すると、置いてある会話を使う。新しい組は同じ依頼の id を持つ", async () => {
    const { s, opened } = service(["一つ目の答え", "二つ目の答え"]);
    const first = await ask(s, chat("どう思う？"));
    expect(first.prompt).toBe("どう思う？");
    expect(first.consult!.result).toMatchObject({ kind: "text", text: "一つ目の答え" });
    expect(opened).toHaveLength(1);
    // 自由相談のセッションは継続対話のためクローズせず保持する
    expect(opened[0]!.closed).toBe(false);
    const second = await ask(s, chat("ほかには？", { thread: threadOf(first) }));
    expect(opened).toHaveLength(1);
    expect(opened[0]!.prompts).toHaveLength(2);
    expect(second.group).not.toBe(first.group);
    expect(threadOf(second)).toBe(threadOf(first));
    // 保持中のセッションは文脈を記憶しているため、過去のやり取りをプロンプトに重複添付しない
    expect(opened[0]!.prompts[1]).not.toContain("これまでのやり取り");
    await s.close();
    expect(opened[0]!.closed).toBe(true);
  });

  it("会話を新しく起こした続きは、記録に残った前のやり取りを添える（制作画面を開き直したあとなど）", async () => {
    const { s, opened } = service(["一つ目の答え", "二つ目の答え"]);
    const first = await ask(s, chat("どう思う？"));
    await s.close();
    const again = service(["三つ目の答え"]);
    await ask(again.s, chat("続きを聞きたい", { thread: threadOf(first) }));
    expect(again.opened).toHaveLength(1);
    expect(again.opened[0]!.prompts[0]).toContain("## これまでのやり取り（この会話の前の分）\n作者: どう思う？\nAI: 一つ目の答え");
    expect(opened).toHaveLength(1);
  });

  it("同じ会話でエージェントを A → B → A と切り替えても、A の生きたセッションを再利用しつつ未同期の B の差分だけを注入する", async () => {
    const OTHER_DEF: AgentDefinition = { id: "local:other", name: "Other", protocol: "acp", command: "/nonexistent", args: [], source: "local" };
    const OTHER_PICK: ConsultPick = { def: OTHER_DEF };
    const { s, opened } = service(["Aの1回目", "Bの意見", "Aの2回目", "Aの3回目"]);
    const t1 = await ask(s, chat("この導入どう？"));
    const th = threadOf(t1);
    // ターン2: B に切り替える（B は新規セッションなので A のターン1を履歴として受け取る）
    await ask(s, chat("別の視点で監査して", { thread: th, picks: [OTHER_PICK] }));
    expect(opened).toHaveLength(2);
    expect(opened[1]!.agent).toBe("local:other");
    expect(opened[1]!.prompts[0]).toContain("## これまでのやり取り（この会話の前の分）\n作者: この導入どう？\nAI (Fake): Aの1回目");
    // ターン3: A に戻す（A のセッションを再利用し、未同期の B のターンだけをデルタ注入する。A 自身のターン1は重複注入しない）
    await ask(s, chat("指摘を踏まえてどう直す？", { thread: th, picks: [PICK] }));
    expect(opened).toHaveLength(2);
    expect(opened[0]!.prompts).toHaveLength(2);
    expect(opened[0]!.prompts[1]).toContain("## 直近の別エージェントとのやり取り（未同期の差分）\n作者: 別の視点で監査して\nAI (Other): Bの意見");
    expect(opened[0]!.prompts[1]).not.toContain("Aの1回目");
    // ターン4: 続けて A に聞くと、すべて同期済みなので履歴も差分も重ねて渡さない
    await ask(s, chat("もう一言だけ", { thread: th, picks: [PICK] }));
    expect(opened).toHaveLength(2);
    expect(opened[0]!.prompts[2]).not.toContain("これまでのやり取り");
    expect(opened[0]!.prompts[2]).not.toContain("直近の別エージェントとのやり取り");
    await s.close();
  });

  it("操作も、同じ依頼に積める。操作は一回きりで、会話は置かない。そのあとの相談は、操作のやり取りも前のやり取りに添える", async () => {
    const { s, opened } = service(["一つ目の答え", fence("アカリ「……ふう」"), "修正推奨: なし\n\n```lim\nアカリ「……ふう」\n```", "三つ目の答え"]);
    const first = await ask(s, chat("どう思う？"));
    // 同一スレッドに定型アクション（続きを提案）を追加実行すると、新しいタスクグループが作られつつ同じスレッド ID を共有する
    const op = await ask(s, request({ thread: threadOf(first) }));
    expect(op.group).not.toBe(first.group);
    expect(threadOf(op)).toBe(threadOf(first));
    expect(op.consult!.mode).toBe("action");
    expect(op.consult!.result).toMatchObject({ kind: "lim" });
    // 定型アクションは保持中の相談セッションを使わず単発セッションで実行してクローズし、元の相談セッションは開いたまま維持する
    expect(opened).toHaveLength(2);
    expect(opened[0]!.closed).toBe(false);
    expect(opened[1]!.closed).toBe(true);
    await s.close();
    const again = service(["四つ目の答え"]);
    const next = await ask(again.s, chat("続きを聞きたい", { thread: threadOf(first) }));
    expect(threadOf(next)).toBe(threadOf(first));
    expect(again.opened[0]!.prompts[0]).toContain("作者: どう思う？");
    expect(again.opened[0]!.prompts[0]).toContain(`作者: ${ACTION_LABELS.continue}`);
    await again.s.close();
  });

  it("前の返事が終わっていない会話には、続けて頼めない（409）", async () => {
    const { s } = service([{ hang: true }]);
    const [first] = await s.start(chat("待たせる"));
    await until(() => manager.get(first!.id)!.status === "running");
    await expect(s.start(chat("続けて", { thread: threadOf(first!) }))).rejects.toMatchObject({ status: 409 });
    await manager.cancel(first!.id);
    await finished([first!.id]);
    await s.close();
  });

  it("記録を削除すると、その依頼の会話を閉じる", async () => {
    const agents = fakeAgents(["答え"]);
    const holder: { s?: ConsultService } = {};
    const removing = new TaskManager({ root: dir, title: "t", store: join(dir, ".store2"), env: process.env, gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }), writer: folderWriter(dir), changed: () => undefined, removed: (t) => holder.s?.forget(t) });
    holder.s = new ConsultService({ manager: () => removing, open: agents.open, project: async () => consultProject(ws.project, ws), settings: () => ({ instructions: "", references: [] }) });
    const [t] = await holder.s.start(chat("聞く"));
    await until(() => removing.get(t!.id)!.status === "ready");
    expect(agents.opened[0]!.closed).toBe(false);
    await removing.remove(t!.id);
    expect(agents.opened[0]!.closed).toBe(true);
  });

  it("置いておく会話は、数の上限を超えたら使っていない古いものから閉じ、使わないまま時間が過ぎても閉じる", async () => {
    const { s, opened } = service(["a", "b", "c"], { limits: { live: 2, idle: 40 } });
    await ask(s, chat("1"));
    await ask(s, chat("2"));
    await ask(s, chat("3"));
    expect(opened.map((o) => o.closed)).toEqual([true, false, false]);
    await until(() => opened.every((o) => o.closed));
  });
});

describe("止める、失敗、時間切れ", () => {
  it("止めると、記録は止めたものになり、会話は閉じる", async () => {
    const { s, opened } = service([{ hang: true }]);
    const [t] = await s.start(request());
    await until(() => manager.get(t!.id)!.status === "running");
    expect(manager.get(t!.id)!.consult!.phase).toBe("writing");
    await manager.cancel(t!.id);
    await finished([t!.id]);
    const done = manager.get(t!.id)!;
    expect([done.status, done.error, done.consult!.phase, done.consult!.failure]).toEqual(["cancelled", undefined, undefined, undefined]);
    expect(opened[0]!.closed).toBe(true);
  });

  it("エージェントが失敗したら、理由を記録に残し、断ったら画面が言葉にできる理由にする", async () => {
    const failed = await ask(service([{ reason: "failed", error: "ログインしていません" }]).s, request());
    expect([failed.status, failed.error]).toEqual(["failed", "ログインしていません"]);
    const refused = await ask(service([{ reason: "refused" }]).s, request());
    expect([refused.status, refused.consult!.failure]).toEqual(["failed", { code: "refused" }]);
  });

  it("会話を起こせなければ、失敗として残す", async () => {
    const agents = { open: async () => Promise.reject(new Error("エージェントを起動できません")) };
    const s = new ConsultService({ manager: () => manager, open: agents.open, project: async () => consultProject(ws.project, ws), settings: () => ({ instructions: "", references: [] }) });
    const t = await ask(s, request());
    expect([t.status, t.error]).toEqual(["failed", "エージェントを起動できません"]);
  });

  it("時間を超えたら止めて、時間切れの失敗にする", async () => {
    const { s, opened } = service([{ hang: true }], { limits: { run: 60 } });
    const t = await ask(s, request());
    expect(t.status).toBe("failed");
    expect(t.consult!.failure).toEqual({ code: "timeout" });
    expect(opened[0]!.closed).toBe(true);
  });

  it("校閲の時間が残っていなければ、点検していない案は出さず、時間切れにする", async () => {
    const { s } = service([fence("アカリ「……ふう」"), { hang: true }], { limits: { review: 40 } });
    const t = await ask(s, request());
    expect(t.status).toBe("failed");
    expect(t.consult!.failure).toEqual({ code: "timeout" });
    expect(t.consult!.result).toBeUndefined();
  });
});

describe("エージェントと設定", () => {
  it("選んだ項目を会話に渡し、記録に名前を残す。プロジェクトの指示を前置きに添え、正本の資料を文脈に入れる", async () => {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "world.md"), "天文台は、町のはずれの丘の上にある。");
    const { s, opened } = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")], { settings: { instructions: "台詞は短く。", references: ["docs/world.md"] } });
    const t = await ask(s, request({ picks: [{ def: DEF, options: { model: "m1", effort: "high" }, label: "m1 high" }] }));
    expect(opened[0]).toMatchObject({ agent: "local:fake", options: { model: "m1", effort: "high" } });
    expect(opened[0]!.instructions).toContain("プロジェクトのファイルは読めません");
    expect(opened[0]!.instructions).toContain("## プロジェクトの指示（作者が決めたこのプロジェクトの決まり。最優先で守ってください）\n台詞は短く。");
    expect(opened[0]!.prompts[0]).toContain("## 正本の資料\n### docs/world.md\n天文台は、町のはずれの丘の上にある。");
    expect(t.agent).toMatchObject({ id: "local:fake", options: { model: "m1", effort: "high" }, label: "m1 high" });
  });

  it("周りの行: 前後の行数を決めると、その行数だけを文脈に入れる（0 なら周りを入れない）", async () => {
    const section = (prompt: string, title: string) => prompt.split(`## ${title}\n`)[1]?.split("\n\n## ")[0];
    const L = lines();
    const near = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")]);
    await ask(near.s, request({ around: 2 }));
    expect(section(near.opened[0]!.prompts[0]!, "直前の文脈")).toBe(L.slice(16, 18).join("\n"));
    expect(section(near.opened[0]!.prompts[0]!, "直後の文脈")).toBe(L.slice(20, 22).join("\n"));
    const none = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")]);
    await ask(none.s, request({ around: 0 }));
    expect(none.opened[0]!.prompts[0]).not.toContain("## 直前の文脈");
    expect(none.opened[0]!.prompts[0]).not.toContain("## 直後の文脈");
    // around 未指定時は既定の文字数上限で切り出した広範囲の前後コンテキストを渡す
    const wide = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")]);
    await ask(wide.s, request());
    expect(section(wide.opened[0]!.prompts[0]!, "直前の文脈")).toBe(L.slice(0, 18).join("\n").slice(-6000));
  });

  it("渡す資料を選ぶ: 選びに入っていない資料は渡さない（選びを送らなければ、渡す資料すべて。空なら、資料を渡さない）", async () => {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "a.md"), "資料 A の中身");
    writeFileSync(join(dir, "docs", "b.md"), "資料 B の中身");
    const settings = { instructions: "", references: ["docs/a.md", "docs/b.md"] };
    const all = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")], { settings });
    const t0 = await ask(all.s, request());
    expect(all.opened[0]!.prompts[0]).toContain("資料 A の中身");
    expect(all.opened[0]!.prompts[0]).toContain("資料 B の中身");
    expect(t0.consult!.references).toBe(2);
    const one = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")], { settings });
    const t1 = await ask(one.s, request({ references: ["docs/b.md"] }));
    expect(one.opened[0]!.prompts[0]).not.toContain("資料 A の中身");
    expect(one.opened[0]!.prompts[0]).toContain("資料 B の中身");
    expect(t1.consult!.references).toBe(1);
    // プロジェクト設定に登録されていない参照資料はリクエストで指定されても読み込まない
    const stranger = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")], { settings: { instructions: "", references: ["docs/a.md"] } });
    await ask(stranger.s, request({ references: ["docs/b.md"] }));
    expect(stranger.opened[0]!.prompts[0]).not.toContain("資料 B の中身");
    const nothing = service([fence("アカリ「……ふう」"), fence("アカリ「……ふう」")], { settings });
    const t2 = await ask(nothing.s, request({ references: [] }));
    expect(nothing.opened[0]!.prompts[0]).not.toContain("## 正本の資料");
    expect(t2.consult!.references).toBeUndefined();
  });

  it("並べて相談すると、案ごとに別の記録を同じ組に作る。目隠しなら、組の中の並びを混ぜる", async () => {
    const other: AgentDefinition = { ...DEF, id: "local:other", name: "Other" };
    const { s, opened } = service(["一つ目", "二つ目"]);
    const made = await s.start(chat("比べて", { picks: [PICK, { def: other }], blind: true }));
    expect(made).toHaveLength(2);
    expect(new Set(made.map((t) => t.group)).size).toBe(1);
    expect(made.map((t) => t.blind)).toEqual([true, true]);
    expect(new Set(made.map((t) => t.slot))).toEqual(new Set([0, 1]));
    await finished(made.map((t) => t.id));
    expect(opened.map((o) => o.agent).sort()).toEqual(["local:fake", "local:other"]);
  });

  it("行の範囲なしの相談は、シナリオの行を渡さず、答えの文だけを受け取る（囲みが返っても案にしない。校閲もしない）", async () => {
    const { s, opened } = service([fence("アカリ「……ふう」", "この素材は、夜の場面の背景に合います"), "タイトル画面にも合います"]);
    const t = await ask(s, { mode: "chat", message: "この素材はどこで使えそう？\n\n対象の素材:\n- 素材: backgrounds/hill_dusk.webp", picks: [PICK] });
    expect(isConsult(t)).toBe(true);
    expect([t.status, t.workcopy, t.target, t.error]).toEqual(["ready", null, undefined, undefined]);
    // 行範囲なしの相談は source（対象行情報）を持たない
    expect(t.consult).not.toHaveProperty("source");
    expect(t.consult!.result).toEqual({ kind: "text", text: fence("アカリ「……ふう」", "この素材は、夜の場面の背景に合います"), lim: "", issues: [], warnings: [], review: null });
    // プロンプト送信は 1 回のみ（自動校閲なし）。対象行や前後コンテキストのセクションを省き、プロジェクト全体の話者や素材情報を含める
    expect(opened[0]!.prompts).toHaveLength(1);
    const prompt = opened[0]!.prompts[0]!;
    for (const title of ["対象", "選んだ行（最優先）", "直前の文脈", "直後の文脈"]) expect(prompt).not.toContain(`## ${title}\n`);
    expect(prompt).toContain("## 話者名\n");
    expect(prompt).toContain("## 素材\n");
    expect(prompt).toContain(NO_RANGE_NOTE);
    expect(prompt).toContain("## 相談\nこの素材はどこで使えそう？");
    // ディスクから再読み込みしても相談タスクとして復元される（source が無くても isConsult が true になる）
    const again = new TaskManager({ root: dir, title: "t", store, env: process.env, gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }), writer: folderWriter(dir), changed: () => undefined });
    expect(isConsult(again.get(t.id)!)).toBe(true);
    // 同一スレッドで継続相談を行うと保持中のセッションが再利用される
    const next = await ask(s, { mode: "chat", message: "ほかには？", thread: threadOf(t), picks: [PICK] });
    expect([next.status, next.consult!.result!.text, next.target]).toEqual(["ready", "タイトル画面にも合います", undefined]);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.prompts).toHaveLength(2);
  });

  it("行の範囲を二つ以上選んだ相談は、選んだ行を引用として渡し、答えの文だけを受け取る（案にしない）。記録に対象の並びを残す", async () => {
    const { s, opened } = service([fence("アカリ「案」", "二つの場面を比べました")]);
    const all = lines();
    const targets = [
      { kind: "lines" as const, file: "start", line: 19, to: 20, text: all.slice(18, 20).join("\n") },
      { kind: "lines" as const, file: "start", line: 30, text: all[29]! },
      { kind: "character" as const, id: "akari" },
    ];
    const { file: _f, from: _a, to: _b, ...rest } = chat("この二つの場面で、口調はそろっていますか");
    const t = await ask(s, { ...rest, targets });
    // 複数範囲の相談では編集提案として扱わず、```lim コードブロックが含まれても通常テキスト応答として受け取る
    expect(t.status).toBe("ready");
    expect(t.consult!.source).toBeUndefined();
    expect(t.consult!.result).toMatchObject({ kind: "text", lim: "" });
    // タスク記録には targets 配列と先頭範囲の target（旧版互換用、テキスト本文なし）を保存する
    expect(t.targets).toEqual(targets);
    expect(t.target).toEqual({ file: "start", line: 19, to: 20 });
    // プロンプトには複数範囲である旨の注記と各範囲の見出し付き引用を含め、自動校閲は行わない（送信 1 回のみ）
    expect(opened[0]!.prompts).toHaveLength(1);
    const prompt = opened[0]!.prompts[0]!;
    expect(prompt).toContain(MANY_RANGES_NOTE);
    expect(prompt).not.toContain(NO_RANGE_NOTE);
    expect(prompt).toContain("### scenario/start.lim の 19〜20 行目");
    expect(prompt).toContain("### scenario/start.lim の 30 行目");
    expect(prompt).toContain(`> ${all[18]}`);
    expect(prompt).toContain(`> ${all[29]}`);
  });

  it("自由相談で言語指定なしのコードブロック（画像生成プロンプト等）が返ったときは、シナリオ案にせずテキストのまま返す", async () => {
    const reply = "構図のプロンプトです。\n\n```\nAnime visual novel event CG, 16:9 widescreen.\n```";
    const { s, opened } = service([reply]);
    const t = await ask(s, chat("このシーンの画像生成プロンプトを作って"));
    expect(t.status).toBe("ready");
    expect(t.consult!.result).toMatchObject({ kind: "text", text: reply, lim: "" });
    // 編集提案を生成しないため自動校閲も実行されない
    expect(opened[0]!.prompts).toHaveLength(1);
  });

  it("行の範囲を二つ以上選んだときは、決まった操作を頼めない（400）。file、from、to と並べて、行の範囲を二つ以上は送れない（400）", async () => {
    const { s } = service([]);
    const two = [
      { kind: "lines" as const, file: "start", line: 19 },
      { kind: "lines" as const, file: "start", line: 30 },
    ];
    const { file: _f, from: _a, to: _b, ...action } = request();
    await expect(s.start({ ...action, targets: two })).rejects.toMatchObject({ status: 400, message: CONSULT_NEEDS_LINES });
    await expect(s.start(chat("相談", { targets: two }))).rejects.toMatchObject({ status: 400, message: CONSULT_ONE_RANGE });
    expect(manager.list()).toEqual([]);
  });

  it("行の範囲が一つの相談は、対象の並びがあっても、案にする。並びの行の範囲には、選んだ行の本文を持たせない", async () => {
    const { s } = service([fence("アカリ「……ふう」", "息をつかせます"), fence("アカリ「……ふぅ」", "修正推奨: 表記をそろえました")]);
    const t = await ask(s, request({ targets: [{ kind: "lines", file: "start", line: 19, to: 20, text: "本文" }, { kind: "asset", path: "backgrounds/hill_night.webp" }] }));
    expect(t.consult!.source).toMatchObject({ file: "start", from: 19, to: 20 });
    expect(t.consult!.result!.kind).toBe("lim");
    expect(t.targets).toEqual([{ kind: "lines", file: "start", line: 19, to: 20 }, { kind: "asset", path: "backgrounds/hill_night.webp" }]);
    expect(t.target).toEqual({ file: "start", line: 19, to: 20 });
  });

  it("行の範囲なしでは、決まった操作を頼めない（400）", async () => {
    const { s } = service([]);
    await expect(s.start({ mode: "action", action: "continue", picks: [PICK] })).rejects.toMatchObject({ status: 400, message: CONSULT_NEEDS_LINES });
  });

  it("対象のシナリオが無ければ、頼まない（404）", async () => {
    const { s } = service([]);
    await expect(s.start(request({ file: "nothing" }))).rejects.toMatchObject({ status: 404 });
  });
});

describe("キャラクターに聞く", () => {
  const sou = (message: string, over: Partial<ConsultRequest> = {}, until?: { file: string; line: number }): ConsultRequest => ({ mode: "chat", message, picks: [PICK], character: { id: "ソウ", speakers: ["ソウ"], ...(until ? { until } : {}) }, ...over });

  it("その人物として答えさせ、答えは台詞の並びにする。記録は相談で、キャラクターと聞いた行を持つ", async () => {
    const { s, opened } = service(["ソウ「待つのは得意なんだ」\n\n- 「レンズは毎年みがく」"]);
    const t = await ask(s, sou("この台詞、あなたらしい？", { file: "start", from: 67, to: 67 }, { file: "start", line: 66 }));
    expect([t.status, t.error, t.workcopy]).toEqual(["ready", undefined, null]);
    expect(t.target).toEqual({ file: "start", line: 67 });
    const c = t.consult!;
    expect(c.character).toEqual({ id: "ソウ", speakers: ["ソウ"], name: "ソウ", until: { file: "start", line: 66 } });
    expect(c.source).toEqual({ file: "start", from: 67, to: 67, expect: lines()[66] });
    expect(c.result).toMatchObject({ kind: "text", say: ["待つのは得意なんだ", "レンズは毎年みがく"], text: "「待つのは得意なんだ」\n「レンズは毎年みがく」", lim: "" });
    // システム指示にはキャラクター定義、メモ、指定行までの物語経過を含め、ユーザープロンプトには対象行の本文と質問を載せる
    expect(opened).toHaveLength(1);
    expect(opened[0]!.instructions).toContain("あなたは、ノベルゲームの登場人物「ソウ」です");
    expect(opened[0]!.instructions).toContain("天文台の鍵を預かっている");
    expect(opened[0]!.instructions).toContain("レンズだけは毎年みがいてる");
    expect(opened[0]!.instructions).not.toContain("ちゃんと遠い");
    expect(opened[0]!.prompts[0]).toBe(`## 作者が見せている行（start.lim 67 行）\n${lines()[66]}\n\n## 作者の問い\nこの台詞、あなたらしい？`);
    // 継続質問に備えてセッションはクローズせず保持する
    expect(opened[0]!.closed).toBe(false);
    await s.close();
  });

  it("聞いた行がある問いで ```lim の修正提案を返したら、通常の相談と同じく kind: lim と警告チェックを付ける", async () => {
    const { s } = service(["自分ならこう言うかな。\n\n```lim\nソウ「近く見えるだけさ。手をのばしても、遠い」\n```"]);
    const t = await ask(s, sou("もっと自然に言い換えて", { file: "start", from: 67, to: 67 }, { file: "start", line: 66 }));
    expect(t.status).toBe("ready");
    expect(t.consult?.result).toMatchObject({
      kind: "lim",
      lim: "ソウ「近く見えるだけさ。手をのばしても、遠い」",
      say: ["自分ならこう言うかな。"],
      warnings: [],
    });
    await s.close();
  });

  it("話の範囲の行に届かなければ、会話を起こさずに失敗する（画面が言葉にできる失敗）", async () => {
    writeFileSync(join(dir, "scenario", "lost.lim"), "# lost\nソウ「ここへは、だれも来ない」\n");
    const { s, opened } = service(["答えない"]);
    const t = await ask(s, sou("ここはどこ？", {}, { file: "lost", line: 2 }));
    expect([t.status, t.error, t.consult!.failure]).toEqual(["failed", CHARACTER_UNREACHABLE, { code: "unreachable" }]);
    expect(opened).toHaveLength(0);
    expect(await s.reaches({ file: "lost", line: 2 })).toBe(false);
    expect(await s.reaches({ file: "start", line: 72 })).toBe(true);
  });

  it("答えに台詞が無ければ失敗にする", async () => {
    const { s } = service(["\n  \n"]);
    const t = await ask(s, sou("どう？"));
    expect([t.status, t.error]).toEqual(["failed", CHARACTER_EMPTY_ANSWER]);
    await s.close();
  });

  it("同じ範囲で続けて聞けば置いてある会話を使い、範囲を変えたら会話を起こし直して前のやり取りを添える", async () => {
    const { s, opened } = service(["「一つ目」", "「二つ目」", "「三つ目」"]);
    const first = await ask(s, sou("望遠鏡は好き？", {}, { file: "start", line: 66 }));
    await ask(s, sou("ほかには？", { thread: threadOf(first) }, { file: "start", line: 66 }));
    expect(opened).toHaveLength(1);
    expect(opened[0]!.prompts[1]).toBe("ほかには？");
    // 物語範囲を変更した場合はシステム指示の経過が変わるため新規セッションを開く
    await ask(s, sou("今はどう？", { thread: threadOf(first) }, { file: "start", line: 153 }));
    expect(opened).toHaveLength(2);
    expect(opened[1]!.instructions).toContain("ちゃんと遠い");
    expect(opened[1]!.prompts[0]).toContain("## これまでのやり取り\n作者: 望遠鏡は好き？\nソウ: 「一つ目」\n作者: ほかには？\nソウ: 「二つ目」");
    await s.close();
  });

  it("置いたあとにシナリオが変わったら、範囲までの話が変わったときだけ会話を起こし直す", async () => {
    const { s, opened } = service(["「一つ目」", "「二つ目」", "「三つ目」"]);
    const first = await ask(s, sou("望遠鏡は好き？", {}, { file: "start", line: 66 }));
    const edit = (from: string, to: string) => {
      const f = ws.fileText("start");
      expect(f.text).toContain(from);
      ws.write("start", f.text.replace(from, to), f.hash, false);
    };
    // 指定範囲より後ろのシナリオを編集しても経過は変わらないため、既存セッションを再利用する
    edit("同じことを言い続けてくれるのは", "同じことを言ってくれるのは");
    await ask(s, sou("ほかには？", { thread: threadOf(first) }, { file: "start", line: 66 }));
    expect(opened).toHaveLength(1);
    // 指定範囲より前のシナリオを編集した場合は経過が変わるため、セッションを再作成する
    edit("レンズだけは毎年みがいてる", "レンズだけは毎晩みがいてる");
    await ask(s, sou("もう一度", { thread: threadOf(first) }, { file: "start", line: 66 }));
    expect(opened).toHaveLength(2);
    expect(opened[0]!.closed).toBe(true);
    expect(opened[1]!.instructions).toContain("レンズだけは毎晩みがいてる");
    expect(opened[1]!.prompts[0]).toContain("## これまでのやり取り");
    await s.close();
  });

  it("話の範囲が無ければ、台詞とメモだけ。cast.json に無いキャラクターと、問いの無い頼みは断る", async () => {
    const { s, opened } = service(["「こんばんは」"]);
    const t = await ask(s, sou("あなたは誰？"));
    expect(t.consult!.character).toEqual({ id: "ソウ", speakers: ["ソウ"], name: "ソウ" });
    expect(opened[0]!.instructions).not.toContain("## これまでの話");
    expect(opened[0]!.instructions).toContain("ソウ「この扉は、閉めないでおくよ」".slice(3, -1));
    await expect(s.start({ ...sou("だれ？"), character: { id: "いない人", speakers: [] } })).rejects.toMatchObject({ status: 400 });
    await expect(s.start({ ...sou(""), message: "" })).rejects.toMatchObject({ status: 400 });
    await s.close();
  });

  it("要求の形: キャラクターは自由な相談だけ。話者名は 8 つまで。話の範囲はシナリオの行", () => {
    const body = { mode: "chat", message: "どう？", agents: ["a"], character: { id: "ソウ", speakers: ["ソウ", "ソウ", 3, ...Array.from({ length: 10 }, (_, i) => `n${i}`)], until: { file: "start", line: 66 } } };
    expect(parseConsultRequest(body).character).toEqual({ id: "ソウ", speakers: ["ソウ", "n0", "n1", "n2", "n3", "n4", "n5", "n6"], until: { file: "start", line: 66 } });
    expect(() => parseConsultRequest({ ...body, mode: "action", action: "polish", file: "start", from: 1, to: 1 })).toThrow();
    expect(() => parseConsultRequest({ ...body, character: { id: "" } })).toThrow();
    expect(() => parseConsultRequest({ ...body, character: { id: "ソウ", until: { file: "../x", line: 1 } } })).toThrow();
    expect(() => parseConsultRequest({ ...body, character: { id: "ソウ", until: { file: "start", line: 0 } } })).toThrow();
    // キャラクター相談では匿名比較モード（blind）を常に無効化する
    expect(parseConsultRequest({ ...body, agents: ["a", "b"], blind: true }).blind).toBe(false);
    expect(parseCharacterReach({ file: "start", line: 3 })).toEqual({ file: "start", line: 3 });
    expect(() => parseCharacterReach({ file: "start" })).toThrow();
  });
});

describe("記録", () => {
  it("相談の記録は、置き場から読み直しても同じで、古い版の記録の読み方でも読める", async () => {
    const { s } = service([fence("アカリ「……ふう」"), fence("アカリ「……ふぅ」")]);
    const t = await ask(s, request());
    const again = new TaskManager({ root: dir, title: "t", store, env: process.env, gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }), writer: folderWriter(dir), changed: () => undefined });
    expect(again.get(t.id)).toEqual(t);
    expect(readdirSync(join(store, "tasks")).filter((f) => f.endsWith(".json"))).toEqual([`${t.id}.json`]);
    expect(existsSync(join(store, "work"))).toBe(false);
  });
});
