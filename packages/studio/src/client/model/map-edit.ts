import type { MapEdge, MapNode, Script, Statement } from "@liminalia/lang";
import type { LineEdit } from "./line-edits.ts";

/**
 * フローチャート上でのノード接続・切断・シーン追加操作に対応する `.lim` シナリオ行編集の生成モデル（UI 非依存、書き込みは `ScriptWriter`）。
 * - エッジ接続（`planLink`）: 末尾が `@choice` なら選択肢を追加、`@jump` なら遷移先を変更、自然進行なら末尾に `@jump` を追加する。
 * - エッジ削除（`planUnlink`）: `@jump` / `@call` 行や選択肢行（最後の1択なら `@choice` ブロック全体）を削除し、自然進行エッジなら末尾に `@stop` を追加する。
 * - シーン追加（`planAddScene`）: ファイル末尾に `# 名前` を追加する（直前シーンがファイル終端で自然終了していた場合は突き抜け防止の `@stop` を補う）。
 */

/** 指定シーン範囲内のトップレベル文一覧（先頭のラベル行自体は除く）を返す。 */
function sceneBody(script: Script, node: MapNode): Statement[] {
  return script.body.filter((s) => s.line >= node.line && s.line <= node.end && s.kind !== "label" && s.kind !== "use" && s.kind !== "define");
}

/** 指定行範囲 `[from, to]` 内の最後の非空行番号を返す（すべて空行なら `from`）。 */
function lastFilled(lines: readonly string[], from: number, to: number): number {
  for (let n = to; n >= from; n--) if ((lines[n - 1] ?? "").trim() !== "" && !(lines[n - 1] ?? "").trim().startsWith("//")) return n;
  return from;
}

/** 遷移元ファイル `fromFile` から遷移先ノード `to` を指す際のジャンプ先表記を生成する。 */
export function targetText(fromFile: string, to: MapNode): string {
  if (to.label === null) return to.file;
  return to.file === fromFile ? `#${to.label}` : `${to.file}#${to.label}`;
}

export type LinkPlan = { kind: "choice" | "retarget" | "jump"; edits: LineEdit[] } | { kind: "refused"; reason: "return" | "ends" };

/** `from` シーンから `to` シーンへ遷移エッジを結ぶための行編集リストを生成する（`ends` は終了系コマンド判定）。 */
export function planLink(text: string, script: Script, from: MapNode, to: MapNode, ends: (command: string) => boolean): LinkPlan {
  const lines = text.split("\n");
  const body = sceneBody(script, from);
  const last = body.at(-1);
  const target = targetText(from.file, to);
  if (last?.kind === "choice") {
    const option = last.options.at(-1);
    if (option) {
      // `@choice` ブロックを閉じる `@end` の直前に新しい選択肢行を追加する（インデントは直前の選択肢行に合わせる）
      let close = option.line + 1;
      while (close <= lines.length && !/^\s*@end\b/.test(lines[close - 1]!)) close++;
      const indent = /^\s*/.exec(lines[option.line - 1]!)![0];
      return { kind: "choice", edits: [{ from: close, to: close - 1, expect: "", text: `${indent}- ${to.label ?? to.file} -> ${target}`, guard: { line: option.line, text: lines[option.line - 1]! } }] };
    }
  }
  if (last?.kind === "jump" && !last.target.expr) {
    const line = lines[last.line - 1]!;
    return { kind: "retarget", edits: [{ from: last.line, to: last.line, expect: line, text: line.replace(/^(\s*@jump\s+)\S+/, `$1${target}`) }] };
  }
  if (last?.kind === "return") return { kind: "refused", reason: "return" };
  if (last?.kind === "command" && last.name === "stop") {
    const line = lines[last.line - 1]!;
    return { kind: "jump", edits: [{ from: last.line, to: last.line, expect: line, text: line.replace(/@stop\b.*$/, `@jump ${target}`) }] };
  }
  if (last?.kind === "command" && ends(last.name)) return { kind: "refused", reason: "ends" };
  const at = lastFilled(lines, from.line, from.end);
  return { kind: "jump", edits: [{ from: at + 1, to: at, expect: "", text: `@jump ${target}`, guard: { line: at, text: lines[at - 1]! } }] };
}

/** 指定エッジを削除するための行編集リストを生成する（削除不能なエッジ種別の場合は `null`）。 */
export function planUnlink(text: string, script: Script, edge: MapEdge, from: MapNode): LineEdit[] | null {
  const lines = text.split("\n");
  const line = lines[edge.line - 1];
  if (line === undefined) return null;
  if (edge.kind === "jump" || edge.kind === "call") {
    if (!new RegExp(`^\\s*@${edge.kind}\\b`).test(line)) return null;
    return [{ from: edge.line, to: edge.line, expect: line, text: null }];
  }
  if (edge.kind === "choice") {
    let choice: Extract<Statement, { kind: "choice" }> | null = null;
    const visit = (body: readonly Statement[]) => {
      for (const s of body) {
        if (s.kind === "choice" && s.options.some((o) => o.line === edge.line)) choice = s;
        if (s.kind === "if") for (const b of s.branches) visit(b.body);
      }
    };
    visit(script.body);
    const c = choice as Extract<Statement, { kind: "choice" }> | null;
    if (!c) return null;
    if (c.options.length > 1) return [{ from: edge.line, to: edge.line, expect: line, text: null }];
    // 選択肢が1つだけだった場合は `@choice` から対応する `@end` までブロックごと削除する
    let close = edge.line + 1;
    while (close <= lines.length && !/^\s*@end\b/.test(lines[close - 1]!)) close++;
    if (close > lines.length) return null;
    return [{ from: c.line, to: close, expect: lines.slice(c.line - 1, close).join("\n"), text: null }];
  }
  if (edge.kind === "next") {
    const at = lastFilled(lines, from.line, from.end);
    return [{ from: at + 1, to: at, expect: "", text: "@stop", guard: { line: at, text: lines[at - 1]! } }];
  }
  return null;
}

/**
 * 新規追加シーンの初期テンプレート行を生成する。どの経路から遷移・途中再生しても画面状態がリセットされるよう、
 * ラベル直後に背景未指定の `@scene-change` を配置する。
 */
export function sceneStart(name: string): string[] {
  return [`# ${name}`, "@scene-change", ""];
}

/** ファイル末尾に新規シーンを追加する行編集リストを生成する（`tailEnds` は現在の最終シーンが自然終端しているか）。 */
export function planAddScene(text: string, name: string, tailEnds: boolean): LineEdit[] {
  const lines = text.split("\n");
  let last = lines.length;
  while (last > 0 && lines[last - 1]!.trim() === "") last--;
  const add = [...(tailEnds && last > 0 ? ["@stop"] : []), ...(last > 0 ? [""] : []), ...sceneStart(name)];
  if (last === 0) return [{ from: 1, to: lines.length, expect: text, text: add.join("\n") }];
  return [{ from: last + 1, to: lines.length, expect: lines.slice(last).join("\n"), text: add.join("\n") }];
}
