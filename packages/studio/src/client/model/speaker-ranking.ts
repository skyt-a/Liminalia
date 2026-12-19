import type { FileInfo } from "../../protocol.ts";
import type { LineInfo } from "./lines.ts";

/** ブロックを開始するフロー制御コマンド（@end で閉じる。@define は内外の境界で走査を止めるため含めない）。 */
const OPENS = new Set(["if", "while", "for", "with", "choice"]);

/**
 * 指定行 line（1 始まり）から前方（direction = -1）または後方（+1）へ、同一シーンが継続する範囲を近い順に走査し、visit(配列添字, 行番号) を呼ぶ。
 * visit が true を返した時点で走査を打ち切る。近傍の話者・キャスト候補ソート（rankSpeakers, castNear）および改行後の次話者予測で使用する。
 * - 通過する行: 分岐（@if / @elif / @else / @end）、ループ、@with、選択肢、@set / @let / @call / @use（分岐内および合流後も同一シーン扱い）
 * - 停止する行: ラベル、背景・場面転換（@bg / @scene-change）、@script / @html ブロック、@define の内外境界、stop=true の行、
 *   およびフロー終端（@jump / @return / @stop、条件付き if= も安全側で停止。ただし line と異なる分岐枝内の終端は他方の枝が継続するため通過する）
 */
export function walkScene(
  table: readonly LineInfo[],
  line: number,
  direction: -1 | 1,
  reach: number,
  visit: (index: number, step: number) => boolean | void,
  stop?: (info: LineInfo) => boolean,
): void {
  const inDefine = table[line - 1]?.inDefine ?? false;
  // line 基準のブロックネスト深度。0 は line と同じ実行フロー、別分岐の枝に入った場合はその分岐を抜けるまで 1 以上になる
  let depth = 0;
  for (let step = 1; step <= reach; step++) {
    const index = line - 1 + direction * step;
    const info = table[index];
    if (!info || info.inDefine !== inDefine || info.kind === "label" || info.kind === "script") return;
    if (info.kind === "command" && (info.name === "bg" || info.name === "scene-change")) return;
    if (stop?.(info)) return;
    const name = info.kind === "flow" || info.kind === "command" ? info.name : null;
    if (info.kind === "flow" && name !== null) {
      if (OPENS.has(name)) depth = direction < 0 ? Math.max(0, depth - 1) : depth + 1;
      else if (name === "end") depth = direction < 0 ? depth + 1 : Math.max(0, depth - 1);
      else if ((name === "else" || name === "elif") && depth === 0) depth = 1;
    }
    const leaves = (info.kind === "flow" && (name === "jump" || name === "return")) || (info.kind === "command" && name === "stop");
    if (leaves && depth === 0) return;
    if (visit(index, step) === true) return;
  }
}

/** 単一ファイル内の話者別台詞行数を集計する（未保存の編集中バッファに対しても使用）。 */
export function lineSpeakerCounts(table: readonly LineInfo[]): Record<string, number> {
  const counts: Record<string, number> = Object.create(null);
  for (const line of table) if (line.kind === "say" && line.name) counts[line.name] = (counts[line.name] ?? 0) + 1;
  return counts;
}

/** 同一シーンの前後 30 行（walkScene の走査範囲）に登場する話者を近接順に優先し、残りをプロジェクト全体の台詞数降順で並べる。 */
export function rankSpeakers(speakers: readonly string[], table: readonly LineInfo[], line: number, files: readonly FileInfo[], currentFile: string): string[] {
  const counts = lineSpeakerCounts(table);
  for (const file of files) if (file.file !== currentFile) for (const [name, n] of Object.entries(file.speakerCounts ?? {})) counts[name] = (counts[name] ?? 0) + n;
  const distance = new Map<string, number>();
  for (const direction of [-1, 1] as const) {
    walkScene(table, line, direction, 30, (index, step) => {
      const info = table[index]!;
      if (info.kind === "say" && info.name) distance.set(info.name, Math.min(distance.get(info.name) ?? Infinity, step));
    });
  }
  const index = new Map(speakers.map((s, i) => [s, i] as const));
  return [...speakers].sort((a, b) => (distance.get(a) ?? Infinity) - (distance.get(b) ?? Infinity) || (counts[b] ?? 0) - (counts[a] ?? 0) || index.get(a)! - index.get(b)!);
}

/** 話者名のファジーマッチ（1 文字クエリは先頭一致、2 文字以上は部分列マッチ）を行い、一致した文字位置配列を返す（不一致は null）。 */
export function matchSpeaker(name: string, query: string): number[] | null {
  const chars = [...query.toLowerCase()];
  if (chars.length === 0) return [];
  const match: number[] = [];
  let index = 0;
  for (let offset = 0; offset < name.length;) {
    const character = String.fromCodePoint(name.codePointAt(offset)!);
    if (character.toLowerCase() === chars[index]) { match.push(offset, offset + character.length); index++; }
    if (index === chars.length) return match;
    if (chars.length === 1) break;
    offset += character.length;
  }
  return null;
}
