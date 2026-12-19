import type { PlanIssue, PlanJob } from "@liminalia/editor/agent-types";
import { ENGINE_VARIABLES, variableUses, type MapEdge, type MapNode, type StoryMap } from "@liminalia/lang";
import { computeStageSnapshot, type StageSnapshot } from "../consult/stage-context.ts";
import type { StudioWorkspace } from "../workspace.ts";

type Source = Pick<StudioWorkspace, "commands" | "parseText" | "storyMapOf" | "readVariables">;
const edgeKey = (e: MapEdge) => JSON.stringify([e.from, e.to, e.kind, e.cond]);
const owner = (scene: MapNode, jobs: readonly PlanJob[]) =>
  jobs.findIndex(({ scope }) => scope.file === scene.file && (!scope.scenes?.length || (scene.label !== null && scope.scenes.includes(scene.label))));

/** シナリオ分岐ごとに遷移直前までのステージ演出状態を収集する。合流点やループでは複数ルートを混同せず流入元ごとの状態を個別に記録する。 */
function transitions(map: StoryMap, files: ReadonlyMap<string, string>) {
  const lines = new Map([...files].map(([file, text]) => [file, text.split("\n")]));
  const nodes = new Map(map.nodes.map((node) => [node.id, node]));
  const incoming = new Map<string, MapEdge[]>();
  const outgoing = new Map<string, MapEdge[]>();
  for (const edge of map.edges) {
    if (edge.missing) continue;
    const entries = incoming.get(edge.to) ?? [];
    entries.push(edge);
    incoming.set(edge.to, entries);
    const exits = outgoing.get(edge.from) ?? [];
    exits.push(edge);
    outgoing.set(edge.from, exits);
  }
  const stages = new Map<string, string>();
  const visited = new Set<string>();
  const queue: { node: MapNode; initial?: StageSnapshot }[] = [];
  for (const node of map.nodes) {
    if (node.id === map.entry || incoming.get(node.id)?.length !== 1) queue.push({ node });
  }
  // 外部からの流入がない強連結成分（閉路）内にも担当シーンがある場合は、そのシーン単体で確認できる演出状態から走査を開始する
  const pending = map.nodes.values();
  while (visited.size < map.nodes.length) {
    const item = queue.pop();
    const node = item?.node ?? pending.next().value;
    if (!node) break;
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    const source = lines.get(node.file)!.slice(node.line - 1, node.end);
    for (const edge of outgoing.get(node.id) ?? []) {
      const state = computeStageSnapshot(source, edge.line - node.line + 1, item?.initial);
      stages.set(edgeKey(edge), stageText(state));
      const next = nodes.get(edge.to);
      if (next && next.id !== map.entry && incoming.get(next.id)?.length === 1) queue.push({ node: next, initial: state });
    }
  }
  return { nodes, incoming, outgoing, stages };
}

function stageText(stage: StageSnapshot): string {
  return [
    `@bg ${stage.bg?.image ?? stage.bg?.color ?? "—"}`,
    `@bgm ${stage.bgm ?? "—"}`,
    ...stage.characters.map((c) => `@chara ${[c.who, c.appearance, c.variant, "at=" + c.at].filter(Boolean).join(" ")}`),
    ...(stage.masked ? ["@mask"] : []),
    ...(stage.atmosphere ? [`@atmosphere ${stage.atmosphere}`] : []),
    ...(stage.tone ? [`@tone ${stage.tone}`] : []),
    ...(stage.dof ? [`@dof ${stage.dof}`] : []),
    ...(stage.camera ? [`@camera ${JSON.stringify(stage.camera)}`] : []),
    ...stage.loopSe.map((se) => `@se ${se.file} channel=${se.channel}`),
  ].join(" / ");
}

