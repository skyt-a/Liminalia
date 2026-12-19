import { parseTargetText } from "./args.ts";
import type { Inline, Script, Statement, Target } from "./ast.ts";
import { pageKeys } from "./page-keys.ts";
import { targetCandidates } from "./project.ts";
import type { MapEdge, MapNode, StoryMap } from "./story-map.ts";

/**
 * プレイヤー向けのフローチャートデータ（おまけ画面やメニューから表示）。ストーリーマップ（buildStoryMap）を選択肢や合流点ごとのシーン単位に集約したもの。
 * 一本道で連続するラベルは1つのシーンにまとめ、開始シーン、選択肢のジャンプ先、複数シーンからの合流点を各シーンの先頭ノードとする。
 * @call のジャンプ先（共通サブルーチン）および開始位置から未到達のシーンは含めない。
 */
export interface Flow {
  /** 開始シーンの ID。 */
  entry: string;
  scenes: FlowScene[];
  links: FlowLink[];
  /** シナリオファイルごとの本文ページの行番号一覧（ファイル名 → 行番号配列。既読率の分母に使用）。 */
  pages: Record<string, number[]>;
  /** pages と同じ並びのページキー一覧（pageKeys。既読判定はこのキーで行う）。 */
  keys?: Record<string, string[]>;
}

export interface FlowScene {
  /** シーン先頭ノードのストーリーマップ上の ID（"ファイル" または "ファイル#ラベル"）。 */
  id: string;
  /** シーン冒頭の本文（長い場合は省略）。 */
  title: string;
  /**
   * title の翻訳検索キー（該当本文行のファイル名、原文、コンテキスト、話者名、行 ID）。
   * プレイ中の言語に対応する翻訳が存在する場合、標準 UI はその訳文を title と同じ長さに切り詰めて表示する。
   */
  titleKey?: { file: string; source: string; context?: string; speaker?: string; id?: string };
  /** シーン冒頭の本文位置（既読判定およびこのシーンから再開する際のスナップショット参照位置）。key は該当ページのキー（pageKeys）。本文がないシーンは null。 */
  anchor: { file: string; line: number; key?: string } | null;
  /** このシーンに集約されたストーリーマップ上のノード ID 一覧。 */
  nodes: string[];
  /** シーン内の本文ページ数。 */
  pages: number;
  /**
   * エンディング到達シーンの情報。ending はエンディング種別（@title-screen ending= の "bad" など。未指定時は空文字）、title はエンディング名（title= の原文）、
   * legacy は旧仕様で ending= に直接記述された表示文言（未移行プロジェクト用。画面表示で優先される）。
   */
  end?: { ending: string; title?: string; legacy?: string };
}

export interface FlowLink {
  from: string;
  to: string;
  /** 選択肢の表示テキスト（選択肢による遷移の場合）。 */
  choice?: string;
  /** choice の翻訳検索キー（選択肢定義元のファイル名、原文、シーンラベル、行 ID）。 */
  choiceKey?: { file: string; source: string; context?: string; id?: string };
}

