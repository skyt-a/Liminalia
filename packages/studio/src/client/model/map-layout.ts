import type { MapEdge, MapNode, StoryMap } from "../../protocol.ts";

/**
 * ストーリーマップ（フローチャート）の階層自動レイアウト計算モデル（DOM 非依存）。物語の流れを上から下へのランク（段）に配置する。
 * - ループ（調査や再選択で前のシーンへ戻るエッジ）は入口からの深さ優先探索で後退辺として検出し、ランク計算から除外する。
 * - 各ノードのランクは非後退エッジに沿った最長パス長（物語が進行するほど下段）で決定する。
 * - 2段以上またぐ長距離エッジには中間段へ不可視のダミー頂点を挿入し、カードとの重なりを回避する。
 * - 同一段内の横順は接続先の重心（barycenter）ソートで交差を最小化し、X 座標も接続先平均へ寄せる。
 * - ファイル入口から次ファイルへ抜ける主幹ルートを同一軸に揃え、ファイル単位のブロックを遷移順に縦積みし、長距離ジャンプや後退辺は右脇へ迂回させる。
 */

/** シーンカードの幅・高さと隣接間隔（`views-map.css` の `.map-card` と一致: 幅 168px、横間隔 28px、段間隔 46px）。 */
export const NODE_W = 168;
export const NODE_H = 88;
const GAP_X = 28;
const GAP_Y = 46;
/** 長距離エッジが中間段を通過する際のダミー頂点幅（px）。 */
const DUMMY_W = 12;
/**
 * 手動移動座標（`studio.json` の `mapPositions`）の保存基準となる旧レイアウト寸法（カード 184×150、横間隔 36、段間隔 60）。
 * 過去バージョンで保存された座標との互換性を保ち、かつ自動配置カードとの相対関係が崩れないよう、内部の横配置はこの基準寸法で計算してから現在の画面寸法へ比率縮小する。
 */
const SAVED = { nodeW: 184, nodeH: 150, gapX: 36, gapY: 60 };
/** 保存基準座標から現在の画面表示座標への縮小比率（X は入口軸からの距離、Y は各ファイル先頭段からの距離に乗じる）。 */
const SCALE_X = (NODE_W + GAP_X) / (SAVED.nodeW + SAVED.gapX);
const SCALE_Y = (NODE_H + GAP_Y) / (SAVED.nodeH + SAVED.gapY);

export interface PlacedNode {
  node: MapNode;
  x: number;
  y: number;
  rank: number;
}

export interface EdgeBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PlacedEdge {
  edge: MapEdge;
  /** エッジ曲線の SVG `path` データ文字列（`d` 属性）。 */
  d: string;
  /** 前の段へ戻るループ（後退辺）エッジか。 */
  back: boolean;
  /** 連続する次ファイルへ自然接続するファイル間エッジか。 */
  continuation?: boolean;
  /** エッジ上の選択肢ラベルチップを配置する座標。 */
  labelAt: { x: number; y: number };
  /** ベジェ曲線の数値座標列（`x0, y0, cx1, cy1, cx2, cy2, x1, y1, ...`、正規表現を使わずに高速クリップ・外接矩形計算を行う）。 */
  coords?: readonly number[];
  /** 制御点を含む曲線全体の外接バウンディングボックス。 */
  box?: EdgeBox;
}

export interface MapLayout {
  nodes: Map<string, PlacedNode>;
  edges: PlacedEdge[];
  width: number;
  height: number;
  /** ファイル単位のグループ外枠矩形リスト（上から下の順）。 */
  files: { file: string; x: number; y: number; width: number; height: number }[];
  /** 保存座標と画面表示座標の相互変換（`savedToScreen` / `screenToSaved`）に用いる基準フレーム情報。 */
  saved: SavedFrame;
}

/**
 * 保存座標系（旧寸法＋幅優先ファイル縦積み）と現在画面座標系の対応原点情報。
 * 横方向は入口カード中心軸、縦方向は各ファイルの先頭段カード上辺を基準とする。
 */
export interface SavedFrame {
  axis: number;
  savedAxis: number;
  files: Map<string, { top: number; savedTop: number }>;
}

