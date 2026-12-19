import { endingRef, type EndingRef, type StoryMap } from "@liminalia/lang";
import { HeadlessHost, Runtime, type ChoiceLook, type PresentEvent, type RuntimeOptions, type SaveData, type Value } from "@liminalia/runtime";
import { staticRelevant, trapScenes } from "./back-guide.ts";

/**
 * 指定エンディング（`goal`）へ到達する選択列を、LLM を呼ばずにヘッドレス実行で事前探索するソルバー。
 * StoryMap 上の距離・トラップシーン・`@set` の静的依存関係で枝刈りし、発見したルートと各選択肢が必須分岐か（`essential`）を返す。
 */

export interface SolvedStep {
  file: string;
  line: number;
  options: string[];
  picked: number;
  /** 目標エンディング到達を左右する必須分岐かどうか（`hybrid` モードで自動誘導する対象）。 */
  essential: boolean;
}

export interface SolvedRoute {
  steps: SolvedStep[];
  expanded: number;
  ms: number;
}

export interface SolveGoalOptions {
  loadSource(file: string): Promise<string>;
  loadData?(name: string): Promise<unknown>;
  runtime: RuntimeOptions;
  start: string;
  goal: string;
  map?: StoryMap;
  sources?: ReadonlyMap<string, string>;
  signal?: AbortSignal;
  /** 展開する選択肢ノード数の上限（デフォルト 600）。 */
  maxNodes?: number;
  /** 探索にかける制限時間（ミリ秒、デフォルト 12,000）。 */
  maxMs?: number;
  /** 1 区間あたりの最大ランタイムステップ数（デフォルト 500,000）。 */
  stepLimit?: number;
}

interface PendingChoice {
  at: { file: string; line: number };
  options: { text: string; locked: boolean }[];
  same: boolean;
  save: SaveData;
}

interface QueueNode {
  save: SaveData;
  at: { file: string; line: number };
  options: { text: string; locked: boolean }[];
  same: boolean;
  path: SolvedStep[];
  /** 優先度付きキューのスコア（値が小さいほど優先的に探索する）。 */
  score: number;
  /** このノード到達時点における重要フラグ変数群の値シグネチャ。 */
  sig: string;
}

function valueOf(save: SaveData, name: string): Value | undefined {
  const dot = name.indexOf(".");
  if (dot < 0) return save.locals[name];
  const scope = name.slice(0, dot);
  const table = scope === "game" ? save.game : scope === "system" ? save.system : save.temp;
  return table?.[name.slice(dot + 1)];
}

function gameStateSig(save: SaveData): string {
  return JSON.stringify(save.game);
}

function changedCount(save: SaveData, base: readonly (Value | undefined)[], vars: readonly string[]): number {
  let n = 0;
  for (let i = 0; i < vars.length; i++) {
    const a = valueOf(save, vars[i]!);
    const b = base[i];
    if (a !== b && JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) n++;
  }
  return n;
}

/** StoryMap から目標シーンまでの逆方向 BFS 最短距離マップと、行番号からシーン ID を引くルックアップ関数を構築する。 */
function mapIndex(map: StoryMap, goalId: string) {
  const spans = new Map<string, { id: string; line: number }[]>();
  for (const n of map.nodes) (spans.get(n.file) ?? spans.set(n.file, []).get(n.file)!).push({ id: n.id, line: n.line });
  for (const list of spans.values()) list.sort((a, b) => a.line - b.line);
  const ids = new Set(map.nodes.map((n) => n.id));
  const resolve = (to: string): string => (ids.has(to) ? to : (spans.get(to)?.[0]?.id ?? to));
  const sceneAt = (file: string, line: number): string | null => {
    const list = spans.get(file);
    if (!list) return null;
    let found: string | null = list[0]?.id ?? null;
    for (const s of list) {
      if (s.line > line) break;
      found = s.id;
    }
    return found;
  };
  const into = new Map<string, string[]>();
  const out = new Map<string, StoryMap["edges"]>();
  for (const e of map.edges) {
    if (e.missing) continue;
    const to = resolve(e.to);
    (into.get(to) ?? into.set(to, []).get(to)!).push(e.from);
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
  }
  const dist = new Map<string, number>();
  const q: string[] = [goalId];
  dist.set(goalId, 0);
  for (let i = 0; i < q.length; i++) {
    const cur = q[i]!;
    const d = dist.get(cur)!;
    for (const prev of into.get(cur) ?? []) {
      if (!dist.has(prev)) {
        dist.set(prev, d + 1);
        q.push(prev);
      }
    }
  }
  return { sceneAt, resolve, dist, out };
}

