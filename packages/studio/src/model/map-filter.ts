import type { MapNode, Script, Statement, StoryMap } from "@liminalia/lang";
import { matchesMark, type SceneMarks } from "./scene-marks.ts";

/**
 * フローチャートの絞り込みロジック（UI 非依存）。シーンごとの話者一覧は開発サーバーが GET /map/cast（sceneSpeakers）で返す。
 * 絞り込み時はレイアウトを変えず非該当シーンを半透明にする（「全体を表示」は該当シーンの範囲に合わせる）。
 */

/** シーン ID（フローチャート上）→ 台詞の話者一覧（出現順・重複なし）。 */
export type SceneCast = Record<string, string[]>;

export function sceneSpeakers(map: StoryMap, scripts: ReadonlyMap<string, Script>): SceneCast {
  const out: SceneCast = {};
  const byFile = new Map<string, MapNode[]>();
  for (const n of map.nodes) {
    let list = byFile.get(n.file);
    if (!list) byFile.set(n.file, (list = []));
    list.push(n);
  }
  for (const [file, nodes] of byFile) {
    const script = scripts.get(file);
    if (!script) continue;
    const says: { line: number; who: string }[] = [];
    const visit = (body: readonly Statement[]) => {
      for (const s of body) {
        if (s.kind === "say" && s.speaker) says.push({ line: s.line, who: s.speaker });
        else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      }
    };
    visit(script.body);
    if (says.length === 0) continue;
    // シーンと台詞はともに行番号昇順のため、2 ポインタで線形走査する
    const sorted = nodes.length <= 1 ? nodes : [...nodes].sort((a, b) => a.line - b.line);
    let idx = 0;
    for (const n of sorted) {
      while (idx < says.length && says[idx]!.line < n.line) idx++;
      const who: string[] = [];
      let seen: Set<string> | null = null;
      for (let j = idx; j < says.length && says[j]!.line <= n.end; j++) {
        const w = says[j]!.who;
        if (who.length < 8) {
          if (!who.includes(w)) who.push(w);
        } else {
          if (!seen) seen = new Set(who);
          if (!seen.has(w)) {
            seen.add(w);
            who.push(w);
          }
        }
      }
      if (who.length > 0) out[n.id] = who;
    }
  }
  return out;
}

export interface MapFilter {
  /** 指定ファイルのシーンのみ（空文字なら全ファイル）。 */
  file: string;
  /** 指定キャラクターが話すシーンのみ（空文字なら全員）。 */
  who: string;
  /** 全ルートテストで未到達だったシーンのみ。 */
  unreached: boolean;
  /** エンディングに到達するシーンのみ。 */
  endings: boolean;
  /** タグ・色・ステータスによる絞り込み条件（"" なら全件。model/scene-marks.ts の matchesMark を参照）。 */
  mark: string;
}

export const NO_FILTER: MapFilter = { file: "", who: "", unreached: false, endings: false, mark: "" };

export const filtering = (f: MapFilter): boolean => f.file !== "" || f.who !== "" || f.unreached || f.endings || f.mark !== "";

/** シーンが絞り込み条件に一致するか判定する。unreached は全ルートテストの未到達行（未実行時は null）、marks はシーンのタグ・色・ステータス。 */
export function matchesFilter(n: MapNode, f: MapFilter, cast: SceneCast, unreached: ReadonlyMap<string, ReadonlySet<number>> | null, marks: SceneMarks = {}): boolean {
  if (f.mark !== "" && !matchesMark(marks[n.id], f.mark)) return false;
  if (f.file !== "" && n.file !== f.file && !n.file.startsWith(`${f.file}/`)) return false;
  if (f.who !== "" && !(cast[n.id] ?? []).includes(f.who)) return false;
  if (f.unreached && unreached?.get(n.file)?.has(n.anchor) !== true) return false;
  if (f.endings && (n.ends === undefined || n.ends === "return")) return false;
  return true;
}

/** パス一覧から親フォルダ名を抽出する（`part1/chapter2/a` → `part1`・`part1/chapter2`）。ファイル絞り込みでフォルダ単位の選択を可能にする。 */
export function folderNames(files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join("/"));
  }
  return [...out].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