/** ファイル横断エッジの迂回レーン用に右側へ確保する余白幅（px）。 */
const SIDE_GAP = 140;
/** 遠景ズームでもファイル見出しが読めるよう各ファイルブロック上部に確保するヘッダー高（px）。 */
export const FILE_HEADER = 148;
const FILE_GAP = FILE_HEADER + 30;
const PREVIOUS_HEADER = 26;
const PREVIOUS_GAP = 72;
const PAD = 48;
/** 段ごとにダミー頂点を作らずファイル右脇へバイパスさせる長距離ジャンプの段数閾値。 */
const MAX_DUMMY_SPAN = 24;

interface Vertex {
  id: string;
  dummy: boolean;
  w: number;
  rank: number;
  order: number;
  x: number;
}

const layoutCache = new WeakMap<StoryMap, MapLayout>();
const nodesByFileCache = new WeakMap<StoryMap, Map<string, MapNode[]>>();

export function layoutMap(map: StoryMap): MapLayout {
  const cached = layoutCache.get(map);
  if (cached) return cached;
  const nodes = new Map(map.nodes.map((n) => [n.id, n]));
  const edges = map.edges.filter((e) => !e.missing && nodes.has(e.from) && nodes.has(e.to) && e.from !== e.to);
  const out = new Map<string, MapEdge[]>();
  const byFile = new Map<string, { nodes: MapNode[]; local: MapEdge[]; enters: MapEdge[]; leaves: MapEdge[] }>();
  for (const n of map.nodes) {
    let group = byFile.get(n.file);
    if (!group) byFile.set(n.file, (group = { nodes: [], local: [], enters: [], leaves: [] }));
    group.nodes.push(n);
  }
  for (const e of edges) {
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    const from = nodes.get(e.from)!.file;
    const to = nodes.get(e.to)!.file;
    if (from === to) byFile.get(from)!.local.push(e);
    else {
      byFile.get(from)!.leaves.push(e);
      byFile.get(to)!.enters.push(e);
    }
  }

  // エントリポイントからの幅優先探索で最初に到達したノードを各ファイルの入口ノードとする
  const entryByFile = new Map<string, string>();
  const seen = new Set([map.entry]);
  const queue = [map.entry];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    const n = nodes.get(id);
    if (!n) continue;
    if (!entryByFile.has(n.file)) entryByFile.set(n.file, id);
    for (const e of out.get(id) ?? []) {
      if (seen.has(e.to)) continue;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  const reached = new Set(entryByFile.keys());
  const collator = new Intl.Collator(undefined, { numeric: true });
  for (const file of [...byFile.keys()].filter((f) => !entryByFile.has(f)).sort(collator.compare)) {
    const group = byFile.get(file)!;
    entryByFile.set(file, group.enters[0]?.to ?? group.nodes[0]!.id);
  }

  // 手動配置の保存座標系で使われていた旧ファイル順（幅優先到達順）を記録する
  const previousOrder = [...entryByFile.keys()];
  const successors = new Map(previousOrder.map((file) => [file, [...new Set(byFile.get(file)!.leaves.map((e) => nodes.get(e.to)!.file))]]));
  const files = stackOrder(previousOrder, successors, reached);
  const blocks = files.map((file, i) => {
    const group = byFile.get(file)!;
    const exits = new Set(group.leaves.filter((e) => nodes.get(e.to)!.file === files[i + 1]).map((e) => e.from));
    return layoutFile(file, group.nodes, group.local, entryByFile.get(file)!, exits);
  });
  const left = blocks.reduce((a, b) => Math.max(a, b.anchor), NODE_W / 2);
  const savedLeft = blocks.reduce((a, b) => Math.max(a, b.saved.anchor), SAVED.nodeW / 2);
  const right = blocks.reduce((a, b) => Math.max(a, b.width - b.anchor), NODE_W / 2);
  const width = left + right;
  const placed = new Map<string, PlacedNode>();
  const pEdges: PlacedEdge[] = [];
  const frames: MapLayout["files"] = [];
  const saved: SavedFrame = { axis: PAD + left, savedAxis: PAD + savedLeft, files: new Map() };
  const blockOf = new Map(files.map((file, i) => [file, i]));
  let previousY = PAD + PREVIOUS_HEADER;
  for (const file of previousOrder) {
    saved.files.set(file, { top: 0, savedTop: previousY });
    previousY += blocks[blockOf.get(file)!]!.saved.height + PREVIOUS_GAP;
  }

  let y = PAD + FILE_HEADER;
  blocks.forEach((b) => {
    const x = PAD + left - b.anchor;
    for (const p of b.nodes.values()) placed.set(p.node.id, { ...p, x: p.x + x, y: p.y + y });
    for (const e of b.edges) {
      const shifted = shiftCoords(e.coords, x, y);
      pEdges.push({
        edge: e.edge,
        d: coordsToPath(shifted),
        coords: shifted,
        box: coordsBox(shifted),
        back: e.back,
        labelAt: { x: e.labelAt.x + x, y: e.labelAt.y + y },
      });
    }
    frames.push({ file: b.file, x: PAD - 14, y: y - FILE_HEADER, width: width + 28, height: b.height + FILE_HEADER + 14 });
    saved.files.get(b.file)!.top = y;
    y += b.height + FILE_GAP;
  });

  // 直下の次ファイルへの接続線はそのまま下へ伸ばし、途中段や他ファイルをまたぐエッジは右余白に区間パッキングして重なりを防ぐ
  const crossRouted: { edge: MapEdge; x0: number; y0: number; x1: number; y1: number; ba: number; bb: number; continuation: boolean }[] = [];
  for (const e of edges) {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    const ba = blockOf.get(a.node.file)!;
    const bb = blockOf.get(b.node.file)!;
    if (ba === bb) continue;
    const continuation = bb === ba + 1;
    const x0 = a.x + NODE_W / 2;
    const y0 = a.y + NODE_H;
    const x1 = b.x + NODE_W / 2;
    const y1 = b.y;
    if (continuation && y0 === frames[ba]!.y + frames[ba]!.height - 14 && b.rank === 0) {
      const my = (y0 + y1) / 2;
      const coords = [x0, y0, x0, my, x1, my, x1, y1];
      pEdges.push({ edge: e, d: coordsToPath(coords), coords, box: coordsBox(coords), back: false, continuation, labelAt: { x: (x0 + x1) / 2, y: my } });
      continue;
    }
    crossRouted.push({ edge: e, x0, y0, x1, y1, ba, bb, continuation });
  }
  crossRouted.sort((a, b) => Math.min(a.y0, a.y1) - Math.min(b.y0, b.y1));
  const crossLaneEnds: number[] = [];
  for (const item of crossRouted) {
    const { edge: e, x0, y0, x1, y1, ba, bb, continuation } = item;
    const startEst = Math.min(y0 + 16, y1 - 16);
    let laneIdx = crossLaneEnds.findIndex((end) => end < startEst - 4);
    if (laneIdx === -1) laneIdx = crossLaneEnds.length;
    const fromY = y0 + 16 + (laneIdx % 6) * 4;
    const toY = y1 - 16 - (laneIdx % 6) * 4;
    crossLaneEnds[laneIdx] = Math.max(fromY, toY);
    const lane = PAD + width + 28 + Math.min(laneIdx, 12) * 10;
    const coords = routedCoords([{ x: x0, y: y0 }, { x: x0, y: fromY }, { x: lane, y: fromY }, { x: lane, y: toY }, { x: x1, y: toY }, { x: x1, y: y1 }]);
    pEdges.push({ edge: e, d: coordsToPath(coords), coords, box: coordsBox(coords), back: bb < ba, continuation, labelAt: { x: x1, y: toY } });
  }

  const sideGap = Math.max(SIDE_GAP, crossLaneEnds.length > 0 ? 52 + Math.min(crossLaneEnds.length - 1, 12) * 10 : SIDE_GAP);
  const result: MapLayout = { nodes: placed, edges: pEdges, width: PAD + width + sideGap, height: y - FILE_GAP + PAD, files: frames, saved };
  layoutCache.set(map, result);
  return result;
}

/** 保存基準座標 `at`（カード左上）を現在のレイアウト画面座標へ変換する（`file` は所属ファイル名）。 */
export function savedToScreen(layout: Pick<MapLayout, "saved">, file: string, at: { x: number; y: number }): { x: number; y: number } {
  const { axis, savedAxis } = layout.saved;
  const f = layout.saved.files.get(file) ?? { top: 0, savedTop: 0 };
  // SVG path に指数表記が混入せず、逆変換で元の整数値に戻るよう小数第2位に丸める
  const round = (n: number) => Math.round(n * 100) / 100;
  return { x: round(axis + (at.x + SAVED.nodeW / 2 - savedAxis) * SCALE_X - NODE_W / 2), y: round(f.top + (at.y - f.savedTop) * SCALE_Y) };
}

/** 現在の画面座標 `at`（カード左上）を保存基準座標（整数、旧バージョン互換）へ逆変換する。 */
export function screenToSaved(layout: Pick<MapLayout, "saved">, file: string, at: { x: number; y: number }): { x: number; y: number } {
  const { axis, savedAxis } = layout.saved;
  const f = layout.saved.files.get(file) ?? { top: 0, savedTop: 0 };
  return { x: Math.round(savedAxis + (at.x + NODE_W / 2 - axis) / SCALE_X - SAVED.nodeW / 2), y: Math.round(f.savedTop + (at.y - f.top) / SCALE_Y) };
}

/** 後退辺を除いたファイル間遷移が上から下へ向くようファイルをトポロジカル順に並べる（入口から到達可能なファイルを優先）。 */
function stackOrder(files: readonly string[], successors: ReadonlyMap<string, readonly string[]>, reached: ReadonlySet<string>): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const groups = [files.filter((f) => reached.has(f)), files.filter((f) => !reached.has(f)).reverse()];
  for (const group of groups) {
    const included = new Set(group);
    const completed: string[] = [];
    for (const file of group) {
      if (seen.has(file)) continue;
      seen.add(file);
      const stack = [{ file, next: successors.get(file)!.length }];
      while (stack.length > 0) {
        const top = stack.at(-1)!;
        if (top.next === 0) {
          completed.push(top.file);
          stack.pop();
          continue;
        }
        const next = successors.get(top.file)![--top.next]!;
        if (!included.has(next) || seen.has(next)) continue;
        seen.add(next);
        stack.push({ file: next, next: successors.get(next)!.length });
      }
    }
    for (const file of completed.reverse()) ordered.push(file);
  }
  return ordered;
}

