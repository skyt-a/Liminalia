import { SearchQuery, openSearchPanel, setSearchQuery } from "@codemirror/search";
import { createRegistry, formatLim, parse, resolveTargetText, type Diagnostic, type Script } from "@liminalia/lang";
import type { MacroUse, StoryMap } from "../../protocol.ts";
import { ApiError } from "../api.ts";
import { askConfirm, askSceneMarker } from "../confirm-dialog.tsx";
import { analysisField } from "../editor/context.ts";
import { renameMacro, type EditorActionsHost } from "../editor-actions.ts";
import { errorText } from "../errors.ts";
import { sceneFile, type ProjectFix } from "../fix-actions.ts";
import { defineNameAt, gotoWhat, incomingWhat, macroPlace, macroSitesIn, macroUseText, targetFiles } from "../goto-target.ts";
import { openMenu } from "../menu.tsx";
import { incomingLines, sceneId } from "../model/incoming.ts";
import type { LineEdit } from "../model/line-edits.ts";
import type { LineRef } from "../model/line-refs.ts";
import { classifyLines, type LineInfo } from "../model/lines.ts";
import { sceneStart } from "../model/map-edit.ts";
import { canRuby, emphasisText, glossaryRuby, rubyText } from "../model/ruby.ts";
import { sceneRange, sceneText } from "../model/scene-text.ts";
import { moreLeftRefs, showLeftRefs } from "../scene-rename.tsx";
import type { ScriptWriter } from "../script-writer.ts";
import { S } from "../strings.ts";
import { sceneMarkers } from "../../scene-markers.ts";
import type { StudioApp } from "./context.ts";

/** シーンへの流入元行メニューに表示する最大件数（超過分は「ほか N 行」と省略表示する）。 */
const INCOMING_LIMIT = 40;

/**
 * シナリオ編集・ジャンプ・検索操作群が受け取るアプリコンテキスト。
 * CodeMirror 操作・メニュー表示・DOM 計測・フォーカス移動を伴う境界関数のため、Solid の effect 内からは呼び出さない。
 */
export type Ops = StudioApp;

const editorOf = (ops: Ops) => ops.tools.script.editor!;
const fileOf = (ops: Ops) => ops.store.file.peekName();
const projectOf = (ops: Ops) => ops.store.project.peek()!;
const shellOf = (ops: Ops) => ops.store.shell.peek();

/** 全ファイル置換およびシーンリネーム（editor-actions.ts）用のホストインターフェースを構築する（コメント再取得と編集画面用 Undo 記録を接続）。 */
export function editorActions(ops: Ops): EditorActionsHost {
  const { tools, dispatch } = ops;
  return tools.script.actions({
    loadReviews: () => void dispatch({ type: "reviews/load" }),
    // 全ファイル置換や一括修正は編集画面の Undo 履歴に記録する（エディタ上の ⌘Z は CodeMirror 標準履歴のまま維持し、通知バーから一括 Undo する）
    recordUndo: (steps) => tools.undo.for("desk").record(steps),
    undoOp: (op) => tools.undo.undoEntry("desk", op),
  });
}

// ---- ファイル操作（シーン一覧） ----

/** 新規シナリオファイルを作成して開く。 */
export function createFile(ops: Ops, file: string): Promise<void> {
  const { tools, dispatch } = ops;
  return tools.script.guarded(async () => {
    await tools.api.createFile(file);
    await dispatch({ type: "project/reload" });
    await tools.script.open(file);
    tools.notify(S.files.created(file));
  });
}

/** シナリオファイルを複製して開く。 */
export function duplicateFile(ops: Ops, from: string, to: string): Promise<void> {
  const { tools, dispatch } = ops;
  return tools.script.guarded(async () => {
    await tools.script.flush();
    await tools.api.duplicateFile(from, to);
    await dispatch({ type: "project/reload" });
    await tools.script.open(to);
    tools.notify(S.files.created(to));
  });
}

