import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAcp } from "./adapters/acp.ts";
import { startClaude } from "./adapters/claude.ts";
import { startCodex } from "./adapters/codex.ts";
import type { AgentDefinition, AgentEvent, AgentSession, PromptAttachment } from "./types.ts";

/**
 * 相談セッション（ファイル編集を伴わない読み取り専用・単発または継続対話）。
 * プラグインの「AI 相談」など、渡したコンテキストのみを基にテキスト応答を受け取る用途で使う。
 * エージェントは空の一時ディレクトリで起動してプロジェクトファイルを直接読ませず、継続質問時は同一セッションを再利用する。
 */
export interface ConsultSession {
  /** プロンプトを送信して応答テキストを返す（中断時は reason: "cancelled"）。onDelta でストリーミング差分を受け取れる。 */
  ask(
    prompt: string,
    o?: {
      /** JSON 応答を期待する自動処理用フラグ。拒否応答が正常終了コードで返った場合も後続のリトライ送信を止める。 */
      expectJson?: boolean;
      onDelta?(delta: string): void;
      onThought?(delta: string): void;
      onTool?(event: Extract<AgentEvent, { type: "tool" }>): void;
      /** 応答ストリーミング中にチャンクが届くたび呼ばれるコールバック（onDelta / onThought に出ないイベントも含め、生存確認に使う）。 */
      onProgress?(): void;
      signal?: AbortSignal;
      attachments?: readonly PromptAttachment[];
    },
  ): Promise<{ text: string; reason: "done" | "cancelled" | "failed" | "refused" | "limit"; error?: string }>;
  close(): Promise<void>;
  /** 添付画像をネイティブの画像ブロックとして送信できるか（非対応エージェントではテキストでの添付案内のみになる）。 */
  readonly images?: boolean;
  /** セッション開始時に指定した MCP ツールをエージェントへ渡せたか（MCP 未指定またはプロトコル非対応の場合は false）。 */
  readonly tools?: boolean;
}

/** 相談セッションに接続する MCP サーバー設定（tools に列挙したツールのみ実行を許可し、それ以外は拒否する）。 */
export interface ConsultMcp {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  tools: readonly string[];
}

export async function startConsult(def: AgentDefinition, o: { instructions: string; options?: Record<string, string>; env: Record<string, string | undefined>; mcp?: ConsultMcp }): Promise<ConsultSession> {
  if (def.protocol === "cli") throw new Error(`${def.name} は相談に使えません（CLI の段は答えを受け取る口が無い）`);
  const cwd = mkdtempSync(join(tmpdir(), "liminalia-consult-"));
  mkdirSync(cwd, { recursive: true });
  let onEvent: (e: AgentEvent) => void = () => undefined;
  let onStream: () => void = () => undefined;
  const mcp = o.mcp ? { mcp: { name: o.mcp.name, command: o.mcp.command, args: o.mcp.args, env: o.mcp.env }, readOnlyMcpTools: o.mcp.tools } : {};
  const start = { cwd, instructions: o.instructions, env: o.env, readOnly: true, ...mcp, ...(o.options ? { options: o.options } : {}), onEvent: (e: AgentEvent) => onEvent(e), onStream: () => onStream() };
  let session: AgentSession;
  try {
    session = def.protocol === "acp" ? await startAcp(def, start) : def.protocol === "codex" ? await startCodex(def, start) : await startClaude(def, start);
  } catch (e) {
    rmSync(cwd, { recursive: true, force: true });
    throw e;
  }
  let busy = false;
  return {
    images: session.capabilities.images === true,
    tools: !!o.mcp && session.capabilities.mcp === true,
    async ask(prompt, a = {}) {
      if (a.signal?.aborted) return { text: "", reason: "cancelled" };
      if (busy) throw new Error("前の相談が終わっていません");
      busy = true;
      let text = "";
      let lastId: string | undefined;
      onStream = () => a.onProgress?.();
      onEvent = (e) => {
        if (e.type === "message" || e.type === "thought" || e.type === "tool") a.onProgress?.();
        if (e.type === "message") {
          // ツール呼び出し前の中間発話と最終回答が別メッセージ ID で届くことがあるため、新しいメッセージが始まったら前のテキストを破棄して最終回答のみを返す
          if (e.id !== undefined && lastId !== undefined && e.id !== lastId && e.text) text = "";
          if (e.id !== undefined) lastId = e.id;
          if (e.text) {
            text += e.text;
            a.onDelta?.(e.text);
          }
        } else if (e.type === "thought") a.onThought?.(e.text);
        else if (e.type === "tool") a.onTool?.(e);
      };
      const abort = () => void session.cancel();
      a.signal?.addEventListener("abort", abort);
      try {
        const end = await session.prompt(prompt, a.attachments);
        return { text: text.trim(), reason: end.reason, ...(end.error ? { error: end.error } : {}) };
      } finally {
        a.signal?.removeEventListener("abort", abort);
        onEvent = () => undefined;
        onStream = () => undefined;
        busy = false;
      }
    },
    async close() {
      try {
        await session.close();
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  };
}
