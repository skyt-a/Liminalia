import { execFileSync, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import spawn from "cross-spawn";
import { cleanAgentEnv } from "./env.ts";

/**
 * 子プロセスの標準入出力を介して改行区切り JSON（NDJSON）で通信する基盤モジュール（ACP, Codex App Server 用）。
 * JSON-RPC 2.0 のリクエスト／レスポンス管理と、子プロセス側からの逆方向リクエスト（承認確認など）のハンドリングを提供する。
 */

/**
 * 親プロセスが SIGKILL 等で強制終了した際にも、起動中のエージェントと配下の MCP 子プロセスを回収する軽量監視スクリプト。
 * detached を使わないため Windows でコンソールウィンドウがちらつかず、POSIX 端末の SIGHUP 伝播も維持される。
 */
const WATCHDOG_SCRIPT = [
  'const { execFileSync, spawnSync } = require("node:child_process");',
  "const owner = process.ppid;",
  "const pids = new Set();",
  "let closing = false;",
  "const alive = (pid) => {",
  "  if (!pid || pid <= 1) return false;",
  '  try { process.kill(pid, 0); return true; } catch (e) { return Boolean(e && e.code === "EPERM"); }',
  "};",
  "const collectTree = (roots) => {",
  "  const byParent = new Map();",
  "  try {",
  '    const out = execFileSync("ps", ["-ax", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 1500 });',
  "    for (const line of out.split(/\\r?\\n/)) {",
  "      const m = /^\\s*(\\d+)\\s+(\\d+)/.exec(line);",
  "      if (!m) continue;",
  "      const pid = Number(m[1]), ppid = Number(m[2]);",
  "      if (pid === process.pid) continue;",
  "      let list = byParent.get(ppid);",
  "      if (!list) { list = []; byParent.set(ppid, list); }",
  "      list.push(pid);",
  "    }",
  "  } catch { /* fallback to direct pids */ }",
  "  const seen = new Set();",
  "  const queue = [...roots];",
  "  while (queue.length > 0) {",
  "    const cur = queue.shift();",
  "    if (!cur || cur <= 1 || seen.has(cur)) continue;",
  "    seen.add(cur);",
  "    for (const ch of byParent.get(cur) || []) if (!seen.has(ch)) queue.push(ch);",
  "  }",
  "  return [...seen];",
  "};",
  "const cleanup = () => {",
  "  if (closing) return;",
  "  closing = true;",
  "  clearInterval(timer);",
  "  if (pids.size === 0) process.exit(0);",
  '  if (process.platform === "win32") {',
  "    for (const pid of pids) {",
  '      try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 3000 }); } catch { /* ignore */ }',
  "    }",
  "    process.exit(0);",
  "  }",
  "  const targets = collectTree(pids);",
  '  for (const pid of targets) { try { process.kill(pid, "SIGTERM"); } catch { /* ignore */ } }',
  "  setTimeout(() => {",
  "    const remain = collectTree(targets).filter(alive);",
  '    for (const pid of remain) { try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ } }',
  "    process.exit(0);",
  "  }, 250);",
  "};",
  'let buf = "";',
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let at;",
  '  while ((at = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, at).trim();",
  "    buf = buf.slice(at + 1);",
  "    if (!line) continue;",
  "    const pid = Number(line.slice(1));",
  "    if (!Number.isInteger(pid) || pid <= 1) continue;",
  '    if (line[0] === "+") pids.add(pid);',
  '    else if (line[0] === "-") pids.delete(pid);',
  "  }",
  "});",
  'process.stdin.on("end", cleanup);',
  'process.stdin.on("close", cleanup);',
  'process.stdin.on("error", cleanup);',
  "const timer = setInterval(() => {",
  "  if (process.ppid !== owner || !alive(owner)) cleanup();",
  "}, 500);",
].join("\n");

function collectPosixDescendants(rootPid: number): number[] {
  const byParent = new Map<number, number[]>();
  try {
    const out = execFileSync("ps", ["-ax", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 1500 });
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s*(\d+)\s+(\d+)/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      if (pid === process.pid) continue;
      const list = byParent.get(ppid);
      if (list) list.push(pid);
      else byParent.set(ppid, [pid]);
    }
  } catch {
    // ps が使えない環境では直下の PID のみ終了する
    return [rootPid];
  }
  const seen = new Set<number>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur <= 1 || seen.has(cur)) continue;
    seen.add(cur);
    for (const ch of byParent.get(cur) ?? []) {
      if (!seen.has(ch)) queue.push(ch);
    }
  }
  return [...seen];
}

function signalPid(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    // 自然終了した PID や操作できない PID への送信は繰り返さない。
    return false;
  }
}

/** 親が先に終了しても、終了前に確認した子孫には最後まで停止を届ける。 */
async function stopDescendants(pids: number[]): Promise<void> {
  let remaining = pids.filter((pid) => signalPid(pid, "SIGTERM"));
  for (let i = 0; remaining.length && i < 10; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    remaining = remaining.filter((pid) => signalPid(pid, 0));
  }
  for (const pid of remaining) signalPid(pid, "SIGKILL");
}

