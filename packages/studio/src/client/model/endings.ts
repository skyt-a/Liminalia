import type { EndingRef } from "@liminalia/lang";
import type { MapNode, StoryMap } from "../../protocol.ts";

/** エンディングへの到達状態（全ルートテスト実行結果、未実行時は `"unknown"`）。 */
export type EndingReach = "reached" | "unreached" | "unknown";

export interface EndingItem {
  id: string;
  file: string;
  label: string | null;
  /** エンディング種別とタイトル情報（`@title-screen` の `ending=` / `title=` 指定、未指定時は `null`）。 */
  ending: EndingRef | null;
  reach: EndingReach;
}

/** プレイが終了する終端シーンノードか判定する（ファイル終端・`@stop`・終了コマンドが該当し、呼び出し元へ戻る `@return` は除外）。 */
export const isEnding = (n: MapNode): boolean => n.ends !== undefined && n.ends !== "return";

/** ストーリーマップ内の全終端シーンをマップ順に抽出し、未到達行情報から到達状態を付与して返す。 */
export function listEndings(map: StoryMap, unreached: ReadonlyMap<string, ReadonlySet<number>> | null): EndingItem[] {
  return map.nodes.filter(isEnding).map((n) => ({
    id: n.id,
    file: n.file,
    label: n.label,
    ending: n.ending ?? null,
    reach: !unreached ? "unknown" : unreached.get(n.file)?.has(n.anchor) ? "unreached" : "reached",
  }));
}

/** エンディング種別（BAD END / TRUE END 等）ごとの到達済み件数と総数を集計する（種別指定のない終端は除外）。 */
export function endingKindCounts(items: readonly EndingItem[]): { kind: string; reached: number; total: number }[] {
  const out = new Map<string, { kind: string; reached: number; total: number }>();
  for (const item of items) {
    if (!item.ending) continue;
    const c = out.get(item.ending.kind) ?? { kind: item.ending.kind, reached: 0, total: 0 };
    c.total++;
    if (item.reach === "reached") c.reached++;
    out.set(c.kind, c);
  }
  return [...out.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}
