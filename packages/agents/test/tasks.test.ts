import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentGuard, adopt, assetsTouched, buildCatalog, changedFiles, createWorkcopy, folderWriter, localAgent, registryAgents, removeWorkcopy, TaskManager, type AgentDefinition, type TaskRecord } from "../src/index.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FIX = resolve(import.meta.dirname, "fixtures");
const node = process.execPath;

const fake = (id: string, protocol: AgentDefinition["protocol"], script: string, extra: Partial<AgentDefinition> = {}): AgentDefinition => ({ id, name: id, protocol, command: node, args: [join(FIX, script)], source: "local", ...extra });

let work: string;
let root: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-agents-"));
  root = join(work, "game");
  cpSync(TEMPLATE, root, { recursive: true });
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const startLim = () => readFileSync(join(root, "scenario", "start.lim"), "utf8");

function manager(o: { gate?: TaskRecord["gate"]; guard?: AgentGuard } = {}) {
  const seen: TaskRecord[] = [];
  const m = new TaskManager({
    root,
    title: "星を待つ丘",
    store: join(work, "store"),
    env: process.env,
    ...(o.guard ? { guard: o.guard } : {}),
    mcp: (w) => ({ name: "liminalia", command: node, args: ["lim.mjs", "mcp", "--root", w], env: {} }),
    gate: async () => o.gate ?? { ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] },
    writer: folderWriter(root),
    changed: (t) => seen.push(structuredClone(t)),
  });
  return { m, seen };
}

