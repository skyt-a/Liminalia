import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConsultSession } from "@liminalia/agents";
import { PLAYTESTS_FILE, PlaytestRunner, type PlaytestHost } from "../src/server/playtest/runner.ts";

let root: string;
let path: string;
const run = { id: "one", at: "2026-12-01T00:00:00Z", start: "start", status: "done", agent: { id: "mock" } };
const data = JSON.stringify({ runs: [run, { ...run, id: "two" }, { ...run, id: "three" }], ignored: [] });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "liminalia-safe-history-"));
  mkdirSync(join(root, ".liminalia"));
  path = join(root, PLAYTESTS_FILE);
  writeFileSync(path, data);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function fake(openConsult: PlaytestHost["openConsult"] = async () => { throw new Error("接続不要"); }, turn = 3000) {
  return new PlaytestRunner(root, {
    scripts: async () => [],
    runtime: async () => ({}),
    entry: async () => "start",
    openConsult,
  }, { turn });
}

function mockSession() {
  return {
    ask: vi.fn(async () => ({ text: "返事", reason: "done" as const })),
    close: vi.fn(async () => undefined),
  };
}

it("接続を待つ間も評価とチャットを排他し、削除・リセット・再開で結果を書き換えさせない", async () => {
  const session = mockSession();
  let connected!: (session: ConsultSession) => void;
  const open = vi.fn(() => new Promise<ConsultSession>((resolve) => { connected = resolve; }));
  const runner = fake(open);
  const first = runner.evaluate("one");
  await expect(runner.evaluate("one")).rejects.toMatchObject({ status: 409 });
  await expect(runner.chat("one", "質問")).rejects.toMatchObject({ status: 409 });
  await expect(runner.resume("one")).resolves.toMatchObject({ started: false, reason: "busy" });
  expect(() => runner.remove("one")).toThrow(/待っています/);
  expect(() => runner.resetChat("one")).toThrow(/待っています/);
  expect(open).toHaveBeenCalledTimes(1);
  connected(session);
  await expect(first).rejects.toMatchObject({ status: 502 });
  expect(session.close).toHaveBeenCalledTimes(1);
  const again = runner.chat("one", "質問");
  await expect(runner.chat("one", "連打")).rejects.toMatchObject({ status: 409 });
  await expect(runner.evaluate("one")).rejects.toMatchObject({ status: 409 });
  connected(mockSession());
  expect((await again).chat).toHaveLength(2);
  expect(open).toHaveBeenCalledTimes(2);
  await runner.close();
});