/** ストーリーマップとシナリオ AST からプレイヤー表示用のフローチャートを構築する。 */
export function buildFlow(map: StoryMap, scripts: ReadonlyMap<string, Script>): Flow {
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const out = new Map<string, MapEdge[]>();
  const pageOut = new Map<string, MapEdge[]>();
  for (const e of map.edges) {
    if (e.missing || !byId.has(e.from) || !byId.has(e.to)) continue;
    (pageOut.get(e.from) ?? pageOut.set(e.from, []).get(e.from)!).push(e);
    if (e.kind === "call") continue;
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
  }
  // 開始位置から到達可能なノードを収集する
  const reach = new Set<string>();
  const queue = byId.has(map.entry) ? [map.entry] : [];
  for (const id of queue) {
    if (reach.has(id)) continue;
    reach.add(id);
    for (const e of out.get(id) ?? []) if (!reach.has(e.to)) queue.push(e.to);
  }
  // シーンの先頭ノード: 開始位置と選択肢のジャンプ先を起点とし、他の先頭ノードを跨がずに複数の先頭ノードから到達する合流点も先頭ノードに加える。
  // カスタムコマンドのジャンプ先や @if 分岐先は遷移元のシーンにまとめる
  const headSet = new Set<string>([map.entry].filter((id) => reach.has(id)));
  for (const e of map.edges) if (e.kind === "choice" && reach.has(e.from) && reach.has(e.to)) headSet.add(e.to);
  let owner = new Map<string, string>();
  for (;;) {
    owner = new Map();
    const merges = new Set<string>();
    for (const head of headSet) {
      const queue = [head];
      for (const id of queue) {
        const own = owner.get(id);
        if (own === head) continue;
        if (own !== undefined) {
          merges.add(id);
          continue;
        }
        owner.set(id, head);
        for (const e of out.get(id) ?? []) if (!headSet.has(e.to)) queue.push(e.to);
      }
    }
    if (merges.size === 0) break;
    for (const m of merges) headSet.add(m);
  }

  const keyCache = new Map<string, Map<number, string>>();
  const keyOf = (file: string, line: number): string | undefined => {
    const script = scripts.get(file);
    if (!script) return undefined;
    let keys = keyCache.get(file);
    if (!keys) keyCache.set(file, (keys = pageKeys(script)));
    return keys.get(line);
  };
  const scenes: FlowScene[] = [];
  const order = [...owner.keys()].sort((a, b) => nodeOrder(byId.get(a)!, byId.get(b)!));
  const groups = new Map<string, string[]>();
  for (const id of order) {
    const head = owner.get(id)!;
    const nodes = groups.get(head);
    if (nodes) nodes.push(id);
    else groups.set(head, [id]);
  }
  for (const head of order) {
    if (!headSet.has(head)) continue;
    const nodes = groups.get(head)!;
    // 先頭ノードから一本道の遷移順に並べ替える（ファイル内の記述順と異なる場合がある）
    const chain = followChain(head, nodes, out);
    const members = chain.map((id) => byId.get(id)!);
    const first = members.find((n) => n.pages > 0);
    const ending = members.find((n) => n.ends === "exit" || n.ends === "end");
    const anchorKey = first ? keyOf(first.file, first.anchor) : undefined;
    scenes.push({
      id: head,
      title: first?.text ?? "",
      ...(first?.textKey ? { titleKey: { file: first.file, source: first.textKey.source, ...(first.label ? { context: first.label } : {}), ...(first.textKey.speaker ? { speaker: first.textKey.speaker } : {}), ...(first.textKey.id ? { id: first.textKey.id } : {}) } } : {}),
      anchor: first ? { file: first.file, line: first.anchor, ...(anchorKey ? { key: anchorKey } : {}) } : null,
      nodes: chain,
      pages: members.reduce((sum, n) => sum + n.pages, 0),
      ...(ending ? { end: { ending: ending.ending?.kind ?? "", ...(ending.ending?.title ? { title: ending.ending.title } : {}), ...(ending.ending?.legacy ? { legacy: ending.ending.legacy } : {}) } } : {}),
    });
  }
  const links: FlowLink[] = [];
  const seen = new Set<string>();
  for (const e of map.edges) {
    if (e.missing || e.kind === "call" || !owner.has(e.from) || !headSet.has(e.to)) continue;
    const from = owner.get(e.from)!;
    if (from === e.to && e.kind !== "choice") continue;
    const choice = e.kind === "choice" ? e.label : undefined;
    const key = `${from}>${e.to}>${choice ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = byId.get(e.from);
    // 翻訳コンテキストには選択肢が記述されたノードのラベルを使う（ファイル先頭の無名範囲にはラベルがない）
    const choiceKey = choice && e.labelSource !== undefined && at ? { file: at.file, source: e.labelSource, ...(at.label ? { context: at.label } : {}), ...(e.labelId ? { id: e.labelId } : {}) } : undefined;
    links.push({ from, to: e.to, ...(choice ? { choice } : {}), ...(choiceKey ? { choiceKey } : {}) });
  }
  const pageReach = new Set<string>();
  const pageQueue = byId.has(map.entry) ? [map.entry] : [];
  const macroTargets = macroPageTargets(map, scripts);
  for (const id of pageQueue) {
    if (pageReach.has(id)) continue;
    pageReach.add(id);
    for (const e of pageOut.get(id) ?? []) if (!pageReach.has(e.to)) pageQueue.push(e.to);
    if (macroTargets) for (const to of macroTargets(byId.get(id)!)) if (!pageReach.has(to)) pageQueue.push(to);
  }
  const pages = pageLines(scripts, map.nodes.filter((n) => pageReach.has(n.id)));
  const keys = Object.fromEntries(Object.entries(pages).map(([file, lines]) => [file, lines.map((line) => keyOf(file, line) ?? "")]));
  return { entry: map.entry, scenes, links, pages, keys };
}

function macroPageTargets(map: StoryMap, scripts: ReadonlyMap<string, Script>): ((node: MapNode) => Set<string>) | null {
  type Define = Extract<Statement, { kind: "define" }>;
  const defines = new Map<string, Map<string, Define>>();
  const uses = new Map<string, string[]>();
  for (const [file, script] of scripts) {
    const local = new Map<string, Define>();
    const imports: string[] = [];
    for (const s of script.body) {
      if (s.kind === "define") local.set(s.name, s);
      if (s.kind === "use") imports.push(s.file);
    }
    if (local.size) defines.set(file, local);
    if (imports.length) uses.set(file, imports);
  }
  if (!defines.size) return null;
  const ids = new Set(map.nodes.map((n) => n.id));
  const first = new Map<string, MapNode>();
  for (const node of map.nodes) if (!first.has(node.file) || node.line < first.get(node.file)!.line) first.set(node.file, node);
  const candidates = targetCandidates(scripts);
  return (node) => {
    const targets = new Set<string>();
    const seen = new Set<Define>();
    const add = (target: Target, file: string) => {
      const options = target.expr ? (candidates(target, file) ?? []).flatMap((text) => {
        const t = parseTargetText(text);
        return t ? [t] : [];
      }) : [target];
      for (const t of options) {
        const f = t.file ?? file;
        const id = t.label === null ? first.get(f)?.id : `${f}#${t.label}`;
        if (id && ids.has(id)) targets.add(id);
      }
    };
    const invoke = (name: string, file: string) => {
      for (const f of [file, ...(uses.get(file) ?? [])]) {
        const define = defines.get(f)?.get(name);
        if (!define) continue;
        if (!seen.has(define)) {
          seen.add(define);
          visit(define.body, f, true);
        }
        break;
      }
    };
    const visitInline = (content: Inline[], file: string) => {
      for (const n of content) {
        if (n.kind === "command") invoke(n.name, file);
        if ("children" in n) visitInline(n.children, file);
      }
    };
    const visit = (body: Statement[], file: string, inMacro: boolean, start = 0, end = Infinity) => {
      for (let i = start; i < body.length && body[i]!.line <= end; i++) {
        const s = body[i]!;
        if (s.kind === "command") invoke(s.name, file);
        if (s.kind === "say" || s.kind === "prose") visitInline(s.content, file);
        if (s.kind === "if") {
          if (s.with) invoke(s.with.name, file);
          for (const branch of s.branches) visit(branch.body, file, inMacro);
        }
        if (inMacro && s.kind === "call") add(s.target, file);
      }
    };
    // 到達順は行番号順とは限らない。各シーンの先頭だけを二分探索し、
    // 該当区間の文から呼び出したマクロをたどる。
    const body = scripts.get(node.file)?.body;
    if (body && (defines.has(node.file) || uses.has(node.file))) {
      let lo = 0;
      let hi = body.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (body[mid]!.line < node.line) lo = mid + 1;
        else hi = mid;
      }
      visit(body, node.file, false, lo, node.end);
    }
    return targets;
  };
}

