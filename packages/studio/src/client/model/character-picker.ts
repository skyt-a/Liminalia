import type { CharacterRef } from "../agents-shared.ts";

/** キャラクター選択ピッカーのグループ分け結果（未検索時は現シーンの登場キャラクターを `primary` に分離）。 */
export interface CharacterGroups {
  primary: CharacterRef[];
  rest: CharacterRef[];
}

/** キャラクター一覧を検索クエリと優先 ID（現シーンの登場人物など）に基づいて絞り込み・ソートする。 */
export function filterCharacters(
  all: readonly CharacterRef[],
  query: string,
  preferredIds: readonly string[] = [],
): CharacterGroups {
  const q = query.trim().toLowerCase();
  const preferredOrder = new Map<string, number>();
  for (const id of preferredIds) {
    if (!preferredOrder.has(id)) preferredOrder.set(id, preferredOrder.size);
  }

  if (!q) {
    if (preferredOrder.size === 0) return { primary: [], rest: [...all] };
    const byId = new Map(all.map((c) => [c.id, c] as const));
    const primary: CharacterRef[] = [];
    const primarySet = new Set<string>();
    for (const id of preferredOrder.keys()) {
      const c = byId.get(id);
      if (c) {
        primary.push(c);
        primarySet.add(id);
      }
    }
    const rest = all.filter((c) => !primarySet.has(c.id));
    return { primary, rest };
  }

  const scored: { item: CharacterRef; rank: number; pref: number; index: number }[] = [];
  for (let i = 0; i < all.length; i++) {
    const c = all[i]!;
    const name = c.name.toLowerCase();
    const id = c.id.toLowerCase();
    const speakers = c.speakers.map((s) => s.toLowerCase());
    let rank = -1;
    if (name.startsWith(q)) rank = 0;
    else if (speakers.some((s) => s.startsWith(q)) || id.startsWith(q)) rank = 1;
    else if (name.includes(q)) rank = 2;
    else if (speakers.some((s) => s.includes(q)) || id.includes(q)) rank = 3;
    if (rank >= 0) {
      scored.push({ item: c, rank, pref: preferredOrder.get(c.id) ?? Infinity, index: i });
    }
  }
  scored.sort((a, b) => a.rank - b.rank || a.pref - b.pref || a.index - b.index);
  return { primary: [], rest: scored.map((s) => s.item) };
}
