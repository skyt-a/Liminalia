import spawn from "cross-spawn";
import { withAttachmentNote } from "../attachments.ts";
import { providerStopReason } from "../login.ts";
import { cleanAgentEnv } from "../env.ts";
import { terminateChildTree, trackChild } from "../rpc.ts";
import type { AgentCapabilities, AgentDefinition, AgentEvent, AgentSession, SessionStart } from "../types.ts";

/**
 * 汎用 CLI アダプタ。プロンプトを引数または標準入力で渡してプロセスを起動し、終了まで待機する。
 * プロセス強制終了による中断以外の対話制御には対応しないため、capability も最小限のみ公開する。
 * 標準出力は 1 行ずつそのまま転送し、追加プロンプト時は同じ作業コピー上で再度プロセスを起動する。
 */

export async function startCli(def: AgentDefinition, start: SessionStart): Promise<AgentSession> {
  const emit = start.onEvent;
  let child: ReturnType<typeof spawn> | null = null;
  let first = true;
  let stopped = false;
  const capabilities: AgentCapabilities = { streaming: true, cancel: true, approvals: false, followUp: true, mcp: false, toolEvents: false };
  return {
    capabilities,
    info: { name: def.name },
    prompt(text, attachments) {
      const body = withAttachmentNote(first ? `${start.instructions}\n\n---\n\n${text}` : text, attachments, { includePaths: !start.readOnly, imageSent: () => false });
      first = false;
      stopped = false;
      return new Promise((resolve) => {
        const viaShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(def.command);
        // Windows で .cmd / .bat を実行する場合、改行を含むプロンプトを引数で安全に渡せないため標準入力経由に切り替える
        const viaStdin = def.prompt === "stdin" || viaShell;
        const args = viaStdin ? def.args : [...def.args, body];
        const c = spawn(def.command, args, { cwd: start.cwd, env: cleanAgentEnv(start.env, def.env) as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        child = c;
        trackChild(c);
        c.stdout!.setEncoding("utf8");
        c.stderr!.setEncoding("utf8");
        c.stdout!.on("data", (text: string) => emit({ type: "message", text }));
        let stderr = "";
        c.stderr!.on("data", (text: string) => {
          stderr = (stderr + text).slice(-4096);
          emit({ type: "log", text: text.slice(0, 2000) });
        });
        c.stdin!.on("error", () => undefined);
        if (viaStdin) c.stdin!.end(body);
        else c.stdin!.end();
        const finish = (end: AgentEvent & { type: "turn-end" }) => {
          if (child !== c) return;
          child = null;
          emit(end);
          resolve(end);
        };
        c.on("error", (e) => finish({ type: "turn-end", reason: "failed", error: e.message }));
        c.on("close", (code) => finish(stopped ? { type: "turn-end", reason: "cancelled" } : code === 0 ? { type: "turn-end", reason: "done" } : { type: "turn-end", reason: "failed", error: providerStopReason(stderr) ? stderr : `終了コード ${code}` }));
      });
    },
    async cancel() {
      stopped = true;
      await terminateChildTree(child);
    },
    answer() {
      // CLI アダプタは承認リクエストの応答に対応しない（capability 未公開）
    },
    async close() {
      stopped = true;
      await terminateChildTree(child);
    },
  };
}
