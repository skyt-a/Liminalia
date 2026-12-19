import type { EditorState } from "@codemirror/state";
import { targetSiteAt, targetSitesOf, type TargetFiles } from "@liminalia/lang";
import type { FileInfo, MacroUse } from "../protocol.ts";
import { specFor } from "./editor/complete.tsx";
import { analysisField } from "./editor/context.ts";
import type { IncomingLine } from "./model/incoming.ts";
import { S } from "./strings.ts";

/**
 * ジャンプ先・定義への移動（⌘クリック・F12・行コンテキストメニュー・選択肢の「→ ジャンプ先」）および被参照行（このシーンへ来る行）の表示文言整形。
 * ターゲットの検出と解決規則は VS Code 拡張の「定義へ移動」と共通（`@liminalia/lang` の `goto.ts`）。
 */

/** 開いているファイルの `line` 行目（1始まり）にあるジャンプ先指定文字列を返す（`offset` 指定時はその位置のトークン、なければ行内の最初のジャンプ先）。 */
export function targetIn(state: EditorState, line: number, offset: number | null): string | null {
  if (line < 1 || line > state.doc.lines) return null;
  const { lines } = state.field(analysisField);
  const specOf = (name: string) => specFor(state, name);
  const at = offset === null ? null : targetSiteAt(lines, line - 1, offset, specOf);
  return (at ?? targetSitesOf(lines, line - 1, specOf)[0])?.text ?? null;
}

/** 行内のマクロ呼び出し箇所（`@名前`・`@with 名前`・本文中の `{@名前}`）。`from` / `to` は `@` を含む行内オフセット範囲。 */
export interface MacroSite {
  name: string;
  from: number;
  to: number;
}

/** 指定行内のすべてのマクロ呼び出し箇所を先頭から順に返す（組み込み・プラグインの通常コマンドは除外）。 */
export function macroSitesIn(state: EditorState, line: number): MacroSite[] {
  if (line < 1 || line > state.doc.lines) return [];
  const info = state.field(analysisField).table[line - 1];
  if (!info || info.kind === "script" || info.kind === "comment" || info.kind === "blank" || info.kind === "label") return [];
  const text = state.doc.line(line).text;
  const out: MacroSite[] = [];
  const head = /^(\s*)@(with\s+)?([a-z][a-z0-9-]*)/.exec(text);
  if (head && (info.kind === "command" || head[2])) {
    const from = head[1]!.length + (head[2] ? 1 + head[2].length : 0);
    out.push({ name: head[3]!, from, to: from + (head[2] ? 0 : 1) + head[3]!.length });
  }
  if (info.kind === "say" || info.kind === "prose" || info.kind === "option") for (const m of text.matchAll(/\{@([a-z][a-z0-9-]*)/g)) out.push({ name: m[1]!, from: m.index + 1, to: m.index + 2 + m[1]!.length });
  return out.filter((s) => specFor(state, s.name)?.macro === true);
}

/** 指定行がトップレベルの `@define` 開始行であれば、その定義マクロ名を返す。 */
export function defineNameAt(state: EditorState, line: number): string | null {
  if (line < 1 || line > state.doc.lines) return null;
  const info = state.field(analysisField).table[line - 1];
  if (info?.kind !== "flow" || info.name !== "define" || info.inDefine) return null;
  return /^\s*@define\s+([a-z][a-z0-9-]*)/.exec(state.doc.line(line).text)?.[1] ?? null;
}

/**
 * F12 / ⌘クリック時の遷移対象を判定する。`offset` 指定時はその位置のジャンプ先 → マクロ名の順に探し、省略時は行内の最初のジャンプ先 → マクロ呼び出しを探す。
 * `@define` 定義行自体ではそのマクロの参照箇所一覧（`define`）を返す。
 */
export function gotoWhat(state: EditorState, line: number, offset: number | null): { kind: "target"; text: string } | { kind: "macro"; name: string } | { kind: "define"; name: string } | null {
  if (line < 1 || line > state.doc.lines) return null;
  const { lines } = state.field(analysisField);
  const specOf = (name: string) => specFor(state, name);
  const macros = macroSitesIn(state, line);
  if (offset !== null) {
    const at = targetSiteAt(lines, line - 1, offset, specOf);
    if (at) return { kind: "target", text: at.text };
    const named = macros.find((m) => offset >= m.from && offset <= m.to);
    if (named) return { kind: "macro", name: named.name };
  }
  const first = targetSitesOf(lines, line - 1, specOf)[0];
  if (first) return { kind: "target", text: first.text };
  if (macros[0]) return { kind: "macro", name: macros[0].name };
  const defined = defineNameAt(state, line);
  return defined ? { kind: "define", name: defined } : null;
}

/**
 * 指定マクロ名の `@define` 定義位置を検索する。現在開いているファイルは未保存のエディタ本文から、他ファイルは `/project` の `defines` から引く
 * （マクロ名はプロジェクト全体で一意、未定義なら `null`）。
 */
export function macroPlace(name: string, files: readonly FileInfo[], open: { file: string; state: EditorState } | null): { file: string; line: number } | null {
  if (open) {
    const { table } = open.state.field(analysisField);
    for (let i = 0; i < table.length; i++) if (table[i]!.kind === "flow" && table[i]!.name === "define" && defineNameAt(open.state, i + 1) === name) return { file: open.file, line: i + 1 };
  }
  for (const f of files) {
    if (f.file === open?.file) continue;
    const d = f.defines?.find((x) => x.name === name);
    if (d) return { file: f.file, line: d.line };
  }
  return null;
}

/** ジャンプ先解決用の全ファイル・ラベル一覧を構築する（現在開いているファイルについては未保存のエディタ本文上の最新ラベルを使用）。 */
export function targetFiles(files: readonly FileInfo[], open: { file: string; state: EditorState } | null): TargetFiles {
  return {
    has: (file) => files.some((f) => f.file === file),
    labels: (file) => {
      if (open && file === open.file) {
        const out: { name: string; line: number }[] = [];
        open.state.field(analysisField).table.forEach((info, i) => {
          if (info.kind === "label" && info.name && !info.inDefine) out.push({ name: info.name, line: i + 1 });
        });
        return out;
      }
      return files.find((f) => f.file === file)?.labels ?? [];
    },
  };
}

/** マクロ参照箇所一覧に表示する行テキスト抜粋を返す（長すぎる場合は末尾を省略）。 */
export function macroUseText(use: MacroUse): string {
  return use.text.length > 48 ? `${use.text.slice(0, 47)}…` : use.text;
}

/** 「このシーンへ来る行」一覧に表示する遷移種別ラベルを整形する（選択肢は選択肢テキスト、コマンドはコマンド名、`@if` 内なら条件も併記）。 */
export function incomingWhat(r: IncomingLine): string {
  const what = r.kind === "choice" ? S.nav.incomingChoice(r.label ?? "") : r.kind === "command" && r.label ? `@${r.label}` : (S.nav.incomingKind[r.kind] ?? r.kind);
  return r.cond ? S.nav.incomingCond(what, r.cond) : what;
}