/** 親エージェントにはプロジェクト全体の概要、サブタスクには全担当間で共有すべきコンテキスト情報を構築して返す。 */
export function planContext(ws: StudioWorkspace, jobs?: readonly PlanJob[]): string {
  const map = ws.storyMap();
  const files = new Map(ws.files().map((file) => [file, ws.script(file)]));
  const { incoming, outgoing, stages } = transitions(map, new Map([...files].map(([file, source]) => [file, source.text])));
  const names = new Set(Object.keys(ws.readVariables()));
  const uses = new Map([...files].map(([file, source]) => [file, variableUses(source.script, ws.commands)]));
  const groups: string[][] = Array.from({ length: jobs?.length ?? 1 }, () => []);
  for (const scene of map.nodes) {
    const index = jobs ? owner(scene, jobs) : 0;
    if (index < 0) continue;
    const local = (uses.get(scene.file) ?? []).filter((u) => u.line >= scene.line && u.line <= scene.end);
    const vars = new Set(local.map((u) => {
      names.add(u.path);
      return (u.write ? "書込 " : "参照 ") + u.path;
    }));
    const links = [...(incoming.get(scene.id) ?? []), ...(outgoing.get(scene.id) ?? [])];
    groups[index]!.push([scene.id, ...vars, ...links.map((edge) => `${edge.from} → ${edge.to}  ${stages.get(edgeKey(edge))}`)].join("\n"));
  }
  const limit = Math.floor(14000 / groups.length);
  return [
    "共有する変数、ラベル、シーン間の演出（コマンドからの推定。分岐や合流では実際のルートを確認してください）",
    [...names].join("、").slice(0, 2000),
    ...groups.map((rows, i) => (jobs ? `タスク ${i + 1}  ` : "") + rows.join("\n").slice(0, limit)),
  ].join("\n");
}

function analyze(ws: Source, scenario: string, sources: ReadonlyMap<string, string>) {
  const files = new Map<string, string>();
  const writes = new Set(ENGINE_VARIABLES);
  const reads = new Map<string, { file: string; line: number }>();
  const config = sources.get("liminalia.json");
  let variables: unknown = ws.readVariables();
  if (config) {
    try {
      variables = JSON.parse(config)?.variables;
    } catch {
      // 設定ファイルの構文エラー自体は lim gate が報告するため、シーン間の連続性チェックは保存済みの初期値で続行する
    }
  }
  for (const key of Object.keys(variables ?? {})) writes.add(key.split(".").slice(0, 2).join("."));
  for (const [path, text] of sources) {
    if (!path.startsWith(scenario + "/") || !path.endsWith(".lim")) continue;
    const file = path.slice(scenario.length + 1, -4);
    files.set(file, text);
    for (const use of variableUses(ws.parseText(file, text), ws.commands)) {
      if (use.write) writes.add(use.path);
      else if (!reads.has(use.path)) reads.set(use.path, { file, line: use.line });
    }
  }
  const map = ws.storyMapOf(files);
  return { ...transitions(map, files), edges: map.edges, reads, writes };
}

/** 変更前から存在していた未解決参照は除外し、異なる担当サブタスク間で引き継がれる演出状態の変化（意図的な変更も含み得る）を要確認項目として検出する。 */
export function checkPlanContinuity(ws: Source, scenario: string, base: ReadonlyMap<string, string>, merged: ReadonlyMap<string, string>, jobs: readonly PlanJob[]): PlanIssue[] {
  const before = analyze(ws, scenario, base);
  const after = analyze(ws, scenario, new Map([...base, ...merged]));
  const issues: PlanIssue[] = [];
  for (const [name, location] of after.reads) {
    if (!after.writes.has(name) && (!before.reads.has(name) || before.writes.has(name))) issues.push({ kind: "variable", ...location, name });
  }
  const missing = new Set(before.edges.filter((e) => e.missing).map(edgeKey));
  for (const edge of after.edges) {
    const origin = after.nodes.get(edge.from)!;
    if (edge.missing) {
      if (!missing.has(edgeKey(edge))) issues.push({ kind: "label", file: origin.file, line: edge.line, name: edge.to });
      continue;
    }
    const target = after.nodes.get(edge.to)!;
    const from = owner(origin, jobs);
    const to = owner(target, jobs);
    if (from < 0 || to < 0 || from === to) continue;
    const key = edgeKey(edge);
    const prior = before.stages.get(key);
    const next = after.stages.get(key);
    if (prior && next && prior !== next) {
      issues.push({ kind: "stage", file: origin.file, line: edge.line, name: edge.to, before: prior, after: next });
    }
  }
  return issues.slice(0, 100);
}