interface LocalPlacedEdge {
  edge: MapEdge;
  coords: number[];
  back: boolean;
  labelAt: { x: number; y: number };
}

/** 単一ファイル内のノード配置とローカルエッジ経路を計算する（左上原点を `0` とする相対座標）。 */
function layoutFile(file: string, fileNodes: MapNode[], edges: MapEdge[], entry: string, exits: ReadonlySet<string>): { file: string; nodes: Map<string, PlacedNode>; edges: LocalPlacedEdge[]; width: number; height: number; anchor: number; saved: { anchor: number; height: number } } {
  const ordered = [...fileNodes].sort((a, b) => a.line - b.line);
  const out = new Map<string, MapEdge[]>();
  for (const e of edges) (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);

  // ---- 後退辺（ループ）検出: ファイル入口から開始し、未訪問ノードも定義順に深さ優先探索する ----
  const back = new Set<MapEdge>();
  const state = new Map<string, 1 | 2>();
  const dfs = (start: string) => {
    const stack: { id: string; i: number }[] = [{ id: start, i: 0 }];
    state.set(start, 1);
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const list = out.get(top.id) ?? [];
      if (top.i >= list.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const e = list[top.i++]!;
      const s = state.get(e.to);
      if (s === 1) back.add(e);
      else if (s === undefined) {
        state.set(e.to, 1);
        stack.push({ id: e.to, i: 0 });
      }
    }
  };
  if (entry) dfs(entry);
  for (const n of ordered) if (!state.has(n.id)) dfs(n.id);
  const forward = edges.filter((e) => !back.has(e));

  // ---- ランク（段）割り当て ----
  const indeg = new Map(ordered.map((n) => [n.id, 0]));
  for (const e of forward) indeg.set(e.to, indeg.get(e.to)! + 1);
  const rank = new Map(ordered.map((n) => [n.id, 0]));
  const ready = ordered.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  for (let i = 0; i < ready.length; i++) {
    const id = ready[i]!;
    for (const e of out.get(id) ?? []) {
      if (back.has(e)) continue;
      rank.set(e.to, Math.max(rank.get(e.to)!, rank.get(id)! + 1));
      indeg.set(e.to, indeg.get(e.to)! - 1);
      if (indeg.get(e.to) === 0) ready.push(e.to);
    }
  }

  // ファイル出口へ到達する主幹経路を優先し、同条件なら選択肢を介さない直接進行エッジを主軸に選ぶ
  const leads = new Map<string, number>();
  const next = new Map<string, MapEdge>();
  for (let i = ready.length - 1; i >= 0; i--) {
    const id = ready[i]!;
    if (exits.has(id)) {
      leads.set(id, Number.MAX_SAFE_INTEGER);
      continue;
    }
    let best = -Infinity;
    for (const e of out.get(id) ?? []) {
      if (back.has(e)) continue;
      const score = (leads.get(e.to) ?? 0) - (e.kind === "call" ? 100 : e.cond ? 10 : e.kind === "next" || e.kind === "jump" ? 0 : 1);
      if (score <= best) continue;
      next.set(id, e);
      best = score;
    }
    leads.set(id, best === -Infinity ? 0 : best);
  }

  // ---- 中間ダミー頂点の挿入と各段の横順最適化 ----
  const vertices = new Map<string, Vertex>();
  for (const n of ordered) vertices.set(n.id, { id: n.id, dummy: false, w: SAVED.nodeW, rank: rank.get(n.id)!, order: 0, x: 0 });
  const chains = new Map<MapEdge, string[]>();
  const bypass: MapEdge[] = [];
  let dummyNo = 0;
  for (const e of forward) {
    if (rank.get(e.to)! - rank.get(e.from)! > MAX_DUMMY_SPAN) {
      bypass.push(e);
      continue;
    }
    const chain = [e.from];
    for (let r = rank.get(e.from)! + 1; r < rank.get(e.to)!; r++) {
      const id = `\u0000${dummyNo++}`;
      vertices.set(id, { id, dummy: true, w: DUMMY_W, rank: r, order: 0, x: 0 });
      chain.push(id);
    }
    chain.push(e.to);
    chains.set(e, chain);
  }
  const spine = new Map<number, Vertex>();
  for (let id: string | undefined = entry; id !== undefined;) {
    const v = vertices.get(id)!;
    spine.set(v.rank, v);
    const e = next.get(id);
    if (!e) break;
    for (const id of chains.get(e)?.slice(1, -1) ?? []) {
      const v = vertices.get(id)!;
      spine.set(v.rank, v);
    }
    id = e.to;
  }
  const ranks: Vertex[][] = [];
  for (const v of vertices.values()) (ranks[v.rank] ??= []).push(v);
  for (let r = 0; r < ranks.length; r++) ranks[r] ??= [];
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const chain of chains.values()) {
    for (let i = 0; i + 1 < chain.length; i++) {
      (down.get(chain[i]!) ?? down.set(chain[i]!, []).get(chain[i]!)!).push(chain[i + 1]!);
      (up.get(chain[i + 1]!) ?? up.set(chain[i + 1]!, []).get(chain[i + 1]!)!).push(chain[i]!);
    }
  }
  ranks.forEach((list) => list.forEach((v, i) => (v.order = i)));
  const sortBy = (list: Vertex[], neighbors: Map<string, string[]>) => {
    const keys = new Map(
      list.map((v) => {
        const ns = neighbors.get(v.id) ?? [];
        return [v, ns.length === 0 ? v.order : ns.reduce((a, id) => a + vertices.get(id)!.order, 0) / ns.length] as const;
      }),
    );
    list.sort((a, b) => keys.get(a)! - keys.get(b)! || a.order - b.order);
    list.forEach((v, i) => (v.order = i));
  };
  for (let pass = 0; pass < 4; pass++) {
    for (let r = 1; r < ranks.length; r++) sortBy(ranks[r]!, up);
    for (let r = ranks.length - 2; r >= 0; r--) sortBy(ranks[r]!, down);
  }

  // ---- X 座標決定: 段ごとに中央揃えで初期配置し、接続先平均位置へ反復調整する（保存基準寸法で計算） ----
  for (const list of ranks) {
    const total = list.reduce((a, v) => a + v.w, 0) + SAVED.gapX * Math.max(0, list.length - 1);
    let x = -total / 2;
    for (const v of list) {
      v.x = x + v.w / 2;
      x += v.w + SAVED.gapX;
    }
  }
  const settle = (list: Vertex[], neighbors: Map<string, string[]>) => {
    const want = list.map((v) => {
      const ns = neighbors.get(v.id) ?? [];
      return ns.length === 0 ? v.x : ns.reduce((a, id) => a + vertices.get(id)!.x, 0) / ns.length;
    });
    const anchor = spine.get(list[0]!.rank)?.order ?? 0;
    list[anchor]!.x = spine.has(list[0]!.rank) ? 0 : want[anchor]!;
    for (let i = anchor + 1; i < list.length; i++) {
      const v = list[i]!;
      const prev = list[i - 1]!;
      v.x = Math.max(want[i]!, prev.x + (prev.w + v.w) / 2 + SAVED.gapX);
    }
    for (let i = anchor - 1; i >= 0; i--) {
      const v = list[i]!;
      const next = list[i + 1]!;
      v.x = Math.min(want[i]!, next.x - (next.w + v.w) / 2 - SAVED.gapX);
    }
  };
  for (const v of spine.values()) v.x = 0;
  if (ranks.length === 1) settle(ranks[0]!, up);
  for (let pass = 0; pass < 4; pass++) {
    for (let r = 1; r < ranks.length; r++) settle(ranks[r]!, up);
    for (let r = ranks.length - 2; r >= 0; r--) settle(ranks[r]!, down);
  }
  let minX = Infinity;
  let maxX = -Infinity;
  for (const v of vertices.values()) {
    minX = Math.min(minX, v.x - v.w / 2);
    maxX = Math.max(maxX, v.x + v.w / 2);
  }
  for (const v of vertices.values()) v.x = Math.round((v.x - minX) * 10) / 10;
  // 保存基準座標系における入口カード軸位置とファイル高を記録する（旧バージョンの配置値と一致）
  const saved = { anchor: vertices.get(entry)!.x, height: ranks.length * (SAVED.nodeH + SAVED.gapY) - SAVED.gapY };
  // ---- 画面表示寸法へのスケーリング: 入口軸からの距離を比率縮小し、左端が 0 になるよう正規化する ----
  minX = Infinity;
  maxX = -Infinity;
  for (const v of vertices.values()) {
    v.x = (v.x - saved.anchor) * SCALE_X;
    if (!v.dummy) v.w = NODE_W;
    minX = Math.min(minX, v.x - v.w / 2);
    maxX = Math.max(maxX, v.x + v.w / 2);
  }
  for (const v of vertices.values()) v.x = Math.round((v.x - minX) * 10) / 10;
  const yOf = (r: number) => r * (NODE_H + GAP_Y);

  const placed = new Map<string, PlacedNode>();
  for (const n of ordered) {
    const v = vertices.get(n.id)!;
    placed.set(n.id, { node: n, x: v.x - NODE_W / 2, y: yOf(v.rank), rank: v.rank });
  }
  const pEdges: LocalPlacedEdge[] = [];
  // 同一ターゲットへ合流する選択肢・条件付きエッジのラベルチップ同士が重ならないよう合流数を集計する
  const incomingLabeled = new Map<string, LocalPlacedEdge[]>();
  for (const [e, chain] of chains) {
    const pts = chain.map((id, i) => {
      const v = vertices.get(id)!;
      const y = yOf(v.rank);
      if (i === 0) return { x: v.x, y: y + NODE_H };
      if (i === chain.length - 1) return { x: v.x, y };
      return { x: v.x, y: y + NODE_H / 2 };
    });
    const coords: number[] = [pts[0]!.x, pts[0]!.y];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const my = (a.y + b.y) / 2;
      coords.push(a.x, my, b.x, my, b.x, b.y);
    }
    // ラベルチップは段間（46px）のほぼ中央に置き、上側カードにも下側カード上辺・矢尻にも重ならないようにする
    const end = pts.at(-1)!;
    const placedEdge: LocalPlacedEdge = { edge: e, coords, back: false, labelAt: { x: end.x, y: end.y - 22 } };
    pEdges.push(placedEdge);
    if ((e.kind === "choice" && e.label) || e.cond) {
      let bucket = incomingLabeled.get(e.to);
      if (!bucket) incomingLabeled.set(e.to, (bucket = []));
      bucket.push(placedEdge);
    }
  }
  for (const bucket of incomingLabeled.values()) {
    if (bucket.length <= 1) continue;
    // 遷移元カードの X 座標順に並べて左右へ少しずつオフセットし、ラベルの重なりを解消する
    bucket.sort((a, b) => (a.coords[0] ?? 0) - (b.coords[0] ?? 0));
    const mid = (bucket.length - 1) / 2;
    bucket.forEach((pe, idx) => {
      const offset = (idx - mid) * 56;
      pe.labelAt = { x: pe.labelAt.x + offset, y: pe.labelAt.y };
    });
  }
  // 後退辺および長距離バイパス線は、カード段間の隙間からファイル右脇のレーンへ迂回させる
  const laneEnds: number[] = [];
  const around = [...back, ...bypass].sort((a, b) => Math.min(rank.get(a.from)!, rank.get(a.to)!) - Math.min(rank.get(b.from)!, rank.get(b.to)!));
  const width = Math.ceil(maxX - minX);
  for (const e of around) {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    const x0 = a.x + NODE_W / 2;
    const y0 = a.y + NODE_H;
    const x1 = b.x + NODE_W / 2;
    const y1 = b.y;
    // 先頭段の上にあるファイル見出しとも重ならないようカード直前の高さを水平通過させる
    const fromY = y0 + 16;
    const toY = y1 - 16;
    const start = Math.min(fromY, toY);
    const end = Math.max(fromY, toY);
    let i = laneEnds.findIndex((v) => v < start);
    if (i === -1) i = laneEnds.length;
    laneEnds[i] = end;
    const lane = width + 22 + Math.min(i, 8) * 7;
    const coords = routedCoords([{ x: x0, y: y0 }, { x: x0, y: fromY }, { x: lane, y: fromY }, { x: lane, y: toY }, { x: x1, y: toY }, { x: x1, y: y1 }]);
    pEdges.push({ edge: e, coords, back: back.has(e), labelAt: { x: x1, y: toY } });
  }
  return { file, nodes: placed, edges: pEdges, width: width + (laneEnds.length > 0 ? 28 + Math.min(laneEnds.length - 1, 8) * 7 : 0), height: ranks.length * (NODE_H + GAP_Y) - GAP_Y, anchor: vertices.get(entry)!.x, saved };
}