/** シナリオファイル名を変更する（現在開いていれば先に閉じ、開発サーバー側のメタデータ更新に合わせてメモリ上のマーカーも移動する）。 */
export function renameFile(ops: Ops, from: string, to: string): Promise<void> {
  const { tools, dispatch } = ops;
  const script = tools.script;
  return script.guarded(async () => {
    await script.flush();
    const wasOpen = fileOf(ops) === from;
    if (wasOpen) script.closeFile();
    try {
      const r = await tools.api.renameFile(from, to);
      script.forget(from);
      tools.marks.renameFile(from, to);
      await dispatch({ type: "project/reload" });
      tools.notify(r.entry ? S.files.entryChanged : S.files.renamed(r.files.length));
      if (wasOpen) await script.open(to);
      // シナリオテストや章定義のワイルドカードなど自動更新できなかった参照箇所があれば一覧表示する
      const left = moreLeftRefs(r.tests, r.left);
      if (left.length > 0) showLeftRefs(from, left, (f, line) => void script.open(f, line), S.scenes.leftIntro, S.files.leftTitle(from));
    } catch (e) {
      if (wasOpen) await script.open(from);
      throw e;
    }
  });
}

/** 確認ダイアログ後にファイルをごみ箱へ移動する（開いていた場合はエントリファイルへ切り替え、通知バーの「元に戻す」から復元可能）。 */
export function trashFile(ops: Ops, file: string): Promise<void> {
  const { tools, dispatch } = ops;
  const script = tools.script;
  return script.guarded(async () => {
    if (!(await askConfirm(S.files.trashConfirm(file)))) return;
    await script.flush();
    const wasOpen = fileOf(ops) === file;
    if (wasOpen) script.closeFile();
    const r = await tools.api.trashFile(file);
    script.forget(file);
    await dispatch({ type: "project/reload" });
    if (wasOpen) await script.open(projectOf(ops).entry.split("#")[0]!);
    tools.notify(S.files.trashed(file), {
      label: S.assets.undo,
      run: () =>
        void script.guarded(async () => {
          await tools.api.restoreAsset(r.id);
          await dispatch({ type: "project/reload" });
          tools.notify(S.assets.restored);
        }),
    });
  });
}

// ---- シナリオ編集操作 ----

/** 日付と出来事の入力ダイアログを開き、カーソル行にシーン区切りコメント（// @scene）を挿入する。 */
export async function addSceneMarker(ops: Ops): Promise<void> {
  const { tools } = ops;
  const editor = editorOf(ops);
  const file = fileOf(ops);
  if (!file || editor.state.readOnly) {
    tools.notify(S.sceneMarkers.readonly);
    return;
  }
  const line = editor.cursorLine();
  const value = await askSceneMarker();
  if (!value || fileOf(ops) !== file || editor.state.readOnly) return;
  const encode = (v: string) => (/^[^\s"=(){}\\]+$/.test(v) ? v : JSON.stringify(v));
  const text = `// @scene ${[value.date && `date=${encode(value.date)}`, value.event && `event=${encode(value.event)}`].filter(Boolean).join(" ")}`;
  if (sceneMarkers(text).length === 0) {
    tools.notify(S.sceneMarkers.invalid);
    return;
  }
  const at = editor.state.doc.line(Math.min(line, editor.state.doc.lines)).from;
  const content = editor.text();
  if (!sceneMarkers(`${content.slice(0, at)}${text}\n${content.slice(at)}`).some((m) => m.line === line)) {
    tools.notify(S.sceneMarkers.invalid);
    return;
  }
  editor.applyChanges([{ from: at, to: at, insert: `${text}\n` }]);
  editor.gotoLine(line, true);
}

/** 開いているファイルを整形する（lim fmt と同一ルール。エディタ変更として適用するため ⌘Z で元に戻せる）。 */
export function formatFile(ops: Ops): void {
  const { tools } = ops;
  const editor = editorOf(ops);
  const file = fileOf(ops);
  if (!file || editor.state.readOnly) return;
  const project = projectOf(ops);
  const before = editor.text();
  const indent = project.formatIndent;
  const r = formatLim(before, file, { registry: createRegistry(project.commands), speakers: project.speakers, ...(indent !== undefined ? { indent } : {}), ...(project.formatExpressions === false ? { expressions: false } : {}) });
  if (!r.ok) {
    tools.notify(S.format.failed(r.reason));
    return;
  }
  if (!r.changed) {
    tools.notify(S.format.clean);
    return;
  }
  const a = before.split("\n");
  const b = r.text.split("\n");
  const changed = b.filter((l, i) => l !== a[i]).length;
  editor.replaceLines(r.text, editor.cursorLine());
  tools.notify(S.format.done(changed));
}

/** 用語集から指定語句のルビ読みを取得する（未登録時は空文字列）。 */
export function rubyReading(ops: Ops, base: string): string {
  // 用語集が未読み込みでもルビ構文自体は挿入し、読みの入力位置へカーソルを置く
  return ops.store.project.extra.rubyTerms().find((t) => t.term === base)?.reading ?? "";
}

/** 選択テキストにルビ構文を付与する（⌘⌥R・⌘K・エディタヘッダーメニューから実行）。 */
export function addRuby(ops: Ops): void {
  const { tools } = ops;
  const editor = editorOf(ops);
  const shell = shellOf(ops);
  if (shell.surface !== "desk" || !fileOf(ops) || editor.state.readOnly) return;
  const state = editor.state;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.from);
  if (sel.empty || state.doc.lineAt(sel.to).number !== line.number) {
    tools.notify(S.ruby.select);
    return;
  }
  const info = state.field(analysisField).table[line.number - 1];
  if (!info || !canRuby(line.text, info, sel.from - line.from, sel.to - line.from)) {
    tools.notify(S.ruby.notText);
    return;
  }
  const base = state.sliceDoc(sel.from, sel.to);
  const reading = rubyReading(ops, base);
  const insert = rubyText(base, reading);
  // 用語集に読みが無い場合は読み入力位置（| と } の間）にカーソルを配置する
  editor.view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length - (reading ? 0 : 1) }, userEvent: "input" });
  editor.view.focus();
}

