import { applyFix, applyLinesFix, defineSpec, formatLim, NAME_PATTERN, parse, parseTargetText, renameInData, resolveTargetText, targetSiteAt, type CommandSpec, type DataDeclaration, type DiagnosticFix, type Statement, type TranslationFile, type VoiceLock } from "@liminalia/lang";
import { baselineRenames, jsonIndent, moveReviewThreads, moveTranslationFile, moveVoiceLock, translationMoves, voiceLockMoves, type MovedLine } from "@liminalia/editor/label-follow";
import { rewriteConfig, rewriteMapPositions, rewriteScript, targetVariables, uniqueLabel, type LabelTarget } from "@liminalia/editor/label-rename";
import type { ReviewThread } from "@liminalia/editor/protocol";
import type { CodeAction, Diagnostic as LspDiagnostic, Position, Range, TextEdit, WorkspaceEdit } from "vscode-languageserver";
import { walk, type LimProject } from "./model.ts";

/**
 * コード整形（lim fmt と共通の formatLim）、Quick Fix（DiagnosticFix の適用）、ラベルのリネーム（Studio のシーン名変更と共通の label-rename.ts）、
 * および「ここからテストプレイ」の開始位置計算。ファイルシステムに直接触れず LimProject から LSP 形式で結果を返す。
 */

const range = (line: number, start: number, end: number): Range => ({ start: { line, character: start }, end: { line, character: end } });

/** UI 表示言語（VS Code の表示言語設定に応じて選択）。 */
export type Lang = "ja" | "en";
const T = {
  deleteLine: { ja: "この行を削除", en: "Delete this line" },
  replace: { ja: (a: string, b: string) => `「${a}」を「${b}」に修正`, en: (a: string, b: string) => `Change "${a}" to "${b}"` },
  remove: { ja: (a: string) => `「${a}」を削除`, en: (a: string) => `Remove "${a}"` },
  replaceLines: { ja: (n: number, b: string) => `${n} 行を「${b}」にまとめる`, en: (n: number, b: string) => `Merge ${n} lines into "${b}"` },
  badName: { ja: (n: string) => `シーン名「${n}」は使えません。文字、数字、_、- で入力してください`, en: (n: string) => `"${n}" can't be used as a scene name. Use letters, digits, _ and -` },
  taken: { ja: (n: string, f: string) => `シーン #${n} はすでに ${f}.lim にあります`, en: (n: string, f: string) => `Scene #${n} already exists in ${f}.lim` },
  twice: { ja: (n: string, f: string) => `シーン #${n} が ${f}.lim に二つ以上あります。先に一つにしてください`, en: (n: string, f: string) => `Scene #${n} appears more than once in ${f}.lim. Make it one first` },
  notLabel: { ja: "ここにはシーン（ラベル）がありません", en: "There is no scene (label) here" },
};

// ---- コード整形 ----

/** ファイル全体の整形結果の TextEdit を返す（変更がなければ空配列、構文エラー時はエラー理由を返す）。 */
export function formatEdits(project: LimProject, file: string, text: string): { edits: TextEdit[] } | { error: string } {
  // インデント設定は liminalia.json の format.indent に従う（未指定時は元のインデントを維持）
  const indent = project.input.config?.indent;
  const r = formatLim(text, file, { registry: project.registry, speakers: project.input.speakers, ...(indent === "tab" || typeof indent === "number" ? { indent } : {}), ...(project.input.config?.formatExpressions === false ? { expressions: false } : {}) });
  if (!r.ok) return { error: r.reason };
  if (!r.changed) return { edits: [] };
  const lines = text.split("\n");
  return { edits: [{ range: { start: { line: 0, character: 0 }, end: { line: lines.length - 1, character: lines.at(-1)!.length } }, newText: r.text }] };
}

// ---- Quick Fix ----

/** LSP 診断の data フィールドに付与する自動修正データ（toLspDiagnostic で設定）。 */
export interface FixData {
  fix: DiagnosticFix;
  column?: number;
}