function descendants(child: ChildProcess): number[] {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return [];
  return collectPosixDescendants(child.pid).filter((pid) => pid !== child.pid);
}

/** Windows は親が存在する間にツリーをまとめて終了する。 */
async function stopWindowsTree(child: ChildProcess): Promise<void> {
  const killer = nodeSpawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  await new Promise<void>((resolve) => {
    killer.once("error", () => { child.kill(); resolve(); });
    killer.once("close", (code) => { if (code !== 0) child.kill(); resolve(); });
  });
}

export async function terminateChildTree(child: ChildProcess | null): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") return stopWindowsTree(child);
  const helpers = stopDescendants(descendants(child));
  const done = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill("SIGTERM");
  const hard = setTimeout(() => child.kill("SIGKILL"), 1500);
  try {
    await Promise.all([done, helpers]);
  } finally {
    clearTimeout(hard);
  }
}

/** 起動中のエージェント子プロセス集合。開発サーバー終了時（Ctrl+C, process.exit, SIGKILL 等）に残存プロセスが作業コピーを書き換えないよう確実に停止する。 */
const children = new Set<ChildProcess>();
let exitHooked = false;
let watchdog: ChildProcess | null = null;

function ensureWatchdog(): ChildProcess | null {
  if (watchdog && watchdog.exitCode === null && watchdog.stdin?.writable) return watchdog;
  try {
    const cp = nodeSpawn(process.execPath, ["-e", WATCHDOG_SCRIPT], {
      stdio: ["pipe", "ignore", "ignore"],
      env: {
        PATH: process.env.PATH ?? "",
        ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
        ELECTRON_RUN_AS_NODE: "1",
      },
      windowsHide: true,
    });
    cp.unref();
    (cp.stdin as Socket | null)?.unref?.();
    cp.stdin?.on("error", () => undefined);
    cp.on("error", () => {
      if (watchdog === cp) watchdog = null;
    });
    cp.once("close", () => {
      if (watchdog === cp) watchdog = null;
    });
    watchdog = cp;
    for (const existing of children) {
      if (existing.pid && existing.exitCode === null) cp.stdin?.write(`+${existing.pid}\n`);
    }
    return cp;
  } catch {
    // 監視プロセスを起動できない環境でも本体の起動は継続する
    watchdog = null;
    return null;
  }
}

export function trackChild(child: ChildProcess): void {
  children.add(child);
  const pid = child.pid;
  if (pid) ensureWatchdog()?.stdin?.write(`+${pid}\n`);
  child.once("close", () => {
    children.delete(child);
    if (pid && watchdog?.stdin?.writable) watchdog.stdin.write(`-${pid}\n`);
  });
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", () => {
    for (const c of children) c.kill("SIGTERM");
  });
}

/** SDK 経由でも EOF の前に配下のプロセスを確認し、終了まで待つ。 */
export async function closeTrackedChild(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") return terminateChildTree(child);
  // EOF で親が終了する前に子孫を記録して止める。
  const helpers = stopDescendants(descendants(child));
  const done = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.stdin!.end();
  const timer = setTimeout(() => child.kill("SIGTERM"), 1500);
  const hard = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    await Promise.all([done, helpers]);
  } finally {
    clearTimeout(timer);
    clearTimeout(hard);
  }
}

export interface LineProcess {
  readonly child: ChildProcess;
  send(message: unknown): void;
  onMessage(listener: (message: Record<string, unknown>) => void): void;
  onExit(listener: (code: number | null, stderr: string) => void): void;
  close(): Promise<void>;
}

/** クラッシュ時のエラー報告に添付するため保持する標準エラー出力の末尾行数。 */
const STDERR_KEEP = 40;

export function startLineProcess(
  command: string,
  args: readonly string[],
  o: { cwd: string; env: Record<string, string | undefined>; overrides?: Record<string, string | undefined> | undefined },
): LineProcess {
  const env = cleanAgentEnv(o.env, o.overrides);
  const child = spawn(command, args, { cwd: o.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const listeners: ((m: Record<string, unknown>) => void)[] = [];
  const exits: ((code: number | null, stderr: string) => void)[] = [];
  const stderr: string[] = [];
  let buffer = "";
  let exited = false;
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        // JSON 以外の出力行（起動バナーやログ等）は標準エラー履歴に回す
        stderr.push(line);
        if (stderr.length > STDERR_KEEP) stderr.shift();
        continue;
      }
      if (parsed && typeof parsed === "object") for (const l of listeners) l(parsed as Record<string, unknown>);
    }
  });
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) if (line.trim()) stderr.push(line);
    while (stderr.length > STDERR_KEEP) stderr.shift();
  });
  const finish = (code: number | null) => {
    if (exited) return;
    exited = true;
    for (const l of exits) l(code, stderr.join("\n"));
  };
  child.on("close", (code) => finish(code));
  child.on("error", (e) => {
    stderr.push(e.message);
    finish(null);
  });
  // 子プロセス側が先に閉じた stdin への書き込みエラーは無視し、プロセス終了イベント側で処理する
  child.stdin!.on("error", () => undefined);
  trackChild(child);
  let closing: Promise<void> | undefined;
  return {
    child,
    send(message) {
      if (!exited && child.stdin!.writable) child.stdin!.write(`${JSON.stringify(message)}\n`);
    },
    onMessage(l) {
      listeners.push(l);
    },
    onExit(l) {
      exits.push(l);
    },
    close() {
      return closing ??= exited ? Promise.resolve() : closeTrackedChild(child);
    },
  };
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** JSON-RPC 2.0 クライアント／サーバー双方向インターフェース（リクエストは id あり、通知は id なし、相手からのリクエストは onRequest で処理）。 */
export interface JsonRpc {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  notify(method: string, params?: unknown): void;
  onNotification(listener: (method: string, params: Record<string, unknown>) => void): void;
  /** 子プロセスからのリクエストを処理するハンドラを登録する。戻り値を result、スローされた例外を error として返送する。 */
  onRequest(handler: (method: string, params: Record<string, unknown>, id: string | number) => Promise<unknown> | unknown): void;
  /** 保留中のリクエストに対して後からレスポンスを返す（ユーザーの承認待ちなど非同期で応答する場合に使用）。 */
  respond(id: string | number, result: unknown): void;
  respondError(id: string | number, code: number, message: string): void;
  readonly process: LineProcess;
}