class SolverHost extends HeadlessHost {
  ending: { ref: EndingRef; at: { file: string; line: number } | null } | null = null;
  pending: PendingChoice | null = null;
  forcedPick: number | null = null;
  forcedUsed = false;
  hitTrap = false;
  override where: (() => { file: string; line: number } | null) | null = null;
  saveNow: (() => SaveData) | null = null;
  endingOf: ((name: string, args: Record<string, Value>) => EndingRef | null) | null = null;
  stopNow: (() => void) | null = null;

  reset(forcedPick: number | null): void {
    this.ending = null;
    this.pending = null;
    this.forcedPick = forcedPick;
    this.forcedUsed = false;
    this.hitTrap = false;
  }

  override async present(event: PresentEvent): Promise<Value | void> {
    if (event.type === "page") this.ending = null;
    if (event.type === "command") {
      const ref = this.endingOf?.(event.name, event.args) ?? null;
      this.ending = ref ? { ref, at: this.where?.() ?? null } : null;
    }
    return super.present(event);
  }

  override async choose(texts: string[], _signal?: AbortSignal, looks?: (ChoiceLook | null)[], targets?: (string | null)[]): Promise<number | null> {
    if (this.forcedPick !== null && !this.forcedUsed) {
      this.forcedUsed = true;
      return this.forcedPick;
    }
    const at = this.where?.() ?? { file: "", line: 0 };
    const options = texts.map((t, i) => ({
      text: t || looks?.[i]?.image || `選択肢 ${i + 1}`,
      locked: looks?.[i]?.locked === true,
    }));
    const first = targets?.[0] ?? null;
    const same = Boolean(targets && targets.length > 1 && first !== null && targets.every((t) => t === first));
    try {
      const save = this.saveNow!();
      this.pending = { at, options, same, save };
    } catch {
      // セーブデータを取得できない選択肢（シリアライズ不能なプラグイン状態を含む場合など）は探索対象から除外する
      this.pending = null;
    }
    this.stopNow?.();
    return null;
  }
}

