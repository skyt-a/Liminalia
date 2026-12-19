import { linter, lintGutter, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { StateEffect, StateField, type EditorState, type Extension, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { applyFix, applyLinesFix, check, createRegistry, ignoreLineEdit, parse, suppressDiagnostics, type Diagnostic, type DiagnosticFix } from "@liminalia/lang";
import { diagnosticText } from "../diagnostic-text.ts";
import { projectFixOf, type ProjectFix } from "../fix-actions.ts";
import { missingAssets } from "../model/assets.ts";
import { S } from "../strings.ts";
import { ctxOf, scriptContext } from "./context.ts";
import { allowHoverAt, hideOtherLineOnInput } from "./hover-visibility.ts";
import { staticDom } from "./widget-dom.ts";

/**
 * キー入力連動のリアルタイム構文チェック。ブラウザ内で `@liminalia/lang` の `parse` / `check` と素材存在確認（`/project` の素材一覧照合）を実行し、
 * さらに保存時に開発サーバーから返るプロジェクト横断の診断結果（他ファイル参照や素材欠落など）を重ねて表示する。
 * サーバー側の診断結果は該当行が編集された時点で古くなるため、編集行の分は即座にクリアする。
 */

interface Saved {
  /** ドキュメントオフセット範囲に変換済みのサーバー診断リスト。 */
  items: { from: number; to: number; d: Diagnostic }[];
}

export const setSavedDiagnostics = StateEffect.define<Diagnostic[]>();

const savedField = StateField.define<Saved>({
  create: () => ({ items: [] }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setSavedDiagnostics)) return { items: e.value.map((d) => ({ ...lineRange(tr.state.doc, d), d })) };
    }
    if (!tr.docChanged || value.items.length === 0) return value;
    const items: Saved["items"] = [];
    for (const it of value.items) {
      let touched = false;
      tr.changes.iterChangedRanges((fa, ta) => {
        if (fa <= it.to && ta >= it.from) touched = true;
      });
      if (!touched) items.push({ from: tr.changes.mapPos(it.from), to: tr.changes.mapPos(it.to), d: it.d });
    }
    return { items };
  },
});

function lineRange(doc: Text, d: Diagnostic): { from: number; to: number } {
  const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
  return { from: line.from, to: line.to };
}

/** `Diagnostic` を CodeMirror の文字範囲付き診断オブジェクトへ変換する（桁指定があれば該当トークン末尾まで、なければ行全体）。 */
function toCm(doc: Text, d: Diagnostic, source: string): CmDiagnostic {
  const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
  let from = line.from;
  let to = line.to;
  if (d.column !== undefined) {
    from = Math.min(line.from + d.column - 1, line.to);
    const rest = line.text.slice(from - line.from);
    const word = /^\S+/.exec(rest)?.[0].length ?? 0;
    to = Math.min(from + Math.max(word, 1), line.to);
  }
  if (from === to && to < line.to) to++;
  const text = diagnosticText(d);
  const project = projectFixOf(d);
  const fix = d.fix;
  const actions: { name: string; apply: (view: EditorView, from: number) => void }[] = [];
  // Studio 側で実行するプロジェクト操作系フィックス（キャスト登録・新規シーン作成: ../fix-actions.ts）を推奨順の先頭に追加する
  if (project && projectFixRunner) actions.push({ name: fixLabel(project), apply: () => projectFixRunner?.(project, d) });
  // テキスト置換で自動適用できるクイックフィックス（行削除・置換・複数行統合）。診断後に本文が変化して適用不能な場合は何もしない
  if (fix) actions.push({ name: fixLabel(fix), apply: (view, at) => applyFixInView(view, at, fix, d.column) });
  // 警告および情報レベルの診断には、この行のみ抑制（// lim-ignore）とプロジェクト全体での種別無効化（check.severity: "off"）を添える
  if (suppressible(d)) {
    actions.push({ name: S.check.ignoreLine, apply: (view, at) => ignoreInView(view, view.state.doc.lineAt(at).number, d.code) });
    if (severityRunner) actions.push({ name: S.check.ignoreCode, apply: () => severityRunner?.(d.code, "off") });
  }
  return {
    from,
    to,
    severity: d.severity,
    message: text.message,
    source,
    ...(actions.length > 0 ? { actions } : {}),
    // ツールチップおよび問題パネル用のメッセージ DOM を生成する（CodeMirror 側に破棄フックがないためリアクティブ購読を持たない静的 DOM にする）
    renderMessage: () => staticDom(() => diagMessage(text.message, text.hint)),
  };
}

