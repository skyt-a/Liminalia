import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { AgentGuard, parseRateLimitCooldownMs, providerStopReason, startAcp, startClaude, startCodex, startConsult, type AgentDefinition } from "../src/index.ts";

const work = mkdtempSync(join(tmpdir(), "liminalia-stop-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

it("秒数、HTTP 日付、1 時間を超える解除時刻を尊重し、再確認や後続の認証失敗で短縮しない", () => {
  const now = Date.parse("2026-12-12T00:00:00Z");
  for (const hint of ["Retry-After: 7200", "Retry-After: Sat, 12 Dec 2026 02:00:00 GMT", "resets at 2026-12-12T02:00Z", "try again in 2 hours"]) {
    expect(parseRateLimitCooldownMs(hint, now)).toBe(7_200_000);
  }
  const guard = new AgentGuard({ now: () => now });
  guard.recordError("test", "HTTP 429 Retry-After: 7200");
  guard.recordError("test", "HTTP 401");
  guard.refreshLogin("test");
  expect(guard.cooldownOf("test")?.until).toBe(now + 7_200_000);
  guard.recordError("other", "Invalid API key");
  expect(guard.cooldownOf("other")?.kind).toBe("auth");
  guard.refreshLogin("other");
  expect(guard.cooldownOf("other")).toBeNull();
});

it("有効な読書メモの語には反応せず、エラーだけの JSON では送信を止める", () => {
  const guard = new AgentGuard();
  for (const data of [{ memo: "HTTP 429" }, { error: "HTTP 429", reactions: [] }]) {
    expect(guard.recordInvalidResponse("test", JSON.stringify(data), data)).toBeNull();
  }
  const denied = { type: "error", error: { type: "rate_limit_error", message: "hidden" } };
  guard.recordInvalidResponse("test", JSON.stringify(denied), denied);
  expect(guard.cooldownOf("test")?.kind).toBe("rate_limit");
  expect(guard.cooldownOf("test")?.message).not.toContain("hidden");
});

it("例外で届いた拒否は待機中の呼び出しより先に記録し、短縮表示でも停止理由を保つ", async () => {
  const guard = new AgentGuard({ maxConcurrentPerAgent: 1, minGapMs: 0 });
  let sent = 0;
  const first = guard.run("test", async () => { throw new Error("x".repeat(200) + " HTTP 403"); });
  const next = guard.run("test", async () => ++sent);
  const results = await Promise.allSettled([first, next]);
  expect(sent).toBe(0);
  for (const r of results) {
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(providerStopReason(r.reason.message)?.kind).toBe("permission");
  }
});

for (const [protocol, start, create] of [["claude", startClaude, "control_request"], ["codex", startCodex, "thread/start"], ["acp", startAcp, "session/new"]] as const) {
  const def = (mode: string): AgentDefinition => ({
    id: protocol, name: protocol, protocol, command: process.execPath, source: "local",
    args: [join(import.meta.dirname, "fixtures/fake-provider-stop.mjs"), mode, join(work, protocol + mode)],
  });
  const opts = { env: process.env, cwd: work, instructions: "", resumeSessionId: "old", onEvent: () => undefined };
  it(protocol + " は再開時の拒否を受けたら新規接続しない。会話が消えた場合は新規作成できる", async () => {
    await expect(start(def("blocked"), opts)).rejects.toThrow(/oauth_org_not_allowed|HTTP 429/);
    const calls = readFileSync(join(work, protocol + "blocked"), "utf8").trim().split("\n");
    expect(calls.filter((x) => x === create)).toHaveLength(protocol === "claude" ? 1 : 0);
    const session = await start(def("missing"), opts);
    await session.close();
  });
  it(protocol + " のエラー本文に制限の語がなくても、構造化された拒否を保持する", async () => {
    const session = await startConsult(def("turn"), { instructions: "", env: process.env });
    try {
      const result = await session.ask("hello");
      expect(result.reason).toBe("failed");
      expect(providerStopReason(result.error!)?.kind).toBe("rate_limit");
      expect(result.error).not.toContain("hidden");
      if (protocol === "acp") expect(parseRateLimitCooldownMs(result.error!)).toBe(7_200_000);
      if (protocol === "claude") expect(parseRateLimitCooldownMs(result.error!, 1_999_900_000_000)).toBe(100_000_000);
    } finally {
      await session.close();
    }
  });
}

it("送信待ちの間に規約拒否を受けたら送信せず、再開時にも再送しない", async () => {
  let now = 1000;
  const guard = new AgentGuard({ now: () => now, maxConcurrentPerAgent: 1, minGapMs: 0 });
  const calls: string[] = [];
  const first = guard.run("test", async () => {
    calls.push("first");
    throw new Error("terms_of_service_violation");
  });
  const queued = guard.run("test", async () => calls.push("queued"));
  const results = await Promise.allSettled([first, queued]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  now += 3600_000;
  const pause = guard.pauseOf("test")!;
  expect(pause.kind).toBe("account");
  expect(guard.resume("test", pause.revision)).toBe(true);
  await guard.run("test", async () => calls.push("new"));
  expect(calls).toEqual(["first", "new"]);
});

it("規約拒否は待機終了後も別プロセスと共有し、確認後に届いた拒否は古い画面から解除できない", async () => {
  let now = 10_000;
  const limits = { cooldownDir: join(work, "pauses"), now: () => now, minGapMs: 0 };
  const first = new AgentGuard(limits);
  first.recordError("test", "account suspended");
  const old = first.pauseOf("test")!;
  expect(old.kind).toBe("account");
  now += 86_400_000;
  const other = new AgentGuard(limits);
  other.refreshLogin("test");
  expect(other.pauseOf("test")?.revision).toBe(old.revision);
  await expect(other.run("test", async () => "unexpected")).rejects.toThrow(/エージェント.*再開/);
  expect(await other.run("unrelated", async () => "ok")).toBe("ok");
  other.recordError("test", "oauth_org_not_allowed");
  expect(first.resume("test", old.revision)).toBe(false);
  const current = first.pauseOf("test")!;
  now += 86_400_000;
  expect(other.resume("test", current.revision)).toBe(true);
  expect(first.pauseOf("test")).toBeNull();
  expect(await first.run("test", async () => "ok")).toBe("ok");
});

it("明示的に再開しても並行して届いた利用上限を解除しない。認証切れや単なるアクセス拒否は時間で解除する", () => {
  let now = 1000;
  const guard = new AgentGuard({ now: () => now });
  guard.recordError("a", "HTTP 429 Retry-After: 7200");
  guard.recordError("a", "unauthorized_client");
  const pause = guard.pauseOf("a")!;
  expect(pause.kind).toBe("subscription");
  expect(pause.until).toBe(now + 7_200_000);
  expect(guard.resume("a", pause.revision)).toBe(true);
  expect(guard.pauseOf("a")).toBeNull();
  expect(() => guard.assertAllowed("a")).toThrow(/7200 秒/);
  for (const msg of ["HTTP 401", "HTTP 403", "HTTP 429"]) {
    guard.recordError(msg, msg);
    expect(guard.pauseOf(msg)).toBeNull();
  }
  now += 7_200_000;
  for (const id of ["a", "HTTP 401", "HTTP 403", "HTTP 429"]) guard.assertAllowed(id);
});

it("cooldownDir なしの状態で account 制限のあとに subscription 制限が続いても kind が subscription に降格しない", () => {
  const guard = new AgentGuard({ now: () => 1000 });
  guard.recordError("a", "account suspended");
  const first = guard.pauseOf("a")!;
  expect(first.kind).toBe("account");

  guard.recordError("a", "unauthorized_client");
  const second = guard.pauseOf("a")!;
  expect(second.kind).toBe("account");
  expect(second.revision).not.toBe(first.revision);
  expect(guard.resume("a", first.revision)).toBe(false);
  expect(guard.resume("a", second.revision)).toBe(true);
  expect(guard.pauseOf("a")).toBeNull();
});

it("resume の途中でディスクマーカーの削除に失敗した場合、ローカル停止マーカーを含めて部分解除しない", async () => {
  const { chmodSync, readdirSync } = await import("node:fs");
  const cooldownDir = join(work, "partial-resume");
  const guard = new AgentGuard({ cooldownDir, now: () => 1000 });
  // 1 件目はディスクへ保存
  guard.recordError("a", "unauthorized_client");
  const subDir = join(cooldownDir, readdirSync(cooldownDir)[0]!);
  // ディレクトリを読み取り専用にして 2 件目を localPauses へフォールバックさせ、かつディスク側の unlinkSync を失敗させる
  chmodSync(subDir, 0o500);
  try {
    guard.recordError("a", "account suspended");
    const before = guard.pauseOf("a")!;
    expect(before.kind).toBe("account");

    expect(guard.resume("a", before.revision)).toBe(false);
    const after = guard.pauseOf("a")!;
    expect(after.kind).toBe("account");
    expect(after.revision).toBe(before.revision);
  } finally {
    chmodSync(subDir, 0o700);
  }
});
