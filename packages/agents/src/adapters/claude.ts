import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";
import spawn from "cross-spawn";
import type { CanUseTool, EffortLevel, PermissionResult, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeAgentEnv } from "../env.ts";
import { PROJECT_MCP_READ_TOOLS } from "@liminalia/editor/approval-rules";
import { approvalLevel } from "../approval.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerErrorDetail, providerStopReason } from "../login.ts";
import { closeTrackedChild, SAFE_MCP_TOOLS, trackChild, withTimeout } from "../rpc.ts";
import { currentText, proposal, type EditProposal } from "./edit-proposal.ts";
import { imageBase64, withAttachmentNote } from "../attachments.ts";
import type { AgentCapabilities, AgentDefinition, AgentEvent, AgentOption, AgentSession, ApprovalOption, PromptAttachment, SessionStart } from "../types.ts";

/** 公式 SDK のストリーミング入力を維持し、追加プロンプトも同じセッションで処理する。起動タイムアウトは 60 秒。 */
const START_TIMEOUT = 60_000;

const OPTIONS: ApprovalOption[] = [
  { id: "allow", name: "許可", kind: "allow_once" },
  { id: "deny", name: "断る", kind: "reject_once" },
];

export async function startClaude(def: AgentDefinition, start: SessionStart): Promise<AgentSession> {
  if (start.resumeSessionId && !start.readOnly) {
    try {
      return await openClaude(def, start, start.resumeSessionId);
    } catch (e) {
      if (providerStopReason(providerErrorDetail(e))) throw e;
      // セッションが期限切れ・削除済みのときは新規セッションへフォールバックする
    }
  }
  return openClaude(def, start, undefined);
}

