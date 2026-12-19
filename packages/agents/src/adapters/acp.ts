import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { isProjectMcpRead, normalizeToolName, PROJECT_MCP_READ_TOOLS } from "@liminalia/editor/approval-rules";
import { containedPath } from "@liminalia/project/contained-path";
import { acpLoginFrom, providerErrorDetail, providerStopReason, type AgentProbe } from "../login.ts";
import { CLIENT_VERSION } from "../env.ts";
import { jsonRpc, LATER, RpcError, startLineProcess, withTimeout } from "../rpc.ts";
import { proposal, type EditProposal } from "./edit-proposal.ts";
import { imageBase64, withAttachmentNote } from "../attachments.ts";
import type { AgentCapabilities, AgentDefinition, AgentEvent, AgentOption, AgentSession, ApprovalOption, PromptAttachment, SessionStart } from "../types.ts";

function acpErrorDetail(e: unknown): string {
  const detail = providerErrorDetail(e);
  return acpLoginFrom(e) === "required" && !providerStopReason(detail) ? "Authentication required: " + detail : detail;
}

/**
 * Agent Client Protocol（https://agentclientprotocol.com）アダプタ。stdio 上の JSON-RPC 2.0 で通信する。
 * エージェント固有の分岐は入れず、ACP 仕様に忠実に実装する
 * （T3 Code の docs/internals/03_providers.md における非一次プロバイダ方針と同様）。
 *
 * - initialize（protocolVersion 1）→ session/new（cwd とプロジェクト用 MCP サーバーを stdio で渡す）→ session/prompt
 * - session/update 通知（agent_message_chunk, agent_thought_chunk, tool_call, tool_call_update, plan）を AgentEvent に変換する
 * - session/request_permission はユーザーに確認を求める（approval イベントを発行し、answer で応答する）
 * - session/cancel で実行を中断する
 * - ファイル読み書き（fs/*）やターミナル機能は capability として公開しない（エージェント自身が作業コピー内のファイルを直接編集する）
 */

// 第三者レジストリのランナーには別プロバイダーの環境変数を引き継がない。
const REGISTRY_HOST_ENV = new Set(["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL"]);
function registryEnv(def: AgentDefinition, env: Record<string, string | undefined>): Record<string, string | undefined> {
  return def.source === "registry" ? Object.fromEntries(Object.entries(env).filter(([name]) => REGISTRY_HOST_ENV.has(name.toUpperCase()))) : env;
}

const PROTOCOL_VERSION = 1;
const START_TIMEOUT = 60_000;