/** カーソル範囲内の診断から自動修正可能なものを Quick Fix として返す。編集により適用できなくなった修正は除外する。 */
export function quickFixes(project: LimProject, file: string, uri: string, diagnostics: readonly LspDiagnostic[], lang: Lang): CodeAction[] {
  const lines = project.lines(file);
  const out: CodeAction[] = [];
  for (const d of diagnostics) {
    const data = d.data as FixData | undefined;
    if (!data?.fix || d.source !== "lim") continue;
    const line = d.range.start.line;
    if (data.fix.kind === "replace-lines") {
      // 複数行を1行に置換する修正（連続する @mask を @scene-change にまとめる場合など）
      const m = applyLinesFix(lines, line, data.fix);
      if (!m) continue;
      const last = line + m.count - 1;
      out.push({ title: T.replaceLines[lang](m.count, data.fix.with), kind: "quickfix", diagnostics: [d], isPreferred: true, edit: { changes: { [uri]: [{ range: { start: { line, character: 0 }, end: { line: last, character: (lines[last] ?? "").length } }, newText: m.text }] } } });
      continue;
    }
    const r = applyFix(lines[line] ?? "", data.fix, data.column);
    if (!r) continue;
    const edit: TextEdit = r.remove ? { range: { start: { line, character: 0 }, end: { line: line + 1, character: 0 } }, newText: "" } : { range: range(line, r.at, r.at + r.length), newText: data.fix.kind === "replace" ? data.fix.with : "" };
    out.push({
      title: data.fix.kind === "delete-line" ? T.deleteLine[lang] : data.fix.with.trim() === "" ? T.remove[lang](data.fix.find.trim()) : T.replace[lang](data.fix.find, data.fix.with),
      kind: "quickfix",
      diagnostics: [d],
      isPreferred: true,
      edit: { changes: { [uri]: [edit] } },
    });
  }
  return out;
}

// ---- ラベルのリネーム ----

/** カーソル位置のラベル定義またはジャンプ先参照を特定し、対象範囲・定義ファイル名・ラベル名を返す。 */
export function labelAt(project: LimProject, file: string, pos: Position): { range: Range; file: string; label: string } | null {
  const lines = project.lines(file);
  const text = lines[pos.line] ?? "";
  const own = project.labels(file).find((l) => l.line - 1 === pos.line);
  if (own) {
    const at = text.indexOf(own.name, text.indexOf("#"));
    if (at >= 0 && pos.character >= at && pos.character <= at + own.name.length) return { range: range(pos.line, at, at + own.name.length), file, label: own.name };
  }
  const site = targetSiteAt(lines, pos.line, pos.character, (name) => specOf(project, file, name));
  if (!site) return null;
  const t = parseTargetText(site.text);
  const place = resolveTargetText(site.text, file, { has: (f) => project.input.files.has(f), labels: (f) => project.labels(f) });
  if (!t?.label || !place?.label) return null;
  const at = site.start + site.text.lastIndexOf(t.label);
  return { range: range(pos.line, at, at + t.label.length), file: place.file, label: place.label };
}

/** コマンド仕様を取得する（組み込み / プラグイン、対象ファイルから参照可能な @define、プロジェクト内の任意の @define の順に検索）。 */
export function specOf(project: LimProject, file: string, name: string): CommandSpec | undefined {
  return project.registry.get(name) ?? project.visibleDefines(file).get(name)?.spec ?? project.findDefine(name)?.spec;
}

/** リネーム対象となり得るテキストファイル（URI と現在のテキスト内容）。 */
export interface TextFile {
  uri: string;
  text: string;
}

/**
 * ラベルのリネーム時にシナリオ以外で書き換え対象となる関連ファイル群（言語サーバーが開いているバッファまたはディスクから読み込んで渡す）。
 * Studio のシーン名変更（packages/studio の server/labels.ts）と同じ対象を更新する。
 */
