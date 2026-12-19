import type { AgentDraftMap } from "@liminalia/editor/agent-types";
import { NODE_H, NODE_W } from "./map-layout.ts";

/**
 * フローチャート上にオーバーレイ表示する AI 提案の構造差分（追加シーンカードと追加ジャンプ破線、削除シーン・削除エッジ）の配置計算モデル（UI 非依存）。
 * 提案の作業コピーにのみ存在する新規シーンを `GET /agents/map` の比較結果から受け取り、遷移元カードの右側空き領域へ自動配置する（座標は保存しない）。
 */

/** 確認待ち提案1件分のフローチャート構造差分データ。 */
export interface MapDraft {
  /** 提案（タスク記録）の ID。 */
  task: string;
  /** 提案ラベル（「案 A」、匿名比較中は番号）とエージェント識別色相。 */
  letter: string;
  hue: number;
  map: AgentDraftMap;
}

/** 提案が追加したシーンカードの配置データ（`x, y` はキャンバス上のカード左上座標）。 */
export interface DraftCard {
  /** 一意キー（タスク ID＋シーン ID）。 */
  key: string;
  task: string;
  letter: string;
  hue: number;
  /** シーンノード ID（`ファイル#ラベル`、ファイル先頭の無名シーンは `ファイル`）。 */
  id: string;
  file: string;
  label: string | null;
  /** シーン冒頭の本文抜粋。 */
  text: string;
  /** 現行プロジェクトにまだ存在しない新規シナリオファイル上のシーンか（`true` の場合はシナリオ内インライン差分を表示できない）。 */
  newFile: boolean;
  x: number;
  y: number;
}

/** 提案が追加した遷移を表す破線エッジ（両端はカード左上座標）。 */
export interface DraftLine {
  key: string;
  task: string;
  hue: number;
  from: string;
  to: string;
  a: { x: number; y: number };
  b: { x: number; y: number };
}

export interface DraftPlacement {
  cards: DraftCard[];
  lines: DraftLine[];
  /** 提案によって削除される既存シーンマップ（シーン ID → 「案 A」等のラベル）。 */
  removed: Map<string, string>;
  /** 提案によって削除される既存遷移エッジマップ（`"from>to"` → 「案 A」等のラベル）。 */
  cut: Map<string, string>;
}

/** 追加カードと隣接カードの間に空ける水平マージン（px）。 */
export const DRAFT_GAP = 48;
/** 重ならない空き領域を探す際に右側へステップ探索する最大試行回数。 */
const TRIES = 60;

interface Point {
  x: number;
  y: number;
}

/** 現行プロジェクトのフローチャート配置を参照するためのホストインターフェース。 */
export interface DraftHost {
  /** 現行プロジェクト上の指定シーンカードの左上座標を返す（存在しなければ `null`）。 */
  place(id: string): Point | null;
  /** 現行プロジェクト上の全カード左上座標と所属ファイル名リストを返す（重なり回避および同一ファイル最下段の特定用）。 */
  boxes(): readonly (Point & { file: string })[];
  /** 現行プロジェクト上に指定の遷移エッジがすでに存在するか判定する。 */
  hasEdge(from: string, to: string): boolean;
  /** 現行プロジェクトに指定シナリオファイルが存在するか判定する。 */
  hasFile(file: string): boolean;
}

const overlaps = (a: Point, b: Point, pad: number): boolean => a.x < b.x + NODE_W + pad && b.x < a.x + NODE_W + pad && a.y < b.y + NODE_H + pad && b.y < a.y + NODE_H + pad;

/**
 * 確認待ち提案群の構造差分から追加カード・破線エッジの配置と削除マーカーを算出する。
 * - 追加カード: 流入元シーン（現行カードまたは先に配置した追加カード）の右側空き領域へ配置し、流入元がなければ同一ファイル最下段（なければ全体最下段）の右に置く。
 * - 破線エッジ: 提案で追加された遷移のうち両端カードが存在し、現行プロジェクトにまだ存在しないものを描画する。
 * - 現行プロジェクトにすでに同名シーンが存在する場合（反映直後や手動作成後）は追加カードから除外する。
 */
