import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { containedPath } from "@liminalia/project/contained-path";
import type { AdoptRewrite } from "@liminalia/agents";
import type { AgentEvent, TaskRecord } from "@liminalia/editor/agent-types";
import { insideWorkcopy, phoneActions, phoneAdoptable, phoneCanAnswer, phoneCanSeeFile, phoneOption, planMemberIds } from "../phone-agents.ts";
import { adoptWithUndo } from "./agent-adopt.ts";
import type { AgentsApi } from "./agents.ts";
import { StudioError } from "./workspace.ts";

/** LAN 接続およびリモート中継で共通の PC 専用操作エラー文言（スマホ専用エンドポイントと共通エンドポイントの双方で使用）。 */
export const PHONE_DENIED = "この操作はPCで実行してください";

type Approval = Extract<AgentEvent, { type: "approval" }>;

/** 有効な TaskManager を取得する（制限モード等で AI 機能が無効なプロジェクトでは 403 で拒否）。 */
function manager(agents: AgentsApi) {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  return agents.manager();
}

function taskOf(agents: AgentsApi, id: unknown): TaskRecord {
  if (typeof id !== "string") throw new StudioError(400, "id を送ってください");
  const task = manager(agents).get(id);
  if (!task) throw new StudioError(404, "その仕事はありません");
  return task;
}

/** 指定 ID の未応答承認リクエストを取得する（イベント列を順に走査して応答済みを除外し、継続依頼で同 ID が再登場した場合は最新のものを返す）。 */
export function pendingApproval(task: Pick<TaskRecord, "events">, id: string): Approval | null {
  const pending = new Map<string, Approval>();
  for (const e of task.events) {
    if (e.type === "approval") pending.set(e.id, e);
    else if (e.type === "approval-resolved") pending.delete(e.id);
  }
  return pending.get(id) ?? null;
}

const WRONG_STATE = "この仕事は、いまその操作ができる状態ではありません";

/** 当該タスクが計画実行の親またはサブタスクに属するか判定する（スマホからは計画タスクの停止・反映・破棄を許可しない、`../phone-agents.ts` の `phoneActions` 参照）。 */
export const inPlan = (agents: AgentsApi, task: TaskRecord): boolean => planMemberIds(agents.manager().list()).has(task.id);

/** スマホ向けのタスク一覧と状態を返す（履歴レコードのみ返し、ローカルコマンドパスを含むエージェント一覧は返さない）。 */
export function phoneTasks(agents: AgentsApi): { enabled: boolean; reason?: string; scenario: string; tasks: TaskRecord[] } {
  if (!agents.enabled) return { enabled: false, ...(agents.reason ? { reason: agents.reason } : {}), scenario: agents.scenario, tasks: [] };
  return { enabled: true, scenario: agents.scenario, tasks: agents.manager().list() };
}

/** タスクの変更差分を取得する（当該タスクの変更一覧に含まれるファイルの base・mine・theirs のみ返す）。 */
export function phoneDiff(agents: AgentsApi, id: string | null, path: string | null): { base: string | null; mine: string | null; theirs: string | null } {
  if (!id || !path) throw new StudioError(400, "id と path を送ってください");
  const task = taskOf(agents, id);
  if (!task.workcopy) throw new StudioError(409, WRONG_STATE);
  if (!phoneCanSeeFile(task, path)) throw new StudioError(404, "その仕事の変更に、そのファイルはありません");
  return agents.pair(task.id, path);
}

/** 承認応答および反映の直前に、作業コピー内の対象パスがシンボリックリンクへすり替えられていないか実体パスを検証する。 */
function safeWorkcopyPath(root: string, path: string, edit: boolean): boolean {
  if (!containedPath(root, resolve(root, path))) return false;
  if (!edit) return true;
  const parts = insideWorkcopy(root, path);
  if (!parts) return false;
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  }
  return true;
}