export async function startAcp(def: AgentDefinition, start: SessionStart): Promise<AgentSession> {
  const proc = startLineProcess(def.command, def.args, { cwd: start.cwd, env: registryEnv(def, start.env), overrides: def.env });
  const rpc = jsonRpc(proc);
  const emit = start.onEvent;
  const approvals = new Map<string, string | number>();
  let sessionId = "";
  let closed = false;
  let approvalCount = 0;
  /** ツール種別のマップ（tool_call で受信。権限リクエスト時に省略される場合があるため保持する）。 */
  const toolKinds = new Map<string, string>();
  /** 実行中ツールの情報（tool_call と tool_call_update をマージし、権限リクエスト時に不足するフィールドを補完する）。 */
  const toolCalls = new Map<string, Record<string, unknown>>();
  proc.onExit((code, stderr) => {
    if (closed) return;
    emit({ type: "log", text: `エージェントが終わりました（${code ?? "?"}）${stderr ? `: ${stderr.split("\n").slice(-4).join(" / ")}` : ""}` });
  });

  rpc.onRequest((method, params, id) => {
    if (method === "session/request_permission") {
      const tool = (params.toolCall ?? {}) as Record<string, unknown>;
      // 権限リクエストの toolCall は一部フィールドのみのことがあるため、先行する tool_call の情報（種別、対象パス、入力、編集差分）とマージする
      const seen = toolCalls.get(String(tool.toolCallId ?? "")) ?? {};
      const full: Record<string, unknown> = { ...seen, ...Object.fromEntries(Object.entries(tool).filter(([, v]) => v !== undefined && v !== null)) };
      const rawKind = approvalKind(typeof full.kind === "string" ? full.kind : toolKinds.get(String(tool.toolCallId ?? "")));
      const paths = acpPaths(full);
      const mcpTool = start.mcp ? acpProjectMcpTool(full, start.mcp.name, rawKind, start.readOnlyMcpTools) : null;
      const command = rawKind === "command" ? acpCommand(full.rawInput) : null;
      // agy 1.5.27 等は call_mcp_tool を kind: "execute"（コマンド文字列なし）で送るため、プロジェクト MCP ツールと特定できれば "tool" として扱う
      const kind = rawKind === "command" && mcpTool && !command ? "tool" : rawKind;
      const options: ApprovalOption[] = [];
      if (Array.isArray(params.options)) for (const option of params.options) {
        if (!option || typeof option.optionId !== "string" || !option.optionId) continue;
        const { kind, optionId, name } = option;
        if (kind === "allow_once" || kind === "reject_once" || kind === "allow_always" || kind === "reject_always") {
          options.push({ id: optionId, name: typeof name === "string" ? name : optionId, kind });
        }
      }
      // 相談モードでは許可された読み取り操作のみ単発で承認し、エージェント側の永続設定は変更しない
      if (start.readOnly || options.length === 0) {
        const named = mcpTool ? normalizeToolName(mcpTool) : "";
        // 相談モードでも許可リストに含まれる MCP ツールだけは実行を認める
        const allowed = !!start.mcp && !!start.readOnlyMcpTools?.some((t) => named === `${start.mcp!.name.toLowerCase()}.${t.toLowerCase()}`);
        const readable = allowed || (mcpTool && isProjectMcpRead(named) && paths.every((p) => inside(start.cwd, p) && containedPath(start.cwd, p)));
        const answer = (readable && options.find((o) => o.kind === "allow_once")) || options.find((o) => o.kind === "reject_once");
        return answer ? { outcome: { outcome: "selected", optionId: answer.id } } : { outcome: { outcome: "cancelled" } };
      }
      const key = `a${++approvalCount}`;
      approvals.set(key, id);
      const detail = toolDetail(full, start.cwd);
      const edit = acpEdit(full.content, start.cwd);
      const title = String(tool.title ?? full.title ?? tool.toolCallId ?? "道具を使う許可");
      const description = acpDescription(full, command, title);
      emit({
        type: "approval",
        id: key,
        title,
        ...(mcpTool ? { tool: mcpTool } : {}),
        ...(detail ? { detail } : {}),
        ...(description ? { description: description.slice(0, 400) } : {}),
        options,
        kind,
        ...(command ? { command } : {}),
        ...(paths.length > 0 ? { paths } : {}),
        ...(edit ? { edit } : {}),
      });
      return LATER;
    }
    // 未公開のメソッド（fs/*, terminal/*）が呼ばれた場合は原則 Method not found を返す
    if (method === "fs/read_text_file") {
      // capability として公開していないが、fs/read_text_file が呼ばれた場合は作業コピー内のファイルに限り読み取りを許可する
      const path = String(params.path ?? "");
      if (!inside(start.cwd, path) || !containedPath(start.cwd, path) || !statSync(path, { throwIfNoEntry: false })?.isFile()) throw new RpcError("作業コピーの外は読めません", -32602);
      return { content: readFileSync(path, "utf8") };
    }
    throw new RpcError(`Method not found: ${method}`, -32601);
  });

  rpc.onNotification((method, params) => {
    if (method !== "session/update") return;
    const u = (params.update ?? {}) as Record<string, unknown>;
    const kind = String(u.sessionUpdate ?? "");
    if (kind === "agent_message_chunk") emit({ type: "message", text: textOf(u.content), ...(typeof u.messageId === "string" ? { id: u.messageId } : {}) });
    else if (kind === "agent_thought_chunk") emit({ type: "thought", text: textOf(u.content) });
    else if (kind === "tool_call" || kind === "tool_call_update") {
      if (typeof u.kind === "string" && u.toolCallId !== undefined) toolKinds.set(String(u.toolCallId), u.kind);
      if (u.toolCallId !== undefined) {
        const id = String(u.toolCallId);
        const status = String(u.status ?? "");
        // 完了または失敗したツール呼び出しは破棄する（権限リクエストは完了前に届く）
        if (status === "completed" || status === "failed") toolCalls.delete(id);
        else toolCalls.set(id, { ...(toolCalls.get(id) ?? {}), ...Object.fromEntries(["kind", "title", "name", "toolName", "_meta", "locations", "rawInput", "args", "content"].filter((k) => u[k] !== undefined && u[k] !== null).map((k) => [k, u[k]])) });
      }
      const status = String(u.status ?? (kind === "tool_call" ? "pending" : "in_progress"));
      emit({
        type: "tool",
        id: String(u.toolCallId ?? ""),
        title: String(u.title ?? ""),
        ...(typeof u.kind === "string" ? { kind: u.kind } : {}),
        status: status === "completed" ? "done" : status === "failed" ? "failed" : status === "in_progress" ? "running" : "pending",
        ...(Array.isArray(u.locations) ? { detail: (u.locations as { path?: string; line?: number }[]).map((l) => `${shortPath(start.cwd, l.path ?? "")}${l.line ? `:${l.line}` : ""}`).join(", ") } : {}),
      });
    } else if (kind === "plan") emit({ type: "plan", entries: ((u.entries ?? []) as Record<string, unknown>[]).map((e) => ({ text: String(e.content ?? ""), status: String(e.status ?? "") })) });
  });

  let init: Record<string, unknown>;
  let resumed = false;
  try {
    init = await withTimeout(
      rpc.request<Record<string, unknown>>("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "liminalia-studio", title: "Liminalia Studio", version: CLIENT_VERSION },
      }),
      START_TIMEOUT,
      "エージェントの起動（initialize）",
    );
    const mcpServers = start.mcp ? [{ name: start.mcp.name, command: start.mcp.command, args: start.mcp.args, env: Object.entries(start.mcp.env).map(([name, value]) => ({ name, value })) }] : [];
    const canLoad = ((init.agentCapabilities as Record<string, unknown> | undefined)?.loadSession) === true;
    let opened: Record<string, unknown> | null = null;
    if (start.resumeSessionId && canLoad) {
      try {
        opened = await withTimeout(
          rpc.request<Record<string, unknown>>("session/load", { sessionId: start.resumeSessionId, cwd: start.cwd, mcpServers }),
          START_TIMEOUT,
          "作業の始まり（session/new）",
        );
        sessionId = typeof opened?.sessionId === "string" && opened.sessionId ? opened.sessionId : start.resumeSessionId;
        resumed = true;
      } catch (e) {
        if (providerStopReason(acpErrorDetail(e))) throw e;
        // 前のセッションが期限切れや未保存のときは session/new で新しく始める
        opened = null;
      }
    }
    if (!opened) {
      const created = await withTimeout(
        rpc.request<{ sessionId: string }>("session/new", {
          cwd: start.cwd,
          // stdio 接続の MCP サーバーはすべてのエージェントが対応必須（ACP 仕様の MUST）
          mcpServers,
        }),
        START_TIMEOUT,
        "作業の始まり（session/new）",
      );
      sessionId = created.sessionId;
      opened = created;
    }
    // 選択されたオプションを適用する（configOptions があれば session/set_config_option、なければ models / modes 系メソッドを使用）
    await applyAcpOptions(rpc, sessionId, readAcpOptions(opened), start.options ?? {});
  } catch (e) {
    closed = true;
    await proc.close();
    const detail = acpErrorDetail(e);
    const auth = providerStopReason(detail)?.kind === "auth";
    throw new Error(auth ? `${def.name} にログインしていません。ターミナルで ${def.command} を一度起動してログインしてください（${detail}）` : detail);
  }

  const info = (init.agentInfo ?? {}) as { name?: string; version?: string };
  const promptCaps = ((init.agentCapabilities as Record<string, unknown> | undefined)?.promptCapabilities ?? {}) as Record<string, unknown>;
  const supportsImage = promptCaps.image === true;
  const capabilities: AgentCapabilities = { streaming: true, cancel: true, approvals: true, followUp: true, mcp: true, toolEvents: true, images: supportsImage };
  let first = !resumed;

  return {
    capabilities,
    info: { ...(info.name ? { name: info.name } : {}), ...(info.version ? { version: info.version } : {}) },
    get providerSessionId() {
      return sessionId || undefined;
    },
    async prompt(text, attachments) {
      const imageBlocks: { type: "image"; mimeType: string; data: string }[] = [];
      const sentImages = new Set<PromptAttachment>();
      if (supportsImage && attachments) {
        for (const a of attachments) {
          const data = imageBase64(a);
          if (data) {
            imageBlocks.push({ type: "image", mimeType: a.mimeType, data });
            sentImages.add(a);
          }
        }
      }
      // システム指示は初回プロンプトにのみ付与する（ACP に専用フィールドがないため）
      const body = withAttachmentNote(first ? `${start.instructions}\n\n---\n\n${text}` : text, attachments, {
        includePaths: !start.readOnly,
        imageSent: (a) => sentImages.has(a),
      });
      first = false;
      try {
        const r = await rpc.request<{ stopReason?: string }>("session/prompt", { sessionId, prompt: [{ type: "text", text: body }, ...imageBlocks] });
        const reason = r.stopReason === "cancelled" ? "cancelled" : r.stopReason === "refusal" ? "refused" : r.stopReason === "max_tokens" || r.stopReason === "max_turn_requests" ? "limit" : "done";
        const end: AgentEvent & { type: "turn-end" } = { type: "turn-end", reason };
        emit(end);
        return end;
      } catch (e) {
        const end: AgentEvent & { type: "turn-end" } = { type: "turn-end", reason: "failed", error: acpErrorDetail(e) };
        emit(end);
        return end;
      }
    },
    async cancel() {
      rpc.notify("session/cancel", { sessionId });
      // 保留中の承認リクエストはすべて cancelled で応答する（ACP 仕様の MUST）
      for (const [key, id] of approvals) {
        rpc.respond(id, { outcome: { outcome: "cancelled" } });
        emit({ type: "approval-resolved", id: key, choice: "cancelled" });
      }
      approvals.clear();
    },
    answer(approvalId, optionId) {
      const id = approvals.get(approvalId);
      if (id === undefined) return;
      approvals.delete(approvalId);
      rpc.respond(id, { outcome: { outcome: "selected", optionId } });
      emit({ type: "approval-resolved", id: approvalId, choice: optionId });
    },
    async close() {
      closed = true;
      await proc.close();
    },
  };
}