export async function solveGoalRoute(o: SolveGoalOptions): Promise<SolvedRoute | null> {
  const began = Date.now();
  const maxNodes = o.maxNodes ?? 600;
  const maxMs = o.maxMs ?? 12_000;
  const stepLimit = o.stepLimit ?? 500_000;

  const goalNode = o.map ? (o.map.nodes.find((n) => n.id === o.goal) ?? null) : null;
  const atGoal = (at: { file: string; line: number } | null): boolean => {
    if (!at) return false;
    if (!goalNode) return at.file === o.goal.split("#")[0];
    return at.file === goalNode.file && at.line >= goalNode.line && at.line <= goalNode.end;
  };

  const traps = o.map ? trapScenes(o.map, (_ending, scene) => scene !== o.goal) : new Set<string>();
  const idx = o.map ? mapIndex(o.map, goalNode?.id ?? o.goal) : null;
  const rel = o.map ? staticRelevant(o.map, traps, o.sources) : null;
  const relVars = rel ? [...rel.vars] : [];

  const host = new SolverHost({ loadSource: o.loadSource, ...(o.loadData ? { loadData: o.loadData } : {}) });
  const runtime = new Runtime(host, {
    ...o.runtime,
    onError: "continue",
    maxSteps: stepLimit,
    onStep: (at) => {
      if (idx && traps.size > 0) {
        const sc = idx.sceneAt(at.file, at.line);
        if (sc && traps.has(sc)) {
          host.hitTrap = true;
          runtime.stop();
        }
      }
    },
  });
  host.where = () => runtime.at;
  host.saveNow = () => runtime.save();
  host.endingOf = (name, args) => (runtime.registry.get(name)?.ends === true ? endingRef(args.ending, args.title, runtime.endingKinds) : null);
  host.stopNow = () => runtime.stop();

  const isEssentialAt = (at: { file: string; line: number }, same: boolean, beforeSig: string, afterSig: string, loopedSameSpot: boolean): boolean => {
    if (same) return false;
    if (loopedSameSpot || beforeSig !== afterSig) return true;
    if (!idx) return true;
    const sc = idx.sceneAt(at.file, at.line);
    if (!sc) return true;
    if (rel?.scenes.has(sc)) return true;
    const edges = idx.out.get(sc) ?? [];
    if (edges.some((e) => traps.has(idx.resolve(e.to)))) return true;
    return false;
  };

  const scoreOf = (save: SaveData, at: { file: string; line: number }, depth: number, baseVals: readonly (Value | undefined)[]): number => {
    const sc = idx?.sceneAt(at.file, at.line) ?? null;
    const d = sc ? (idx?.dist.get(sc) ?? 1000) : 500;
    const flags = changedCount(save, baseVals, relVars);
    // ゴールシーンへの距離が近いほど、また関連フラグが多く変化しているほどスコアを低く（優先度を高く）する
    return d * 10 - flags * 25 + depth * 0.5;
  };

  // エントリポイントから最初の選択肢（または終了）までヘッドレス実行を進める
  host.reset(null);
  let baseVals: (Value | undefined)[] = [];
  try {
    const firstRun = await runtime.start(o.start);
    if (firstRun.reason === "stopped" && !host.hitTrap && host.ending && atGoal(host.ending.at)) {
      return { steps: [], expanded: 0, ms: Date.now() - began };
    }
  } catch {
    // 初回ヘッドレス実行で例外が発生した場合は null を返して通常の LLM 探索へフォールバックする
    return null;
  }
  if (!host.pending || host.hitTrap) return null;
  baseVals = relVars.map((v) => valueOf(host.pending!.save, v));

  const queue: QueueNode[] = [
    {
      save: host.pending.save,
      at: host.pending.at,
      options: host.pending.options,
      same: host.pending.same,
      path: [],
      score: scoreOf(host.pending.save, host.pending.at, 0, baseVals),
      sig: gameStateSig(host.pending.save),
    },
  ];
  const visited = new Set<string>([`${host.pending.at.file}:${host.pending.at.line}\0${queue[0]!.sig}`]);
  let expanded = 0;

  while (queue.length > 0 && expanded < maxNodes) {
    if (o.signal?.aborted || Date.now() - began > maxMs) return null;
    // キュー内からスコア最小（最優先）のノードを取り出す
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i]!.score < queue[bestIdx]!.score) bestIdx = i;
    }
    const node = queue.splice(bestIdx, 1)[0]!;
    expanded++;

    // 全選択肢の遷移先が同一である場合は選択可能な先頭の 1 枝のみを試行する
    const candidates: number[] = [];
    for (let j = 0; j < node.options.length; j++) {
      if (!node.options[j]!.locked) {
        candidates.push(j);
        if (node.same) break;
      }
    }

    let sawLoop = false;
    const nextNodes: { j: number; pending: PendingChoice | null; endedGoal: boolean; afterSig: string; looped: boolean }[] = [];

    for (const j of candidates) {
      if (o.signal?.aborted || Date.now() - began > maxMs) return null;
      host.reset(j);
      let run;
      try {
        run = await runtime.load(node.save, { system: runtime.system });
      } catch {
        // セーブデータのロードに失敗した枝はスキップして次の候補を試す
        continue;
      }
      if (host.hitTrap) continue;
      if (run.reason === "stopped" && host.ending && atGoal(host.ending.at)) {
        let endSig = node.sig;
        try {
          endSig = gameStateSig(runtime.save());
        } catch {
          // 終了直後のセーブスナップショットを取得できない場合は変数変化なしとして扱う
        }
        const step: SolvedStep = {
          file: node.at.file,
          line: node.at.line,
          options: node.options.map((x) => x.text),
          picked: j,
          essential: isEssentialAt(node.at, node.same, node.sig, endSig, sawLoop) || !node.same,
        };
        return { steps: [...node.path, step], expanded, ms: Date.now() - began };
      }
      if (!host.pending) continue;
      const next = host.pending;
      const afterSig = gameStateSig(next.save);
      const looped = next.at.file === node.at.file && next.at.line === node.at.line && afterSig === node.sig;
      if (looped) {
        sawLoop = true;
        continue;
      }
      nextNodes.push({ j, pending: next, endedGoal: false, afterSig, looped: false });
    }

    for (const item of nextNodes) {
      const next = item.pending!;
      const visitKey = `${next.at.file}:${next.at.line}\0${item.afterSig}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      const step: SolvedStep = {
        file: node.at.file,
        line: node.at.line,
        options: node.options.map((x) => x.text),
        picked: item.j,
        essential: isEssentialAt(node.at, node.same, node.sig, item.afterSig, sawLoop),
      };
      queue.push({
        save: next.save,
        at: next.at,
        options: next.options,
        same: next.same,
        path: [...node.path, step],
        score: scoreOf(next.save, next.at, node.path.length + 1, baseVals),
        sig: item.afterSig,
      });
    }
  }

  return null;
}