/** 選択テキストに傍点構文（{dot …}）を付与する。 */
export function addEmphasis(ops: Ops): void {
  const { tools } = ops;
  const editor = editorOf(ops);
  const shell = shellOf(ops);
  if (shell.surface !== "desk" || !fileOf(ops) || editor.state.readOnly) return;
  const state = editor.state;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.from);
  if (sel.empty || state.doc.lineAt(sel.to).number !== line.number) {
    tools.notify(S.ruby.emphasisSelect);
    return;
  }
  const info = state.field(analysisField).table[line.number - 1];
  if (!info || !canRuby(line.text, info, sel.from - line.from, sel.to - line.from)) {
    tools.notify(S.ruby.notText);
    return;
  }
  const insert = emphasisText(state.sliceDoc(sel.from, sel.to));
  editor.view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, userEvent: "input" });
  editor.view.focus();
}

/** 用語集に登録された読みを使い、開いているファイル内の各シーン初出語に一括でルビを振る（⌘Z で Undo 可能）。 */
export async function glossaryRubyAll(ops: Ops): Promise<void> {
  const { store, tools, dispatch } = ops;
  const editor = editorOf(ops);
  if (!fileOf(ops) || editor.state.readOnly) return;
  // 用語集を再取得する（失敗時は直前のキャッシュを使用）
  await dispatch({ type: "project/extra" });
  const terms = store.project.extra.rubyTerms();
  if (terms.length === 0) {
    tools.notify(S.ruby.noGlossary);
    return;
  }
  const { lines, table } = editor.state.field(analysisField);
  const r = glossaryRuby(lines, table, terms);
  if (r.count === 0) {
    tools.notify(S.ruby.none);
    return;
  }
  store.stage.driven = null;
  editor.replaceLines(r.lines.join("\n"), r.first ?? editor.cursorLine());
  tools.notify(S.ruby.added(r.count));
}

/** 指定ファイルの末尾に新規シーン（ラベル）を追記する（別ファイルの場合は先に開いてから追記する）。 */
export async function addSceneTo(ops: Ops, file: string, name: string): Promise<void> {
  await ops.tools.script.open(file);
  const editor = editorOf(ops);
  if (fileOf(ops) !== file || editor.state.readOnly) return;
  const lines = editor.text().split("\n");
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  lines.push("", ...sceneStart(name));
  // 追記したラベル見出し行（末尾の @scene-change と空行の 2 行手前）にカーソルを移動する
  editor.replaceLines(lines.join("\n"), lines.length - 2);
}

