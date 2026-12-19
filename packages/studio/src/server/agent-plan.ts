import type { PlanAgent, TaskManager, TaskRecord } from "@liminalia/agents";
import type { AgentsApi } from "./agents.ts";
import { planContext } from "./plan/continuity.ts";
import { planPrompt, PLAN_INSTRUCTIONS } from "./plan/prompt.ts";
import { isFileName, StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * 計画実行（親子エージェントによるタスク分割、docs/design/ai-mode.md 第 10 章 1）のサーバーハンドラ補助。
 * 親エージェントの呼び出し（作業コピーを作らない読み取り専用の相談セッション）、サブタスク用エージェント定義の解決、不正操作の 400 エラー変換を行う。
 * 実行フロー本体は `@liminalia/agents` の TaskManager（plan・planEdit・planStart・planStop）が担当する。
 */

/** 計画開始リクエストのボディ型。 */
export interface PlanRequest {
  prompt: string;
  /** 親エージェント指定（エージェント ID または `{ id, options }`。agents.resolvePicks で検証する）。 */
  agent: unknown;
  target?: { file: string; line?: number; to?: number; label?: string };
}

const PROMPT_MAX = 20_000;

/** リクエストボディを検証・パースする（形式不正は 400）。 */
export function parsePlanRequest(body: unknown): PlanRequest {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (typeof b.prompt !== "string" || b.prompt.trim() === "") throw new StudioError(400, "prompt を送ってください");
  if (b.prompt.length > PROMPT_MAX) throw new StudioError(400, "頼みが長すぎます");
  if (typeof b.agent !== "string" && !(b.agent && typeof b.agent === "object" && typeof (b.agent as { id?: unknown }).id === "string")) throw new StudioError(400, "agent を送ってください");
  const t = b.target && typeof b.target === "object" ? (b.target as Record<string, unknown>) : null;
  const target = t && typeof t.file === "string" && isFileName(t.file) ? { file: t.file, ...(Number.isInteger(t.line) ? { line: t.line as number } : {}), ...(Number.isInteger(t.to) ? { to: t.to as number } : {}), ...(typeof t.label === "string" ? { label: t.label.slice(0, 200) } : {}) } : undefined;
  return { prompt: b.prompt.trim(), agent: b.agent, ...(target ? { target } : {}) };
}

/** サブタスクで使用可能なエージェント定義マップ（親および各サブタスクで指定されたもの）を解決する（未検出時は 400）。 */
export async function planAgents(agents: AgentsApi, task: TaskRecord): Promise<Map<string, PlanAgent>> {
  const ids = new Set([task.agent.id, ...(task.plan?.jobs.flatMap((j) => (j.agent ? [j.agent.id] : [])) ?? [])]);
  const out = new Map<string, PlanAgent>();
  for (const id of ids) {
    const def = await agents.definition(id);
    if (!def) throw new StudioError(400, `エージェント ${id} が見つかりません`);
    out.set(id, def);
  }
  return out;
}

/** 計画作成を開始する（親エージェントがサブタスクへ分割）。完了を待たずに親タスクの TaskRecord を返す。 */
export async function startPlan(agents: AgentsApi, ws: StudioWorkspace, body: PlanRequest): Promise<TaskRecord> {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  // 承認レベル設定も保持しておく（親の相談セッションでは使わないが、サブタスクへ引き継がれる）
  const [pick] = await agents.resolvePicks([body.agent]);
  if (!pick) throw new StudioError(400, "agent を送ってください");
  if (pick.def.protocol === "cli") throw new StudioError(400, `${pick.def.name} は計画に使えません（CLI の段は答えを受け取る口が無い）`);
  const files = ws.files().map((file) => ({ file, text: ws.script(file).text.replace(/\r\n?/g, "\n") }));
  const parent: PlanAgent = { ...pick.def, ...(pick.options ? { options: pick.options } : {}), ...(pick.label ? { label: pick.label } : {}) };
  const defs = new Map<string, PlanAgent>([[parent.id, pick.def]]);
  return agents.manager().plan({
    prompt: body.prompt,
    agent: parent,
    ...(body.target ? { target: body.target } : {}),
    planPrompt: planPrompt(body.prompt, files, body.target, planContext(ws)),
    defs,
    ask: async (prompt, signal) => {
      const session = await agents.openConsult(parent.id, { instructions: PLAN_INSTRUCTIONS, ...(pick.options ? { options: pick.options } : {}) });
      try {
        const r = await session.ask(prompt, { expectJson: true, signal });
        if (r.reason !== "done") throw new Error(r.error ?? "親のエージェントが答えられませんでした");
        return r.text;
      } finally {
        // セッション終了時のクローズ失敗（既に終了済みなど）は無視する
        await session.close().catch(() => undefined);
      }
    },
  });
}

/** 計画操作での状態不整合や入力エラーを 400 StudioError に変換するラッパー（同期・非同期両対応）。 */
export function planFailure<T>(run: () => T): T {
  const fail = (e: unknown): never => {
    if (e instanceof StudioError) throw e;
    throw new StudioError(400, e instanceof Error ? e.message : String(e));
  };
  try {
    const r = run();
    return r instanceof Promise ? (r.catch(fail) as T) : r;
  } catch (e) {
    return fail(e);
  }
}

/** タスク ID から計画の親 TaskRecord を取得する（AI 無効時は 403、ID 不正は 400、未存在は 404、計画タスク以外は 400）。 */
export function planTask(agents: AgentsApi, id: unknown): { m: TaskManager; task: TaskRecord } {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) throw new StudioError(400, "id を送ってください");
  const m = agents.manager();
  const task = m.get(id);
  if (!task) throw new StudioError(404, "その仕事はありません");
  if (!task.plan) throw new StudioError(400, "計画の依頼ではありません");
  return { m, task };
}