/** 診断ツールチップの表示要素（メッセージ本文と任意のヒント行）を静的に構築する。 */
function diagMessage(message: string, hint: string | undefined) {
  const hintText = hint ? `${S.hintLabel}: ${hint}` : null;
  // ヒントがない場合に空テキストノードが残らないよう、子要素配列を単一式で組み立てる
  const rows = [<div>{message}</div>, ...(hintText === null ? [] : [<div class="lim-diag-hint">{hintText}</div>])];
  return <div class="lim-diag">{rows}</div>;
}

/** クイックフィックスボタンの表示ラベルを返す。 */
export function fixLabel(fix: DiagnosticFix | ProjectFix): string {
  switch (fix.kind) {
    case "delete-line":
      return S.check.fixLine;
    case "replace":
      // 置換文字列が空の場合は「"" に置換」ではなく対象語句の「削除」ラベルにする
      return fix.with.trim() === "" ? S.check.fixRemove(fix.find.trim()) : S.check.fixReplace(fix.with);
    case "replace-lines":
      return S.check.fixReplace(fix.with);
    case "add-speaker":
      return S.check.fixAddSpeaker(fix.name);
    case "add-label":
      return S.check.fixCreateScene(fix.label);
  }
}

/** 抑制可能な診断項目か判定する（エラー以外、かつ未使用 `lim-ignore` 自体の警告でないこと）。 */
export function suppressible(d: Pick<Diagnostic, "severity" | "code">): boolean {
  return d.severity !== "error" && d.code !== "unused-ignore";
}

/** 指定行（1始まり）の診断コードを抑制する `// lim-ignore` コメントを直前行に挿入または追記する（⌘Z で取り消し可能）。 */
export function ignoreInView(view: EditorView, line: number, code: string): boolean {
  if (line < 1 || line > view.state.doc.lines) return false;
  const rows = view.state.doc.toString().split("\n");
  const e = ignoreLineEdit(rows, line, code);
  if (!e) return false;
  const row = view.state.doc.line(e.row);
  view.dispatch({ changes: { from: row.from, to: row.to, insert: e.text }, userEvent: "input" });
  return true;
}

/** 診断コードの重要度設定を更新するコールバック（「この種類を出さない」選択時に `liminalia.json` の `check.severity` へ `"off"` を書き込む）。 */
let severityRunner: ((code: string, level: "off") => void) | null = null;

export function setSeverityRunner(run: ((code: string, level: "off") => void) | null): void {
  severityRunner = run;
}

/** プロジェクト操作系クイックフィックスの実行コールバック（波線ツールチップの「修正」ボタンから呼び出される）。 */
let projectFixRunner: ((fix: ProjectFix, d: Diagnostic) => void) | null = null;

export function setProjectFixRunner(run: ((fix: ProjectFix, d: Diagnostic) => void) | null): void {
  projectFixRunner = run;
}

/** 指定行（1始まり）にテキスト修正フィックスを適用する（⌘Z 対応、対象不一致で適用できなかった場合は `false`）。 */
export function applyLineFix(view: EditorView, line: number, fix: DiagnosticFix, column: number | undefined): boolean {
  if (line < 1 || line > view.state.doc.lines) return false;
  const before = view.state.doc;
  applyFixInView(view, view.state.doc.line(line).from, fix, column);
  return view.state.doc !== before;
}

/** ドキュメントオフセット位置の行にクイックフィックスを適用する（⌘Z 対応、適用不能なら何もしない）。 */
function applyFixInView(view: EditorView, at: number, fix: DiagnosticFix, column: number | undefined): void {
  const row = view.state.doc.lineAt(at);
  if (fix.kind === "replace-lines") {
    const doc = view.state.doc;
    const rows: string[] = [];
    for (let n = row.number; n <= Math.min(doc.lines, row.number + fix.lines.length - 1); n++) rows.push(doc.line(n).text);
    const r = applyLinesFix(rows, 0, fix);
    if (!r) return;
    view.dispatch({ changes: { from: row.from, to: doc.line(row.number + r.count - 1).to, insert: r.text } });
    return;
  }
  const r = applyFix(row.text, fix, column);
  if (!r) return;
  if (!r.remove) {
    view.dispatch({ changes: { from: row.from + r.at, to: row.from + r.at + r.length, insert: fix.kind === "replace" ? fix.with : "" } });
    return;
  }
  const end = row.number < view.state.doc.lines ? row.to + 1 : row.to;
  const start = row.number < view.state.doc.lines || row.number === 1 ? row.from : row.from - 1;
  view.dispatch({ changes: { from: start, to: end } });
}