/** 折れ線頂点列の角を小さな3次ベジェ曲線で丸めた座標列（`x0, y0, cx1, cy1, cx2, cy2, x1, y1, ...`）を生成する。 */
function routedCoords(points: { x: number; y: number }[]): number[] {
  const toward = (p: { x: number; y: number }, q: { x: number; y: number }) => ({
    x: p.x + Math.sign(q.x - p.x) * Math.min(12, Math.abs(q.x - p.x) / 2),
    y: p.y + Math.sign(q.y - p.y) * Math.min(12, Math.abs(q.y - p.y) / 2),
  });
  let from = points[0]!;
  const out: number[] = [from.x, from.y];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const before = toward(p, points[i - 1]!);
    const after = toward(p, points[i + 1]!);
    out.push(from.x, from.y, before.x, before.y, before.x, before.y, p.x, p.y, p.x, p.y, after.x, after.y);
    from = after;
  }
  const end = points.at(-1)!;
  out.push(from.x, from.y, end.x, end.y, end.x, end.y);
  return out;
}

/** 数値座標列全体を `(dx, dy)` だけ平行移動した新しい配列を返す。 */
function shiftCoords(coords: readonly number[], dx: number, dy: number): number[] {
  const out = new Array<number>(coords.length);
  for (let i = 0; i < coords.length; i += 2) {
    out[i] = coords[i]! + dx;
    out[i + 1] = coords[i + 1]! + dy;
  }
  return out;
}