function textOf(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const c = content as Record<string, unknown>;
  if (c.type === "text" && typeof c.text === "string") return c.text;
  return "";
}

function inside(root: string, path: string): boolean {
  if (!isAbsolute(path)) return false;
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function shortPath(root: string, path: string): string {
  return inside(root, path) ? relative(root, path).split("\\").join("/") : path;
}

function toolDetail(tool: Record<string, unknown>, cwd: string): string | undefined {
  const parts: string[] = [];
  if (typeof tool.kind === "string") parts.push(tool.kind);
  if (Array.isArray(tool.locations)) for (const l of tool.locations as { path?: string }[]) if (l.path) parts.push(shortPath(cwd, l.path));
  const raw = tool.rawInput;
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.command === "string") parts.push(r.command);
    else if (typeof r.file_path === "string") parts.push(shortPath(cwd, r.file_path));
    // 取得先 URL（外部ネットワークアクセスを伴う fetch 操作としてリスク判定に使う）
    else if (typeof r.url === "string") parts.push(r.url);
  }
  return parts.length > 0 ? parts.join(" / ").slice(0, 400) : undefined;
}

/** オプションの設定に使用する RPC メソッド種別（config: set_config_option, model: set_model, mode: set_mode）。 */
type AcpOption = AgentOption & { via: "config" | "model" | "mode" };

