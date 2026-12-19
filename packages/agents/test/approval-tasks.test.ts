import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderWriter, TaskManager, threadOf, type AgentDefinition, type ApprovalRule, type TaskRecord } from "../src/index.ts";

/**
 * 承認ルール（TaskManager の autoAnswer および answer の remember 指定）をモック ACP エージェント（fixtures/fake-acp-approvals.mjs）で検証するテスト。
 * テスト定義のバッチごとに権限リクエストを同時送信し、応答結果を `answers=名前:選択値` 形式で返却させる。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FIX = resolve(import.meta.dirname, "fixtures");

type Ask = { options?: { optionId: string; kind: string; name: string }[]; name: string; kind?: string; title: string; locations?: string[]; rawInput?: Record<string, unknown>; content?: unknown[] };

let work: string;
let root: string;
let n = 0;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-approvals-"));
  root = join(work, "game");
  cpSync(TEMPLATE, root, { recursive: true });
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

/** 権限リクエスト計画を実行するモックエージェント定義を生成する。 */
function agent(plan: Ask[][], extra: Partial<AgentDefinition> = {}): AgentDefinition {
  const file = join(work, `plan-${++n}.json`);
  writeFileSync(file, JSON.stringify(plan));
  return { id: "acp", name: "Antigravity", protocol: "acp", command: process.execPath, args: [join(FIX, "fake-acp-approvals.mjs"), file], source: "local", ...extra };
}

function manager(rules: ApprovalRule[] = []) {
  return new TaskManager({
    root,
    title: "テスト",
    store: join(work, "store"),
    env: process.env,
    mcp: () => ({ name: "liminalia", command: process.execPath, args: [], env: {} }),
    gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }),
    writer: folderWriter(root),
    changed: () => undefined,
    approvalRules: (id) => rules.filter((r) => r.agent === id),
  });
}