export interface RenameFiles {
  /** liminalia.json（entry、afterLoad、おまけ画面のジャンプ先、ジャンプ先を保持する変数の初期値）。 */
  config?: TextFile;
  /** 翻訳ファイル（lang/<言語>.json）。 */
  translations?: readonly TextFile[];
  /** ボイス番号の固定ファイル（voice-lock.json）。 */
  voiceLock?: TextFile;
  /** レビューコメントファイル（reviews/<id>.json）。 */
  reviews?: readonly TextFile[];
  /** Studio 用メタデータ（.liminalia/studio.json、フローチャート上のカード座標など）。 */
  studioState?: TextFile;
  /** lim regress のベースライン画像フォルダ（.liminalia/regress/baseline の末尾スラッシュなし URI）とフォルダ内のファイル名一覧。 */
  baselines?: { folder: string; names: readonly string[] };
  /** プラグインがスキーマを宣言したプロジェクトデータ（data/*.json）。 */
  data?: readonly { decl: DataDeclaration; file: TextFile }[];
}

/** ファイル全体を置換する TextEdit を生成する。 */
function whole(text: string, newText: string): TextEdit {
  const lines = text.split("\n");
  return { range: { start: { line: 0, character: 0 }, end: { line: lines.length - 1, character: lines.at(-1)!.length } }, newText };
}

const json = (value: unknown, indent: string | number = 2) => `${JSON.stringify(value, null, indent)}\n`;

function readJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/**
 * ラベルをリネームする WorkspaceEdit を生成する（Studio のシーン名変更と同じ書き換え規則）。
 * シナリオファイルは変更行のみを置換し、liminalia.json（entry / afterLoad / おまけのジャンプ先）、翻訳キー、voice-lock.json、
 * レビューコメント、フローチャートのカード位置、プロジェクトデータ内のジャンプ先はファイル全体を書き換え、
 * lim regress のベースライン画像ファイルはリネームする。
 */