/**
 * session/new のレスポンスから選択可能なオプション一覧を抽出する。
 * 仕様標準の configOptions を優先し、未対応の古い実装では models と modes から構築する。
 */
export function readAcpOptions(r: Record<string, unknown>): AcpOption[] {
  const config = Array.isArray(r.configOptions) ? (r.configOptions as Record<string, unknown>[]) : null;
  if (config && config.length > 0) {
    return config
      .filter((o) => o.type === "select" && Array.isArray(o.options))
      .map((o) => ({
        id: String(o.id),
        name: String(o.name ?? o.id),
        ...(typeof o.category === "string" ? { category: o.category } : {}),
        current: String(o.currentValue ?? ""),
        choices: flatChoices(o.options as unknown[]),
        via: "config" as const,
      }));
  }
  const out: AcpOption[] = [];
  const models = r.models as { availableModels?: { modelId: string; name?: string; description?: string }[]; currentModelId?: string } | undefined;
  if (models?.availableModels?.length) out.push({ id: "model", name: "Model", category: "model", current: models.currentModelId ?? "", choices: models.availableModels.map((m) => ({ value: m.modelId, name: m.name ?? m.modelId, ...(m.description ? { description: m.description } : {}) })), via: "model" });
  const modes = r.modes as { availableModes?: { id: string; name?: string; description?: string }[]; currentModeId?: string } | undefined;
  if (modes?.availableModes?.length) out.push({ id: "mode", name: "Mode", category: "mode", current: modes.currentModeId ?? "", choices: modes.availableModes.map((m) => ({ value: m.id, name: m.name ?? m.id, ...(m.description ? { description: m.description } : {}) })), via: "mode" });
  return out;
}

