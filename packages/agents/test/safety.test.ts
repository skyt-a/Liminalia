import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLineProcess } from "../src/rpc.ts";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  AgentGuard,
  BUILT_IN_AGENTS,
  CLAUDE_OPTIONS,
  CLIENT_VERSION,
  claudeAgentEnv,
  cleanAgentEnv,
  isThirdPartyHarness,
  parseRateLimitCooldownMs,
  providerStopReason,
  startCli,
  startConsult,
  type AgentDefinition,
} from "../src/index.ts";

const work = mkdtempSync(join(tmpdir(), "liminalia-agent-safety-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("環境変数の浄化（cleanAgentEnv / claudeAgentEnv）", () => {
  it("Electron・親セッション・内部ホスト管理フラグを除去し、作者の認証設定と明示 overrides は残す", () => {
    const polluted: Record<string, string | undefined> = {
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/Users/author",
      ANTHROPIC_API_KEY: "sk-ant-user",
      CLAUDE_CONFIG_DIR: "/Users/author/.claude-work",
      OPENAI_API_KEY: "sk-openai-user",
      ANTHROPIC_AUTH_TOKEN: "",
      CLAUDE_CODE_OAUTH_TOKEN: "   ",
      GEMINI_API_KEY: "",
      CODEX_HOME: "/Users/author/.codex",
      GEMINI_HOME: "/Users/author/.gemini",
      ELECTRON_RUN_AS_NODE: "1",
      Electron_No_Attach_Console: "1",
      NODE_OPTIONS: "--inspect",
      NODE_CHANNEL_FD: "3",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "parent-session",
      CLAUDE_CODE_ENTRYPOINT: "claude-desktop-3p",
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      CLAUDE_CODE_HOST_GATEWAY_LINEAGE: "host",
      CODEX_THREAD_ID: "thread-1",
      CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "codex_cli_rs",
      TRACEPARENT: "00-abc-def-01",
      LIMINALIA_AGENT_STORE: "/tmp/store",
      LIMINALIA_LIM: '{"command":"node"}',
    };

    const cleaned = cleanAgentEnv(polluted, { CUSTOM_FLAG: "ok" });
    expect(cleaned).toEqual({
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/Users/author",
      ANTHROPIC_API_KEY: "sk-ant-user",
      CLAUDE_CONFIG_DIR: "/Users/author/.claude-work",
      OPENAI_API_KEY: "sk-openai-user",
      CODEX_HOME: "/Users/author/.codex",
      GEMINI_HOME: "/Users/author/.gemini",
      CUSTOM_FLAG: "ok",
    });

    const overrides = { CLAUDE_CODE_ENTRYPOINT: "sdk-ts", claude_code_entrypoint: "other", CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "other", CLAUDE_CODE_SESSION_ID: "other" };
    expect(cleanAgentEnv({}, overrides)).toEqual({});
    const claudeEnv = claudeAgentEnv(polluted, overrides);
    expect(claudeEnv.claude_code_entrypoint).toBeUndefined();
    expect(claudeEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(claudeEnv.CLAUDECODE).toBeUndefined();
    expect(claudeEnv.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBeUndefined();
    expect(claudeEnv.CLAUDE_CODE_ENTRYPOINT).toBe("liminalia-studio");
    expect(claudeEnv.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
    expect(claudeEnv.CLAUDE_CODE_AUTO_CONNECT_IDE).toBe("0");
    expect(claudeEnv.CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL).toBe("1");
    expect(claudeEnv.ANTHROPIC_API_KEY).toBe("sk-ant-user");
    expect(claudeEnv.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(claudeEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(claudeEnv.GEMINI_API_KEY).toBeUndefined();

    // CLAUDE_OPTIONS に非公開の fable を含めない
    const models = CLAUDE_OPTIONS.find((o) => o.id === "model")?.choices.map((c) => c.value) ?? [];
    expect(models).not.toContain("fable");
  });
});

describe("即時停止理由の分類（providerStopReason）", () => {
  it("レート制限・サブスクリプション拒否・アカウント制限・認証切れを分類し、通常の文や一時エラーは null にする", () => {
    expect(providerStopReason("Error 429: rate_limit_error - Too Many Requests")?.kind).toBe("rate_limit");
    expect(providerStopReason("You've hit your usage limit. Resets at 5pm.")?.kind).toBe("rate_limit");
    expect(providerStopReason("Extra usage is required to continue.")?.kind).toBe("rate_limit");
    expect(providerStopReason("insufficient_quota: quota exceeded")?.kind).toBe("rate_limit");
    expect(providerStopReason("oauth_org_not_allowed")?.kind).toBe("subscription");
    expect(providerStopReason("Claude Code can't use your Claude subscription")?.kind).toBe("subscription");
    expect(providerStopReason("Third-party apps now draw from extra usage")?.kind).toBe("subscription");
    expect(providerStopReason("Third-party clients are not allowed for this subscription")?.kind).toBe("subscription");
    expect(providerStopReason("Your account has been suspended due to violation of terms")?.kind).toBe("account");
    expect(providerStopReason("Authentication required: please sign in")?.kind).toBe("auth");

    // 通常の物語文や一時通信切断は誤検知しない
    expect(providerStopReason("駅前の改札を通り抜けて、二人は階段をのぼった。")).toBeNull();
    expect(providerStopReason("ECONNRESET: socket hang up")).toBeNull();
    expect(providerStopReason("Failed to load author metadata")).toBeNull();
  });
});

describe("呼び出し保護（AgentGuard）", () => {
  it("複数の待機が同時に目覚めても、各呼び出し間の最小間隔を守る", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const guard = new AgentGuard({ minGapMs: 100 });
      const starts: number[] = [];
      const jobs = Array.from({ length: 5 }, () => guard.run("agent", async () => starts.push(Date.now())));
      await vi.advanceTimersByTimeAsync(500);
      await Promise.all(jobs);
      expect(starts).toEqual([0, 100, 200, 300, 400]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ISO のリセット時刻を読み、並行して届いた短い制限では解除を早めない", () => {
    const now = Date.parse("2026-12-11T06:00:00Z");
    const guard = new AgentGuard({ now: () => now });
    guard.recordError("agent", "HTTP 429. Resets at 2026-12-11T06:30:00Z");
    expect(guard.cooldownOf("agent")?.until).toBe(now + 30 * 60_000);
    guard.recordError("agent", "HTTP 429");
    expect(guard.cooldownOf("agent")?.until).toBe(now + 30 * 60_000);
    expect(providerStopReason("429 回目の朝")).toBeNull();
  });

  it("同一エージェントの同時実行数と起動間隔を制限し、レート制限・規約拒否のあとはクールダウンで遮断する", async () => {
    let now = 1_000;
    const guard = new AgentGuard({
      maxConcurrentPerAgent: 2,
      minGapMs: 0,
      rateLimitCooldownMs: 60_000,
      policyCooldownMs: 300_000,
      now: () => now,
    });

    let active = 0;
    let peak = 0;
    let releaseFirst!: () => void;
    const hold = new Promise<void>((r) => (releaseFirst = r));

    const job = async (wait = false) =>
      guard.run("claude", async () => {
        active++;
        peak = Math.max(peak, active);
        if (wait) await hold;
        else await new Promise((r) => setTimeout(r, 5));
        active--;
        return "ok";
      });

    const p1 = job(true);
    const p2 = job(true);
    const p3 = job(false);
    await new Promise((r) => setTimeout(r, 15));
    expect(peak).toBe(2);
    releaseFirst();
    await Promise.all([p1, p2, p3]);
    expect(peak).toBe(2);

    // レート制限を記録したら、クールダウンが終わるまで再実行を遮断する
    const msg = guard.recordError("claude", "429 Too Many Requests: rate_limit_error");
    expect(msg).toContain("レート制限");
    await expect(guard.run("claude", async () => "never")).rejects.toThrow(/保護のためあと 60 秒/);

    // 別エージェントは遮断しない
    expect(await guard.run("codex", async () => "codex-ok")).toBe("codex-ok");

    // 時間経過後は再び通る
    now += 61_000;
    expect(await guard.run("claude", async () => "recovered")).toBe("recovered");

    // リセット時刻ヒント（例: try again in 5 minutes）があればクールダウンをそこまで延長する
    expect(parseRateLimitCooldownMs("Rate limited. Please try again in 5 minutes.", now)).toBe(5 * 60_000);
    guard.recordError("claude", "Extra usage is required. Please try again in 5 minutes.");
    now += 120_000;
    await expect(guard.run("claude", async () => "still-cooling")).rejects.toThrow(/保護のためあと 180 秒/);
    now += 181_000;
    expect(await guard.run("claude", async () => "recovered-after-5m")).toBe("recovered-after-5m");
  });
});

describe.skipIf(process.platform === "win32")("子プロセス起動時の環境・フラグ・clientInfo の実地検証", { timeout: 20_000 }, () => {
  it("Claude 読み取り専用相談は汚染環境変数を落として liminalia-studio・no-session-persistence・disableAllHooks で起動する", async () => {
    const script = join(work, "inspect-claude.mjs");
    writeFileSync(
      script,
      [
        'import { readFileSync, statSync } from "node:fs";',
        'import { createInterface } from "node:readline";',
        "const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');",
        "createInterface({ input: process.stdin }).on('line', (line) => {",
        "  const m = JSON.parse(line);",
        "  if (m.type === 'control_request' && m.request.subtype === 'initialize') {",
        "    return send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });",
        "  }",
        "  if (m.type === 'user') {",
        "    const argv = process.argv.slice(2);",
        "    const fileIdx = argv.indexOf('--append-system-prompt-file');",
        "    const promptPath = fileIdx >= 0 ? argv[fileIdx + 1] : null;",
        "    const payload = JSON.stringify({",
        "      argv,",
        "      promptText: promptPath ? readFileSync(promptPath, 'utf8') : null,",
        "      promptMode: promptPath ? (statSync(promptPath).mode & 0o777) : null,",
        "      electron: process.env.ELECTRON_RUN_AS_NODE ?? null,",
        "      claudecode: process.env.CLAUDECODE ?? null,",
        "      entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,",
        "      remoteMcp: process.env.ENABLE_CLAUDEAI_MCP_SERVERS ?? null,",
        "      ideConnect: process.env.CLAUDE_CODE_AUTO_CONNECT_IDE ?? null,",
        "      limStore: process.env.LIMINALIA_AGENT_STORE ?? null,",
        "    });",
        "    send({ type: 'assistant', message: { id: 'a1', content: [{ type: 'text', text: payload }] } });",
        "    send({ type: 'result', subtype: 'success', result: payload });",
        "  }",
        "});",
      ].join("\n"),
    );
    const bin = join(work, "fake-claude-bin");
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(bin, 0o755);

    const def: AgentDefinition = { id: "claude", name: "Claude Code", protocol: "claude", command: bin, args: [], source: "built-in" };
    const session = await startConsult(def, {
      instructions: "-先頭ハイフンの指示",
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "claude-desktop-3p",
        LIMINALIA_AGENT_STORE: "/secret",
      },
    });
    try {
      const r = await session.ask("check");
      expect(r.reason).toBe("done");
      const parsed = JSON.parse(r.text) as {
        argv: string[];
        promptText: string | null;
        promptMode: number | null;
        electron: string | null;
        claudecode: string | null;
        entrypoint: string | null;
        remoteMcp: string | null;
        ideConnect: string | null;
        limStore: string | null;
      };
      expect(parsed.argv).not.toContain("--append-system-prompt");
      expect(parsed.argv).toContain("--append-system-prompt-file");
      expect(parsed.promptText).toBe("-先頭ハイフンの指示");
      expect(parsed.promptMode).toBe(0o600);
      expect(parsed.electron).toBeNull();
      expect(parsed.claudecode).toBeNull();
      expect(parsed.limStore).toBeNull();
      expect(parsed.entrypoint).toBe("liminalia-studio");
      expect(parsed.remoteMcp).toBe("false");
      expect(parsed.ideConnect).toBe("0");
      expect(parsed.argv).toContain("--no-session-persistence");
      const settingsIdx = parsed.argv.indexOf("--settings");
      expect(settingsIdx).toBeGreaterThanOrEqual(0);
      expect(JSON.parse(parsed.argv[settingsIdx + 1]!)).toEqual({ disableAllHooks: true });
    } finally {
      await session.close();
    }
  });

  it("ACP と CLI でも ELECTRON_RUN_AS_NODE や CODEX_INTERNAL_ORIGINATOR_OVERRIDE を落とし、clientInfo に実バージョンを載せる", async () => {
    const acpScript = join(work, "inspect-acp.mjs");
    writeFileSync(
      acpScript,
      [
        'import { createInterface } from "node:readline";',
        "let initVersion = '';",
        "const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');",
        "createInterface({ input: process.stdin }).on('line', (line) => {",
        "  const m = JSON.parse(line);",
        "  if (m.method === 'initialize') {",
        "    initVersion = m.params?.clientInfo?.version ?? '';",
        "    return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'inspect', version: '1.0' } } });",
        "  }",
        "  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's1' } });",
        "  if (m.method === 'session/prompt') {",
        "    const text = JSON.stringify({ version: initVersion, electron: process.env.ELECTRON_RUN_AS_NODE ?? null, originator: process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE ?? null });",
        "    send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });",
        "    return send({ id: m.id, result: { stopReason: 'end_turn' } });",
        "  }",
        "});",
      ].join("\n"),
    );
    const acpDef: AgentDefinition = { id: "acp:inspect", name: "Inspect ACP", protocol: "acp", command: process.execPath, args: [acpScript], source: "local" };
    const acpSession = await startConsult(acpDef, {
      instructions: "test",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "spoofed" },
    });
    try {
      const r = await acpSession.ask("hello");
      expect(JSON.parse(r.text)).toEqual({ version: CLIENT_VERSION, electron: null, originator: null });
    } finally {
      await acpSession.close();
    }

    const cliScript = join(work, "inspect-cli.mjs");
    writeFileSync(cliScript, "process.stdout.write(JSON.stringify({ electron: process.env.ELECTRON_RUN_AS_NODE ?? null, claudecode: process.env.CLAUDECODE ?? null }));\n");
    const out: string[] = [];
    const cliSession = await startCli(
      { id: "cli:inspect", name: "Inspect CLI", protocol: "cli", command: process.execPath, args: [cliScript], prompt: "stdin", source: "local" },
      {
        cwd: work,
        instructions: "test",
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CLAUDECODE: "1" },
        onEvent: (e) => {
          if (e.type === "message") out.push(e.text);
        },
      },
    );
    await cliSession.prompt("go");
    await cliSession.close();
    expect(JSON.parse(out.join(""))).toEqual({ electron: null, claudecode: null });
  });

  it("サードパーティ製ハーネスと公式・ローカルハーネスを正しく区分する", () => {
    const byId = new Map(BUILT_IN_AGENTS.map((a) => [a.id, a]));
    expect(isThirdPartyHarness(byId.get("claude")!)).toBe(false);
    expect(isThirdPartyHarness(byId.get("codex")!)).toBe(false);
    expect(isThirdPartyHarness(byId.get("acp:antigravity")!)).toBe(false);
    expect(isThirdPartyHarness(byId.get("acp:gemini")!)).toBe(false);
    expect(isThirdPartyHarness(byId.get("acp:claude-agent-acp")!)).toBe(false);
    expect(isThirdPartyHarness(byId.get("acp:codex-acp")!)).toBe(false);
    expect(isThirdPartyHarness({ id: "local:custom", source: "local" })).toBe(false);

    expect(isThirdPartyHarness(byId.get("acp:opencode")!)).toBe(true);
    expect(isThirdPartyHarness(byId.get("acp:kilo")!)).toBe(true);
    expect(isThirdPartyHarness(byId.get("acp:goose")!)).toBe(true);
    expect(isThirdPartyHarness(byId.get("cli:aider")!)).toBe(true);
    expect(isThirdPartyHarness({ id: "acp:some-registry-pkg", source: "registry" })).toBe(true);
  });

  it("通常終了でも EOF を受けてすぐ終了する親の配下を回収する", async () => {
    const helper = "process.on('SIGTERM', () => {}); console.log(process.pid); setTimeout(() => {}, 10000)";
    const agent = [
      'const { spawn } = require("node:child_process");',
      'const child = spawn(process.execPath, ["-e", ' + JSON.stringify(helper) + '], { stdio: ["ignore", "pipe", "ignore"] });',
      'child.stdout.once("data", data => console.log(JSON.stringify({ pid: Number(data) })));',
      'process.stdin.resume().once("end", () => process.exit(0));',
    ].join("\n");
    const session = startLineProcess(process.execPath, ["-e", agent], { cwd: work, env: process.env });
    const pid = await new Promise<number>((resolve) => session.onMessage((message) => resolve(Number(message.pid))));
    try {
      await Promise.all([session.close(), session.close()]);
      await expect.poll(() => {
        try { process.kill(pid, 0); return true; } catch { return false; }
      }).toBe(false);
    } finally {
      try { process.kill(pid, "SIGKILL"); } catch { /* 終了済み */ }
    }
  });

  it("親プロセスが SIGKILL で即死しても、エージェントと SIGTERM を無視する配下 MCP 子プロセスまで回収する", async () => {
    const pidFile = join(work, "sigkill-tree-pids.json");
    const mcpScript = join(work, "fake-mcp-grandchild.mjs");
    writeFileSync(
      mcpScript,
      [
        "process.on('SIGTERM', () => {});",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    const agentScript = join(work, "fake-tree-agent.mjs");
    writeFileSync(
      agentScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        `const mcp = spawn(process.execPath, [${JSON.stringify(mcpScript)}], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ agentPid: process.pid, mcpPid: mcp.pid }));`,
        "process.stdout.write(JSON.stringify({ ready: true }) + '\\n');",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    const rpcPath = join(import.meta.dirname, "../src/rpc.ts");
    const holderScript = join(work, "holder-parent.ts");
    writeFileSync(
      holderScript,
      [
        `import { startLineProcess } from ${JSON.stringify(rpcPath)};`,
        `const lp = startLineProcess(process.execPath, [${JSON.stringify(agentScript)}], { cwd: ${JSON.stringify(work)}, env: process.env });`,
        "lp.onMessage((m) => {",
        "  if (m.ready) process.stdout.write('HOLDER_READY\\n');",
        "});",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );

    const holder = spawn(process.execPath, ["--experimental-transform-types", holderScript], { stdio: ["ignore", "pipe", "pipe"] });
    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        // ESRCH なら既に終了している
        return false;
      }
    };
    try {
      await new Promise<void>((resolve, reject) => {
        let out = "";
        holder.stdout!.setEncoding("utf8");
        holder.stdout!.on("data", (chunk: string) => {
          out += chunk;
          if (out.includes("HOLDER_READY")) resolve();
        });
        holder.once("exit", (code) => reject(new Error(`holder exited early: ${code}`)));
      });
      expect(existsSync(pidFile)).toBe(true);
      const { agentPid, mcpPid } = JSON.parse(readFileSync(pidFile, "utf8")) as { agentPid: number; mcpPid: number };
      expect(isAlive(agentPid)).toBe(true);
      expect(isAlive(mcpPid)).toBe(true);

      // 親プロセスを SIGKILL で即死させる（process.on('exit') が一切走らない状態）
      process.kill(holder.pid!, "SIGKILL");

      await expect.poll(() => isAlive(agentPid) || isAlive(mcpPid), { timeout: 4000, interval: 50 }).toBe(false);
    } finally {
      try {
        if (holder.exitCode === null && holder.signalCode === null && holder.pid) process.kill(holder.pid, "SIGKILL");
      } catch {
        // 既に終了している場合は無視する
      }
    }
  });
});