it("4000 字を超えた質問は接続前に拒否し、上限以内の質問は履歴と同じ文面で一度だけ送る", async () => {
  const session = mockSession();
  const open = vi.fn(async () => session);
  const runner = fake(open);
  await expect(runner.chat("one", "あ".repeat(4001))).rejects.toMatchObject({ status: 400 });
  expect(open).not.toHaveBeenCalled();
  const text = "あ".repeat(4000);
  expect((await runner.chat("one", text)).chat[0]!.text).toBe(text);
  expect(session.ask).toHaveBeenCalledWith(text, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(session.ask).toHaveBeenCalledTimes(1);
  await runner.close();
});

it("別の記録には同時に質問できるが、応答待ちのセッションを追い出さない", async () => {
  const sessions = [mockSession(), mockSession()];
  const resolvers: (() => void)[] = [];
  const runner = fake(async () => new Promise<ConsultSession>((resolve) => {
    const session = sessions[resolvers.length]!;
    resolvers.push(() => resolve(session));
  }));
  const one = runner.chat("one", "1");
  const two = runner.chat("two", "2");
  await expect(runner.chat("three", "3")).rejects.toMatchObject({ status: 409 });
  expect(resolvers).toHaveLength(2);
  resolvers.forEach((resolve) => resolve());
  await Promise.all([one, two]);
  await runner.close();
  for (const session of sessions) expect(session.close).toHaveBeenCalledTimes(1);
});

it("応答が返らない場合でも期限で停止し、遅い返事を履歴へ反映せずに再接続できる", async () => {
  vi.useFakeTimers();
  const late = mockSession();
  let reply!: () => void;
  let signal: AbortSignal | undefined;
  const first: ConsultSession = {
    ...late,
    ask: (_prompt, opts) => new Promise((resolve) => {
      signal = opts?.signal;
      reply = () => resolve({ reason: "done", text: "遅い返事" });
    }),
  };
  const sessions = [first, mockSession()];
  const runner = fake(async () => sessions.shift()!, 1000);
  const fail = expect(runner.chat("one", "先")).rejects.toMatchObject({ status: 504 });
  await vi.advanceTimersByTimeAsync(1000);
  await fail;
  expect(signal?.aborted).toBe(true);
  expect(late.close).toHaveBeenCalledTimes(1);
  await runner.chat("one", "後");
  reply();
  await vi.advanceTimersByTimeAsync(1);
  expect((await runner.view("one")).chat?.map((m) => m.text)).toEqual(["後", "返事"]);
  await runner.close();
});

it("評価の接続中に期限が来たら、遅れて開いた接続は送信せず閉じる", async () => {
  vi.useFakeTimers();
  let connect!: (session: ConsultSession) => void;
  const late = mockSession();
  const runner = fake(() => new Promise((resolve) => { connect = resolve; }), 100);
  const fail = expect(runner.evaluate("one")).rejects.toMatchObject({ status: 504 });
  await vi.advanceTimersByTimeAsync(100);
  await fail;
  connect(late);
  await vi.advanceTimersByTimeAsync(1);
  expect(late.ask).not.toHaveBeenCalled();
  expect(late.close).toHaveBeenCalledTimes(1);
  await runner.close();
});

it("終了と応答待ちが重なっても、期限を待たずにセッションを一度だけ閉じる", async () => {
  const session = mockSession();
  const runner = fake(async () => session);
  await runner.chat("one", "初回");
  session.ask.mockImplementation(() => new Promise(() => undefined));
  const fail = expect(runner.chat("one", "続き")).rejects.toMatchObject({ status: 409 });
  await runner.close();
  await fail;
  expect(session.close).toHaveBeenCalledTimes(1);
});

it.each(["{", "null", "{}", '{"runs":[null]}'])("壊れた履歴 %s を空の履歴で上書きしない", (source) => {
  writeFileSync(path, source);
  const runner = fake();
  runner.ignore("new", true);
  expect(runner.state().storageWarning).toBe("unreadable");
  expect(readFileSync(path, "utf8")).toBe(source);
});

it("読み込み上限超過のファイルを残し、読み取れたファイルも外部で変更されていれば上書きしない", () => {
  const size = 32 * 1024 * 1024 + 1;
  truncateSync(path, size);
  const large = fake();
  large.ignore("new", true);
  expect(large.state().storageWarning).toBe("unreadable");
  expect(statSync(path).size).toBe(size);
  writeFileSync(path, data);
  const stale = fake();
  const other = fake();
  other.ignore("user", true);
  const original = readFileSync(path, "utf8");
  expect(() => stale.remove("one")).toThrow(/削除しません/);
  expect(stale.state().runs).toHaveLength(3);
  expect(stale.state().storageWarning).toBe("conflict");
  expect(readFileSync(path, "utf8")).toBe(original);
});

it("単独でも 24 MiB を超える記録があれば、保存し直して過去の記録を失わない", () => {
  const big = { ...run, agent: { ...run.agent, options: { long: "あ".repeat(8 * 1024 * 1024) } } };
  writeFileSync(path, JSON.stringify({ runs: [big, { ...run, id: "old" }], ignored: [] }));
  const original = statSync(path).size;
  const runner = fake();
  runner.ignore("new", true);
  expect(runner.state().storageWarning).toBe("oversize");
  expect(runner.state().runs).toHaveLength(2);
  expect(statSync(path).size).toBe(original);
  expect(fake().state().runs.map((r) => r.id)).toEqual(["one", "old"]);
  runner.remove("one");
  expect(runner.state().storageWarning).toBeUndefined();
  expect(fake().state().runs.map((r) => r.id)).toEqual(["old"]);
});

it("別の評価を開始した後の終了でも、同じ記録の待機中のチャットを回収する", async () => {
  const chat = mockSession();
  const evaluation = mockSession();
  evaluation.ask.mockImplementation(() => new Promise(() => undefined));
  const sessions = [chat, evaluation];
  const runner = fake(async () => sessions.shift()!);
  await runner.chat("one", "初回");
  const fail = expect(runner.evaluate("one")).rejects.toMatchObject({ status: 409 });
  await runner.close();
  await fail;
  expect(chat.close).toHaveBeenCalledTimes(1);
  expect(evaluation.close).toHaveBeenCalledTimes(1);
});