/** 選択肢リストをフラット化する（グループ化された階層構造も展開する）。 */
function flatChoices(list: unknown[]): AgentOption["choices"] {
  const out: AgentOption["choices"] = [];
  for (const c of list as Record<string, unknown>[]) {
    if (Array.isArray(c.options)) out.push(...flatChoices(c.options as unknown[]));
    else if (c.value !== undefined) out.push({ value: String(c.value), name: String(c.name ?? c.value), ...(typeof c.description === "string" ? { description: c.description } : {}) });
  }
  return out;
}

async function applyAcpOptions(rpc: ReturnType<typeof jsonRpc>, sessionId: string, options: readonly AcpOption[], wanted: Record<string, string>): Promise<void> {
  for (const o of options) {
    const v = wanted[o.id];
    if (!v || v === o.current || !o.choices.some((c) => c.value === v)) continue;
    if (o.via === "config") await rpc.request("session/set_config_option", { sessionId, configId: o.id, value: v });
    else if (o.via === "model") await rpc.request("session/set_model", { sessionId, modelId: v });
    else await rpc.request("session/set_mode", { sessionId, modeId: v });
  }
}

/** ACP エージェントが提供する設定オプション一覧を取得する（一時セッションを開いて読み取り、即座に閉じる）。取得失敗時は空配列。 */
export async function acpOptions(def: AgentDefinition, env: Record<string, string | undefined>, cwd: string): Promise<AgentOption[]> {
  return (await acpProbe(def, env, cwd)).options;
}

/** 設定オプション一覧とログイン状態（login.ts）を取得する。session/new が認証エラーで拒否された場合は required、それ以外は unknown とし、reached でセッション作成の成否を返す。 */
export async function acpProbe(def: AgentDefinition, env: Record<string, string | undefined>, cwd: string): Promise<AgentProbe> {
  const proc = startLineProcess(def.command, def.args, { cwd, env: registryEnv(def, env), overrides: def.env });
  const rpc = jsonRpc(proc);
  rpc.onRequest(() => {
    throw new RpcError("not supported", -32601);
  });
  try {
    await withTimeout(rpc.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "liminalia-studio", title: "Liminalia Studio", version: CLIENT_VERSION } }), START_TIMEOUT, "エージェントの起動（initialize）");
    const r = await withTimeout(rpc.request<Record<string, unknown>>("session/new", { cwd, mcpServers: [] }), START_TIMEOUT, "作業の始まり（session/new）");
    return { options: readAcpOptions(r).map(({ via: _via, ...o }) => o), login: "unknown", reached: true };
  } catch (e) {
    // 未ログインまたはオプション取得不可
    return { options: [], login: acpLoginFrom(e), reached: false, errors: [acpErrorDetail(e)] };
  } finally {
    await proc.close();
  }
}

/** ACP のツール種別を承認種別に変換する（edit / delete / move はファイル編集、read / search は読み取り）。 */
function approvalKind(kind: string | undefined): "edit" | "command" | "tool" | "read" {
  return kind === "edit" || kind === "delete" || kind === "move" ? "edit" : kind === "execute" ? "command" : kind === "read" || kind === "search" ? "read" : "tool";
}

/**
 * ACP の toolCall（title, name, toolName, _meta）からプロジェクト MCP のツール名を抽出する。
 * サーバー名付きの形式（mcp__liminalia__scene_context 等）に加え、コマンド・編集以外で先頭トークンが読み取り専用ツール名に一致する場合も補完する。
 */
