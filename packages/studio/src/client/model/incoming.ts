import type { MapEdge, StoryMap } from "../../protocol.ts";

/**
 * 指定シーンへの流入元行（「このシーンへ来る行」）の逆引きモデル。
 * フローチャートと同じ `GET /map` のエッジを逆方向に辿るため、フローチャート上の矢印と完全に一致する
 * （`@jump`・`@call`・選択肢・ジャンプ先を持つプラグインコマンド・式ジャンプ候補・前シーンからの自然進行を網羅）。
 */

export interface IncomingLine {
  /** 遷移元が記述されているファイル名と行番号。 */
  file: string;
  line: number;
  kind: MapEdge["kind"];
  /** 選択肢テキストまたは遷移コマンド名。 */
  label?: string;
  /** `@if` 条件ブロック内にある場合の条件式文字列。 */
  cond?: string;
}

/** ファイル名とラベル名からストーリーマップ上のシーンノード ID（`ファイル#ラベル`、先頭無名シーンは `ファイル`）を生成する。 */
export function sceneId(file: string, label: string | null): string {
  return label ? `${file}#${label}` : file;
}

/** 指定シーン ID へ流入するすべての遷移元行をファイル名順・行番号順（同一行・同一種別の重複は除外）で返す。 */
export function incomingLines(map: StoryMap, id: string): IncomingLine[] {
  const fileOf = new Map(map.nodes.map((n) => [n.id, n.file] as const));
  const seen = new Set<string>();
  const out: IncomingLine[] = [];
  for (const e of map.edges) {
    if (e.to !== id || e.missing) continue;
    const file = fileOf.get(e.from) ?? e.from.split("#")[0]!;
    const key = `${file}:${e.line}:${e.kind}:${e.label ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line: e.line, kind: e.kind, ...(e.label ? { label: e.label } : {}), ...(e.cond ? { cond: e.cond } : {}) });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file, "en", { numeric: true }) || a.line - b.line);
}
