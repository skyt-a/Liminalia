import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STUDIO_API } from "@liminalia/studio/protocol";
import type { TaskRecord } from "@liminalia/editor/agent-types";

/**
 * Studio の AI エージェント API を lim studio の開発サーバーとモックエージェントで検証する（タスク依頼、承認応答、lim gate 検証、変更の反映）。
 * ゲーム用オリジンからのリクエストが拒否されることも確認する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures");

describe("制作画面の AI に任せる口", { timeout: 180_000 }, () => {
  let work: string;
  let root: string;
  let server: ChildProcess;
  let studio: string;
  let game: string;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-studio-agents-"));
    root = join(work, "game");
    cpSync(TEMPLATE, root, { recursive: true });
    // ユーザー登録のローカルエージェント（モック ACP エージェント）
    writeFileSync(
      join(work, "agents.json"),
      JSON.stringify({
        agents: [
          { id: "local:fake", name: "Fake", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp.mjs")] },
          // 相談モード（読み取り専用）に応答するモックエージェント
          { id: "local:consult", name: "Consult", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-consult.mjs")] },
          // 起動に 5 秒かかるモックエージェント（オプション取得時・タスク実行時ともに遅延する）
          { id: "local:slow", name: "Slow", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-slow.mjs")] },
        ],
      }),
    );
    server = spawn(process.execPath, [LIM, "studio", root, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_AGENT_STORE: join(work, "store") } });
    [studio, game] = await new Promise<[string, string]>((done, fail) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const s = /Studio: (\S+)/.exec(out);
        const g = /プレイヤー: (\S+)/.exec(out);
        if (s && g) done([new URL(s[1]!).origin, new URL(g[1]!).origin]);
      });
      server.on("exit", (code) => fail(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
  }, 120_000);
  afterAll(() => {
    server?.kill();
    rmSync(work, { recursive: true, force: true });
  });

  const api = async <T>(path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${studio}${STUDIO_API}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", Origin: studio }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const v = (await r.json()) as T & { error?: string };
    if (!r.ok) throw new Error(`${path}: ${v.error}`);
    return v;
  };

  it("一覧に作者が足したエージェントが出る", async () => {
    const r = await api<{ enabled: boolean; agents: { id: string; found: string | null }[] }>("/agents");
    expect(r.enabled).toBe(true);
    expect(r.agents.find((a) => a.id === "local:fake")?.found).toBe(process.execPath);
    expect(r.agents.some((a) => a.id === "claude")).toBe(true);
    expect(r.agents.some((a) => "env" in a)).toBe(false);
  });

  it("Claude の利用枠を照会する API を公開しない", async () => {
    for (const method of ["GET", "POST"]) {
      const res = await fetch(`${studio}${STUDIO_API}/agents/claude/usage`, { method, headers: { Origin: studio, "Content-Type": "application/json" } });
      expect(res.status).toBe(404);
    }
  });

  it("頼み、承認に答え、関門を通し、取り込む", async () => {
    const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: AI が書いた台詞。", agents: [{ id: "local:fake", options: { approvals: "ask" } }] });
    const id = tasks[0]!.id;
    const wait = async (ok: (t: TaskRecord) => boolean) => {
      for (let i = 0; i < 600; i++) {
        const t = (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.find((x) => x.id === id)!;
        if (ok(t)) return t;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("待ちきれません");
    };
    const waiting = await wait((t) => t.status === "waiting");
    const approval = waiting.events.find((e) => e.type === "approval") as { id: string };
    await api("/agents/task", { id, action: "answer", approval: approval.id, option: "ok" });
    const ready = await wait((t) => t.status === "ready");
    expect(ready.changes.map((c) => c.path)).toEqual(["scenario/start.lim"]);
    expect(ready.gate?.error).toBeUndefined();
    expect(ready.gate?.check.errors).toBe(0);
    const diff = await api<{ base: string; mine: string; theirs: string }>(`/agents/diff?id=${id}&path=scenario/start.lim`);
    expect(diff.theirs).toContain("AI が書いた台詞。");
    expect(diff.mine).not.toContain("AI が書いた台詞。");
    await expect(api("/agents/task", { id, action: "adopt" })).rejects.toThrow();
    const { task } = await api<{ task: TaskRecord }>("/agents/task", { id, action: "adopt", stamp: ready.updated });
    expect(task.status).toBe("adopted");
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toContain("AI が書いた台詞。");
    // 変更の反映は Studio 経由の書き込みとして扱われるため、変更履歴に反映前のスナップショットが残る
    const history = await api<{ id: string }[]>(`/history?file=start`);
    expect(history.length).toBeGreaterThan(0);
  });

  /** タスク記録が指定条件を満たすまでポーリングして待機する。 */
  const waitFor = async (id: string, ok: (t: TaskRecord) => boolean) => {
    for (let i = 0; i < 300; i++) {
      const t = (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.find((x) => x.id === id);
      if (t && ok(t)) return t;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("待ちきれません");
  };

  it("項目を選んでいない依頼は、エージェントの起動（項目を読むため）を待たずに、記録を返す。選んだエージェントは並べて確かめる", async () => {
    // オプション未指定時はオプション取得用のエージェント起動を待たずに即座にレスポンスを返す（UI のブロッキングを防ぐ）
    const t0 = Date.now();
    const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 遅いエージェントの台詞。", agents: ["local:slow", "local:slow", "local:slow"] });
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(tasks.map((t) => t.status)).toEqual(["preparing", "preparing", "preparing"]);
    for (const t of tasks) await api("/agents/task", { id: t.id, action: "cancel" });
    // オプション指定時はエージェントの対応オプションと照合するため起動を待つが、複数エージェントの検証は並列実行される（待機時間は 1 件分）
    const t1 = Date.now();
    const picked = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 遅いエージェントの台詞。", agents: [1, 2, 3].map(() => ({ id: "local:slow", options: { approvals: "ask" } })) });
    const waited = Date.now() - t1;
    expect(waited).toBeGreaterThanOrEqual(4000);
    expect(waited).toBeLessThan(11_000);
    for (const t of picked.tasks) await api("/agents/task", { id: t.id, action: "cancel" });
  });

  it("依頼に、選んだ行の本文を添えられる（attach が真のとき、保存した台本の line から to まで。添えないと決めたときと、範囲が台本の外のときは、添えない）", async () => {
    const lines = readFileSync(join(root, "scenario", "start.lim"), "utf8").split("\n");
    const made = async (target: Record<string, unknown>) => {
      const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 選んだ行を見て足す台詞。", agents: ["local:fake"], target });
      for (const t of tasks) await api("/agents/task", { id: t.id, action: "cancel" });
      return tasks[0]!;
    };
    // attach: true の場合、指定行（3〜5 行目）のテキストがタスク記録の target.text に保存される
    const attached = await made({ file: "start", line: 3, to: 5, attach: true });
    expect(attached.target).toEqual({ file: "start", line: 3, to: 5, text: lines.slice(2, 5).join("\n") });
    // attach 未指定の場合は位置情報のみ保存され、attach プロパティ自体は記録に残らない
    const plain = await made({ file: "start", line: 3, to: 5 });
    expect(plain.target).toEqual({ file: "start", line: 3, to: 5 });
    // 行番号未指定、範囲外の行番号、存在しないシナリオファイルの場合は位置情報のみ記録し、タスク依頼自体は受理する
    expect((await made({ file: "start", attach: true })).target).toEqual({ file: "start" });
    expect((await made({ file: "start", line: 99999, attach: true })).target).toEqual({ file: "start", line: 99999 });
    expect((await made({ file: "nothing", line: 1, attach: true })).target).toEqual({ file: "nothing", line: 1 });
    // クライアントが送った text は無視し、保存済みシナリオファイルから取得する
    expect((await made({ file: "start", line: 3, to: 4, text: "でたらめ" })).target).toEqual({ file: "start", line: 3, to: 4 });
  });

  it("依頼は、同じ依頼（会話）に新しい頼みとして積める。依頼の id として使えない値は無いものとして扱う", async () => {
    const first = (await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 一つ目。", agents: [{ id: "local:fake" }] })).tasks[0]!;
    // 同一スレッドに継続依頼を追加する。新しい group ID が採番され、thread には初回タスクの group ID が入る
    const next = (await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 二つ目。", agents: [{ id: "local:fake" }], thread: first.group })).tasks[0]!;
    expect(next.group).not.toBe(first.group);
    expect(next.thread).toBe(first.group);
    // 単発の依頼や不正な thread 値（パストラバーサル等）の場合は thread を持たない（旧形式の記録と互換）
    const bad = (await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 三つ目。", agents: [{ id: "local:fake" }], thread: "../x" })).tasks[0]!;
    expect(bad.thread).toBeUndefined();
    expect(first.thread).toBeUndefined();
    for (const t of [first, next, bad]) await api("/agents/task", { id: t.id, action: "cancel" });
  });

  it("相談は作業コピーを作らず、記録は依頼と同じ一覧に並び、案は校閲を通って出る。続けて相談でき、削除すると記録も消える", async () => {
    const before = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    // approvals オプションは編集タスク専用。読み取り専用の相談モードでは指定しても記録に残さない
    const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/consult", { mode: "action", action: "continue", file: "start", from: 23, to: 24, agents: [{ id: "local:consult", options: { approvals: "all" } }] });
    const first = await waitFor(tasks[0]!.id, (t) => t.status === "ready" || t.status === "failed");
    expect([first.status, first.error]).toEqual(["ready", undefined]);
    expect(first.agent.options).toBeUndefined();
    expect(first.agent.label).toBeUndefined();
    expect(first.stage).toBe("consult");
    expect([first.workcopy, first.changes, first.gate]).toEqual([null, [], null]);
    expect(first.consult).toMatchObject({ mode: "action", action: "continue", source: { file: "start", from: 23, to: 24 }, result: { kind: "lim", lim: "アカリ「……ふう」", review: { automatic: true, changed: false } } });
    // 相談モードではプロジェクトのシナリオを変更せず、プロジェクト外のタスク保存先ディレクトリに JSON ファイルとして記録する
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toBe(before);
    expect(JSON.parse(readFileSync(join(work, "store", "tasks", `${first.id}.json`), "utf8"))).toMatchObject({ id: first.id, stage: "consult", status: "ready" });
    // 同一スレッドで続けて相談すると、新しい group として会話履歴が引き継がれる（モックエージェントが何回目のリクエストかを返す）
    const ask = async (message: string) => {
      const r = await api<{ tasks: TaskRecord[] }>("/agents/consult", { mode: "chat", message, file: "start", from: 23, to: 24, agents: ["local:consult"], thread: first.thread });
      return waitFor(r.tasks[0]!.id, (t) => t.status === "ready" || t.status === "failed");
    };
    const a = await ask("このあとは？");
    const b = await ask("ほかには？");
    expect([a.status, b.status]).toEqual(["ready", "ready"]);
    expect([a.thread, b.thread]).toEqual([first.thread, first.thread]);
    expect(a.group).not.toBe(first.group);
    expect(a.consult!.result!.text).toContain("1 回目");
    expect(b.consult!.result!.text).toContain("2 回目");
    // 提案の適用済みフラグ（applied）: 設定するとタスク記録に永続化されて二重適用を防ぎ、null で解除できる。シナリオ案のない記録や不正な how は 400 で拒否する
    const mark = (id: string, how: unknown) => fetch(`${studio}${STUDIO_API}/agents/task`, { method: "POST", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify({ id, action: "applied", how }) });
    expect((await api<{ task: TaskRecord }>("/agents/task", { id: first.id, action: "applied", how: "insert" })).task.consult?.applied).toBe("insert");
    expect((JSON.parse(readFileSync(join(work, "store", "tasks", `${first.id}.json`), "utf8")) as TaskRecord).consult?.applied).toBe("insert");
    expect((await waitFor(first.id, (t) => t.consult?.applied === "insert")).consult?.applied).toBe("insert");
    expect((await mark(first.id, "x")).status).toBe(400);
    expect((await mark(a.id, "insert")).status).toBe(400);
    expect((await api<{ task: TaskRecord }>("/agents/task", { id: first.id, action: "applied", how: null })).task.consult?.applied).toBeUndefined();
    // 相談モードの記録に対してタスク用の follow-up アクションは使えない（400）。remove で記録ファイルも削除される
    const refused = await fetch(`${studio}${STUDIO_API}/agents/task`, { method: "POST", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify({ id: a.id, action: "follow-up", text: "続けて" }) });
    expect(refused.status).toBe(400);
    for (const t of [first, a, b]) await api("/agents/task", { id: t.id, action: "remove" });
    const left = (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.filter((t) => t.stage === "consult");
    expect(left).toEqual([]);
    expect(existsSync(join(work, "store", "tasks", `${first.id}.json`))).toBe(false);
  });

  it("相談の頼みの誤りは、記録を作らずに断る", async () => {
    const post = (body: unknown) => fetch(`${studio}${STUDIO_API}/agents/consult`, { method: "POST", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify(body) });
    const ok = { mode: "action", action: "continue", file: "start", from: 1, to: 1, agents: ["local:consult"] };
    expect((await post({ ...ok, mode: "x" })).status).toBe(400);
    expect((await post({ ...ok, agents: ["local:nothing"] })).status).toBe(400);
    expect((await post({ ...ok, file: "nothing" })).status).toBe(404);
    // 推敲（polish）の対象は本文行のみ。コマンド行（@bg など）を指定した場合は拒否する
    const lines = readFileSync(join(root, "scenario", "start.lim"), "utf8").split("\n");
    const command = lines.findIndex((l) => l.startsWith("@bg")) + 1;
    const r = await post({ ...ok, action: "polish", from: command, to: command });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toBe("地の文か台詞だけの行を選んでください");
    expect((await api<{ tasks: TaskRecord[] }>("/agents")).tasks.filter((t) => t.stage === "consult")).toEqual([]);
  });

  it("ゲームのオリジンからは使えない", async () => {
    const r = await fetch(`${game}${STUDIO_API}/agents/tasks`, { method: "POST", headers: { "Content-Type": "application/json", Origin: game }, body: JSON.stringify({ prompt: "x", agents: ["local:fake"] }) });
    expect(r.status).toBe(403);
    // 相談エンドポイントも AI エージェント API（/agents/*）配下のため、ゲーム用オリジンからのリクエストは 403 で拒否する
    const consult = await fetch(`${game}${STUDIO_API}/agents/consult`, { method: "POST", headers: { "Content-Type": "application/json", Origin: game }, body: JSON.stringify({ mode: "chat", message: "x", file: "start", from: 1, to: 1, agents: ["local:consult"] }) });
    expect(consult.status).toBe(403);
  });

  it("定期実行: 保存した予定を動かして結果を読める。動いている間と近すぎる間隔では始めず、AI の読み直しは依頼の記録を作らない", async () => {
    const put = (state: unknown) => fetch(`${studio}${STUDIO_API}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify({ state }) });
    const post = (path: string, body: unknown) => fetch(`${studio}${STUDIO_API}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify(body) });
    expect((await put({ aiRoutines: [{ id: "night", name: "毎晩の確認", enabled: true, schedule: { kind: "open" }, run: ["check", "aiReview"], agent: { id: "local:consult" }, notify: { found: true, clean: false } }] })).status).toBe(200);
    // 未登録のルーチン ID は 404、不正な trigger 指定は 400 で拒否する
    expect((await post("/agents/routines/run", { id: "nothing", trigger: "manual" })).status).toBe(404);
    expect((await post("/agents/routines/run", { id: "night", trigger: "hourly" })).status).toBe(400);
    const tasksBefore = (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.length;
    expect(await api("/agents/routines/run", { id: "night", trigger: "manual" })).toEqual({ started: true });
    type RoutinesView = { runs: { status: string; ran: string[]; findings: { kind: string; message: string; line: number }[] }[]; running: unknown; last: Record<string, unknown> };
    let state: RoutinesView | null = null;
    for (let i = 0; i < 300; i++) {
      state = await api<RoutinesView>("/agents/routines");
      if (!state.running && state.runs.length > 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const run = state!.runs[0]!;
    expect(run.status).toBe("ok");
    expect(run.ran).toEqual(["check", "aiReview"]);
    // モックエージェントが返した指摘のうち、対象シナリオの有効な行番号のものだけを採用する（範囲外の指摘は除外する）
    expect(run.findings.filter((f) => f.kind === "variant" || f.kind === "contradiction").map((f) => [f.kind, f.message, f.line])).toEqual([["variant", "呼び方の揺れ", 1]]);
    // 読み取り専用のためプロジェクトのシナリオは変更されず、通常のタスク一覧にも記録を追加しない
    expect((await api<{ tasks: TaskRecord[] }>("/agents")).tasks).toHaveLength(tasksBefore);
    // 直近で実行済みの場合は同一トリガー（open）での再実行をスキップする（manual での手動実行は可能）
    expect(await api("/agents/routines/run", { id: "night", trigger: "open" })).toEqual({ started: false, reason: "recent" });
    // 実行結果は .liminalia/routine-runs.json にローカル保存される（studio.json には設定のみ残す）
    expect(existsSync(join(root, ".liminalia", "routine-runs.json"))).toBe(true);
    expect(JSON.parse(readFileSync(join(root, ".liminalia", "studio.json"), "utf8")).aiRoutines[0].id).toBe("night");
    // 指摘の非表示（ignore）状態を保存・解除できる
    const id = (state!.runs[0]!.findings.find((f) => f.kind === "variant") as unknown as { id: string }).id;
    expect(((await (await post("/agents/routines/ignore", { finding: id, ignore: true })).json()) as { ignored: string[] }).ignored).toEqual([id]);
    expect(((await (await post("/agents/routines/ignore", { finding: id, ignore: false })).json()) as { ignored: string[] }).ignored).toEqual([]);
    expect((await post("/agents/routines/ignore", { finding: "../x", ignore: true })).status).toBe(400);
  });

  it("素材の変更: 案で増えた、書き換えた素材を一覧し、見本を読み、反映する（同じ名前は別の名前か上書き。上書きの元はごみ箱から戻せる）", async () => {
    const raw = (path: string, init?: RequestInit) => fetch(`${studio}${STUDIO_API}${path}`, { ...init, headers: { "Content-Type": "application/json", Origin: studio, ...(init?.headers ?? {}) } });
    const post = (path: string, body: unknown) => raw(path, { method: "POST", body: JSON.stringify(body) });
    const mine = (path: string) => join(root, "assets", ...path.split("/"));
    const dusk = readFileSync(mine("backgrounds/hill_dusk.webp"));
    const morning = readFileSync(mine("backgrounds/hill_morning.webp"));
    // タスク案: アセットを 1 件新規追加、2 件変更し、変更したアセットを参照する行をシナリオに追加する
    const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: @bg hill_dusk.webp time=300ms\n素材: backgrounds/cape_dawn.png\n素材: backgrounds/hill_dusk.webp\n素材: backgrounds/hill_morning.webp", agents: [{ id: "local:fake", options: { approvals: "all" } }] });
    const id = tasks[0]!.id;
    await waitFor(id, (t) => t.status === "ready");
    // タスク完了後の変更アセット一覧を取得する
    type Change = { path: string; status: string; media: string; width?: number; height?: number; existing: { size: number } | null; alt: string; folders: string[]; uses: unknown };
    const list = await api<{ linked: boolean; items: Change[]; stamp: string }>(`/agents/assets?id=${id}`);
    expect(list.linked).toBe(false);
    expect(list.items.map((i) => [i.path, i.status])).toEqual([["backgrounds/cape_dawn.png", "added"], ["backgrounds/hill_dusk.webp", "modified"], ["backgrounds/hill_morning.webp", "modified"]]);
    expect(list.items[0]).toMatchObject({ media: "image", width: 1280, height: 720, existing: null });
    expect(list.items[1]).toMatchObject({ alt: "hill_dusk_2.webp", existing: { size: dusk.length } });
    // プレビュー取得: 作業コピー内のアセットを返し、直接開かれてもスクリプトが実行されないよう CSP sandbox を付与する
    const file = await raw(`/agents/assets/file?id=${id}&path=backgrounds/cape_dawn.png`);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(file.headers.get("content-security-policy")).toBe("sandbox");
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await file.arrayBuffer()).includes("ai\0backgrounds/cape_dawn.png")).toBe(true);
    expect(Buffer.from(await (await raw(`/agents/assets/file?id=${id}&path=backgrounds/hill_dusk.webp`)).arrayBuffer())).not.toEqual(dusk);
    // 不正なパラメータやパストラバーサルはエラーで拒否する
    expect((await raw("/agents/assets")).status).toBe(400);
    expect((await raw("/agents/assets?id=nothing")).status).toBe(404);
    expect((await raw(`/agents/assets/file?id=${id}&path=../cast.json`)).status).toBe(404);
    expect((await raw(`/agents/assets/file?id=${id}&path=backgrounds/%2e%2e/%2e%2e/cast.json`)).status).toBe(404);
    expect((await post("/agents/assets/adopt", { id, items: "no" })).status).toBe(400);
    expect((await post("/agents/assets/adopt", { id, items: [{ path: "backgrounds/a.png", conflict: "delete" }] })).status).toBe(400);
    expect((await post("/agents/assets/adopt", { id: "nothing", items: [] })).status).toBe(404);
    // 別名を含む素材は先に反映し、更新後の台本を読んでから台本を反映する。
    const items = [{ path: "backgrounds/cape_dawn.png" }, { path: "backgrounds/hill_dusk.webp" }, { path: "backgrounds/hill_morning.webp", conflict: "overwrite" }];
    expect((await post("/agents/assets/adopt", { id, stamp: list.stamp, items, scenario: true })).status).toBe(409);
    expect(existsSync(mine("backgrounds/cape_dawn.png"))).toBe(false);
    const r = await post("/agents/assets/adopt", { id, stamp: list.stamp, items });
    expect(r.status).toBe(200);
    const done = (await r.json()) as { written: string[]; renamed: unknown[]; overwritten: { path: string; trash: string }[]; skipped: unknown[] };
    expect(done.written).toEqual(["backgrounds/cape_dawn.png", "backgrounds/hill_dusk_2.webp", "backgrounds/hill_morning.webp"]);
    expect(done.renamed).toEqual([{ from: "backgrounds/hill_dusk.webp", to: "backgrounds/hill_dusk_2.webp" }]);
    expect(done.skipped).toEqual([]);
    const updated = await waitFor(id, (t) => t.status === "ready");
    expect((await api<{ theirs: string }>(`/agents/diff?id=${id}&path=scenario/start.lim`)).theirs).toContain("@bg hill_dusk_2.webp");
    expect((await api<{ task: TaskRecord }>("/agents/task", { id, action: "adopt", stamp: updated.updated })).task.adopted).toMatchObject({ written: ["scenario/start.lim"], conflicts: [] });
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(dusk);
    expect(readFileSync(mine("backgrounds/hill_dusk_2.webp")).includes("ai\0backgrounds/hill_dusk.webp")).toBe(true);
    expect(readFileSync(mine("backgrounds/hill_morning.webp")).includes("ai\0backgrounds/hill_morning.webp")).toBe(true);
    // 別名保存したアセットは提案で追加された行の参照のみリネーム先に書き換え、既存行は維持する。Studio の変更履歴にも反映前の版が残る
    const start = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    expect(start).toContain("@bg hill_dusk_2.webp time=300ms");
    expect(start.split("\n").filter((l) => l === "@bg hill_dusk.webp")).toHaveLength(1);
    // 上書きされた既存アセットは .liminalia/trash/（Studio のごみ箱）に退避される
    const trashId = done.overwritten[0]!.trash;
    expect(done.overwritten[0]!.path).toBe("backgrounds/hill_morning.webp");
    expect(readFileSync(join(root, ".liminalia", "trash", trashId, "backgrounds", "hill_morning.webp"))).toEqual(morning);
    // 各アセットが反映済み（adopted）として記録され、二重反映を防ぐ
    const after = await api<{ items: { path: string; adopted?: { to: string } }[] }>(`/agents/assets?id=${id}`);
    expect(after.items.map((i) => [i.path, i.adopted?.to])).toEqual([["backgrounds/cape_dawn.png", "backgrounds/cape_dawn.png"], ["backgrounds/hill_dusk.webp", "backgrounds/hill_dusk_2.webp"], ["backgrounds/hill_morning.webp", "backgrounds/hill_morning.webp"]]);
    // 復元（restore）: 上書き前のアセットを復元する。上書きしていないアセットや不正な指定はエラーで拒否する
    expect((await post("/agents/assets/restore", { id, path: "backgrounds/cape_dawn.png" })).status).toBe(404);
    expect((await post("/agents/assets/restore", { id })).status).toBe(400);
    expect(await (await post("/agents/assets/restore", { id, path: "backgrounds/hill_morning.webp" })).json()).toEqual({ restored: "backgrounds/hill_morning.webp" });
    expect(readFileSync(mine("backgrounds/hill_morning.webp"))).toEqual(morning);
    await api("/agents/task", { id, action: "discard" });
    expect((await raw(`/agents/assets?id=${id}`)).status).toBe(404);
  });

  it("計画: 親が子の仕事に分け、確認して始めると、子が別々の作業コピーで動き、まとめた結果を一つの変更セットとして反映できる", async () => {
    const raw = (path: string, body?: unknown) => fetch(`${studio}${STUDIO_API}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", Origin: studio }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const post = (path: string, body: unknown) => raw(path, body);
    type Plan = { phase: string; jobs: { title: string; scope: { file: string; scenes?: string[] }; prompt: string; agent?: { id: string }; task?: string }[]; parallel: number; group?: string; merge?: { merged: number[]; conflicts: unknown[]; outside: unknown[] } };
    type Parent = TaskRecord & { plan: Plan };
    // 不正なリクエストはエラーで拒否し、タスク記録を作成しない
    expect((await raw("/agents/plan", { prompt: "", agent: "local:consult" })).status).toBe(400);
    expect((await raw("/agents/plan", { prompt: "x" })).status).toBe(400);
    expect((await raw("/agents/plan", { prompt: "x", agent: "local:nothing" })).status).toBe(400);
    expect((await raw("/agents/plan/update", { id: "nothing" })).status).toBe(404);
    expect((await raw("/agents/plan/start", {})).status).toBe(400);
    // 親エージェント（読み取り専用モック）がサブタスクに分割する。ユーザーが開始するまでサブタスクは実行されない
    const before = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    const { task } = await api<{ task: Parent }>("/agents/plan", { prompt: "第 2 稿に向けて、全シーンの表記をそろえる", agent: "local:consult" });
    expect(task.plan.phase).toBe("planning");
    const review = (await waitFor(task.id, (t) => (t as Parent).plan?.phase !== "planning")) as Parent;
    expect(review.plan.phase).toBe("review");
    expect(review.plan.jobs.map((j) => j.title)).toEqual(["はじめの地の文", "夜のシーン", "外のシーン", "結びの確認"]);
    expect((await api<{ tasks: TaskRecord[] }>("/agents")).tasks.filter((t) => t.thread === task.group)).toEqual([]);
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toBe(before);
    // サブタスクの実行エージェントとプロンプトを更新する。対象シーン（scope）が重複している場合は開始時に 400 で拒否する
    // 1 つ目のサブタスクではアセットも生成させる（マージ後の作業コピーにコピーされることを確認するため）
    const jobs = review.plan.jobs.map((j, i) => ({ ...j, agent: { id: "local:fake" }, prompt: `${j.prompt}\n共有事項を確認${i === 0 ? "\n置換: @bg hill_dusk.webp => @bg hill_morning.webp\n素材: backgrounds/plan_dawn.png" : ""}` }));
    expect((await raw("/agents/plan/update", { id: task.id, jobs: [jobs[0], { ...jobs[1], scope: { file: "start", scenes: ["start", "night"] } }] })).status).toBe(200);
    const overlap = await raw("/agents/plan/start", { id: task.id });
    expect(overlap.status).toBe(400);
    expect(((await overlap.json()) as { error: string }).error).toContain("担当が重なっています");
    expect((await raw("/agents/plan/update", { id: task.id, jobs: [{ ...jobs[0], scope: { file: "start", scenes: ["nothing"] } }] })).status).toBe(400);
    expect((await raw("/agents/plan/update", { id: task.id, jobs, parallel: 2 })).status).toBe(200);
    // 計画を開始するとサブタスクが並列実行され、全件完了後に結果がマージされる
    expect((await raw("/agents/plan/start", { id: task.id })).status).toBe(200);
    const done = (await waitFor(task.id, (t) => (t as Parent).plan?.phase === "done")) as Parent;
    expect(done.plan.merge).toMatchObject({ merged: [0, 1, 2, 3], conflicts: [], outside: [] });
    expect(done.plan.merge?.issues).toContainEqual(expect.objectContaining({
      kind: "stage", name: "start#night", before: expect.stringContaining("hill_dusk.webp"), after: expect.stringContaining("hill_morning.webp"),
    }));
    const children = (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.filter((t) => t.thread === task.group && t.id !== task.id);
    expect(children.map((c) => c.status)).toEqual(Array(4).fill("ready"));
    for (const child of children) {
      const received = child.events.flatMap((event) => event.type === "message" ? [event.text] : []).join("");
      expect(received).toContain("変数 game.seen と #night を共有");
      expect(received).toContain("start#start → start#night");
      expect(received).toContain("@bg ");
      expect(received).toContain("@bgm ");
    }
    expect(new Set(children.map((c) => c.group))).toEqual(new Set([done.plan.group]));
    expect(done.changes.map((c) => c.path)).toEqual(["scenario/start.lim"]);
    expect(done.gate?.ok).toBe(true);
    // マージ完了時点ではプロジェクト本体のシナリオは変更されない。サブタスクが生成したアセットはマージ後の作業コピーに集約され、/agents/assets/adopt で反映できる
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toBe(before);
    expect((await api<{ items: { path: string; status: string }[] }>(`/agents/assets?id=${task.id}`)).items.map((i) => [i.path, i.status])).toEqual([["backgrounds/plan_dawn.png", "added"]]);
    expect((await post("/agents/assets/adopt", { id: task.id, stamp: done.updated, items: [{ path: "backgrounds/plan_dawn.png" }] })).status).toBe(200);
    expect(existsSync(join(root, "assets", "backgrounds", "plan_dawn.png"))).toBe(true);
    // 通常の反映エンドポイント（action: "adopt"）でシナリオを反映すると、サブタスクもすべて adopted 状態になる
    const refreshed = await waitFor(task.id, (t) => t.status === "ready");
    const adopted = await api<{ task: TaskRecord }>("/agents/task", { id: task.id, action: "adopt", stamp: refreshed.updated });
    expect(adopted.task.status).toBe("adopted");
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8").match(/（直した）/g)).toHaveLength(4);
    expect(((await api<{ tasks: TaskRecord[] }>("/agents")).tasks.filter((t) => t.thread === task.group && t.id !== task.id)).map((c) => c.status)).toEqual(Array(4).fill("adopted"));
    // 計画タスクに対して follow-up は使えない（400）。/agents/plan/stop は完了済みの計画に対しても 200 を返す
    expect((await raw("/agents/task", { id: task.id, action: "follow-up", text: "続けて" })).status).toBe(400);
    expect((await raw("/agents/plan/stop", { id: task.id })).status).toBe(200);
    // 親タスクを削除するとサブタスクの記録もまとめて削除される
    await api("/agents/task", { id: task.id, action: "remove" });
    expect((await api<{ tasks: TaskRecord[] }>("/agents")).tasks.filter((t) => t.thread === task.group || t.id === task.id)).toEqual([]);
  });

  it("計画の口も、ゲームのオリジンと LAN 共有の中継からは使えない（手元のエージェントを起動する口なので）", async () => {
    const calls: [string, unknown][] = [
      ["/agents/plan", { prompt: "x", agent: "local:consult" }],
      ["/agents/plan/update", { id: "abc", parallel: 2 }],
      ["/agents/plan/start", { id: "abc" }],
      ["/agents/plan/stop", { id: "abc" }],
    ];
    for (const [path, body] of calls) {
      const init = (origin: string, extra: Record<string, string> = {}) => ({ method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...extra }, body: JSON.stringify(body) });
      expect((await fetch(`${game}${STUDIO_API}${path}`, init(game))).status, `ゲーム ${path}`).toBe(403);
      expect((await fetch(`${studio}${STUDIO_API}${path}`, init(studio, { "x-liminalia-lan-proxy": "1" }))).status, `中継 ${path}`).toBe(403);
    }
  });

  it("対象の並び: 前の形の要求（target だけ）も、対象の並び（targets）も受ける。形か中身の合わない並びは、記録を作らずに断る。追加で依頼にも渡せる", async () => {
    const lines = readFileSync(join(root, "scenario", "start.lim"), "utf8").split("\n");
    const count = async () => (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.length;
    const start = async (body: Record<string, unknown>) => {
      const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 対象を並べた台詞。", agents: ["local:fake"], ...body });
      for (const t of tasks) await api("/agents/task", { id: t.id, action: "cancel" });
      return tasks[0]!;
    };
    // 旧形式（単一 target のみ指定）: targets 配列は持たず、従来形式のまま記録される
    const old = await start({ target: { file: "start", line: 3, to: 5 } });
    expect(old.target).toEqual({ file: "start", line: 3, to: 5 });
    expect(old.targets).toBeUndefined();
    // 複数対象（targets 配列）: 記録に targets が保存され、行指定のテキストは保存済みシナリオから取得する（リクエストの text は無視する）
    const who = Object.keys((JSON.parse(readFileSync(join(root, "cast.json"), "utf8")) as { cast: Record<string, unknown> }).cast)[0]!;
    const many = await start({
      target: { file: "start", line: 3, to: 4 },
      targets: [
        { kind: "lines", file: "start", line: 3, to: 4, attach: true, text: "でたらめ" },
        { kind: "scene", file: "start", label: "night" },
        { kind: "character", id: who, name: "名前" },
      ],
    });
    expect(many.targets).toEqual([
      { kind: "lines", file: "start", line: 3, to: 4, text: lines.slice(2, 4).join("\n") },
      { kind: "scene", file: "start", label: "night" },
      { kind: "character", id: who, name: "名前" },
    ]);
    expect(many.target).toEqual({ file: "start", line: 3, to: 4 });
    // target 未指定時は targets 内の最初の行範囲またはシーンが target に入る。行範囲またはシーン 1 件のみの場合は targets を省略する
    const first = await start({ targets: [{ kind: "character", id: who }, { kind: "scene", file: "start", label: "night" }] });
    expect(first.target).toEqual({ file: "start", label: "night" });
    const single = await start({ targets: [{ kind: "lines", file: "start", line: 7 }] });
    expect([single.target, single.targets]).toEqual([{ file: "start", line: 7 }, undefined]);
    // 形式や内容が不正な targets は 400 で拒否し、タスク記録を作成しない
    const before = await count();
    for (const targets of [
      "start",
      [{ kind: "lines", file: "../start", line: 1 }],
      [{ kind: "lines", file: "nowhere", line: 1 }],
      [{ kind: "scene", file: "start", label: "no_such_scene" }],
      [{ kind: "character", id: "nobody" }],
      [{ kind: "asset", path: "backgrounds/no_such.png" }],
      [{ kind: "comment", id: "missing", file: "start", line: 1 }],
      Array.from({ length: 41 }, (_, i) => ({ kind: "lines", file: "start", line: i + 1 })),
    ]) {
      const r = await fetch(`${studio}${STUDIO_API}/agents/tasks`, { method: "POST", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify({ prompt: "x", agents: ["local:fake"], targets }) });
      expect(r.status, JSON.stringify(targets).slice(0, 80)).toBe(400);
    }
    expect(await count()).toBe(before);
    // 相談モード: 複数の行範囲を指定できるのはチャット（mode: "chat"）のみで、定型アクション（mode: "action"）は 400 で拒否する
    const two = [
      { kind: "lines", file: "start", line: 19, to: 20, attach: true },
      { kind: "lines", file: "start", line: 30, attach: true },
    ];
    const asked = await api<{ tasks: TaskRecord[] }>("/agents/consult", { mode: "chat", message: "二つの場面を比べて", targets: two, agents: ["local:consult"] });
    expect(asked.tasks[0]!.consult?.source).toBeUndefined();
    expect(asked.tasks[0]!.targets?.map((t) => (t.kind === "lines" ? t.text : null))).toEqual([lines.slice(18, 20).join("\n"), lines[29]]);
    const refused = await fetch(`${studio}${STUDIO_API}/agents/consult`, { method: "POST", headers: { "Content-Type": "application/json", Origin: studio }, body: JSON.stringify({ mode: "action", action: "continue", targets: two, agents: ["local:consult"] }) });
    expect(refused.status).toBe(400);
  });

  it("反映を元に戻す口と、案の地図の口: 依頼の id だけを受け取り、ゲームのオリジンと LAN 共有の中継からは使えない", async () => {
    const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "足す: 元に戻すための台詞。", agents: [{ id: "local:fake", options: { approvals: "all" } }] });
    const id = tasks[0]!.id;
    for (let i = 0; i < 600; i++) {
      if ((await api<{ tasks: TaskRecord[] }>("/agents")).tasks.find((t) => t.id === id)?.status === "ready") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const before = readFileSync(join(root, "scenario", "start.lim"), "utf8");
    // シーン構造の差分マップ（/agents/map）: 本文行を追加しただけの提案ではノード・エッジの差分なし
    expect(await api(`/agents/map?id=${id}`)).toEqual({ added: [], removed: [], edges: [], cut: [] });
    // 反映レスポンスには取り消し用の undo ID が付く。バックアップはプロジェクトの .liminalia/adopt-undo/ に保存される
    const ready = await waitFor(id, (t) => t.status === "ready");
    const adopted = await api<{ task: TaskRecord; undo: string | null }>("/agents/task", { id, action: "adopt", stamp: ready.updated });
    expect(adopted.task.status).toBe("adopted");
    expect(adopted.undo).toBeTruthy();
    expect(existsSync(join(root, ".liminalia", "adopt-undo", `${id}.${adopted.undo}.json`))).toBe(true);
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toContain("元に戻すための台詞。");
    // ゲーム用オリジンからは両方ともアクセスできず、/agents/map は LAN 共有プロキシ経由でも 403 で拒否される
    const init = (method: string, origin: string, body?: unknown, extra: Record<string, string> = {}) => ({ method, headers: { "Content-Type": "application/json", Origin: origin, ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
    expect((await fetch(`${game}${STUDIO_API}/agents/adopt/undo`, init("POST", game, { id, undo: adopted.undo }))).status, "ゲーム /agents/adopt/undo").toBe(403);
    expect((await fetch(`${game}${STUDIO_API}/agents/map?id=${id}`, init("GET", game))).status, `ゲーム /agents/map?id=${id}`).toBe(403);
    expect((await fetch(`${studio}${STUDIO_API}/agents/map?id=${id}`, init("GET", studio, undefined, { "x-liminalia-lan-proxy": "1" }))).status, `中継 /agents/map?id=${id}`).toBe(403);
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toContain("元に戻すための台詞。");
    // Studio オリジンからは反映を取り消せる。タスクは ready に戻り、バックアップファイルは削除される
    const back = await api<{ task: TaskRecord; files: string[] }>("/agents/adopt/undo", { id, undo: adopted.undo });
    expect([back.task.status, back.files]).toEqual(["ready", ["scenario/start.lim"]]);
    expect(readFileSync(join(root, "scenario", "start.lim"), "utf8")).toBe(before);
    expect(existsSync(join(root, ".liminalia", "adopt-undo", `${id}.${adopted.undo}.json`))).toBe(false);
    await api("/agents/task", { id, action: "discard" });
  });

  it("素材の変更の口も、ゲームのオリジンと LAN 共有の中継からは使えない。案の素材の見本も、ゲームのオリジンへは返さない", async () => {
    const calls: [string, string, unknown?][] = [
      ["GET", "/agents/assets?id=abc"],
      ["GET", "/agents/assets/file?id=abc&path=backgrounds/a.png"],
      ["POST", "/agents/assets/adopt", { id: "abc", items: [] }],
      ["POST", "/agents/assets/restore", { id: "abc", path: "backgrounds/a.png" }],
    ];
    for (const [method, path, body] of calls) {
      const init = (origin: string, extra: Record<string, string> = {}) => ({ method, headers: { "Content-Type": "application/json", Origin: origin, ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
      expect((await fetch(`${game}${STUDIO_API}${path}`, init(game))).status, `ゲーム ${path}`).toBe(403);
      expect((await fetch(`${studio}${STUDIO_API}${path}`, init(studio, { "x-liminalia-lan-proxy": "1" }))).status, `中継 ${path}`).toBe(403);
    }
  });

  it("定期実行の口も、ゲームのオリジンと LAN 共有の中継からは使えない（手元のエージェントを起動する口なので）", async () => {
    const calls: [string, string, unknown?][] = [
      ["GET", "/agents/routines"],
      ["POST", "/agents/routines/run", { id: "night", trigger: "manual" }],
      ["POST", "/agents/routines/ignore", { finding: "abc", ignore: true }],
    ];
    for (const [method, path, body] of calls) {
      const init = (origin: string, extra: Record<string, string> = {}) => ({ method, headers: { "Content-Type": "application/json", Origin: origin, ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
      expect((await fetch(`${game}${STUDIO_API}${path}`, init(game))).status, `ゲーム ${path}`).toBe(403);
      // LAN 共有プロキシは Studio ポートに x-liminalia-lan-proxy ヘッダー付きで転送するが、ルーチン API はローカルの Studio からのみ許可する
      expect((await fetch(`${studio}${STUDIO_API}${path}`, init(studio, { "x-liminalia-lan-proxy": "1" }))).status, `中継 ${path}`).toBe(403);
    }
  });
});