export function placeDrafts(drafts: readonly MapDraft[], host: DraftHost): DraftPlacement {
  const cards: DraftCard[] = [];
  const lines: DraftLine[] = [];
  const removed = new Map<string, string>();
  const cut = new Map<string, string>();
  const taken: Point[] = [...host.boxes()];
  const free = (start: Point): Point => {
    const p = { x: start.x, y: start.y };
    for (let i = 0; i < TRIES && taken.some((b) => overlaps(p, b, DRAFT_GAP / 2)); i++) p.x += NODE_W + DRAFT_GAP;
    return p;
  };
  /** 座標リストの中で最も下（同じ高さなら最も右）にあるカードの座標を返す。 */
  const lowest = (of: readonly Point[]): Point | null => of.reduce<Point | null>((best, b) => (!best || b.y > best.y || (b.y === best.y && b.x > best.x) ? b : best), null);
  for (const d of drafts) {
    const mine = new Map<string, DraftCard>();
    const at = (id: string): Point | null => host.place(id) ?? mine.get(id) ?? null;
    const waiting = d.map.added.filter((n) => host.place(n.id) === null);
    const put = (n: (typeof waiting)[number], anchor: Point | null): void => {
      const p = free(anchor ? { x: anchor.x + NODE_W + DRAFT_GAP, y: anchor.y } : { x: 0, y: 0 });
      const card: DraftCard = { key: `${d.task}\n${n.id}`, task: d.task, letter: d.letter, hue: d.hue, id: n.id, file: n.file, label: n.label, text: n.text, newFile: !host.hasFile(n.file), x: p.x, y: p.y };
      mine.set(n.id, card);
      cards.push(card);
      taken.push(p);
    };
    // 流入元カードの位置が確定している追加シーンから順に右隣へ連鎖配置していく
    for (let progress = true; progress && waiting.length > 0; ) {
      progress = false;
      for (const n of [...waiting]) {
        const edge = d.map.edges.find((e) => e.to === n.id && e.from !== n.id && at(e.from) !== null);
        if (!edge) continue;
        put(n, at(edge.from));
        waiting.splice(waiting.indexOf(n), 1);
        progress = true;
      }
    }
    // 流入元を持たない孤立追加シーンは、同一ファイル内の最下段カード（なければ全体最下段）の右隣に配置する
    for (const n of waiting) {
      const same: Point[] = [...host.boxes().filter((b) => b.file === n.file), ...[...mine.values()].filter((c) => c.file === n.file)];
      put(n, lowest(same) ?? lowest(taken));
    }
    for (const e of d.map.edges) {
      const a = at(e.from);
      const b = at(e.to);
      if (!a || !b || e.from === e.to) continue;
      // 両端とも既存シーンであり現行マップにすでに同一エッジが存在する場合（反映後など）は破線を出さない
      if (!mine.has(e.from) && !mine.has(e.to) && host.hasEdge(e.from, e.to)) continue;
      const key = `${d.task}\n${e.from}\n${e.to}`;
      if (lines.some((l) => l.key === key)) continue;
      lines.push({ key, task: d.task, hue: d.hue, from: e.from, to: e.to, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
    }
    for (const id of d.map.removed) if (host.place(id) !== null && !removed.has(id)) removed.set(id, d.letter);
    for (const e of d.map.cut) {
      const key = `${e.from}>${e.to}`;
      // 自然フォールスルー（next）の変化は途中にシーンを挿入しただけでも生じるため削除エッジ扱いせず、明示ジャンプ・選択肢・コールのみ対象とする
      if (e.kind !== "next" && host.hasEdge(e.from, e.to) && !cut.has(key) && !d.map.edges.some((x) => x.from === e.from && x.to === e.to)) cut.set(key, d.letter);
    }
  }
  return { cards, lines, removed, cut };
}