async function until(m: TaskManager, id: string, ok: (t: TaskRecord) => boolean, ms = 20_000): Promise<TaskRecord> {
  const end = Date.now() + ms;
  for (;;) {
    const t = m.get(id)!;
    if (ok(t)) return t;
    if (Date.now() > end) throw new Error(`待ちきれません: ${t.status} ${t.error ?? ""} ${JSON.stringify(t.events.slice(-3))}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

it("同じ CLI の依頼と追加依頼を二件までにし、待機中の依頼は送信前に中止できる", async () => {
  const release = join(work, "release");
  const script = join(work, "hold-cli.mjs");
  writeFileSync(script, [
    'import { existsSync } from "node:fs";',
    'console.log("started");',
    'const timer = setInterval(() => { if (existsSync(process.argv[2])) clearInterval(timer); }, 10);',
  ].join("\n"));
  const def: AgentDefinition = { id: "test-cli", name: "Test", protocol: "cli", command: node, args: [script, release], source: "local", prompt: "stdin" };
  const { m } = manager({ guard: new AgentGuard({ minGapMs: 0 }) });
  const records = m.start({ prompt: "test", agents: [def, def, def, def] });
  const running = () => records.filter((t) => t.status === "running" && t.events.some((e) => e.type === "message"));
  try {
    await expect.poll(() => running().length, { timeout: 15_000 }).toBe(2);
    const queued = records.filter((t) => t.status === "preparing");
    expect(queued).toHaveLength(2);
    await m.cancel(queued[0]!.id);
    expect(queued[0]!.status).toBe("cancelled");
    writeFileSync(release, "");
    const completed = records.filter((t) => t !== queued[0]);
    await Promise.all(completed.map((t) => until(m, t.id, (task) => task.status === "ready")));
    rmSync(release);
    const followups = completed.map((t) => m.followUp(t.id, "next"));
    await expect.poll(() => running().length, { timeout: 15_000 }).toBe(2);
    expect(completed.filter((t) => t.status === "preparing")).toHaveLength(1);
    writeFileSync(release, "");
    await Promise.all(followups);
    expect(queued[0]!.events.some((e) => e.type === "message")).toBe(false);
  } finally {
    writeFileSync(release, "");
    await m.closeAll();
  }
});

describe("作業コピー", () => {
  it("git の無い作品は写しにし、素材も独立して写し、.liminalia は写さない", async () => {
    const w = await createWorkcopy(root, join(work, "w1"), { path: "" });
    expect(w.kind).toBe("copy");
    expect(lstatSync(join(w.path, "assets")).isSymbolicLink()).toBe(false);
    expect(existsSync(join(w.path, "scenario", "start.lim"))).toBe(true);
    expect(changedFiles(w)).toEqual([]);
    writeFileSync(join(w.path, "scenario", "start.lim"), `${startLim()}\n足した。\n`);
    writeFileSync(join(w.path, "scenario", "new.lim"), "*new\n新しい。\n");
    expect(changedFiles(w).map((c) => [c.path, c.kind])).toEqual([["scenario/new.lim", "added"], ["scenario/start.lim", "modified"]]);
    removeWorkcopy(root, w, "");
    expect(existsSync(w.path)).toBe(false);
    // プロジェクト本体の assets ディレクトリは削除されない
    expect(existsSync(join(root, "assets"))).toBe(true);
  });

  it("git の作品は worktree で作り、コミットしていない手元の中身を重ねる", async () => {
    const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
    git("init", "-q");
    git("-c", "user.email=a@b", "-c", "user.name=t", "add", "-A");
    git("-c", "user.email=a@b", "-c", "user.name=t", "commit", "-qm", "init");
    writeFileSync(join(root, "scenario", "start.lim"), `${startLim()}\nコミットしていない行。\n`);
    const w = await createWorkcopy(root, join(work, "w2"), { path: process.env.PATH ?? "" });
    expect(w.kind).toBe("worktree");
    expect(readFileSync(join(w.path, "scenario", "start.lim"), "utf8")).toContain("コミットしていない行。");
    expect(changedFiles(w)).toEqual([]);
    removeWorkcopy(root, w, process.env.PATH ?? "");
    expect(existsSync(w.path)).toBe(false);
    expect(String(git("worktree", "list"))).not.toContain("w2");
  });
});

describe("素材", () => {
  it("作業コピーで素材を書いても、作者の素材は変わらない", async () => {
    const before = readdirSync(join(root, "assets", "backgrounds")).sort();
    const w = await createWorkcopy(root, join(work, "wa"), { path: "" });
    writeFileSync(join(w.path, "assets", "backgrounds", "ai.png"), "x");
    const touched = assetsTouched(w, root);
    expect(readdirSync(join(root, "assets", "backgrounds")).sort()).toEqual(before);
    expect(touched).toEqual([]);
    removeWorkcopy(root, w, "");
  });
});

describe("取り込み", () => {
  it("作者が変えていなければそのまま、作者も変えていれば三者マージし、ぶつかれば書かない", async () => {
    const w = await createWorkcopy(root, join(work, "w"), { path: "" });
    const base = startLim();
    // 作業コピー側は末尾に1行追加、プロジェクト側は先頭に1行追加（変更行が競合しないケース）
    writeFileSync(join(w.path, "scenario", "start.lim"), `${base}\nAI の行。\n`);
    writeFileSync(join(root, "scenario", "start.lim"), `作者の行。\n${base}`);
    const r = adopt(w, changedFiles(w), folderWriter(root));
    expect(r).toEqual({ written: ["scenario/start.lim"], conflicts: [], merged: ["scenario/start.lim"] });
    expect(startLim()).toContain("作者の行。");
    expect(startLim()).toContain("AI の行。");
    // 同じ行を双方で変更した場合はコンフリクトになる
    const w2 = await createWorkcopy(root, join(work, "w2"), { path: "" });
    const now = startLim().split("\n");
    now[3] = "AI の書き換え";
    writeFileSync(join(w2.path, "scenario", "start.lim"), now.join("\n"));
    const mine = startLim().split("\n");
    mine[3] = "作者の書き換え";
    writeFileSync(join(root, "scenario", "start.lim"), mine.join("\n"));
    const r2 = adopt(w2, changedFiles(w2), folderWriter(root));
    expect(r2.conflicts).toEqual(["scenario/start.lim"]);
    expect(startLim()).toContain("作者の書き換え");
  });
});

describe("エージェントの一覧", () => {
  it("組み込み、作者が足したもの、Registry の npx・uvx のものを並べ、PATH で入っているかを見る", () => {
    const reg = registryAgents({ agents: [{ id: "gemini", name: "Gemini CLI", distribution: { npx: { package: "@google/gemini-cli@0.71.1", args: ["--acp"] } } }, { id: "cline", name: "Cline", distribution: { npx: { package: "cline@1.0.0", args: ["--acp"] } } }, { id: "codex-acp", name: "Codex", distribution: { npx: { package: "@agentclientprotocol/codex-acp@2.12.0" } } }, { id: "bin-only", name: "x", distribution: { binary: {} } }, { id: "bad id", name: "y", distribution: { npx: { package: "z" } } }] });
    expect(reg[0]).toEqual(expect.objectContaining({ id: "registry:gemini", command: "npx", args: ["-y", "@google/gemini-cli@0.71.1", "--acp"], protocol: "acp" }));
    expect(reg.map((r) => r.id)).toEqual(["registry:gemini", "registry:cline", "registry:codex-acp"]);
    const local = localAgent({ name: "My Agent", protocol: "acp", command: "/opt/my-agent", args: ["acp"] });
    expect(local).toEqual(expect.objectContaining({ id: "local:my-agent", source: "local" }));
    const cat = buildCatalog({ path: "/fake/bin", local: [local!], registry: reg, exists: (f) => f === "/fake/bin/claude" || f === "/fake/bin/devin" || f === "/opt/my-agent" || f === "/fake/bin/npx" });
    expect(cat.find((c) => c.id === "claude")?.found).toBe("/fake/bin/claude");
    expect(cat.find((c) => c.id === "acp:devin")).toEqual(expect.objectContaining({ command: "devin", args: ["acp"], found: "/fake/bin/devin" }));
    expect(cat.find((c) => c.id === "codex")?.found).toBeNull();
    expect(cat.find((c) => c.id === "local:my-agent")?.found).toBe("/opt/my-agent");
    // 組み込みエージェントと同名の Registry エージェント（Gemini CLI、Codex）は除外し、npx が存在しても Registry エージェントはインストール扱いにしない
    expect(cat.some((c) => c.id === "registry:gemini" || c.id === "registry:codex-acp")).toBe(false);
    expect(cat.find((c) => c.id === "registry:cline")?.found).toBeNull();
  });
});

describe("仕事", { timeout: 60_000 }, () => {
  it("準備中に中止すると、エージェントに指示を渡さない", async () => {
    const { m } = manager();
    const [task] = m.start({ prompt: "中止する依頼", agents: [fake("test", "acp", "fake-acp.mjs")] });
    await m.cancel(task!.id);
    expect(m.get(task!.id)).toMatchObject({ status: "cancelled", workcopy: null, capabilities: null });
    await m.closeAll();
  });

  it("同じ頼みを ACP・Codex・Claude・CLI の四つに並べて出し、承認を中継し、変わったファイルと関門を集める", async () => {
    const { m } = manager();
    const tasks = m.start({
      prompt: "最後に一行足して。\n足す: ACP が足した行。",
      agents: [fake("acp", "acp", "fake-acp.mjs"), fake("codex", "codex", "fake-codex.mjs"), fake("claude", "claude", "fake-claude.mjs"), fake("cli", "cli", "fake-cli.mjs", { prompt: "argv" })],
    });
    expect(new Set(tasks.map((t) => t.group)).size).toBe(1);
    const answered = new Set<string>();
    for (;;) {
      const all = tasks.map((t) => m.get(t.id)!);
      for (const t of all) {
        for (const e of t.events) if (e.type === "approval" && !answered.has(`${t.id}:${e.id}`)) {
          answered.add(`${t.id}:${e.id}`);
          m.answer(t.id, e.id, e.options.find((o) => o.kind === "allow_once")!.id);
        }
      }
      if (all.every((t) => t.status === "ready" || t.status === "failed")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const done = tasks.map((t) => m.get(t.id)!);
    for (const t of done) {
      expect(t.status, `${t.agent.id} ${t.error ?? ""}`).toBe("ready");
      expect(t.changes.map((c) => c.path), t.agent.id).toEqual(["scenario/start.lim"]);
      expect(t.gate?.ok).toBe(true);
    }
    const by = (id: string) => done.find((t) => t.agent.id === id)!;
    // プロトコルごとにサポート機能が異なる（汎用 CLI は承認中継も MCP 連携も非対応）
    expect(by("acp").capabilities).toMatchObject({ approvals: true, mcp: true });
    expect(by("cli").capabilities).toMatchObject({ approvals: false, mcp: false });
    // プロジェクト用 MCP サーバー設定が渡されていることを確認（ACP は session/new、Codex は config、Claude は --mcp-config）
    const text = (t: TaskRecord) => t.events.filter((e) => e.type === "message").map((e) => (e as { text: string }).text).join("");
    expect(text(by("acp"))).toContain("mcp=1");
    expect(text(by("codex"))).toContain("config=mcp_servers.liminalia");
    expect(text(by("codex"))).toContain("mcp-call=accept");
    expect(text(by("claude"))).toContain("mcp=true");
    expect(by("acp").events.some((e) => e.type === "tool" && e.status === "done")).toBe(true);
    // adopt するまではプロジェクト本体のファイルに書き込まない
    expect(startLim()).not.toContain("足した行");
    // 1件だけ採用（adopt）し、残りの候補は破棄する
    m.adopt(by("acp").id);
    expect(startLim()).toContain("ACP が足した行。");
    expect(m.get(by("acp").id)!.status).toBe("adopted");
    const others = done.filter((t) => t.agent.id !== "acp").map((t) => ({ id: t.id, path: t.workcopy!.path }));
    for (const t of others) await m.discard(t.id);
    expect(others.every((t) => !existsSync(t.path))).toBe(true);
    expect(others.every((t) => m.get(t.id)!.status === "discarded")).toBe(true);
    await m.closeAll();
  });

  it("承認の設定で、編集を尋ねずに通すか、すべて尋ねるかを変える", async () => {
    const { m } = manager();
    const acp = fake("acp", "acp", "fake-acp.mjs");
    // デフォルト設定（編集を自動許可）: ファイル編集は確認なしで許可し、自動許可のステータスイベントのみ記録する
    const [auto] = m.start({ prompt: "足して", agents: [acp] });
    const a = await until(m, auto!.id, (x) => x.status === "ready" || x.status === "waiting");
    expect(a.status).toBe("ready");
    expect(a.events.some((e) => e.type === "approval")).toBe(false);
    expect(a.events.some((e) => e.type === "status" && e.text.startsWith("尋ねずに許可しました"))).toBe(true);
    expect(a.changes.length).toBe(1);
    // 毎回確認する設定（approvals: "ask"）: ファイル編集でも承認待ちになる
    const [ask] = m.start({ prompt: "足して", agents: [{ ...acp, options: { approvals: "ask" } }] });
    const b = await until(m, ask!.id, (x) => x.status === "waiting");
    expect(b.events.find((e) => e.type === "approval")).toMatchObject({ kind: "edit" });
    await m.cancel(ask!.id);
    await m.closeAll();
  });

  it("承認の種類と、触るファイルが、つなぎ方ごとに記録に残る（つないだスマホから答えてよいかの確認に使う）", async () => {
    const { m } = manager();
    const ask = { approvals: "ask" };
    const [acp, claude, codex] = m.start({ prompt: "足して", agents: [{ ...fake("acp", "acp", "fake-acp.mjs"), options: ask }, { ...fake("claude", "claude", "fake-claude.mjs"), options: ask }, { ...fake("codex", "codex", "fake-codex.mjs"), options: ask }] });
    const approvals = async (id: string, n = 1) => {
      const t = await until(m, id, (x) => x.status === "waiting" && x.events.filter((e) => e.type === "approval").length >= n);
      return { t, list: t.events.filter((e) => e.type === "approval") as Extract<TaskRecord["events"][number], { type: "approval" }>[] };
    };
    // ACP: 編集対象パスは直前の tool_call で通知された locations（作業コピー内の絶対パス）
    const a = await approvals(acp!.id);
    expect(a.list[0]).toMatchObject({ kind: "edit", paths: [join(a.t.workcopy!.path, "scenario/start.lim")] });
    // Claude Code: 編集対象パスはツール入力の file_path（作業コピーからの相対パス）
    const c = await approvals(claude!.id);
    expect(c.list[0]).toMatchObject({ kind: "edit", paths: ["scenario/start.lim"] });
    // Codex: プロジェクト MCP の読み取り専用ツール（check）は approvals: "ask" でも自動許可される（approval-rules.ts の既定ルール）ため、
    // 最初の承認リクエストは新形式のファイル変更イベントになる。この形式は変更先パスを含まない（リモート接続のスマートフォンからはパス不明の承認に応答しない）
    const x = await approvals(codex!.id);
    expect(x.list).toHaveLength(1);
    expect(x.list[0]).toMatchObject({ kind: "edit" });
    expect(x.list[0]).not.toHaveProperty("paths");
    expect(x.t.events.some((e) => e.type === "status" && e.text.startsWith("尋ねずに許可しました"))).toBe(true);
    for (const t of [acp!, claude!, codex!]) await m.cancel(t.id);
    await m.closeAll();
  });

  it("断った承認は書かず、止めたら止まったものとして残す", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "足して", agents: [{ ...fake("acp", "acp", "fake-acp.mjs"), options: { approvals: "ask" } }] });
    const waiting = await until(m, t!.id, (x) => x.status === "waiting");
    const approval = waiting.events.find((e) => e.type === "approval") as { id: string };
    m.answer(t!.id, approval.id, "no");
    const done = await until(m, t!.id, (x) => x.status === "ready");
    expect(done.changes).toEqual([]);
    // 追加依頼（followUp）の実行途中でキャンセルする
    const again = m.followUp(t!.id, "もう一度");
    await until(m, t!.id, (x) => x.status === "waiting");
    await m.cancel(t!.id);
    await again;
    expect(m.get(t!.id)!.status).toBe("cancelled");
    await m.closeAll();
  });

  it("対象の並びは、記録と前置きに入る。追加で依頼するときの対象は、出来事に残り、エージェントへ渡す文にだけ対象の節が付く", async () => {
    const { m } = manager();
    const targets = [
      { kind: "lines" as const, file: "start", line: 2, to: 3 },
      { kind: "character" as const, id: "akari" },
    ];
    const [t] = m.start({ prompt: "足す: はじめの行", agents: [fake("acp", "acp", "fake-acp.mjs")], target: { file: "start", line: 2, to: 3 }, targets });
    const done = await until(m, t!.id, (x) => x.status === "ready");
    expect(done.targets).toEqual(targets);
    expect(done.target).toEqual({ file: "start", line: 2, to: 3 });
    // ターゲット指定付きで追加依頼を送る（接続や応答完了を待たずにユーザー発言と preparing 状態が即座に記録される）
    const nextTurn = m.followUp(t!.id, "足す: 次の行", undefined, [{ kind: "lines", file: "start", line: 5 }]);
    const immediate = m.get(t!.id)!;
    expect(immediate.status).toBe("preparing");
    expect(immediate.events.at(-1)).toEqual({ type: "status", text: "続けて頼みました: 足す: 次の行", targets: [{ kind: "lines", file: "start", line: 5 }] });
    await nextTurn;
    const again = await until(m, t!.id, (x) => x.status === "ready");
    const asked = again.events.filter((e) => e.type === "status" && e.text.startsWith("続けて頼みました: "));
    // イベントログのテキストはユーザーの入力文のまま保持し、ターゲット情報はイベントの targets 配列に格納する
    expect(asked).toEqual([{ type: "status", text: "続けて頼みました: 足す: 次の行", targets: [{ kind: "lines", file: "start", line: 5 }] }]);
    // エージェント側にはターゲット指定セクションが付与されて届く（モックエージェントが先頭ターゲットを応答に含める）
    const said = again.events.flatMap((e) => (e.type === "message" ? [e.text] : [])).join("");
    expect(said).toContain("（対象: シナリオの行: scenario/start.lim の 5 行目）");
    // ターゲット指定なしの追加依頼も従来どおり動作する
    await m.followUp(t!.id, "足す: 三つ目");
    const third = await until(m, t!.id, (x) => x.status === "ready");
    expect(third.events.filter((e) => e.type === "status" && e.text.startsWith("続けて頼みました: ")).at(-1)).toEqual({ type: "status", text: "続けて頼みました: 足す: 三つ目" });
    await m.closeAll();
  });

  it("変更の残っている案を止めたら、確認待ちのまま、止めたしるしを残す。次の頼みで外れる", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "足して", agents: [{ ...fake("acp", "acp", "fake-acp.mjs"), options: { approvals: "ask" } }] });
    const allow = async () => {
      const waiting = await until(m, t!.id, (x) => x.status === "waiting");
      const approval = waiting.events.filter((e) => e.type === "approval").at(-1) as { id: string };
      m.answer(t!.id, approval.id, "ok");
    };
    await allow();
    const done = await until(m, t!.id, (x) => x.status === "ready");
    expect(done.changes.length).toBe(1);
    expect(done.stopped).toBeUndefined();
    // 追加依頼の途中でキャンセルしても、前回の依頼による変更は作業コピーに残る
    const again = m.followUp(t!.id, "もう一度");
    await until(m, t!.id, (x) => x.status === "waiting");
    await m.cancel(t!.id);
    await again;
    expect([m.get(t!.id)!.status, m.get(t!.id)!.stopped, m.get(t!.id)!.changes.length]).toEqual(["ready", true, 1]);
    // 次の追加依頼を開始すると stopped フラグはクリアされる（モックエージェントは一度停止すると再開しないため実行中状態で確認する）
    const third = m.followUp(t!.id, "もう一度");
    const running = await until(m, t!.id, (x) => x.status === "waiting");
    expect(running.stopped).toBeUndefined();
    await m.cancel(t!.id);
    await third;
    await m.closeAll();
  });

  it("目隠しの組は並べる順を混ぜて覚え、同じエージェントを別の設定で並べられる", async () => {
    const { m } = manager();
    const def = fake("cli", "cli", "fake-cli.mjs", { prompt: "argv" });
    const plain = m.start({ prompt: "足して", agents: [def, { ...def, options: { model: "a" }, label: "A" }] });
    expect(plain.map((t) => t.slot)).toEqual([0, 1]);
    expect(plain.some((t) => t.blind)).toBe(false);
    expect(plain[1]!.agent).toMatchObject({ id: "cli", options: { model: "a" }, label: "A" });
    const blind = m.start({ prompt: "足して", agents: [def, def, def, def], blind: true });
    expect(blind.every((t) => t.blind)).toBe(true);
    expect(blind.map((t) => t.slot).sort()).toEqual([0, 1, 2, 3]);
    for (const t of [...plain, ...blind]) await until(m, t.id, (x) => !["preparing", "running", "checking"].includes(x.status));
    await m.closeAll();
  });

  it("関門が通らなければ、そのまま記録する（取り込むかは作者が決める）", async () => {
    const { m } = manager({ gate: { ok: false, check: { errors: 1, warnings: 0, items: [{ file: "start", line: 1, severity: "error", code: "x", message: "誤り" }] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] } });
    const [t] = m.start({ prompt: "足して", agents: [fake("cli", "cli", "fake-cli.mjs", { prompt: "argv" })] });
    const done = await until(m, t!.id, (x) => x.status === "ready");
    expect(done.gate?.ok).toBe(false);
    expect(done.gate?.check.errors).toBe(1);
    await m.closeAll();
  });

  it("記録を読み直せ、動いていた仕事は止まったものになる", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "足して", agents: [fake("cli", "cli", "fake-cli.mjs", { prompt: "argv" })] });
    await until(m, t!.id, (x) => x.status === "ready");
    const again = manager().m;
    expect(again.get(t!.id)?.changes.map((c) => c.path)).toEqual(["scenario/start.lim"]);
    again.adopt(t!.id);
    expect(startLim()).toContain("CLI が足した行。");
  });

  it("起動できないエージェントは失敗にする", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "足して", agents: [{ id: "x", name: "x", protocol: "acp", command: join(work, "no-such-agent"), args: [], source: "local" }] });
    const done = await until(m, t!.id, (x) => x.status === "failed");
    expect(done.error).toBeTruthy();
  });

  it("同じ作業コピーのまま別のエージェントへ追加で依頼でき、引き継ぎの差分と providerThreads を記録し、元のエージェントへも戻せる", async () => {
    const { followUpAsksOf } = await import("@liminalia/editor/agent-types");
    const { mcpProfileOf, providerKeyOf } = await import("../src/index.ts");
    const { m } = manager();
    const acpDef = { ...fake("acp", "acp", "fake-acp.mjs"), options: { approvals: "all" } };
    const codexDef = { ...fake("codex", "codex", "fake-codex.mjs"), options: { approvals: "all" } };

    const [t] = m.start({
      prompt: "足す: アカリ「ひとつ目の追記」",
      agents: [acpDef],
      target: { file: "start", line: 20 },
    });
    expect(mcpProfileOf(t!)).toBe("scenario");
    expect(mcpProfileOf({ ...t!, prompt: "プラグインの画面 CSS を調整して" })).toBe("full");

    const t1 = await until(m, t!.id, (x) => x.status === "ready");
    const wc = t1.workcopy!.path;
    expect(t1.providerThreads?.[providerKeyOf(acpDef)]).toMatchObject({ sessionId: "s1", turnCursor: 1 });
    expect(readFileSync(join(wc, "scenario", "start.lim"), "utf8")).toContain("アカリ「ひとつ目の追記」");

    // 同じ作業コピーのまま Codex に切り替えて追加で依頼する
    await m.followUp(t1.id, "別のエージェントで追記して", codexDef);
    const t2 = await until(m, t1.id, (x) => x.status === "ready");
    expect(t2.workcopy!.path).toBe(wc);
    expect(t2.agent.id).toBe("codex");
    expect(t2.providerThreads?.[providerKeyOf(codexDef)]).toMatchObject({ sessionId: "th1", turnCursor: 2 });
    const draftAfterCodex = readFileSync(join(wc, "scenario", "start.lim"), "utf8");
    expect(draftAfterCodex).toContain("アカリ「ひとつ目の追記」");
    expect(draftAfterCodex).toContain("Codex が足した行。");
    expect(followUpAsksOf(t2).map((a) => a.agent?.id)).toEqual(["codex"]);

    // 再び ACP に戻して同じ作業コピーで追加依頼する
    await m.followUp(t2.id, "足す: ソウ「戻って仕上げたよ」", acpDef);
    const t3 = await until(m, t2.id, (x) => x.status === "ready");
    expect(t3.workcopy!.path).toBe(wc);
    expect(t3.agent.id).toBe("acp");
    expect(t3.providerThreads?.[providerKeyOf(acpDef)]?.turnCursor).toBe(3);
    const finalDraft = readFileSync(join(wc, "scenario", "start.lim"), "utf8");
    expect(finalDraft).toContain("アカリ「ひとつ目の追記」");
    expect(finalDraft).toContain("Codex が足した行。");
    expect(finalDraft).toContain("ソウ「戻って仕上げたよ」");
    await m.closeAll();
  });
});

describe("選ばせる項目", () => {
  it("ACP の configOptions と、古い形の models・modes を読む", async () => {
    const { readAcpOptions } = await import("../src/index.ts");
    expect(readAcpOptions({ configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }, { group: "g", name: "G", options: [{ value: "b", name: "B" }] }] }, { id: "x", type: "boolean", currentValue: true }] }).map((o) => [o.id, o.choices.map((c) => c.value)])).toEqual([["model", ["a", "b"]]]);
    const old = readAcpOptions({ models: { availableModels: [{ modelId: "m1", name: "M1" }], currentModelId: "m1" }, modes: { availableModes: [{ id: "default", name: "Default" }], currentModeId: "default" } });
    expect(old.map((o) => [o.id, o.via, o.current])).toEqual([["model", "model", "m1"], ["mode", "mode", "default"]]);
  });

  it("Codex のモデルごとの深さを、モデルに合わせて出す", async () => {
    const { codexOptionsFrom } = await import("../src/index.ts");
    const o = codexOptionsFrom([
      { id: "a", displayName: "A", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], defaultReasoningEffort: "high" },
      { id: "b", displayName: "B", supportedReasoningEfforts: ["medium"], defaultReasoningEffort: "medium" },
      { id: "h", hidden: true },
    ]);
    expect(o.map((x) => x.id)).toEqual(["model", "effort"]);
    expect(o[0]!.choices.map((c) => c.value)).toEqual(["a", "b"]);
    expect(o[1]!.dependsOn!.choices.b!.map((c) => c.value)).toEqual(["medium"]);
    expect(o[1]!.current).toBe("high");
  });
});

describe("相談", { timeout: 30_000 }, () => {
  it("答えの文を受け取り、書く許可は断る（空のフォルダで動く）", async () => {
    const { startConsult } = await import("../src/index.ts");
    const s = await startConsult(fake("acp", "acp", "fake-acp.mjs"), { instructions: "前置き", env: process.env });
    const deltas: string[] = [];
    expect(await s.ask("中止済み", { signal: AbortSignal.abort(), onDelta: (d) => deltas.push(d) })).toEqual({ reason: "cancelled", text: "" });
    expect(deltas).toEqual([]);
    const r = await s.ask("足す: 書いてはいけない行", { onDelta: (d) => deltas.push(d) });
    expect(r.reason).toBe("done");
    expect(r.text).toContain("終わりました");
    expect(deltas.length).toBeGreaterThan(0);
    await s.close();
  });
});

describe("並行破棄・削除との競合保護", { timeout: 30_000 }, () => {
  it("discard のセッション終了待機中に followUp しても拒否され、破棄済みタスクが復活しない", async () => {
    const { m } = manager();
    const [t] = m.start({ prompt: "足す: 一行", agents: [fake("acp", "acp", "fake-acp.mjs")] });
    await until(m, t!.id, (x) => x.status === "ready");

    // 既存セッションの close() を一時停止して discard と followUp の競合窓を作る
    const sessions = (m as unknown as { sessions: Map<string, { close(): Promise<void> }> }).sessions;
    const orig = sessions.get(t!.id)!;
    const origClose = orig.close.bind(orig);
    let releaseClose!: () => void;
    let enteredClose!: () => void;
    const closeEntered = new Promise<void>((r) => { enteredClose = r; });
    orig.close = async () => {
      enteredClose();
      await new Promise<void>((r) => { releaseClose = r; });
      await origClose();
    };

    const discarding = m.discard(t!.id);
    await closeEntered;
    await expect(m.followUp(t!.id, "足す: 二行", fake("acp", "acp", "fake-acp.mjs"))).rejects.toThrow();
    releaseClose();
    await discarding;

    expect(m.get(t!.id)?.status).toBe("discarded");
    expect(m.get(t!.id)?.workcopy).toBeNull();
    expect(sessions.has(t!.id)).toBe(false);
    await m.closeAll();
  });

  it("collect の gate 待機中に discard / remove されたタスクは完了後に復活せず通知も出さない", async () => {
    let releaseGate!: () => void;
    let enteredGate!: () => void;
    const gateEntered = new Promise<void>((r) => { enteredGate = r; });
    const seenAfterRemove: TaskRecord[] = [];
    let removed = false;
    const m = new TaskManager({
      root,
      title: "星を待つ丘",
      store: join(work, "store"),
      env: process.env,
      gate: async () => {
        enteredGate();
        await new Promise<void>((r) => { releaseGate = r; });
        return { ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] };
      },
      writer: folderWriter(root),
      changed: (t) => { if (removed) seenAfterRemove.push(structuredClone(t)); },
    });
    const [t] = m.start({ prompt: "足す: 検証行", agents: [fake("acp", "acp", "fake-acp.mjs")] });
    await gateEntered;
    await m.discard(t!.id);
    expect(m.get(t!.id)?.status).toBe("discarded");
    await m.remove(t!.id);
    removed = true;
    releaseGate();
    await new Promise((r) => setTimeout(r, 150));
    expect(m.get(t!.id)).toBeNull();
    expect(seenAfterRemove).toEqual([]);
    await m.closeAll();
  });
});