function nodeOrder(a: MapNode, b: MapNode): number {
  return a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file, "en", { numeric: true });
}

/** 先頭ノードからシーン内の一本道エッジを順にたどって並べる（たどれなかった残りノードは末尾に追加する）。 */
function followChain(head: string, nodes: string[], out: Map<string, MapEdge[]>): string[] {
  const remaining = new Set(nodes);
  const chain: string[] = [];
  let cur: string | undefined = head;
  while (cur && remaining.delete(cur)) {
    chain.push(cur);
    cur = out.get(cur)?.find((edge) => remaining.has(edge.to))?.to;
  }
  for (const id of remaining) chain.push(id);
  return chain;
}

/** 本文ページ（台詞と地の文。@define ブロック内は除外）のファイル別行番号一覧を返す。 */
function pageLines(scripts: ReadonlyMap<string, Script>, nodes: MapNode[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  const ranges = new Map<string, MapNode[]>();
  for (const node of nodes) (ranges.get(node.file) ?? ranges.set(node.file, []).get(node.file)!).push(node);
  const visit = (body: Statement[], lines: number[]) => {
    for (const s of body) {
      if (s.kind === "say" || s.kind === "prose") lines.push(s.line);
      if (s.kind === "if") for (const b of s.branches) visit(b.body, lines);
    }
  };
  for (const [file, script] of scripts) {
    const sections = ranges.get(file);
    if (!sections) continue;
    sections.sort((a, b) => a.line - b.line);
    const lines: number[] = [];
    visit(script.body, lines);
    let i = 0;
    const reachable = lines.filter((line) => {
      while (i < sections.length && sections[i]!.end < line) i++;
      return i < sections.length && sections[i]!.line <= line;
    });
    if (reachable.length > 0) out[file] = reachable;
  }
  return out;
}