/** 数値座標列を SVG `path` の `d` 文字列（`M` / `C` コマンド）へ変換する。 */
export function coordsToPath(coords: readonly number[]): string {
  if (coords.length < 2) return "";
  let d = `M${coords[0]},${coords[1]}`;
  for (let i = 2; i + 5 < coords.length; i += 6) {
    d += ` C${coords[i]},${coords[i + 1]} ${coords[i + 2]},${coords[i + 3]} ${coords[i + 4]},${coords[i + 5]}`;
  }
  return d;
}

/** 制御点を含む数値座標列の外接矩形を計算する（ベジェ曲線の凸包性により曲線全体が必ずこの矩形内に収まる）。 */
export function coordsBox(coords: readonly number[]): EdgeBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < coords.length; i += 2) {
    const x = coords[i]!;
    const y = coords[i + 1]!;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/** SVG `path` の `d` 文字列から制御点を含む外接矩形を計算する。 */
export function pathBounds(d: string): EdgeBox {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const m of d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)) {
    const x = Number(m[1]);
    const y = Number(m[2]);
    if (x < box.x0) box.x0 = x;
    if (y < box.y0) box.y0 = y;
    if (x > box.x1) box.x1 = x;
    if (y > box.y1) box.y1 = y;
  }
  return box;
}