/** スマホから応答可能なファイル編集・読み取り承認に対する単発許可または拒否を処理する。 */
export function phoneAnswer(agents: AgentsApi, body: { id?: unknown; approval?: unknown; option?: unknown }): TaskRecord {
  if (typeof body.approval !== "string" || typeof body.option !== "string") throw new StudioError(400, "approval と option を送ってください");
  const task = taskOf(agents, body.id);
  const ask = task.status === "waiting" ? pendingApproval(task, body.approval) : null;
  if (!ask) throw new StudioError(409, "その承認は、もう答えています");
  // 対象ファイルが作業コピー内にある編集（シナリオの .lim 限定）および読み取りのみ許可し、それ以外は UI 非表示だけでなくサーバー側でも拒否する
  const ctx = task.workcopy ? { workcopy: task.workcopy.path, scenario: agents.scenario } : null;
  if (!ctx || !phoneCanAnswer(ask, ctx) || ask.risk?.level === "outside" || !ask.paths?.every((path) => safeWorkcopyPath(ctx.workcopy, path, ask.kind === "edit"))) {
    throw new StudioError(403, "スマホからは回答できない承認です。Mac で回答してください");
  }
  const option = phoneOption(ask, body.option, ctx);
  if (!option) throw new StudioError(403, "その回答は、スマホからは選べません。Mac で回答してください");
  manager(agents).answer(task.id, ask.id, option.id);
  return task;
}

/** 実行中のタスクを停止する。 */
export async function phoneCancel(agents: AgentsApi, body: { id?: unknown }): Promise<TaskRecord> {
  const task = taskOf(agents, body.id);
  if (!phoneActions(task, agents.scenario, inPlan(agents, task)).cancel) throw new StudioError(409, WRONG_STATE);
  await manager(agents).cancel(task.id);
  return task;
}

/**
 * スマホから変更をプロジェクトへ反映する（シナリオの追加・更新のみ許可し、共通 API 経由のファイル選択も許可対象内に制限する）。
 * PC 専用の変更ファイルが残っている場合、タスクは確認待ちのまま維持され残りを PC 側で反映できる。
 */
export async function phoneAdopt(
  agents: AgentsApi,
  body: { id?: unknown; stamp?: unknown },
  rewriteOf: (id: string) => AdoptRewrite | undefined,
  selection?: { paths?: string[]; picks?: Record<string, number[]>; stamp?: unknown },
): Promise<{ result: TaskRecord; undo: string | null }> {
  await agents.ready();
  const task = taskOf(agents, body.id);
  const allowed = phoneAdoptable(task.changes, agents.scenario).paths;
  const paths = selection?.paths ?? (selection?.picks ? Object.keys(selection.picks) : allowed);
  if ([...paths, ...Object.keys(selection?.picks ?? {})].some((p) => !allowed.includes(p))) throw new StudioError(403, PHONE_DENIED);
  if ((selection ? selection.stamp : body.stamp) !== task.updated) throw new StudioError(409, "案が更新されました。差分を読み直してから反映してください");
  if (task.stage !== "consult" && task.status === "ready" && task.workcopy && paths.length === 0) {
    throw new StudioError(409, "スマホで反映できる変更（シナリオの追加と変更）がありません。ほかの変更は Mac で反映してください");
  }
  if (!phoneActions(task, agents.scenario, inPlan(agents, task)).adopt) throw new StudioError(409, WRONG_STATE);
  // 確認後に作業コピー側でファイル削除やシンボリックリンクへの差し替えが起きていた場合は削除として取り込まず拒否する
  const root = task.workcopy!.path;
  for (const p of paths) {
    const file = join(root, p);
    if (!safeWorkcopyPath(root, p, true) || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new StudioError(409, WRONG_STATE);
  }
  // 事前に別名・別フォルダで反映済みの素材があればシナリオ内の参照パスも書き換えて取り込む（PC 側の反映と同様、./agent-assets.ts）
  const rewrite = rewriteOf(task.id);
  // 反映したシナリオ変更を「元に戻す」でロールバックできるよう Undo スナップショットを記録して実行する
  return adoptWithUndo(agents, task.id, { record: true }, () => agents.manager().adopt(task.id, paths, selection?.picks, rewrite));
}

/** 作業コピーを破棄する（タスク履歴自体は残る）。 */
export async function phoneDiscard(agents: AgentsApi, body: { id?: unknown }): Promise<TaskRecord> {
  const task = taskOf(agents, body.id);
  if (!phoneActions(task, agents.scenario, inPlan(agents, task)).discard) throw new StudioError(409, WRONG_STATE);
  // 作業コピーが削除されると直前の反映をロールバックできなくなるため、Undo スナップショットも削除する
  agents.adoptUndo.forget(task.id);
  return manager(agents).discard(task.id);
}