const registryCache = new WeakMap<object, ReturnType<typeof createRegistry>>();
const castSetCache = new WeakMap<object, Set<string>>();
const localDiagCache = new WeakMap<Text, { ctx: ReturnType<typeof ctxOf>; diagnostics: Diagnostic[]; usesOthers: boolean }>();

function localWithUses(state: EditorState): { diagnostics: Diagnostic[]; usesOthers: boolean } {
  const ctx = ctxOf(state);
  const cached = localDiagCache.get(state.doc);
  if (cached && cached.ctx === ctx) return cached;
  const text = state.doc.toString();
  const script = parse(text, ctx.file, { speakers: ctx.speakers });
  const castEntries = ctx.cast;
  let registry = registryCache.get(ctx.specs);
  if (!registry) {
    registry = createRegistry([...ctx.specs.values()]);
    registryCache.set(ctx.specs, registry);
  }
  let cast = castSetCache.get(castEntries);
  if (!cast) {
    cast = new Set(Object.keys(castEntries));
    castSetCache.set(castEntries, cast);
  }
  const all = [...script.diagnostics, ...check(script, { registry, cast, castEntries, speakers: ctx.speakers, allowScript: ctx.allowScript === true, punctuation: ctx.punctuation, sourceLanguage: ctx.sourceLanguage }), ...missingAssets(script, registry, ctx.assets)];
  // `// lim-ignore` と `check.severity` を適用する（他ファイル横断の診断はサーバー側で行うため、ここでは未使用 lim-ignore 警告を出さない）
  const diagnostics = suppressDiagnostics(all, { scripts: [[ctx.file, script]], severity: ctx.severity });
  const usesOthers = /^\s*@use\s/m.test(text);
  const entry = { ctx, diagnostics, usesOthers };
  localDiagCache.set(state.doc, entry);
  return entry;
}

/** 単一ファイル内で完結するローカル構文チェック結果一覧を返す。 */
export function localDiagnostics(state: EditorState): Diagnostic[] {
  return localWithUses(state).diagnostics;
}

/** 診断件数と一覧の更新を受け取るリスナー型。 */
export type DiagnosticsListener = (count: number, list: Diagnostic[]) => void;

export function lintExtensions(onResult: DiagnosticsListener, touch = false): Extension {
  return [
    savedField,
    linter(
      (view) => {
        const { diagnostics: local, usesOthers } = localWithUses(view.state);
        // 他ファイルの @define を @use で取り込むマクロ呼び出しは単一ファイル検査では解決できないため、
        // @use を含むファイルでの unknown-command 指摘はすべて開発サーバー側の診断結果に委ねる
        const shown = local.filter((d) => d.code !== "unknown-command" || (!usesOthers && !/@use/.test(d.hint ?? "")));
        const keys = new Set(shown.map((d) => `${d.line}:${d.code}:${d.message}`));
        const saved = view.state.field(savedField).items.filter((it) => !keys.has(`${it.d.line}:${it.d.code}:${it.d.message}`));
        const out = shown.map((d) => toCm(view.state.doc, d, ""));
        for (const it of saved) {
          const line = view.state.doc.lineAt(it.from).number;
          out.push(toCm(view.state.doc, { ...it.d, line }, S.savedDiagnostic));
        }
        onResult(out.length, [...shown, ...saved.map((it) => ({ ...it.d, line: view.state.doc.lineAt(it.from).number }))]);
        return out;
      },
      // タッチ端末ではテキスト上の自動ホバーツールチップを抑止し（ガターアイコンのタップで表示）、入力中の再検査間隔も長めにとる。
      // サーバー診断の到着時やプロジェクトコンテキスト（話者・キャスト・コマンド仕様・素材一覧）の更新時にも再評価する
      { delay: touch ? 1000 : 250, tooltipFilter: touch ? () => [] : (diagnostics, state) => diagnostics.filter((d) => allowHoverAt(state, d.from)), hideOn: (tr, from) => hideOtherLineOnInput(tr, from), needsRefresh: (u) => u.startState.facet(scriptContext) !== u.state.facet(scriptContext) || u.transactions.some((t) => t.effects.some((e) => e.is(setSavedDiagnostics))) },
    ),
    lintGutter(),
  ];
}