/** `clipPath` / `clipCoords` で長距離曲線を区間分割判定する単位サイズ（px）。 */
const CLIP_PIECE = 512;

/**
 * 数値座標列のうち表示領域 `view` と交差するセグメントのみを抽出した SVG `path` 文字列を返す（交差なしは `null`）。
 * 正規表現パースを行わないため、スクロール中の大量の長距離エッジを高速にクリップ描画できる。
 */
export function clipCoords(v: readonly number[], view: EdgeBox): string | null {
  if (v.length < 8 || (v.length - 2) % 6 !== 0) return coordsToPath(v);
  let out = "";
  let endX = NaN;
  let endY = NaN;
  const num = (n: number) => Math.round(n * 10) / 10;
  const visit = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, depth: number): void => {
    const left = Math.min(x0, x1, x2, x3);
    const right = Math.max(x0, x1, x2, x3);
    const top = Math.min(y0, y1, y2, y3);
    const bottom = Math.max(y0, y1, y2, y3);
    if (left > view.x1 || right < view.x0 || top > view.y1 || bottom < view.y0) return;
    if (depth < 16 && (right - left > CLIP_PIECE || bottom - top > CLIP_PIECE)) {
      const ax = (x0 + x1) / 2;
      const ay = (y0 + y1) / 2;
      const bx = (x1 + x2) / 2;
      const by = (y1 + y2) / 2;
      const cx = (x2 + x3) / 2;
      const cy = (y2 + y3) / 2;
      const dx = (ax + bx) / 2;
      const dy = (ay + by) / 2;
      const ex = (bx + cx) / 2;
      const ey = (by + cy) / 2;
      const mx = (dx + ex) / 2;
      const my = (dy + ey) / 2;
      visit(x0, y0, ax, ay, dx, dy, mx, my, depth + 1);
      visit(mx, my, ex, ey, cx, cy, x3, y3, depth + 1);
      return;
    }
    if (x0 !== endX || y0 !== endY) out += `M${num(x0)},${num(y0)} `;
    out += `C${num(x1)},${num(y1)} ${num(x2)},${num(y2)} ${num(x3)},${num(y3)} `;
    endX = x3;
    endY = y3;
  };
  for (let i = 0; i + 7 < v.length; i += 6) visit(v[i]!, v[i + 1]!, v[i + 2]!, v[i + 3]!, v[i + 4]!, v[i + 5]!, v[i + 6]!, v[i + 7]!, 0);
  return out === "" ? null : out.trimEnd();
}