export function acpProjectMcpTool(
  full: Record<string, unknown>,
  mcpName: string,
  kind: "edit" | "command" | "tool" | "read",
  readOnlyTools?: readonly string[],
): string | null {
  // call_mcp_tool 形式（rawInput または args に ServerName と ToolName を持ち、コマンド文字列は持たない）
  const input = full.rawInput && typeof full.rawInput === "object"
    ? (full.rawInput as Record<string, unknown>)
    : full.args && typeof full.args === "object"
      ? (full.args as Record<string, unknown>)
      : null;
  if (input && !acpCommand(input)) {
    const server = [input.ServerName, input.serverName, input.server_name].find((v): v is string => typeof v === "string" && v.trim() !== "");
    const tool = [input.ToolName, input.toolName, input.tool_name].find((v): v is string => typeof v === "string" && v.trim() !== "");
    if (server && tool && server.trim().toLowerCase() === mcpName.toLowerCase() && /^[\w-]+$/.test(tool.trim())) {
      return `${mcpName.toLowerCase()}.${tool.trim().toLowerCase()}`;
    }
  }
  const meta = full._meta && typeof full._meta === "object" ? (full._meta as Record<string, unknown>) : null;
  const cc = meta?.claudeCode && typeof meta.claudeCode === "object" ? (meta.claudeCode as Record<string, unknown>) : null;
  const nameCandidates = [meta?.toolName, meta?.tool_name, cc?.toolName, full.toolName, full.name].filter((v): v is string => typeof v === "string" && v.trim() !== "");
  const candidates = typeof full.title === "string" && full.title.trim() !== "" ? [...nameCandidates, full.title] : nameCandidates;
  const serverPattern = new RegExp(`(?:mcp__${mcpName}__|mcp_${mcpName}_|\\b${mcpName}\\s*[:/.]\\s*)([\\w-]+)`, "i");
  for (const raw of candidates) {
    const norm = normalizeToolName(raw);
    if (norm.startsWith(`${mcpName.toLowerCase()}.`)) return norm;
    const embedded = serverPattern.exec(raw);
    if (embedded) return `${mcpName.toLowerCase()}.${embedded[1]!.toLowerCase()}`;
  }
  if (kind !== "edit" && kind !== "command") {
    const allowedExtra = readOnlyTools ? new Set(readOnlyTools.map((t) => t.toLowerCase())) : null;
    for (const raw of nameCandidates) {
      const head = /^\s*([a-z][a-z0-9_]*)(?:\s*\(|\s|$)/i.exec(raw)?.[1]?.toLowerCase();
      if (head && (PROJECT_MCP_READ_TOOLS.includes(head) || allowedExtra?.has(head))) return `${mcpName.toLowerCase()}.${head}`;
    }
  }
  return null;
}

/** 実行コマンド文字列を抽出する（rawInput.command の文字列または引数配列）。 */
function acpCommand(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const args = Array.isArray(r.args) && r.args.every((a) => typeof a === "string") ? (r.args as string[]) : [];
  if (typeof r.command === "string" && r.command.trim() !== "") return [r.command, ...args].join(" ");
  if (Array.isArray(r.command) && r.command.length > 0 && r.command.every((a) => typeof a === "string")) return (r.command as string[]).join(" ");
  return null;
}

/** コマンドや操作の説明文を抽出する（rawInput.description を優先し、なければコマンド本体と異なる title を返す）。 */
export function acpDescription(full: Record<string, unknown>, command: string | null, title: string): string | undefined {
  const raw = full.rawInput;
  if (raw && typeof raw === "object") {
    const desc = (raw as Record<string, unknown>).description;
    if (typeof desc === "string" && desc.trim()) return desc.trim();
  }
  const t = title.trim();
  if (!command || !t || t === "道具を使う許可" || t === String(full.toolCallId ?? "")) return undefined;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const cmd = norm(command);
  const nt = norm(t);
  if (nt === cmd || cmd.startsWith(nt) || /^[a-zA-Z0-9_.:-]+$/.test(nt)) return undefined;
  return t;
}

/** 操作対象のファイルパス一覧を抽出する（locations、rawInput の file_path / path / 移動先、diff 提案の path）。 */
function acpPaths(tool: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (Array.isArray(tool.locations)) for (const l of tool.locations as { path?: unknown }[]) if (typeof l?.path === "string") out.push(l.path);
  const raw = tool.rawInput as Record<string, unknown> | undefined;
  if (raw && typeof raw === "object") for (const k of ["file_path", "path", "absolute_path", "notebook_path", "dir_path", "source", "source_path", "old_path", "destination", "destination_path", "target_path", "new_path"]) if (typeof raw[k] === "string") out.push(raw[k] as string);
  if (Array.isArray(tool.content)) for (const c of tool.content as Record<string, unknown>[]) if (c?.type === "diff" && typeof c.path === "string") out.push(c.path);
  return [...new Set(out)];
}

/** 編集差分の提案を抽出する（content 内の最初の diff。新規ファイル作成時は oldText なし）。 */
function acpEdit(content: unknown, cwd: string): EditProposal | null {
  if (!Array.isArray(content)) return null;
  const d = (content as Record<string, unknown>[]).find((c) => c?.type === "diff" && typeof c.path === "string" && typeof c.newText === "string");
  return d ? proposal(cwd, d.path as string, typeof d.oldText === "string" ? d.oldText : "", d.newText as string) : null;
}
