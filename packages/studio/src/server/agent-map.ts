import { statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { textFiles } from "@liminalia/agents";
import type { AgentDraftEdge, AgentDraftMap } from "@liminalia/editor/agent-types";
import type { MapEdge, StoryMap } from "@liminalia/lang";
import type { AgentsApi } from "./agents.ts";
import { isFileName, StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * AI 提案（作業コピー）のフローチャート差分取得（GET STUDIO_API/agents/map、docs/design/ai-mode.md 第 4.7 章）。
 * 通常のフローチャート（GET /map）は現在のプロジェクトシナリオから構築されるため、作業コピー側にのみ存在するシーンは表示されない。
 * ここでは作業コピーのシナリオから構築したマップを依頼時点のベースマップと比較し、追加・削除されたシーンと遷移エッジのみを返す（UI 上で追加カードや破線エッジとして描画）。
 *
 * - 読み取り専用。リクエストからはタスク ID のみを受け取り、対象パスはタスク記録の作業コピーから解決する
 * - 作業コピーのシナリオフォルダ配下の通常 .lim ファイルのみを読み取る（シンボリックリンクは除外、ファイル数・サイズ上限あり）
 * - パーサーおよびコマンド遷移先の定義は読み込み済みプロジェクト側のものを使用する（作業コピー内のプラグインコードは実行しない）
 */

/** 読み取るシナリオの最大ファイル数、1 ファイルあたりの最大バイト数、合計最大バイト数。 */
export const DRAFT_MAP_FILES = 2000;
export const DRAFT_MAP_FILE_BYTES = 2 * 1024 * 1024;
export const DRAFT_MAP_BYTES = 32 * 1024 * 1024;
/** 返却する追加・削除シーンおよび遷移エッジの種別ごとの上限数。 */
export const DRAFT_MAP_ITEMS = 200;

const edgeKey = (e: Pick<MapEdge, "from" | "to" | "kind" | "label">) => `${e.from}\n${e.to}\n${e.kind}\n${e.label ?? ""}`;
const plain = (e: MapEdge): AgentDraftEdge => ({ from: e.from, to: e.to, kind: e.kind, ...(e.label ? { label: e.label.slice(0, 120) } : {}) });

/** 依頼時点（before）と提案（after）の StoryMap 差分を抽出する。解決不能なジャンプ先を持つエッジは除外する。 */
export function mapDiff(before: StoryMap, after: StoryMap): AgentDraftMap {
  const had = new Set(before.nodes.map((n) => n.id));
  const has = new Set(after.nodes.map((n) => n.id));
  const real = (m: StoryMap) => m.edges.filter((e) => !e.missing);
  const oldEdges = new Set(real(before).map(edgeKey));
  const newEdges = new Set(real(after).map(edgeKey));
  return {
    added: after.nodes
      .filter((n) => !had.has(n.id))
      .slice(0, DRAFT_MAP_ITEMS)
      .map((n) => ({ id: n.id, file: n.file, label: n.label, line: n.line, text: n.text })),
    removed: before.nodes
      .filter((n) => !has.has(n.id))
      .slice(0, DRAFT_MAP_ITEMS)
      .map((n) => n.id),
    edges: real(after)
      .filter((e) => !oldEdges.has(edgeKey(e)))
      .slice(0, DRAFT_MAP_ITEMS)
      .map(plain),
    cut: real(before)
      .filter((e) => !newEdges.has(edgeKey(e)))
      .slice(0, DRAFT_MAP_ITEMS)
      .map(plain),
  };
}

/** 指定タスクの作業コピーにおけるフローチャート差分を返す。タスクまたは作業コピーがなければ 404、シナリオ数・サイズ超過時は 413。 */
export function draftMap(agents: AgentsApi, ws: StudioWorkspace, id: unknown): AgentDraftMap {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) throw new StudioError(400, "id を送ってください");
  const task = agents.manager().get(id);
  if (!task) throw new StudioError(404, "その仕事はありません");
  const w = agents.manager().workcopyForTask(task.id);
  if (!w) throw new StudioError(404, "作業コピーがありません");
  const prefix = `${agents.scenario}/`;
  const nameOf = (path: string): string | null => {
    if (!path.startsWith(prefix) || !path.endsWith(".lim")) return null;
    const name = path.slice(prefix.length, -4);
    return isFileName(name) ? name : null;
  };
  // 依頼時点のベースシナリオ（作業コピー作成時のスナップショット）
  const before = new Map<string, string>();
  for (const [path, text] of w.base) {
    const name = nameOf(path);
    if (name) before.set(name, text.replace(/\r\n?/g, "\n"));
  }
  // 提案側のシナリオ（作業コピーのシナリオディレクトリ内の通常ファイルのみ。シンボリックリンクは textFiles が除外）
  const after = new Map<string, string>();
  let total = 0;
  for (const path of textFiles(w.path, undefined, agents.scenario)) {
    const name = nameOf(path);
    if (!name) continue;
    const size = statSync(join(w.path, path)).size;
    total += size;
    if (after.size >= DRAFT_MAP_FILES || size > DRAFT_MAP_FILE_BYTES || total > DRAFT_MAP_BYTES) throw new StudioError(413, "案のシナリオが多すぎるか、大きすぎるので、フローチャートに出せません");
    after.set(name, readFileSync(join(w.path, path), "utf8").replace(/\r\n?/g, "\n"));
  }
  return mapDiff(ws.storyMapOf(before), ws.storyMapOf(after));
}