async function openClaude(def: AgentDefinition, start: SessionStart, resumeId: string | undefined): Promise<AgentSession> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const temp = mkdtempSync(join(tmpdir(), "liminalia-claude-"));
  const o = start.options ?? {};
  const extraArgs: Record<string, string> = {};
  const ask = approvalLevel(start.options) === "ask";
  const inputStream = new PassThrough({ objectMode: true });
  let child: ChildProcess | undefined;
  let sdk: Query | undefined;
  let stderr = "";
  const emit = start.onEvent;
  const waiting = new Map<string, (allow: boolean) => void>();
  let approvalCount = 0;
  let closed = false;
  /** プロセス終了済みフラグ（以降のプロンプトは送信できないため、待機せず即座に失敗を返す）。 */
  let exited = false;
  let turnDone: ((e: AgentEvent & { type: "turn-end" }) => void) | null = null;
  let interrupted = false;
  let rejection: string | undefined;
  /** --include-partial-messages の thinking_delta で思考テキストを配信済みか（確定した assistant メッセージでの重複出力を防ぐ）。 */
  let streamedThinking = false;
  const info: { name?: string; version?: string } = { name: def.name };
  let providerSessionId = resumeId;
  const toolNames = new Map<string, string>();

  const canUseTool: CanUseTool = async (tool, input, req) => {
    if (start.readOnly) {
      const allowed = start.mcp && start.readOnlyMcpTools?.some((t) => tool === `mcp__${start.mcp!.name}__${t}`);
      return allowed ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "相談では道具を使えません" };
    }
    if (closed || interrupted || req.signal.aborted) return { behavior: "deny", message: "作者が断りました" };
    return new Promise<PermissionResult>((resolve) => {
      const key = `a${++approvalCount}`;
      const abort = () => waiting.get(key)?.(false);
      waiting.set(key, (allow) => {
        waiting.delete(key);
        req.signal.removeEventListener("abort", abort);
        resolve(allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "作者が断りました" });
        emit({ type: "approval-resolved", id: key, choice: allow ? "allow" : "deny" });
      });
      req.signal.addEventListener("abort", abort, { once: true });
      const detail = typeof input.command === "string" ? input.command : typeof input.file_path === "string" ? input.file_path : typeof req.description === "string" ? req.description : undefined;
      const description =
        typeof input.description === "string" && input.description.trim()
          ? input.description.trim()
          : typeof req.description === "string" && req.description.trim()
            ? req.description.trim()
            : undefined;
      const kind = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool) ? "edit" : tool === "Bash" ? "command" : /^(Read|Glob|Grep|LS)$/.test(tool) ? "read" : "tool";
      // 承認ルールの照合とリスク判定に使う情報（省略前のコマンド全文、対象パス、編集差分）を抽出する。
      // パス指定のない Glob / Grep はパスを渡さない（作業ディレクトリ内なら Claude Code は確認を求めないため、確認が来た時点で外部参照としてユーザーに承認を求める）。
      // Glob の pattern が絶対パス、~、..、ドライブレターで始まる場合は、それを対象パスとして扱う
      const pattern = tool === "Glob" && typeof input.pattern === "string" && /^(\/|~|\.\.|[A-Za-z]:[\\/])/.test(input.pattern) ? input.pattern : null;
      const path = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : typeof input.path === "string" ? input.path : pattern;
      const edit = claudeEdit(tool, input, start.cwd);
      emit({
        type: "approval",
        id: key,
        title: String(req.displayName ?? tool),
        ...(detail ? { detail: String(detail).slice(0, 400) } : {}),
        ...(description ? { description: description.slice(0, 400) } : {}),
        options: OPTIONS,
        kind,
        ...(tool ? { tool } : {}),
        ...(kind === "command" && typeof input.command === "string" ? { command: input.command } : {}),
        ...(path ? { paths: [path] } : {}),
        ...(edit ? { edit } : {}),
      });
    });
  };

  function receive(m: Record<string, unknown>) {
    const type = m.type;
    if (type === "system" && m.subtype === "init") {
      if (typeof m.session_id === "string" && m.session_id) providerSessionId = m.session_id;
      if (typeof m.claude_code_version === "string") info.version = m.claude_code_version;
      if (typeof m.model === "string") emit({ type: "status", text: m.model });
      return;
    }
    if (type === "stream_event") {
      // 本文のテキストデルタはここではイベント化せず確定時の assistant メッセージで出力するが、ストリーミング進行中であることは通知する
      start.onStream?.();
      const ev = (m.event ?? {}) as Record<string, unknown>;
      if (ev.type === "message_start") streamedThinking = false;
      else if (ev.type === "content_block_delta") {
        const delta = (ev.delta ?? {}) as Record<string, unknown>;
        if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
          streamedThinking = true;
          emit({ type: "thought", text: delta.thinking });
        }
      }
      return;
    }
    if (type === "rate_limit_event") {
      const info = m.rate_limit_info as { status?: string; resetsAt?: number } | undefined;
      if (info?.status === "rejected") rejection = providerErrorDetail({ message: "rate_limit", resetsAt: info.resetsAt });
      return;
    }
    if (type === "assistant") {
      if (typeof m.error === "string" && providerStopReason(m.error)) rejection ??= m.error;
      const content = ((m.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
      for (const c of content) {
        if (c.type === "text" && typeof c.text === "string") emit({ type: "message", text: c.text, ...(typeof (m.message as { id?: string }).id === "string" ? { id: (m.message as { id: string }).id } : {}), done: true });
        else if (c.type === "thinking" && typeof c.thinking === "string" && !streamedThinking) emit({ type: "thought", text: c.thinking });
        else if (c.type === "tool_use") {
          const name = String(c.name ?? "");
          toolNames.set(String(c.id), name);
          const input = (c.input ?? {}) as Record<string, unknown>;
          const detail = typeof input.file_path === "string" ? input.file_path : typeof input.command === "string" ? input.command : typeof input.pattern === "string" ? input.pattern : undefined;
          emit({ type: "tool", id: String(c.id), title: name, kind: kindOf(name), status: "running", ...(detail ? { detail: String(detail).slice(0, 300) } : {}) });
        }
      }
      streamedThinking = false;
      return;
    }
    if (type === "user") {
      const content = ((m.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
      for (const c of content) {
        if (c.type === "tool_result") {
          const id = String(c.tool_use_id);
          emit({ type: "tool", id, title: toolNames.get(id) ?? "", status: c.is_error ? "failed" : "done" });
        }
      }
      return;
    }
    if (type === "result") {
      if (typeof m.session_id === "string" && m.session_id) providerSessionId = m.session_id;
      const subtype = String(m.subtype ?? "");
      // 認証切れや API エラー時は subtype が success のまま is_error が true になりエラー文が本文として返るため、失敗扱いにする
      const reason = interrupted ? "cancelled" : subtype === "success" && m.is_error !== true ? "done" : subtype.startsWith("error_max") ? "limit" : "failed";
      interrupted = false;
      const detail = [rejection, m.error, m.result, ...(Array.isArray(m.errors) ? m.errors : [])].filter((x) => typeof x === "string" && x).join(" ");
      const end: AgentEvent & { type: "turn-end" } = { type: "turn-end", reason, ...(reason === "failed" ? { error: detail || subtype } : {}) };
      emit(end);
      turnDone?.(end);
      turnDone = null;
    }
  }

  function finish(error?: unknown) {
    exited = true;
    for (const answer of waiting.values()) answer(false);
    const message = stderr.trim().split("\n").slice(-3).join(" ") || (error ? providerErrorDetail(error) : "Claude Code が終わりました");
    if (!closed) emit({ type: "log", text: message });
    turnDone?.(closed || interrupted ? { type: "turn-end", reason: "cancelled" } : { type: "turn-end", reason: "failed", error: rejection ?? message });
    turnDone = null;
  }

  let closing: Promise<void> | undefined;
  async function shutdown() {
    closed = true;
    for (const answer of waiting.values()) answer(false);
    const stopped = child && closeTrackedChild(child);
    inputStream.end();
    try {
      sdk?.close();
      await stopped;
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  function close() {
    return closing ??= shutdown();
  }

  try {
    // システム指示と MCP 設定はコマンドライン引数ではなく一時ファイル経由で渡す（先頭ハイフン、長文シナリオ、機密値でも安全に扱えるようにする）
    const promptFile = join(temp, "instructions.txt");
    writeFileSync(promptFile, start.instructions, { mode: 0o600 });
    extraArgs["append-system-prompt-file"] = promptFile;
    if (start.readOnly) {
      extraArgs.tools = "";
      extraArgs.settings = JSON.stringify({ disableAllHooks: true });
    }
    if (start.mcp) {
      const allowed = start.readOnly ? (start.readOnlyMcpTools ?? []) : ask ? PROJECT_MCP_READ_TOOLS : SAFE_MCP_TOOLS;
      if (allowed.length) extraArgs.allowedTools = allowed.map((t) => `mcp__${start.mcp!.name}__${t}`).join(",");
      const file = join(temp, "mcp.json");
      const { name, command, args, env } = start.mcp;
      writeFileSync(file, JSON.stringify({ mcpServers: { [name]: { command, args, env } } }), { mode: 0o600 });
      extraArgs["mcp-config"] = file;
    }
    sdk = query({
      prompt: inputStream,
      options: {
        cwd: start.cwd,
        env: claudeAgentEnv(start.env, def.env),
        pathToClaudeCodeExecutable: def.command,
        systemPrompt: { type: "preset", preset: "claude_code" },
        includePartialMessages: true,
        canUseTool,
        extraArgs,
        ...(resumeId ? { resume: resumeId } : {}),
        ...(o.model ? { model: o.model } : {}),
        ...(o.effort ? { effort: o.effort as EffortLevel } : {}),
        ...(start.readOnly ? { strictMcpConfig: true, persistSession: false } : !ask ? { permissionMode: "acceptEdits" } : {}),
        spawnClaudeCodeProcess(options) {
          const proc = spawn(options.command, [...def.args, ...options.args], { cwd: start.cwd, env: options.env, stdio: "pipe", windowsHide: true });
          child = proc;
          trackChild(proc);
          proc.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
          proc.stdin!.on("error", () => undefined);
          return proc as ChildProcessWithoutNullStreams;
        },
      },
    });
    const consume = async (stream: Query) => {
      for await (const message of stream) receive(message);
    };
    // 途中で CLI が終了した場合も、システム指示や MCP 設定の一時ファイルを確実に削除する
    void consume(sdk).then(() => finish(), finish).finally(() => close()).catch((e: unknown) => {
      emit({ type: "log", text: providerErrorDetail(e) });
    });
    await withTimeout(sdk.initializationResult(), START_TIMEOUT, "Claude Code の起動");
  } catch (e) {
    await close();
    const msg = providerErrorDetail(e);
    const detail = stderr && providerStopReason(stderr) ? stderr.trim() : msg;
    throw new Error(providerStopReason(detail)?.kind === "auth" ? `Claude Code にログインしていません。ターミナルで claude を一度起動してログインしてください（${detail}）` : detail);
  }

  const session = sdk;
  const CLAUDE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  const capabilities: AgentCapabilities = { streaming: true, cancel: true, approvals: true, followUp: true, mcp: !!start.mcp, toolEvents: true, images: true };
  return {
    capabilities,
    info,
    get providerSessionId() {
      return providerSessionId;
    },
    prompt(text, attachments) {
      const imageBlocks: { type: "image"; source: { type: "base64"; media_type: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string } }[] = [];
      const sentImages = new Set<PromptAttachment>();
      if (attachments) {
        for (const a of attachments) {
          if (a.kind !== "image" || !CLAUDE_IMAGE_TYPES.has(a.mimeType)) continue;
          const data = imageBase64(a);
          if (data) {
            imageBlocks.push({ type: "image", source: { type: "base64", media_type: a.mimeType as (typeof imageBlocks)[number]["source"]["media_type"], data } });
            sentImages.add(a);
          }
        }
      }
      const body = withAttachmentNote(text, attachments, { includePaths: !start.readOnly, imageSent: (a) => sentImages.has(a) });
      if (closed || exited) return Promise.resolve({ type: "turn-end", reason: "failed", error: "Claude Code が終わっていました" });
      return new Promise((resolve) => {
        rejection = undefined;
        turnDone = resolve;
        inputStream.write({ type: "user", session_id: providerSessionId ?? "", parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text: body }, ...imageBlocks] } } satisfies SDKUserMessage);
      });
    },
    async cancel() {
      interrupted = true;
      for (const answer of waiting.values()) answer(false);
      await session.interrupt();
    },
    answer(approvalId, optionId) {
      waiting.get(approvalId)?.(optionId === "allow");
    },
    close,
  };
}

/** Claude Code の編集系ツール入力から差分プレビュー用の提案を生成する（Edit は置換前後、Write は現在のファイル内容と書き込み内容。他ツールは null）。 */
function claudeEdit(tool: string, input: Record<string, unknown>, cwd: string): EditProposal | null {
  const path = typeof input.file_path === "string" ? input.file_path : null;
  if (!path) return null;
  if (tool === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string") return proposal(cwd, path, input.old_string, input.new_string);
  if (tool === "Write" && typeof input.content === "string") return proposal(cwd, path, currentText(cwd, path), input.content);
  return null;
}

function kindOf(name: string): string {
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) return "edit";
  if (/^(Read|Glob|Grep|LS)$/.test(name)) return "read";
  if (name === "Bash") return "execute";
  if (name.startsWith("mcp__")) return "mcp";
  return "other";
}

/** Claude Code で選択可能なオプション定義（model は最新モデルのエイリアス、effort は --effort に対応）。 */
export const CLAUDE_OPTIONS: AgentOption[] = [
  { id: "model", name: "Model", category: "model", current: "", choices: [{ value: "", name: "Default" }, { value: "opus", name: "Opus" }, { value: "sonnet", name: "Sonnet" }, { value: "haiku", name: "Haiku" }] },
  { id: "effort", name: "Effort", category: "model_config", current: "", choices: [{ value: "", name: "Default" }, ...["low", "medium", "high", "xhigh", "max"].map((e) => ({ value: e, name: e }))] },
];
