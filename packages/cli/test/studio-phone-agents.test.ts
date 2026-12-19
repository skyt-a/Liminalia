import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STUDIO_API } from "@liminalia/studio/protocol";
import type { AgentEvent, TaskRecord } from "@liminalia/editor/agent-types";

/**
 * LAN 共有プロキシ経由で Studio に接続したモバイル端末向けの AI エージェント API テスト（docs/design/ai-mode.md 第 21 章）。
 * 開発サーバーのオリジンゲート（origin-split.ts）は、ローカルからの x-liminalia-lan-proxy: 1 付きリクエストを LAN 共有経由のモバイル端末として扱う。
 * 実際の lim studio とモックエージェントを用い、以下の制約を検証する:
 * - モバイル向けに公開されたエンドポイント（承認応答、差分確認、反映、破棄、中断）が利用できること
 * - ローカルコマンドを起動するエンドポイントがブロックされること
 * - ハンドラー内の制約（コマンド実行承認の拒否、シナリオ以外の反映抑止、当該タスクの変更ファイル以外の差分取得拒否）が機能すること
 * - PC の Studio（プロキシヘッダーなし）からは従来どおり全 API を利用できること
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures");

type Reply = { status: number; body: any };

describe("つないだスマホから使える AI の口", { timeout: 300_000 }, () => {
  let work: string;
  let root: string;
  let server: ChildProcess;
  let studio: string;
  let localAgents: string;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-phone-agents-"));
    root = join(work, "game");
    cpSync(TEMPLATE, root, { recursive: true });
    localAgents = JSON.stringify({
      agents: [
        // プロンプトの指定に応じて要求する承認種別を切り替えるモック ACP エージェント
        { id: "local:approvals", name: "Approvals", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-phone.mjs")] },
        { id: "local:cli", name: "CLI", protocol: "cli", command: process.execPath, args: ["--version"] },
        { id: "local:consult", name: "Consult", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-consult.mjs")] },
      ],
    });
    writeFileSync(join(work, "agents.json"), localAgents);
    // 作業コピー内の読み取りはデフォルトで自動許可される。モバイル端末からの読み取り承認応答を検証するため、
    // このモックエージェントには作業コピー内の読み取りも毎回確認する設定を .liminalia/studio.json に書き込む
    mkdirSync(join(root, ".liminalia"), { recursive: true });
    writeFileSync(
      join(root, ".liminalia", "studio.json"),
      JSON.stringify({ aiApprovalRules: [{ id: "ask-read", kind: "read", key: "workcopy", label: "作業コピーの中の読み取り", action: "ask", origin: "agent", agent: "local:approvals", created: "2026-11-29T00:00:00.000Z" }] }),
    );
    server = spawn(process.execPath, [LIM, "studio", root, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_AGENT_STORE: join(work, "store") } });
    studio = await new Promise<string>((done, fail) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const s = /Studio: (\S+)/.exec(out);
        if (s) done(new URL(s[1]!).origin);
      });
      server.on("exit", (code) => fail(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
  }, 120_000);
  afterAll(() => {
    server?.kill();
    rmSync(work, { recursive: true, force: true });
  });

  /** Studio API へリクエストを送る。via === "phone" の場合は LAN 共有プロキシ（lan.ts）が付与する x-liminalia-lan-proxy ヘッダーを付ける。 */
  const send = async (via: "mac" | "phone", method: string, path: string, body?: unknown): Promise<Reply> => {
    const r = await fetch(`${studio}${STUDIO_API}${path}`, {
      method,
      headers: { Origin: studio, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(via === "phone" ? { "x-liminalia-lan-proxy": "1" } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    try {
      return { status: r.status, body: JSON.parse(text) };
    } catch {
      // JSON 以外のレスポンス（オリジンゲートのプレーンテキスト拒否応答など）は文字列のまま返す
      return { status: r.status, body: text };
    }
  };
  const mac = (method: string, path: string, body?: unknown) => send("mac", method, path, body);
  const phone = (method: string, path: string, body?: unknown) => send("phone", method, path, body);

  /** PC 側から毎回承認を求める設定（approvals: "ask"）でタスクを開始するヘルパー。 */
  const start = async (prompt: string): Promise<TaskRecord> => {
    const r = await mac("POST", "/agents/tasks", { prompt, agents: [{ id: "local:approvals", options: { approvals: "ask" } }] });
    expect(r.status).toBe(200);
    return r.body.tasks[0] as TaskRecord;
  };
  /** モバイル向けタスク一覧 API をポーリングし、指定タスクが条件を満たすまで待機する。 */
  const waitFor = async (id: string, ok: (t: TaskRecord) => boolean): Promise<TaskRecord> => {
    for (let i = 0; i < 600; i++) {
      const t = ((await phone("GET", "/agents/phone/tasks")).body.tasks as TaskRecord[] | undefined)?.find((x) => x.id === id);
      if (t && ok(t)) return t;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("待ちきれません");
  };
  const asking = (t: TaskRecord) => t.status === "waiting";
  const approvalOf = (t: TaskRecord) => t.events.find((e): e is Extract<AgentEvent, { type: "approval" }> => e.type === "approval")!;
  const startLim = () => readFileSync(join(root, "scenario", "start.lim"), "utf8");

  it("中継からは依頼開始時の全自動許可を断り、共通の口でも今回の台本だけを許可して戻せる", async () => {
    const prompt = "種類: edit 選択肢: always 設定も 足す: 中継で追加。";
    const id = "local:approvals";
    const current = (await mac("GET", "/studio-state")).body;
    const updated = await phone("PUT", "/studio-state", { state: { ...current, aiApprovalDefault: "all", aiApprovalRules: [] } });
    expect(updated.status).toBe(200);
    expect(updated.body.aiApprovalDefault).toBe(current.aiApprovalDefault);
    expect(updated.body.aiApprovalRules).toEqual(current.aiApprovalRules);
    expect((await phone("POST", "/agents/tasks", { prompt, agents: ["local:cli"] })).status).toBe(403);
    const refused = await phone("POST", "/agents/tasks", { prompt, agents: [id, { id, options: { approvals: "all" } }] });
    expect(refused.status).toBe(403);
    expect((await phone("GET", "/agents/phone/tasks")).body.tasks).toEqual([]);
    const started = await phone("POST", "/agents/tasks", { prompt, agents: [id] });
    const task = await waitFor(started.body.tasks[0].id, asking);
    expect(task.agent.options?.approvals).toBe("ask");
    const args = { id: task.id, action: "answer", approval: approvalOf(task).id, option: "ok" };
    expect((await phone("POST", "/agents/task", { ...args, option: "always" })).status).toBe(403);
    expect((await phone("POST", "/agents/task", { ...args, remember: "request" })).status).toBe(403);
    expect((await phone("POST", "/agents/task", args)).status).toBe(200);
    const ready = await waitFor(task.id, (t) => t.status === "ready");
    const before = startLim();
    const config = readFileSync(join(root, "liminalia.json"), "utf8");
    const result = await phone("POST", "/agents/task", { id: task.id, action: "adopt", stamp: ready.updated });
    expect(result.body.task.adopted.written).toEqual(["scenario/start.lim"]);
    expect(startLim()).toContain("中継で追加。");
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toBe(config);
    expect((await phone("POST", "/agents/adopt/undo", { id: task.id, undo: result.body.undo })).status).toBe(200);
    expect(startLim()).toBe(before);
    const reopened = await waitFor(task.id, (t) => t.status === "ready");
    const pc = await mac("POST", "/agents/task", { id: task.id, action: "adopt", stamp: reopened.updated });
    expect((await phone("POST", "/agents/adopt/undo", { id: task.id, undo: pc.body.undo })).status).toBe(403);
    expect((await mac("POST", "/agents/adopt/undo", { id: task.id, undo: pc.body.undo })).status).toBe(200);
    await mac("POST", "/agents/task", { id: task.id, action: "remove" });
  });

  it("スマホに通す口は許可表で決まる。手元のコマンドを起動する口と、ほかの AI の口は、断られて何も起こらない", async () => {
    // 許可エンドポイント: タスク一覧はタスク記録のみを返し、エージェント定義やローカルコマンドのパスは含めない
    const list = await phone("GET", "/agents/phone/tasks");
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ enabled: true, tasks: [] });
    expect(Object.keys(list.body).sort()).toEqual(["enabled", "scenario", "tasks"]);
    // 許可エンドポイントはオリジンゲートを通過し、パラメータ不足時はハンドラー内で 400 を返す
    expect((await phone("POST", "/agents/phone/answer", {})).status).toBe(400);
    expect((await phone("GET", "/agents/phone/diff")).status).toBe(400);

    const closed: [string, string, unknown?][] = [
      ["GET", "/agents/draft?id=x&file=start"],
      ["GET", "/agents/draft-image?id=x&path=backgrounds/a.png"],
      ["POST", "/agents/play", { id: "x", file: "start" }],
      ["GET", "/agents/map?id=x"],
      ["GET", "/agents/character-knowledge"],
      ["POST", "/agents/character-knowledge", {}],
      ["GET", "/agents/pauses"],
      ["POST", "/agents/resume", { id: "local:approvals", revision: "0".repeat(64) }],
      ["POST", "/agents/local", { name: "evil", protocol: "cli", command: "/bin/sh", args: ["-c", "echo x"] }],
      // AI 設定画面用のエンドポイント（モバイル UI では非公開）
      ["POST", "/agents/local/remove", { id: "local:approvals" }],
      ["GET", "/agents/preface?kind=task"],
      ["GET", "/agents/reference-info?paths=docs"],
      // 定期実行、アセット変更、計画実行のエンドポイント（モバイル UI では非公開で、エージェント起動を伴う）
      ["GET", "/agents/routines"],
      ["POST", "/agents/routines/run", { id: "x", trigger: "manual" }],
      ["POST", "/agents/routines/ignore", { finding: "x", ignore: true }],
      ["GET", "/agents/assets?id=x"],
      ["GET", "/agents/assets/file?id=x&path=backgrounds/a.png"],
      ["POST", "/agents/assets/adopt", { id: "x", items: [], scenario: true }],
      ["POST", "/agents/assets/restore", { id: "x", path: "backgrounds/a.png" }],
      ["POST", "/agents/plan", { prompt: "x", agent: "local:approvals" }],
      ["POST", "/agents/plan/update", { id: "x" }],
      ["POST", "/agents/plan/start", { id: "x" }],
      ["POST", "/agents/plan/stop", { id: "x" }],
      // 許可パスであっても、HTTP メソッド違い、末尾スラッシュ付き、前方一致のみの別パス、未定義パスはすべて拒否する
      ["POST", "/agents/phone/tasks", {}],
      ["GET", "/agents/phone/answer"],
      ["GET", "/agents/phone/tasks/"],
      ["POST", "/agents/phone/answer/", { id: "x", approval: "a1", option: "ok" }],
      ["GET", "/agents/phone"],
      ["GET", "/agents/phone/unknown"],
      ["GET", "/agents/new-route"],
    ];
    for (const [method, path, body] of closed) expect((await phone(method, path, body)).status, `${method} ${path}`).toBe(403);

    // 拒否されたリクエストによって副作用が発生していないことを確認する（タスク未起動、エージェント未追加、設定ファイル未変更）
    const after = await mac("GET", "/agents");
    expect(after.status).toBe(200);
    expect(after.body.tasks).toEqual([]);
    expect((after.body.agents as { id: string }[]).some((a) => a.id.includes("evil"))).toBe(false);
    expect(readFileSync(join(work, "agents.json"), "utf8")).toBe(localAgents);
    // PC の Studio（プロキシヘッダーなし）からは従来どおり利用できる
    expect((await mac("GET", "/agents/options?id=local:approvals")).status).toBe(200);
  });

  it("編集の承認はスマホで答えられる。以後は尋ねない許可と知らない答えは選べない。変更を確認し、シナリオだけを反映する", async () => {
    const task = await start("種類: edit 選択肢: always 足す: 編集の承認で足した行。");
    const waiting = await waitFor(task.id, asking);
    const ask = approvalOf(waiting);
    expect(ask.kind).toBe("edit");
    for (const option of ["always", "nothing", ""]) {
      const r = await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option });
      expect([option, r.status]).toEqual([option, 403]);
    }
    // 承認 ID が一致しない場合は未回答のまま 409 で拒否する
    expect((await phone("POST", "/agents/phone/answer", { id: task.id, approval: "a999", option: "ok" })).status).toBe(409);
    expect((await phone("GET", "/agents/phone/tasks")).body.tasks.find((t: TaskRecord) => t.id === task.id).status).toBe("waiting");

    expect((await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option: "ok" })).status).toBe(200);
    const ready = await waitFor(task.id, (t) => t.status === "ready");
    expect(ready.changes.map((c) => c.path)).toEqual(["scenario/start.lim"]);
    // 回答済みの承認リクエストには再度回答できない（409）
    expect((await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option: "ok" })).status).toBe(409);

    // 差分取得: 当該タスクの変更一覧に含まれるファイルのみ取得できる（PC 向け API はプロジェクト内の任意ファイルを取得可能）
    const diff = await phone("GET", `/agents/phone/diff?id=${task.id}&path=scenario/start.lim`);
    expect(diff.status).toBe(200);
    expect(diff.body.theirs).toContain("編集の承認で足した行。");
    expect(diff.body.mine).not.toContain("編集の承認で足した行。");
    for (const path of ["liminalia.json", "cast.json", ".env", "../outside.txt", "scenario/../liminalia.json", "scenario/start.lim/../../liminalia.json"]) {
      expect([path, (await phone("GET", `/agents/phone/diff?id=${task.id}&path=${encodeURIComponent(path)}`)).status]).toEqual([path, 404]);
    }
    expect((await phone("GET", "/agents/phone/diff?id=nothing&path=scenario/start.lim")).status).toBe(404);
    expect((await mac("GET", `/agents/diff?id=${task.id}&path=liminalia.json`)).status).toBe(200);

    // 反映: シナリオファイルのみ対象。リクエストボディで paths を指定してもサーバー側でフィルタし、liminalia.json 等は反映しない
    const before = readFileSync(join(root, "liminalia.json"), "utf8");
    const previous = startLim();
    const adopted = await phone("POST", "/agents/phone/adopt", { id: task.id, stamp: ready.updated, paths: ["liminalia.json"] });
    expect(adopted.status).toBe(200);
    expect(adopted.body.task).toMatchObject({ status: "adopted", adopted: { written: ["scenario/start.lim"], conflicts: [] } });
    expect(startLim()).toContain("編集の承認で足した行。");
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toBe(before);
    // 反映は Studio の書き込みとして履歴にスナップショットが残るため履歴から復元できる（server/undo-routes.ts 参照）。レスポンスに ⌘Z 用の undo ID は付かない
    const history = (await mac("GET", "/history?file=start")).body as { id: string }[];
    expect(history.length).toBeGreaterThan(0);
    expect((await mac("GET", `/history/item?file=start&id=${history[0]!.id}`)).body.text).toBe(previous);
    expect(adopted.body).not.toHaveProperty("undo");
    // 反映完了後は再度反映できない（409）
    expect((await phone("POST", "/agents/phone/adopt", { id: task.id })).status).toBe(409);
  });

  it("コマンドの承認は、スマホからは許可も断るも答えられない。Mac では答えられる", async () => {
    const task = await start("種類: execute 足す: コマンドの承認で足した行。");
    const ask = approvalOf(await waitFor(task.id, asking));
    expect(ask.kind).toBe("command");
    for (const option of ["ok", "no"]) {
      const r = await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option });
      expect([option, r.status]).toEqual([option, 403]);
      expect(JSON.stringify(r.body)).toContain("Mac で回答してください");
    }
    // LAN 中継経由では POST /agents/task の set-approval で「すべて自動許可」に切り替えることもできない
    for (const option of ["ok", "no"]) {
      expect((await phone("POST", "/agents/task", { id: task.id, action: "answer", approval: ask.id, option })).status).toBe(403);
    }
    const setApprovalFromPhone = await phone("POST", "/agents/task", { id: task.id, action: "set-approval", approvalLevel: "all" });
    expect(setApprovalFromPhone.status).toBe(403);
    // UI 側の無効化だけでなくサーバー側で拒否されるため、承認待ち状態が維持されファイルも変更されない
    const still = (await phone("GET", "/agents/phone/tasks")).body.tasks.find((t: TaskRecord) => t.id === task.id) as TaskRecord;
    expect(still.status).toBe("waiting");
    expect(startLim()).not.toContain("コマンドの承認で足した行。");
    expect((await phone("POST", "/agents/task", { id: task.id, action: "follow-up", text: "続けて" })).status).toBe(403);
    // PC（Mac）からは承認に回答できる
    expect((await mac("POST", "/agents/task", { id: task.id, action: "answer", approval: ask.id, option: "ok" })).status).toBe(200);
    const ready = await waitFor(task.id, (t) => t.status === "ready");
    expect(ready.changes.map((c) => c.path)).toEqual(["scenario/start.lim"]);
    // モバイル端末から提案を破棄できる（作業コピーを削除し、タスク記録は残す）
    const discarded = await phone("POST", "/agents/phone/discard", { id: task.id });
    expect(discarded.status).toBe(200);
    expect(discarded.body.task).toMatchObject({ status: "discarded", workcopy: null });
    expect(startLim()).not.toContain("コマンドの承認で足した行。");
  });

  it("作業コピーの中のファイルの読み取りの承認は、スマホで答えられる（断る）", async () => {
    const task = await start("種類: read 足す: 道具の承認で足した行。");
    const ask = approvalOf(await waitFor(task.id, asking));
    expect(ask).toMatchObject({ kind: "read", paths: [expect.stringMatching(/assets\/backgrounds\/morning\.png$/)] });
    expect((await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option: "no" })).status).toBe(200);
    // 承認を拒否したため書き込みは行われず、変更なしでタスクが完了する
    const done = await waitFor(task.id, (t) => t.status === "ready");
    expect(done.changes).toEqual([]);
    expect(startLim()).not.toContain("道具の承認で足した行。");
    // 変更ファイルがないタスクは反映できない（409）
    expect((await phone("POST", "/agents/phone/adopt", { id: task.id })).status).toBe(409);
    expect((await phone("POST", "/agents/phone/discard", { id: task.id })).status).toBe(200);
  });

  /**
   * モバイル端末から回答できる承認リクエストの条件:
   * - 対象ファイルパスが構造化データとして含まれており、すべて作業コピー配下であること（編集系はさらに scenario/*.lim のみ）
   * - 種別は ACP のツール種別に基づく（read / search → read、edit / delete / move → edit、execute → command、その他 → tool）
   * 条件を満たさない承認は API を直接叩いても 403 となり、承認待ちのままファイルは変更されない。
   */
  const APPROVALS: { prompt: string; kind: string; phone: boolean }[] = [
    // 編集（edit）: 作業コピー内の scenario/*.lim のみ許可
    { prompt: "種類: edit", kind: "edit", phone: true },
    { prompt: "種類: edit パス: scenario/part1/new.lim", kind: "edit", phone: true },
    { prompt: "種類: delete", kind: "edit", phone: true },
    { prompt: "種類: edit パス: liminalia.json", kind: "edit", phone: false },
    { prompt: "種類: edit パス: cast.json", kind: "edit", phone: false },
    { prompt: "種類: edit パス: plugins/x/commands.js", kind: "edit", phone: false },
    { prompt: "種類: edit パス: ui/title.html", kind: "edit", phone: false },
    { prompt: "種類: edit パス: assets/backgrounds/a.png", kind: "edit", phone: false },
    { prompt: "種類: edit パス: scenario/notes.txt", kind: "edit", phone: false },
    { prompt: "種類: edit パス: /tmp/outside.lim", kind: "edit", phone: false },
    { prompt: "種類: edit パス: ../outside.lim", kind: "edit", phone: false },
    { prompt: "種類: edit パス: scenario/start.lim パス: liminalia.json", kind: "edit", phone: false },
    { prompt: "種類: edit 場所なし", kind: "edit", phone: false },
    // 読み取り（read）: 作業コピー内のファイルのみ許可
    { prompt: "種類: read", kind: "read", phone: true },
    { prompt: "種類: search", kind: "read", phone: true },
    { prompt: "種類: read パス: liminalia.json", kind: "read", phone: true },
    { prompt: "種類: read パス: /etc/hosts", kind: "read", phone: false },
    { prompt: "種類: read パス: /Users/someone/.ssh/id_ed25519", kind: "read", phone: false },
    { prompt: "種類: read パス: assets/a.png パス: /etc/hosts", kind: "read", phone: false },
    { prompt: "種類: read 場所なし", kind: "read", phone: false },
    // その他のツール（fetch / think / モード切替 / 未知の種別）およびコマンド実行は、対象パスが作業コピー内でも拒否する
    { prompt: "種類: fetch パス: assets/a.png", kind: "tool", phone: false },
    { prompt: "種類: other パス: scenario/start.lim", kind: "tool", phone: false },
    { prompt: "種類: think", kind: "tool", phone: false },
    { prompt: "種類: switch_mode", kind: "tool", phone: false },
    { prompt: "種類: somethingnew パス: scenario/start.lim", kind: "tool", phone: false },
    { prompt: "種類: execute パス: scenario/start.lim", kind: "command", phone: false },
  ];

  it("答えてよい承認は、触るファイルが作業コピーの中にあるものだけ。編集はシナリオの .lim だけ。ほかは、スマホからは断られる", async () => {
    const before = [startLim(), readFileSync(join(root, "liminalia.json"), "utf8")];
    for (let i = 0; i < APPROVALS.length; i += 6) {
      const batch = APPROVALS.slice(i, i + 6);
      // 同一エージェントへの依頼は順次実行されるため、承認待ちに到達したタスクから回答して実行枠を解放する
      await Promise.all(batch.map(async (a) => {
        const task = await start(a.prompt);
        const ask = approvalOf(await waitFor(task.id, asking));
        // タスク記録に保存される承認種別（UI の承認ダイアログが出し分けに使う）
        expect([a.prompt, ask.kind]).toEqual([a.prompt, a.kind]);
        const r = await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option: "no" });
        expect([a.prompt, r.status]).toEqual([a.prompt, a.phone ? 200 : 403]);
        if (!a.phone) expect(JSON.stringify(r.body), a.prompt).toContain("Mac で回答してください");
        // 403 で拒否されたタスクは承認待ち（waiting）のまま残り、回答が通ったタスク（option: "no"）は完了（ready）になる
        const t = await waitFor(task.id, (x) => (a.phone ? x.status === "ready" : x.status === "waiting"));
        expect([a.prompt, t.status]).toEqual([a.prompt, a.phone ? "ready" : "waiting"]);
        // 後始末として未完了タスクをキャンセルし、記録を削除する
        if (!a.phone) await mac("POST", "/agents/task", { id: t.id, action: "cancel" });
        await waitFor(t.id, (x) => x.status !== "waiting");
        expect((await mac("POST", "/agents/task", { id: t.id, action: "remove" })).status).toBe(200);
      }));
    }
    // いずれも承認を拒否またはブロックしたため、プロジェクトのファイルは一切変更されていない
    expect([startLim(), readFileSync(join(root, "liminalia.json"), "utf8")]).toEqual(before);
  });

  it("計画の親と子には、承認への答えのほかの操作を開かない（止める、反映、破棄は、スマホでは 409。Mac では使える）", async () => {
    // 計画タスクは PC の Studio から開始する（親エージェントがサブタスクに分割。モバイル端末からは開始不可）
    const made = await mac("POST", "/agents/plan", { prompt: "全シーンの表記をそろえる", agent: "local:consult" });
    expect(made.status).toBe(200);
    const parentId = made.body.task.id as string;
    const review = await waitFor(parentId, (t) => t.plan?.phase === "review");
    const thread = review.thread ?? review.group;
    const phoneOps = async (id: string) => {
      const out: Record<string, number> = {};
      for (const act of ["cancel", "adopt", "discard"]) out[act] = (await phone("POST", `/agents/phone/${act}`, { id })).status;
      return out;
    };
    // レビュー待ちの親タスク（サブタスク未実行）は、モバイル端末から中断・反映・破棄のいずれも実行できない（409）
    expect(await phoneOps(parentId)).toEqual({ cancel: 409, adopt: 409, discard: 409 });
    // PC 側からサブタスクを開始する。実行中・完了後の親タスクおよび各サブタスクも同様にモバイルからの操作は 409 になる
    expect((await mac("POST", "/agents/plan/start", { id: parentId })).status).toBe(200);
    const settled = await waitFor(parentId, (t) => !["planning", "review", "running", "merging"].includes(t.plan?.phase ?? ""));
    const children = ((await phone("GET", "/agents/phone/tasks")).body.tasks as TaskRecord[]).filter((t) => t.id !== parentId && (t.thread ?? t.group) === thread && t.group === settled.plan?.group);
    expect(children.length).toBeGreaterThan(0);
    expect(await phoneOps(parentId)).toEqual({ cancel: 409, adopt: 409, discard: 409 });
    for (const c of children) expect(await phoneOps(c.id), c.id).toEqual({ cancel: 409, adopt: 409, discard: 409 });
    // 拒否された操作による副作用はなく、親とサブタスクの記録はそのまま維持される
    const after = ((await phone("GET", "/agents/phone/tasks")).body.tasks as TaskRecord[]).filter((t) => (t.thread ?? t.group) === thread);
    expect(after.length).toBe(children.length + 1);
    // PC からは親タスクを破棄でき、サブタスクもまとめて破棄される
    expect((await mac("POST", "/agents/task", { id: parentId, action: "discard" })).status).toBe(200);
    expect(((await phone("GET", "/agents/phone/tasks")).body.tasks as TaskRecord[]).find((t) => t.id === parentId)?.status).toBe("discarded");
  });

  it("設定など、シナリオのほかの変更は、スマホでは反映しない。確認待ちのまま残り、Mac で反映する", async () => {
    const task = await start("種類: edit 設定も 足す: 設定と一緒に足した行。");
    const ask = approvalOf(await waitFor(task.id, asking));
    expect((await phone("POST", "/agents/phone/answer", { id: task.id, approval: ask.id, option: "ok" })).status).toBe(200);
    const ready = await waitFor(task.id, (t) => t.status === "ready");
    expect(ready.changes.map((c) => c.path).sort()).toEqual(["liminalia.json", "scenario/start.lim"]);
    const config = readFileSync(join(root, "liminalia.json"), "utf8");

    const unsafe = await phone("POST", "/agents/task", { id: task.id, action: "adopt", paths: ["liminalia.json"] });
    expect(unsafe.status).toBe(403);
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toBe(config);
    const adopted = await phone("POST", "/agents/phone/adopt", { id: task.id, stamp: ready.updated, paths: ["liminalia.json", "scenario/start.lim"] });
    expect(adopted.status).toBe(200);
    expect(adopted.body.task.status).toBe("ready");
    expect(adopted.body.task.adopted).toMatchObject({ written: ["scenario/start.lim"], conflicts: [] });
    expect(startLim()).toContain("設定と一緒に足した行。");
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toBe(config);
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).not.toContain("スマホで反映してはいけない題名");

    // モバイル端末で反映可能なシナリオ変更は反映済みのため再実行は 409 になり、残りの設定変更は PC から反映できる
    expect((await phone("POST", "/agents/phone/adopt", { id: task.id })).status).toBe(409);
    expect((await mac("POST", "/agents/task", { id: task.id, action: "adopt", stamp: adopted.body.task.updated })).body.task.status).toBe("adopted");
    expect(readFileSync(join(root, "liminalia.json"), "utf8")).toContain("スマホで反映してはいけない題名");
  });

  it("動いている仕事は止められる。止めたあとに止めることと、動いていない仕事への操作は断る", async () => {
    const task = await start("種類: execute 足す: 止めた仕事の行。");
    await waitFor(task.id, asking);
    // 実行中のタスクは直接破棄・反映できず（409）、先に中断（cancel）する必要がある
    expect((await phone("POST", "/agents/phone/discard", { id: task.id })).status).toBe(409);
    expect((await phone("POST", "/agents/phone/adopt", { id: task.id })).status).toBe(409);
    const stopped = await phone("POST", "/agents/phone/cancel", { id: task.id });
    expect(stopped.status).toBe(200);
    const done = await waitFor(task.id, (t) => t.status === "cancelled");
    expect(done.changes).toEqual([]);
    expect((await phone("POST", "/agents/phone/cancel", { id: task.id })).status).toBe(409);
    expect((await phone("POST", "/agents/phone/answer", { id: task.id, approval: "a1", option: "ok" })).status).toBe(409);
    expect((await phone("POST", "/agents/phone/cancel", { id: "nothing" })).status).toBe(404);
    expect((await phone("POST", "/agents/phone/discard", { id: task.id })).body.task.status).toBe("discarded");
    expect(startLim()).not.toContain("止めた仕事の行。");
  });

  it("相談の記録は、一覧で読めるが、スマホからは反映も破棄もできない", async () => {
    const r = await mac("POST", "/agents/consult", { mode: "action", action: "continue", file: "start", from: 23, to: 24, agents: [{ id: "local:consult" }] });
    expect(r.status).toBe(200);
    const id = (r.body.tasks as TaskRecord[])[0]!.id;
    const ready = await waitFor(id, (t) => t.status === "ready" || t.status === "failed");
    expect(ready).toMatchObject({ status: "ready", stage: "consult" });
    expect((await phone("POST", "/agents/phone/adopt", { id })).status).toBe(409);
    expect((await phone("POST", "/agents/phone/discard", { id })).status).toBe(409);
    expect((await phone("POST", "/agents/phone/cancel", { id })).status).toBe(409);
    expect((await mac("POST", "/agents/task", { id, action: "remove" })).status).toBe(200);
  });
});
