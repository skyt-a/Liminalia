/** シナリオファイル一覧を目次の「物語順」と同じ深さ優先探索順で並べ替える（エントリポイントから未到達のファイルは名前順で末尾に追加）。 */
export interface VideoScene { file: string; labels: { name: string; line: number }[] }
export interface VideoStoryMap { entry: string; nodes: { id: string; file: string }[]; edges: { from: string; to: string; line: number; missing?: boolean }[] }
export function videoStoryOrder(files: readonly VideoScene[], map: VideoStoryMap): VideoScene[] {
  const fileOf = new Map(map.nodes.map((n) => [n.id, n.file]));
  const next = new Map<string, string[]>();
  for (const e of [...map.edges].sort((a, b) => a.line - b.line)) {
    if (e.missing || !fileOf.has(e.to)) continue;
    const list = next.get(e.from) ?? [];
    list.push(e.to);
    next.set(e.from, list);
  }
  const seen = new Set<string>();
  const visited = new Set<string>();
  const order: string[] = [];
  const stack = fileOf.has(map.entry) ? [map.entry] : [];
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const file = fileOf.get(id)!;
    if (!seen.has(file)) { seen.add(file); order.push(file); }
    stack.push(...(next.get(id) ?? []).filter((to) => !visited.has(to)).reverse());
  }
  const byFile = new Map(files.map((f) => [f.file, f]));
  return [...order.flatMap((f) => byFile.get(f) ?? []), ...files.filter((f) => !seen.has(f.file)).sort((a, b) => a.file.localeCompare(b.file, "en", { numeric: true }))];
}