/** cast.json を取得して変換関数を適用し、保存後にプロジェクト情報を再読み込みする。 */
async function writeCast(ops: Ops, change: (file: { speakers: string[]; cast: Record<string, unknown> }) => { speakers: string[]; cast: Record<string, unknown> }): Promise<void> {
  const res = await fetch("/__liminalia/api/cast?compact=1");
  if (!res.ok) throw new ApiError(res.status, S.speakersFailed);
  const state = (await res.json()) as { file: { speakers: string[]; cast: Record<string, unknown> }; version: string };
  const { cast, speakers } = change(state.file);
  const post = await fetch("/__liminalia/api/cast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cast, speakers, version: state.version }) });
  // エラーレスポンスが JSON でない場合は定型エラーメッセージを使用する
  if (!post.ok) throw new ApiError(post.status, ((await post.json().catch(() => null)) as { error?: string } | null)?.error ?? S.speakersFailed);
  await ops.dispatch({ type: "project/reload" });
}

/** 立ち絵なしの新規キャラクターを cast.json に追加し、話者リスト（speakers）にも登録する（キャラクター画面の「追加」と同等）。 */
export function addCharacter(ops: Ops, name: string): Promise<void> {
  return writeCast(ops, (file) => ({
    cast: name in file.cast ? file.cast : { ...file.cast, [name]: { defaultAppearance: "default", appearances: { default: { variants: {} } } } },
    speakers: file.speakers.includes(name) ? file.speakers : [...file.speakers, name],
  }));
}

/** cast.json の speakers 配列に話者名を追加する。 */
export function addSpeakers(ops: Ops, names: string[]): Promise<void> {
  return writeCast(ops, (file) => ({ cast: file.cast, speakers: [...file.speakers, ...names.filter((n) => !file.speakers.includes(n))] }));
}

/**
 * クイックフィックス（../fix-actions.ts）を実行する。
 * キャラクター追加は cast.json へ登録し、シーン追加は対象ファイルの末尾へラベルを追記する。
 */
export async function runProjectFix(ops: Ops, fix: ProjectFix, d: Diagnostic): Promise<void> {
  const { tools } = ops;
  try {
    if (fix.kind === "add-speaker") {
      await addCharacter(ops, fix.name);
      tools.notify(S.check.fixAddedSpeaker(fix.name));
      return;
    }
    const file = sceneFile(fix, d);
    if (!projectOf(ops).files.some((f) => f.file === file)) return;
    await addSceneTo(ops, file, fix.label);
    tools.notify(S.check.fixAddedScene(fix.label, file));
  } catch (e) {
    tools.notify(errorText(e));
  }
}

/**
 * フローチャート画面上の操作（エッジ接続・削除・シーン追加）をシナリオテキストへ反映する。
 * ScriptWriter 経由で書き込み（開いているファイルはエディタ変更として適用され、フローチャート画面の ⌘Z で Undo 可能）、完了後にマップを再描画する。
 */
export async function mapEdit(ops: Ops, writer: ScriptWriter, file: string, plan: (text: string, script: Script) => { edits?: LineEdit[]; notice: string }): Promise<void> {
  const { tools, dispatch } = ops;
  await tools.script.guarded(async () => {
    if (tools.script.locked(file)) {
      tools.notify(S.map.writeFailed(file));
      return;
    }
    const { text } = await writer.read(file);
    const p = plan(text, parse(text, file, { speakers: projectOf(ops).speakers }));
    if (!p.edits) {
      tools.notify(p.notice);
      return;
    }
    const r = await writer.apply(new Map([[file, p.edits]]));
    tools.notify(r.failed.length > 0 ? S.map.writeFailed(file) : p.notice);
    await dispatch({ type: "map/reload" });
  });
}

/** 指定シーンの本文テキストのみをクリップボードへコピーする（model/scene-text.ts。label が空の場合はファイル先頭から最初のラベル手前まで）。 */
export async function copySceneText(ops: Ops, file: string, label: string): Promise<void> {
  const { tools } = ops;
  let lines: readonly string[];
  let table: readonly LineInfo[];
  if (file === fileOf(ops)) ({ lines, table } = editorOf(ops).state.field(analysisField));
  else {
    try {
      lines = (await tools.api.file(file)).text.split("\n");
    } catch (e) {
      tools.notify(errorText(e));
      return;
    }
    table = classifyLines(lines, projectOf(ops).speakers);
  }
  const range = sceneRange(table, label);
  const text = range ? sceneText(lines, table, range.from, range.to, S.copyText.option) : "";
  if (text === "") {
    tools.notify(S.copyText.empty);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    tools.notify(S.copyText.copied(text.split("\n").length));
  } catch {
    tools.notify(S.copyText.failed);
  }
}

// ---- ナビゲーション・ジャンプ ----

/**
 * 開いているファイルの指定行（および文字オフセット）にあるジャンプ先へ移動する（⌘クリック・F12・行メニュー・選択肢リンク用）。
 * ジャンプ先が存在しない場合は false を返し、動的式や未定義ラベルの場合は通知を表示する。
 */
export function gotoTarget(ops: Ops, line: number, offset: number | null): boolean {
  const { tools } = ops;
  const file = fileOf(ops);
  if (!file) return false;
  const state = editorOf(ops).state;
  const what = gotoWhat(state, line, offset);
  if (what === null) return false;
  if (what.kind === "macro") {
    gotoMacro(ops, what.name);
    return true;
  }
  if (what.kind === "define") {
    const at = cursorPoint(ops, line);
    void showMacroUses(ops, what.name, at.x, at.y);
    return true;
  }
  const text = what.text;
  const place = resolveTargetText(text, file, targetFiles(projectOf(ops).files, { file, state }));
  if (place) void tools.script.open(place.file, place.line);
  else tools.notify(text.startsWith("(") ? S.nav.gotoExpr : S.nav.gotoMissing(text));
  return true;
}

/** 指定マクロの @define 定義位置へジャンプする（F12・⌘クリック・行メニュー用）。 */
export function gotoMacro(ops: Ops, name: string): void {
  const { tools } = ops;
  const file = fileOf(ops);
  const place = macroPlace(name, projectOf(ops).files, file ? { file, state: editorOf(ops).state } : null);
  if (place) void tools.script.open(place.file, place.line);
  else tools.notify(S.nav.macroMissing(name));
}

/** 指定行のカーソル直下の画面座標を取得する（ポップアップメニューの表示位置算出用）。 */
export function cursorPoint(ops: Ops, line: number): { x: number; y: number } {
  const editor = editorOf(ops);
  const box = line <= editor.state.doc.lines ? editor.view.coordsAtPos(editor.state.doc.line(line).from) : null;
  return box ? { x: box.left, y: box.bottom + 4 } : { x: innerWidth / 2, y: innerHeight / 3 };
}

/** 指定行に含まれるマクロ呼び出しまたは @define のマクロ名を返す（該当なしは null）。 */
export function macroOfLine(ops: Ops, line: number): string | null {
  const state = editorOf(ops).state;
  return macroSitesIn(state, line)[0]?.name ?? defineNameAt(state, line);
}

/** マクロリネーム時の優先ファイル名を返す（カーソルが該当マクロの @define 行にある場合は現在ファイルを優先）。 */
export function macroPrefer(ops: Ops, name: string): string | undefined {
  const file = fileOf(ops);
  const editor = editorOf(ops);
  return file && defineNameAt(editor.state, editor.cursorLine()) === name ? file : undefined;
}

/** 指定マクロの参照行一覧メニューを座標 (x, y) に表示する（GET /macro/uses。クリックで該当行へジャンプ）。 */
export async function showMacroUses(ops: Ops, name: string, x: number, y: number): Promise<void> {
  const { tools } = ops;
  if (!await tools.script.flushOrTell()) return;
  let rows: MacroUse[];
  try {
    rows = await tools.api.macroUses(name);
  } catch (e) {
    tools.notify(S.nav.macroUsesFailed(errorText(e)));
    return;
  }
  const shown = rows.slice(0, INCOMING_LIMIT);
  openMenu(x, y, [
    { label: S.nav.macroDefine(name), keys: S.nav.gotoKeys, run: () => gotoMacro(ops, name) },
    ...(editorOf(ops).state.readOnly ? [] : [{ label: `${S.nav.macroRename}…`, run: () => void renameMacro(editorActions(ops), name, macroPrefer(ops, name)) }]),
    null,
    ...shown.map((r) => ({ label: macroUseText(r), keys: S.nav.incomingWhere(r.file, r.line), run: () => void tools.script.open(r.file, r.line) })),
    ...(rows.length === 0 ? [{ label: S.nav.macroUsesNone, disabled: true, run: () => undefined }] : []),
    ...(rows.length > shown.length ? [{ label: S.nav.incomingMore(rows.length - shown.length), disabled: true, run: () => undefined }] : []),
  ]);
}

/** 指定シーンへの流入元（ジャンプ・選択肢）一覧メニューを座標 (x, y) に表示する（GET /map 由来。クリックで該当行へジャンプ）。 */
export async function showIncoming(ops: Ops, file: string, label: string | null, x: number, y: number): Promise<void> {
  const { tools } = ops;
  if (!await tools.script.flushOrTell()) return;
  let map: StoryMap;
  try {
    map = await tools.api.map();
  } catch (e) {
    tools.notify(S.nav.incomingFailed(errorText(e)));
    return;
  }
  const rows = incomingLines(map, sceneId(file, label));
  const shown = rows.slice(0, INCOMING_LIMIT);
  openMenu(x, y, [
    ...shown.map((r) => ({ label: incomingWhat(r), keys: S.nav.incomingWhere(r.file, r.line), run: () => void tools.script.open(r.file, r.line) })),
    ...(rows.length === 0 ? [{ label: S.nav.incomingNone, disabled: true, run: () => undefined }] : []),
    ...(rows.length > shown.length ? [{ label: S.nav.incomingMore(rows.length - shown.length), disabled: true, run: () => undefined }] : []),
  ]);
}

/** 素材画面に切り替えて指定の素材を選択状態にする（サブフォルダも展開する）。 */
export function openAsset(ops: Ops, kind: string, path: string): void {
  ops.tools.layout.setSurface("assets");
  ops.tools.views.restoreNav("assets", { kind, dir: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "", selected: path, filters: [] });
}

/** 変数画面に切り替えて指定の変数を選択表示する。 */
export function openVariable(ops: Ops, path: string): void {
  ops.tools.layout.setSurface("variables");
  ops.tools.views.restoreNav("variables", { scope: "all", openPath: path });
}

/** 行が参照している要素（キャラクター・素材・シーン・変数、model/line-refs.ts）の該当画面またはジャンプ先を開く。 */
export function openRef(ops: Ops, ref: LineRef): void {
  const { tools } = ops;
  const file = fileOf(ops);
  if (ref.kind === "cast") ops.tools.screens.selectCast(ref.who);
  else if (ref.kind === "asset") openAsset(ops, ref.folder, ref.path);
  else if (ref.kind === "variable") openVariable(ops, ref.path);
  else if (file) {
    const place = resolveTargetText(ref.target, file, targetFiles(projectOf(ops).files, { file, state: editorOf(ops).state }));
    if (place) void tools.script.open(place.file, place.line);
    else tools.notify(S.nav.gotoMissing(ref.target));
  }
}

// ---- 検索・置換 ----

/**
 * ⌘F（またはアプリメニューの「検索」）を処理する。編集画面ではアクティブなエディタ（メインまたは分割側）の検索パネルを開き、
 * 他画面ではその画面内の検索入力欄へフォーカスを移す（処理した場合 true）。
 */
export function find(ops: Ops): boolean {
  const { tools } = ops;
  const shell = shellOf(ops);
  if (shell.surface === "desk") {
    if (tools.split?.focused) return tools.split.openSearch();
    const editor = editorOf(ops);
    editor.view.focus();
    return openSearchPanel(editor.view) || true;
  }
  const view = document.querySelector<HTMLElement>(shell.surface === "check" ? ".check-surface" : `.view-surface[data-view="${CSS.escape(shell.surface)}"]`);
  const input = [...(view?.querySelectorAll<HTMLInputElement>('input[type="search"]') ?? [])].find((el) => el.offsetParent !== null);
  if (!input) return false;
  input.focus();
  input.select();
  return true;
}

/** 選択文字列を初期クエリに入れてファイル内検索パネルを開く（複数行選択時は最初の非空行を使用）。 */
export function findSelection(ops: Ops, text: string): void {
  const query = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
  const editor = editorOf(ops);
  editor.view.focus();
  if (query) {
    editor.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: query })) });
  }
  openSearchPanel(editor.view);
}

/** 現在ファイル内の検索・置換パネルを開く（⌘K およびエディタヘッダーメニューから実行）。 */
export function findReplace(ops: Ops): void {
  const { tools } = ops;
  if (shellOf(ops).surface !== "desk") tools.layout.setSurface("desk");
  if (tools.split?.focused) {
    tools.split.openSearch();
    return;
  }
  const editor = editorOf(ops);
  editor.view.focus();
  openSearchPanel(editor.view);
}

/**
 * ⌘⇧F（またはアプリメニューの「すべてのファイルを検索」）で編集画面のプロジェクト横断検索パネルを開く。
 * query 指定時はその語句で即座に検索を開始する（⌘K からのフォールバック検索など）。
 */
export function findAll(ops: Ops, query?: string): void {
  const { tools } = ops;
  tools.layout.setSurface("desk");
  if (shellOf(ops).closed.includes("toc")) tools.layout.togglePanel("toc");
  const toc = ops.tools.toc;
  if (query === undefined) toc.focusSearch();
  else toc.searchFor(query);
  // モバイル版では検索欄のある目次ペインを前面に切り替える
  tools.mobile?.show("toc");
}