export function renameLabelEdit(project: LimProject, file: string, pos: Position, to: string, lang: Lang, files: RenameFiles = {}): { edit: WorkspaceEdit } | { error: string } {
  const at = labelAt(project, file, pos);
  if (!at) return { error: T.notLabel[lang] };
  if (!NAME_PATTERN.test(to)) return { error: T.badName[lang](to) };
  const labels = project.labels(at.file).map((l) => l.name);
  if (labels.filter((l) => l === at.label).length > 1) return { error: T.twice[lang](at.label, at.file) };
  if (to !== at.label && labels.includes(to)) return { error: T.taken[lang](to, at.file) };
  const changes: Record<string, TextEdit[]> = {};
  if (to === at.label) return { edit: { changes } };
  const scripts = project.scripts();
  const defines = new Map<string, CommandSpec>();
  for (const s of scripts.values()) {
    walk(s.body, (st) => {
      if (st.kind !== "define") return;
      const spec = defineSpec(st);
      if (spec) defines.set(st.name, spec);
    });
  }
  const lookup = (name: string) => project.registry.get(name) ?? defines.get(name);
  const t: LabelTarget = { file: at.file, from: at.label, to };
  const variables = targetVariables(scripts.values());
  const unique = uniqueLabel(scripts.values(), at.label);
  const after = new Map(scripts);
  const moved: MovedLine[] = [];
  for (const [name, script] of scripts) {
    const source = project.input.files.get(name)!;
    const r = rewriteScript(source.text, script, t, lookup, variables, unique);
    if (r.changed.length === 0) continue;
    const lines = r.text.split("\n");
    changes[source.uri] = r.changed.map((c) => {
      const before = source.text.split("\n")[c.line - 1] ?? "";
      return { range: range(c.line - 1, 0, before.length), newText: lines[c.line - 1] ?? "" };
    });
    after.set(name, parse(r.text, name, { speakers: project.input.speakers }));
    moved.push(...r.changed.map((c) => ({ file: name, ...c })));
  }
  const put = (f: TextFile, next: string) => {
    if (next !== f.text) changes[f.uri] = [whole(f.text, next)];
  };
  const { config } = files;
  if (config) {
    // パースできない liminalia.json は書き換えない（構文エラーは診断機能側で通知される）
    const raw = readJson<Record<string, unknown>>(config.text);
    if (raw && rewriteConfig(raw, t, variables, unique).length > 0) put(config, json(raw));
  }
  // 本文内のインラインコマンド {@…} を書き換えた行は、原文テキストから生成される翻訳キーも変わる
  const moves = translationMoves(scripts, after);
  for (const f of files.translations ?? []) {
    const raw = readJson<TranslationFile>(f.text);
    const next = raw && moveTranslationFile(raw, moves, t, lookup);
    if (next) put(f, json(next));
  }
  if (files.voiceLock) {
    const raw = readJson<VoiceLock>(files.voiceLock.text);
    const next = raw && moveVoiceLock(raw, voiceLockMoves(scripts, after));
    if (next) put(files.voiceLock, json(next));
  }
  const reviews = (files.reviews ?? []).flatMap((f) => {
    const raw = readJson<ReviewThread>(f.text);
    return raw && typeof raw.id === "string" && typeof raw.file === "string" && typeof raw.line === "number" && typeof raw.text === "string" ? [{ f, raw }] : [];
  });
  for (const next of moveReviewThreads(reviews.map((r) => r.raw), moved)) put(reviews.find((r) => r.raw.id === next.id)!.f, json(next));
  if (files.studioState) {
    const raw = readJson<{ mapPositions?: Record<string, unknown> }>(files.studioState.text);
    const positions = raw && rewriteMapPositions(raw.mapPositions, t);
    if (raw && positions !== raw.mapPositions) put(files.studioState, json({ ...raw, mapPositions: positions }));
  }
  for (const { decl, file: f } of files.data ?? []) {
    const raw = readJson<unknown>(f.text);
    if (raw === null) continue;
    const r = renameInData(decl, raw, { kind: "label", file: t.file, from: t.from, to: t.to });
    if (r.count > 0) put(f, `${JSON.stringify(r.value, null, jsonIndent(f.text))}${f.text.endsWith("\n") ? "\n" : ""}`);
  }
  const renames = files.baselines ? [...baselineRenames(files.baselines.names, t)] : [];
  if (renames.length === 0) return { edit: { changes } };
  // ファイル自体のリネームが含まれる場合は documentChanges を使い、テキスト編集とファイル名変更を単一の WorkspaceEdit にまとめる
  const folder = files.baselines!.folder;
  const documentChanges: WorkspaceEdit["documentChanges"] = [
    ...Object.entries(changes).map(([uri, edits]) => ({ textDocument: { uri, version: null }, edits })),
    ...renames.map(([from, name]) => ({ kind: "rename" as const, oldUri: `${folder}/${encodeURIComponent(from)}`, newUri: `${folder}/${encodeURIComponent(name)}`, options: { ignoreIfExists: true } })),
  ];
  return { edit: { documentChanges } };
}

// ---- ここからテストプレイ ----

/**
 * カーソル行からテストプレイを開始するためのターゲット情報を返す。
 * カーソルが属するシーン（直前のラベル、なければファイル先頭）と、そこからカーソル行までのページ数
 * （プレイヤー URL の ?start= と ?skip= に対応し、シーン先頭から初期状態で開始して指定ページ数だけ早送りする）を計算する。
 */
export function playTarget(project: LimProject, file: string, line: number): { start: string; skip: number } | null {
  const script = project.script(file);
  if (!script) return null;
  const cursor = line + 1;
  const label = project
    .labels(file)
    .filter((l) => l.line <= cursor)
    .at(-1);
  let skip = 0;
  // マクロ（@define）内部のセリフや地の文は定義位置では表示されないためページ数に数えない
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if ((s.kind === "say" || s.kind === "prose") && s.line > (label?.line ?? 0) && s.line <= cursor) skip++;
      if (s.kind === "if") for (const b of s.branches) visit(b.body);
    }
  };
  visit(script.body);
  return { start: label ? `${file}#${label.name}` : file, skip };
}