async function until(m: TaskManager, id: string, ok: (t: TaskRecord) => boolean, ms = 20_000): Promise<TaskRecord> {
  const end = Date.now() + ms;
  for (;;) {
    const t = m.get(id)!;
    if (ok(t)) return t;
    if (Date.now() > end) throw new Error(`待ちきれません: ${t.status} ${t.error ?? ""} ${JSON.stringify(t.events.slice(-3))}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

const asks = (t: TaskRecord) => t.events.filter((e) => e.type === "approval") as Extract<TaskRecord["events"][number], { type: "approval" }>[];
const resolved = (t: TaskRecord) => new Set(t.events.flatMap((e) => (e.type === "approval-resolved" ? [e.id] : [])));
const open = (t: TaskRecord) => asks(t).filter((a) => !resolved(t).has(a.id));
const auto = (t: TaskRecord) => t.events.filter((e) => e.type === "status" && e.text.startsWith("尋ねずに許可しました")).map((e) => (e as { text: string }).text);
const reply = (t: TaskRecord) => t.events.filter((e) => e.type === "message").map((e) => (e as { text: string }).text).join("");
const cmd = (name: string, command: string): Ask => ({ name, kind: "execute", title: command, rawInput: { command } });

describe("承認の規則", { timeout: 60_000 }, () => {
  it("未知の選択肢と永続許可を一回限りの許可に読み替えない", async () => {
    const m = manager();
    const def = agent([[{
      name: "permission", kind: "read", title: "読む", locations: ["{{cwd}}/scenario/start.lim"],
      options: [
        { optionId: "future", name: "Future", kind: "unknown" },
        { optionId: "always", name: "Always", kind: "allow_always" },
        { optionId: "no", name: "No", kind: "reject_once" },
      ],
    }]]);
    const [task] = m.start({ prompt: "確認", agents: [def] });
    const waiting = await until(m, task!.id, (t) => open(t).length === 1);
    const ask = open(waiting)[0]!;
    expect(ask.options.map((o) => o.id)).toEqual(["always", "no"]);
    m.answer(task!.id, ask.id, "always", "request");
    m.answer(task!.id, ask.id, "future");
    m.answer(task!.id, ask.id, "no");
    const done = await until(m, task!.id, (t) => t.status === "ready" || t.status === "failed");
    expect(done.events.some((e) => e.type === "message" && e.text.includes("permission:no"))).toBe(true);
    expect(done.approvalRules ?? []).toEqual([]);
  });

  it("プロジェクトの MCP の読み取りと作業コピーの中の読み取りは尋ねず、コマンドは尋ね、「この依頼の間は許可」を覚える", async () => {
    const m = manager();
    const def = agent([
      // Antigravity 等はプロジェクト MCP の読み取りツールを kind: "other"（または call_mcp_tool の execute）で送信する
      [
        { name: "guide", title: "mcp_liminalia_scenario_guide" },
        { name: "list", title: "mcp_liminalia_list_projects" },
        { name: "check", title: "mcp_liminalia_check" },
        { name: "ctx", kind: "execute", title: "MCP Tool scene_context", rawInput: { ServerName: "liminalia", ToolName: "scene_context", Arguments: {} } },
        { name: "read", kind: "read", title: "素材を読む", locations: ["assets/backgrounds/x.png", "assets/se/y.wav"] },
      ],
      [cmd("cmd1", "lim check --json")],
      [cmd("cmd2", "lim check --json")],
      [cmd("net", "npm install sharp")],
      [{ name: "write", title: "mcp_liminalia_write_scenario" }],
    ]);
    const [t0] = m.start({ prompt: "頼み", agents: [def] });
    const id = t0!.id;
    // 読み取りツールはすべて自動承認され、最初のコマンド実行で確認待ち（waiting）になる
    let t = await until(m, id, (x) => x.status === "waiting");
    expect(auto(t)).toHaveLength(5);
    expect(auto(t).some((s) => s.includes("mcp_liminalia_check") && s.endsWith("（作業コピーの中）"))).toBe(true);
    const c1 = open(t)[0]!;
    expect(c1).toMatchObject({ kind: "command", command: "lim check --json", keys: ["lim check"], risk: { level: "inside" } });
    // 「この依頼の間は許可」: エージェントには単発許可（allow_once）を返しつつ、Studio 側にスレッド単位の承認ルールを記録する
    m.answer(id, c1.id, "always", "request");
    t = m.get(id)!;
    expect(t.approvalRules).toEqual([expect.objectContaining({ kind: "command", key: "lim check", action: "allow", origin: "request", label: "lim check" })]);
    // 同一キーのコマンドは自動承認される一方、ネットワーク通信を伴うコマンドはルールがあっても確認を求め、ルール保存もしない
    t = await until(m, id, (x) => open(x).some((a) => a.command === "npm install sharp"));
    const net = open(t)[0]!;
    expect(net.risk?.level).toBe("network");
    m.answer(id, net.id, "ok", "request");
    expect(m.get(id)!.approvalRules).toHaveLength(1);
    // 書き込み系 MCP ツールはユーザーに確認を求める
    t = await until(m, id, (x) => open(x).some((a) => a.title === "mcp_liminalia_write_scenario"));
    expect(open(t)[0]).toMatchObject({ kind: "tool", keys: ["liminalia.write_scenario"] });
    m.answer(id, open(t)[0]!.id, "no");
    t = await until(m, id, (x) => x.status === "ready");
    expect(reply(t)).toContain("cmd1:ok");
    expect(reply(t)).toContain("cmd2:ok");
    expect(reply(t)).toContain("net:ok");
    expect(reply(t)).toContain("write:no");
    expect(reply(t)).not.toContain(":always");
    await m.closeAll();
  });

  it("作業コピーの中の読み取りだけのコマンドは、cd \"<作業コピー>\" が付いていても尋ねない。変数や、動かすコマンド、外に出るものは尋ねる", async () => {
    const m = manager();
    const def = agent([
      [
        // エージェントが作業ディレクトリの絶対パスへ `cd` してからコマンドを連結する典型パターン（`{{cwd}}` は作業コピーの絶対パスに展開）
        cmd("ls", 'cd "{{cwd}}" && ls scenario && wc -l scenario/*.lim | sort | head'),
        cmd("grep", `cd "{{cwd}}/scenario" && grep -vE '^@' start.lim | sed 's/#//' | tail -5`),
        // `for` ループは要素ごとに展開して判定し（`$f` は解決可能）、未解決の変数（`$g`）が残る場合は unknown になる
        cmd("loop", 'cd "{{cwd}}" && for f in start; do echo "== $f"; grep -o \'@scene.*\' scenario/$f.lim | sed \'s/@scene //\'; done'),
        cmd("var", 'cd "{{cwd}}" && for f in start; do echo "== $g"; done'),
        cmd("lim", "lim check"),
        cmd("etc", "cat /etc/hosts"),
        cmd("write", "echo x > notes.txt"),
      ],
    ]);
    const [t0] = m.start({ prompt: "頼み", agents: [def] });
    // 最初の確認が届いた時点で waiting になるため、4 件すべてが届くのを待つ。
    const t = await until(m, t0!.id, (x) => x.status === "waiting" && open(x).length >= 4);
    // 読み取り専用の 3 件（ループ展開を含む）は作業コピー内として自動承認される
    expect(auto(t)).toHaveLength(3);
    expect(auto(t).every((s) => s.endsWith("（作業コピーの中）"))).toBe(true);
    // 未解決変数が残るループ、`lim check`（プラグイン実行あり）、外部ファイル参照、リダイレクト書き込みは確認待ちになる
    expect(open(t).map((a) => a.command)).toEqual(['cd "' + t.workcopy!.path + '" && for f in start; do echo "== $g"; done', "lim check", "cat /etc/hosts", "echo x > notes.txt"]);
    expect(open(t).map((a) => a.risk?.level)).toEqual(["unknown", "inside", "outside", "inside"]);
    await m.cancel(t0!.id);
    await m.closeAll();
  });

  // 大文字・小文字を区別しないファイルシステム（macOS / Windows の標準構成）でのみ実行する
  const caseInsensitive = (() => {
    const d = mkdtempSync(join(tmpdir(), "liminalia-case-"));
    try {
      mkdirSync(join(d, "a"));
      return existsSync(join(d, "A"));
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  })();
  it.skipIf(!caseInsensitive)("置き場を別の大文字小文字で渡されても、実際のフォルダの綴りにそろえ、エージェントが実際の綴りで言うパスを、作業コピーの中として読む", async () => {
    // 実ディレクトリは `Cache` だが呼び出し側は `cache` で渡すケース（Chromium が先に `Cache` を作成したデスクトップ版 Studio の保存先と同様）
    mkdirSync(join(work, "Cache", "h"), { recursive: true });
    const m = new TaskManager({
      root,
      title: "テスト",
      store: join(work, "cache", "h", "agents"),
      env: process.env,
      gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }),
      writer: folderWriter(root),
      changed: () => undefined,
    });
    const def = agent([[cmd("ls", 'cd "{{cwd}}" && ls scenario')]]);
    const [t0] = m.start({ prompt: "頼み", agents: [def] });
    const t = await until(m, t0!.id, (x) => x.status === "running" || x.status === "ready" || auto(x).length > 0);
    // 作業コピーのパスは実ディレクトリ表記（`Cache`）に正規化され、エージェントの `cd` コマンドも自動承認される
    expect(t.workcopy!.path).toContain("/Cache/h/agents/work/");
    const done = await until(m, t0!.id, (x) => x.status === "ready");
    expect(open(done)).toHaveLength(0);
    expect(auto(done)).toHaveLength(1);
    await m.closeAll();
  });

  it("二つ同時に待つとき、片方に答えても承認待ちのままにし、覚えた規則で残りにその場で答える", async () => {
    const m = manager();
    const def = agent([
      // 対象パスが不明な読み取り操作は確認を求める
      [{ name: "r1", kind: "read", title: "読む" }, { name: "r2", kind: "read", title: "読む" }],
      [cmd("x1", "lim test"), cmd("x2", "lim test")],
    ]);
    const [t0] = m.start({ prompt: "頼み", agents: [def] });
    const id = t0!.id;
    let t = await until(m, id, (x) => open(x).length === 2);
    expect(t.status).toBe("waiting");
    m.answer(id, open(t)[0]!.id, "ok");
    t = m.get(id)!;
    expect(open(t)).toHaveLength(1);
    expect(t.status).toBe("waiting");
    m.answer(id, open(t)[0]!.id, "ok");
    expect(m.get(id)!.status).toBe("running");
    // 同時保留中の 2 件の同一コマンドのうち片方を「この依頼の間は許可」にすると、もう片方もその場で自動承認される
    t = await until(m, id, (x) => open(x).length === 2);
    m.answer(id, open(t)[0]!.id, "ok", "request");
    t = m.get(id)!;
    expect(open(t)).toHaveLength(0);
    expect(auto(t).some((s) => s.includes("lim test"))).toBe(true);
    t = await until(m, id, (x) => x.status === "ready");
    expect(reply(t)).toContain("x1:ok");
    expect(reply(t)).toContain("x2:ok");
    await m.closeAll();
  });

  it("依頼の規則は同じ依頼のほかの記録にも効き、外せて、依頼が終わると外れる（空の規則は保存しない）", async () => {
    const m = manager();
    const [a0] = m.start({ prompt: "頼み", agents: [agent([[cmd("c", "lim check")]])] });
    let a = await until(m, a0!.id, (x) => x.status === "waiting");
    m.answer(a.id, open(a)[0]!.id, "ok", "request");
    a = await until(m, a.id, (x) => x.status === "ready");
    // 同一スレッドで継続開始した新規タスクグループにもスレッド単位の承認ルールが引き継がれる
    const [b0] = m.start({ prompt: "続き", agents: [agent([[cmd("c", "lim check")], [cmd("d", "lim test")]])], thread: threadOf(a) });
    let b = await until(m, b0!.id, (x) => x.status === "waiting");
    expect(auto(b).some((s) => s.includes("lim check"))).toBe(true);
    m.answer(b.id, open(b)[0]!.id, "ok", "request");
    b = await until(m, b.id, (x) => x.status === "ready");
    expect(b.approvalRules?.map((r) => r.key)).toEqual(["lim test"]);
    // スレッド内のどのタスク記録に紐づく承認ルールでも削除できる
    expect(m.removeRule(a.id, b.approvalRules![0]!.id)).toBe(true);
    expect(m.get(b.id)!.approvalRules).toBeUndefined();
    expect(Object.keys(JSON.parse(readFileSync(join(work, "store", "tasks", `${b.id}.json`), "utf8")))).not.toContain("approvalRules");
    // 同一スレッドの全タスクが完了状態（反映済みまたは破棄）になった時点でスレッド単位ルールが削除される
    expect(m.get(a.id)!.approvalRules).toHaveLength(1);
    await m.discard(a.id);
    expect(m.get(a.id)!.approvalRules).toHaveLength(1);
    await m.discard(b.id);
    expect(m.get(a.id)!.approvalRules).toBeUndefined();
    expect(Object.keys(JSON.parse(readFileSync(join(work, "store", "tasks", `${a.id}.json`), "utf8")))).not.toContain("approvalRules");
    await m.closeAll();
  });

  it("エージェントごとの規則は既定より先に効き、「すべて任せる」は見立てを添えて通す", async () => {
    const created = new Date().toISOString();
    const m = manager([
      { id: "a1", kind: "command", key: "lim test", label: "lim test", action: "allow", origin: "agent", agent: "acp", created },
      { id: "a2", kind: "read", key: "workcopy", label: "作業コピーの中の読み取り", action: "ask", origin: "agent", agent: "acp", created },
      { id: "a3", kind: "command", key: "lim check", label: "lim check", action: "allow", origin: "agent", agent: "other", created },
    ]);
    const [t0] = m.start({ prompt: "頼み", agents: [agent([[cmd("t", "lim test")], [cmd("c", "lim check")], [{ name: "r", kind: "read", title: "読む", locations: ["scenario/start.lim"] }]])] });
    let t = await until(m, t0!.id, (x) => x.status === "waiting");
    // `lim test` は該当エージェントの許可ルールで自動承認され、`lim check` は別エージェント用ルールのため確認待ちになる
    expect(auto(t).some((s) => s.includes("lim test"))).toBe(true);
    expect(open(t)[0]?.command).toBe("lim check");
    m.answer(t.id, open(t)[0]!.id, "ok");
    // 作業コピー内の読み取りであっても、明示的な「確認を求める」ルールがあれば確認待ちになる
    t = await until(m, t.id, (x) => open(x).some((a) => a.kind === "read"));
    m.answer(t.id, open(t)[0]!.id, "ok");
    await until(m, t.id, (x) => x.status === "ready");
    // 「すべて任せる」設定時はネットワーク通信コマンドも自動承認し、リスク判定ラベルをステータス履歴に付記する
    const [all0] = m.start({ prompt: "頼み", agents: [{ ...agent([[cmd("n", "curl https://example.com")]]), options: { approvals: "all" } }] });
    const all = await until(m, all0!.id, (x) => x.status === "ready");
    expect(auto(all)).toEqual([expect.stringMatching(/（ネットワーク）$/)]);
    expect(asks(all)).toEqual([]);
    await m.closeAll();
  });

  it("編集の提案（ACP の diff）を承認に添え、外のパスの編集は作業コピーの外として尋ねる", async () => {
    const m = manager();
    const before = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    const [t0] = m.start({
      prompt: "頼み",
      agents: [
        {
          ...agent([[{ name: "e", kind: "edit", title: "start.lim に書く", content: [{ type: "diff", path: "scenario/start.lim", oldText: before, newText: `${before}\n足した行。\n` }] }], [{ name: "o", kind: "edit", title: "外に書く", locations: ["/etc/hosts"] }]]),
          options: { approvals: "ask" },
        },
      ],
    });
    let t = await until(m, t0!.id, (x) => x.status === "waiting");
    expect(open(t)[0]).toMatchObject({ kind: "edit", paths: [expect.stringContaining("scenario/start.lim")], risk: { level: "inside" }, edit: { path: "scenario/start.lim", before, after: `${before}\n足した行。\n` } });
    m.answer(t.id, open(t)[0]!.id, "ok");
    t = await until(m, t.id, (x) => open(x).some((a) => a.title === "外に書く"));
    expect(open(t)[0]?.risk?.level).toBe("outside");
    m.answer(t.id, open(t)[0]!.id, "no");
    t = await until(m, t.id, (x) => x.status === "ready");
    expect(t.changes.map((c) => c.path)).toEqual(["scenario/start.lim"]);
    await m.closeAll();
  });
  it("既定の承認でも、どこを書くか読めない編集、移す先が外の編集、リンクを通って外に出る編集は尋ねずに通さない", async () => {
    const m = manager();
    const outside = join(work, "outside");
    mkdirSync(outside);
    const [t0] = m.start({
      prompt: "頼み",
      agents: [
        agent([
          [{ name: "nopath", kind: "edit", title: "書く" }],
          [{ name: "move", kind: "move", title: "移す", rawInput: { source: "scenario/start.lim", destination: join(outside, "start.lim") } }],
          [{ name: "inside", kind: "edit", title: "中に書く", locations: ["{{cwd}}/scenario/start.lim"] }],
          [{ name: "link", kind: "edit", title: "リンクの先に書く", locations: ["esc/run.sh"] }],
        ]),
      ],
    });
    let t = await until(m, t0!.id, (x) => open(x).some((a) => a.title === "書く"));
    expect(open(t)[0]).toMatchObject({ kind: "edit", keys: ["unknown"], risk: { level: "unknown" } });
    m.answer(t.id, open(t)[0]!.id, "no");
    t = await until(m, t.id, (x) => open(x).some((a) => a.title === "移す"));
    expect(open(t)[0]).toMatchObject({ kind: "edit", risk: { level: "outside" } });
    // 作業コピー内から外部ディレクトリを指すシンボリックリンク（エージェントがコマンドで作成した状況を再現）
    symlinkSync(outside, join(t.workcopy!.path, "esc"), "dir");
    m.answer(t.id, open(t)[0]!.id, "no");
    t = await until(m, t.id, (x) => open(x).some((a) => a.title === "リンクの先に書く"));
    expect(open(t)[0]).toMatchObject({ kind: "edit", keys: [], risk: { level: "outside", reasons: [expect.stringMatching(/^outside:.*esc\/run\.sh$/)] } });
    // 実体が作業コピー内に収まる編集は通常どおり自動承認される
    expect(auto(t)).toEqual([expect.stringContaining("中に書く")]);
    m.answer(t.id, open(t)[0]!.id, "no");
    t = await until(m, t.id, (x) => x.status === "ready");
    expect(reply(t)).toContain("nopath:no");
    expect(existsSync(join(outside, "run.sh"))).toBe(false);
    await m.closeAll();
  });

  it("途中から setApproval で「すべて自動許可」に切り替えると、承認待ちを即座に解決し以後のコマンドや作業コピー外の操作も自動許可する", async () => {
    const m = manager();
    const [t0] = m.start({
      prompt: "頼み",
      agents: [
        agent([
          [{ name: "cmd1", kind: "execute", title: "npm test", rawInput: { command: "npm test" } }],
          [{ name: "cmd2", kind: "execute", title: "curl https://example.com", rawInput: { command: "curl https://example.com" } }],
          [{ name: "out", kind: "edit", title: "外に書く", locations: ["/tmp/liminalia-outside-note.txt"] }],
        ]),
      ],
    });
    let t = await until(m, t0!.id, (x) => x.status === "waiting" && open(x).some((a) => a.title === "npm test"));
    expect(t.agent.options?.approvals).toBeUndefined();

    // 途中で「すべて自動許可」に切り替えると、待機中の npm test が自動許可され、後続の curl と作業コピー外の操作も尋ねずに完了する
    m.setApproval(t.id, "all");
    t = await until(m, t.id, (x) => x.status === "ready");
    expect(t.agent.options?.approvals).toBe("all");
    expect(reply(t)).toContain("answers=cmd1:ok,cmd2:ok,out:ok");
    expect(auto(t)).toEqual([
      expect.stringContaining("npm test"),
      expect.stringContaining("curl https://example.com"),
      expect.stringContaining("外に書く"),
    ]);

    // 確認待ちの間に「編集を自動許可」へ戻せる
    m.setApproval(t.id, "");
    expect(m.get(t.id)?.agent.options?.approvals).toBeUndefined();
    await m.closeAll();
  });
});