/**
 * 長大な SVG `path` 文字列のうち表示領域 `view` にかかる部分のみを切り出して返す（交差なしは `null`）。
 * 数万 px に及ぶ破線パスのラスタライズ負荷を避けるために使用し、`M` / `C` 以外のコマンドを含む場合はそのまま返す。
 */
export function clipPath(d: string, view: EdgeBox): string | null {
  if (/[^MC\d\s,.-]/.test(d)) return d;
  const v = [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
  if (v.length < 8 || (v.length - 2) % 6 !== 0) return d;
  return clipCoords(v, view);
}

/** 指定ファイル・行番号が属するシーンノードを返す（ファイル別の行番号昇順インデックスを `WeakMap` にキャッシュして二分探索）。 */
export function nodeAt(map: StoryMap, file: string, line: number): MapNode | null {
  let byFile = nodesByFileCache.get(map);
  if (!byFile) {
    byFile = new Map();
    for (const n of map.nodes) {
      let list = byFile.get(n.file);
      if (!list) byFile.set(n.file, (list = []));
      list.push(n);
    }
    for (const list of byFile.values()) list.sort((a, b) => a.line - b.line);
    nodesByFileCache.set(map, byFile);
  }
  const list = byFile.get(file);
  if (!list || list.length === 0) return null;
  // `line >= n.line` を満たす最後のノードを二分探索で求め、そこから `n.end >= line` を満たすノードを探す
  let lo = 0;
  let hi = list.length - 1;
  let pos = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.line <= line) {
      pos = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  for (let i = pos; i >= 0; i--) {
    const n = list[i]!;
    if (line <= n.end) return n;
  }
  // 最初のラベルより手前にあるファイル冒頭行は先頭ノードに属するものとして返す
  return list[0] ?? null;
}