/** 非同期遅延応答マーカー（onRequest ハンドラがこのシンボルを返した場合、即座に応答せず後続の respond 呼び出しを待つ）。 */
export const LATER = Symbol("later");

export function jsonRpc(proc: LineProcess, o: { jsonrpcField?: boolean } = {}): JsonRpc {
  const withVersion = o.jsonrpcField !== false;
  let next = 1;
  const waiting = new Map<string | number, { resolve(v: unknown): void; reject(e: Error): void; method: string }>();
  const notes: ((method: string, params: Record<string, unknown>) => void)[] = [];
  let handler: ((method: string, params: Record<string, unknown>, id: string | number) => Promise<unknown> | unknown) | null = null;
  const base = () => (withVersion ? { jsonrpc: "2.0" } : {});
  const respond = (id: string | number, result: unknown) => proc.send({ ...base(), id, result });
  const respondError = (id: string | number, code: number, message: string) => proc.send({ ...base(), id, error: { code, message } });
  proc.onMessage((m) => {
    const id = m.id as string | number | undefined;
    const method = typeof m.method === "string" ? m.method : null;
    if (method && id !== undefined && id !== null) {
      const params = (m.params ?? {}) as Record<string, unknown>;
      if (!handler) return respondError(id, -32601, `Method not found: ${method}`);
      Promise.resolve()
        .then(() => handler!(method, params, id))
        .then((result) => {
          if (result !== LATER) respond(id, result ?? null);
        })
        .catch((e: unknown) => respondError(id, e instanceof RpcError && e.code ? e.code : -32603, e instanceof Error ? e.message : String(e)));
      return;
    }
    if (method) {
      for (const l of notes) l(method, (m.params ?? {}) as Record<string, unknown>);
      return;
    }
    if (id !== undefined && id !== null && waiting.has(id)) {
      const w = waiting.get(id)!;
      waiting.delete(id);
      const err = m.error as { message?: string; code?: number; data?: unknown } | undefined;
      if (err) w.reject(new RpcError(err.message ?? `${w.method} failed`, err.code, err.data));
      else w.resolve(m.result);
    }
  });
  let exitError: RpcError | null = null;
  proc.onExit((code, stderr) => {
    const why = new RpcError(`エージェントが終わりました（${code ?? "?"}）${stderr ? `\n${stderr.split("\n").slice(-8).join("\n")}` : ""}`);
    exitError = why;
    for (const w of waiting.values()) w.reject(why);
    waiting.clear();
  });
  return {
    request<T>(method: string, params?: unknown): Promise<T> {
      if (exitError) return Promise.reject(exitError);
      const id = next++;
      return new Promise<T>((resolve, reject) => {
        waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
        proc.send({ ...base(), id, method, ...(params === undefined ? {} : { params }) });
      });
    },
    notify(method, params) {
      proc.send({ ...base(), method, ...(params === undefined ? {} : { params }) });
    },
    onNotification(l) {
      notes.push(l);
    },
    onRequest(h) {
      handler = h;
    },
    respond,
    respondError,
    process: proc,
  };
}

/** Promise にタイムアウトを設定する（ms ミリ秒経過しても完了しなければエラーにする）。 */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what}が ${Math.round(ms / 1000)} 秒たっても返りません`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** プロジェクト MCP ツールのうち、ユーザー承認なしで実行を許可する安全なツール一覧（作業コピー内の読み取り・構文チェック・シナリオ編集）。 */
export const SAFE_MCP_TOOLS = ["scenario_guide", "command_reference", "list_files", "read_scenario", "write_scenario", "edit_scenario", "check", "check_text", "trace", "reach", "story_map", "line_state", "scene_context", "search", "query", "read_cast", "read_settings", "list_variables", "list_macros", "text_stats", "run_tests", "coverage"];
