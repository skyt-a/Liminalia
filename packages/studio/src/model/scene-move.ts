import type { Script, Statement } from "@liminalia/lang";
import { rewriteScript, type LabelTarget, type SpecOf } from "@liminalia/editor/label-rename";

/**
 * シーンの別ファイルへの移動およびファイル分割時の .lim テキスト再構築ロジック（UI・FS 非依存）。開発サーバーの server/scene-move.ts から呼ばれる。
 *
 * - 移動対象はファイル内の連続したシーン群（ファイル分割時は選択シーンから末尾まで）とし、移動先ファイルの末尾へ追記する
 * - 移動シーン内の `#ラベル` 参照のうち、元ファイルに残るシーンを指すものは `元ファイル#ラベル` に書き換える
 * - プロジェクト全体で移動シーンを指しているジャンプ先（`@jump`・`@call`・選択肢・式内候補・ジャンプ先型パラメータ・ジャンプ先変数への代入文字列）は、
 *   ラベル改名と同じ仕組み（label-rename.ts）で移動先を指すように更新する
 * - 実行フローの維持: 移動シーンへフォールスルーしていた直前シーンには `@jump 移動先#シーン` を補い、移動シーン末尾が後続シーンへフォールスルーしていた場合は
 *   `@jump 元ファイル#次シーン` を補い、移動先ファイル末尾が EOF 停止だった場合は `@stop` を補う（追加行は joins で返す）
 * - 元ファイルの `@use` と、移動シーンから呼び出す元ファイル内マクロ用の `@use 元ファイル` を移動先ファイルの先頭に補う
 */

/** シーン区間（トップレベルラベルから次のトップレベルラベル直前まで）。ファイル先頭区間は label が null。行番号は 1 始まり（end を含む）。 */
export interface SceneSection {
  label: string | null;
  start: number;
  end: number;
}

export function sceneSections(script: Script, lineCount: number): SceneSection[] {
  const labels = script.body.filter((s): s is Extract<Statement, { kind: "label" }> => s.kind === "label");
  const out: SceneSection[] = [{ label: null, start: 1, end: (labels[0]?.line ?? lineCount + 1) - 1 }];
  labels.forEach((l, i) => out.push({ label: l.name, start: l.line, end: (labels[i + 1]?.line ?? lineCount + 1) - 1 }));
  return out;
}

/** 行の移動元ファイル名と元の行番号（自動挿入された行は null）。 */
export interface Origin {
  file: string;
  line: number;
}
export interface PlannedFile {
  text: string;
  /** 各行の移動元情報（要素数は text の行数と一致）。 */
  origin: (Origin | null)[];
}

/** シーン末尾の遷移種別（フローチャートと同基準）。next は次シーンへフォールスルー、end は EOF で停止、null は明示ジャンプまたは停止コマンド。 */
export type Falls = (file: string, label: string | null) => "next" | "end" | null;

export interface SceneMoveInput {
  file: string;
  labels: readonly string[];
  to: string;
  /** 全シナリオの現在のテキスト（移動先が新規ファイルの場合は未登録）。 */
  texts: ReadonlyMap<string, string>;
  parse(text: string, file: string): Script;
  specOf: SpecOf;
  /** 式内ジャンプ先として使われる変数名セット（targetVariables）。 */
  variables: ReadonlySet<string>;
  /** 指定ラベル名がプロジェクト全体で一意かどうかを判定する（uniqueLabel）。 */
  unique(label: string): boolean;
  falls: Falls;
}

export interface SceneMoveOutput {
  /** 書き換え対象ファイル（新規作成ファイルを含む）。 */
  files: Map<string, PlannedFile>;
  /** 実行フロー維持のために自動挿入された行（書き換え後の行番号）。 */
  joins: { file: string; line: number; text: string }[];
  /** ジャンプ先参照を書き換えた行数。 */
  lines: number;
}

/** シーン移動を拒否する際のエラー（status は HTTP ステータスコード）。 */
export class SceneMoveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Row = { text: string; origin: Origin | null };

/** 指定範囲内で最後の非空行インデックスを返す（rows の添字。存在しなければ from - 1）。 */
function lastFilled(rows: readonly Row[], from: number, to: number): number {
  for (let i = to; i >= from; i--) if (rows[i]!.text.trim() !== "") return i;
  return from - 1;
}

function walk(body: readonly Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) walk(b.body, fn);
    if (s.kind === "define") walk(s.body, fn);
  }
}

/** ジャンプ先参照を書き換える（行数は不変）。書き換えた行数を返す。 */
function rewriteRows(rows: Row[], file: string, t: LabelTarget, input: SceneMoveInput): number {
  const text = rows.map((r) => r.text).join("\n");
  if (!text.includes(`#${t.from}`)) return 0;
  const r = rewriteScript(text, input.parse(text, file), t, input.specOf, input.variables, input.unique(t.from));
  if (r.changed.length === 0) return 0;
  const next = r.text.split("\n");
  rows.forEach((row, i) => (row.text = next[i]!));
  return r.changed.length;
}

export function planSceneMove(input: SceneMoveInput): SceneMoveOutput {
  const { file, to } = input;
  if (file === to) throw new SceneMoveError(400, "同じファイルへは移せません");
  const sourceText = input.texts.get(file);
  if (sourceText === undefined) throw new SceneMoveError(404, `${file}.lim がありません`);
  const sourceLines = sourceText.split("\n");
  const sourceScript = input.parse(sourceText, file);
  const sections = sceneSections(sourceScript, sourceLines.length);
  if (input.labels.length === 0) throw new SceneMoveError(400, "移すシーンを選んでください");
  const picked = new Set(input.labels);
  for (const name of picked) {
    const n = sections.filter((s) => s.label === name).length;
    if (n === 0) throw new SceneMoveError(404, `${file}.lim にシーン #${name} がありません`);
    if (n > 1) throw new SceneMoveError(409, `シーン #${name} が ${file}.lim に ${n} か所あります。先に一つにしてください`);
  }
  const at = sections.flatMap((s, i) => (s.label !== null && picked.has(s.label) ? [i] : []));
  const first = at[0]!;
  const last = at.at(-1)!;
  if (last - first + 1 !== at.length) throw new SceneMoveError(400, "連続したシーンを選んでください");
  const moved = sections.slice(first, last + 1).map((s) => s.label!);
  const destText = input.texts.get(to);
  if (destText !== undefined) {
    const destLabels = sceneSections(input.parse(destText, to), destText.split("\n").length).map((s) => s.label);
    const clash = moved.find((name) => destLabels.includes(name));
    if (clash) throw new SceneMoveError(409, `シーン #${clash} はすでに ${to}.lim にあります。先に名前を変更してください`);
  }

  let lines = 0;
  const joins: { file: string; text: string; row: Row }[] = [];
  const join = (where: string, text: string): Row => {
    const row = { text, origin: null };
    joins.push({ file: where, text, row });
    return row;
  };

  // 移動対象シーンの行配列。内部の `#ラベル` で元ファイルに残るシーンを指すものは `元ファイル#ラベル` に書き換える
  const rowsOf = (text: string, name: string): Row[] => text.split("\n").map((t, i) => ({ text: t, origin: { file: name, line: i + 1 } }));
  const all = rowsOf(sourceText, file);
  const block = all.slice(sections[first]!.start - 1, sections[last]!.end);
  for (const s of sections) {
    if (s.label === null) continue;
    lines += rewriteRows(block, file, { file, from: s.label, to: s.label, toFile: picked.has(s.label) ? to : file, outFile: to }, input);
  }
  // 最後の移動シーンが後続シーンへフォールスルーしていた場合、元ファイルの後続シーンへの @jump を補う
  const after = sections[last + 1];
  if (after && input.falls(file, sections[last]!.label) === "next") block.splice(lastFilled(block, 0, block.length - 1) + 1, 0, join(to, `@jump ${file}#${after.label}`));

  // 元ファイルから移動区間を除去し、直前シーンがフォールスルーしていた場合は移動先への @jump を補う
  const source = [...all.slice(0, sections[first]!.start - 1), ...all.slice(sections[last]!.end)];
  const before = sections[first - 1]!;
  if (input.falls(file, before.label) === "next") source.splice(lastFilled(source, 0, before.end - 1) + 1, 0, join(file, `@jump ${to}#${moved[0]}`));

  // 移動先ファイル: 先頭に不足 @use を補い、既存末尾が EOF 停止だった場合は @stop を挿入してから末尾に追記する
  const dest = destText === undefined ? [] : rowsOf(destText, to);
  const destScript = destText === undefined ? null : input.parse(destText, to);
  if (destScript && destText !== undefined) {
    const destSections = sceneSections(destScript, dest.length);
    const tail = destSections.at(-1)!;
    if (input.falls(to, tail.label) === "end") dest.splice(lastFilled(dest, 0, dest.length - 1) + 1, 0, join(to, "@stop"));
  }
  const has = new Set(destScript?.body.flatMap((s) => (s.kind === "use" ? [s.file] : [])) ?? []);
  const uses: string[] = [];
  for (const s of sourceScript.body) if (s.kind === "use" && s.file !== to && !has.has(s.file) && !uses.includes(s.file)) uses.push(s.file);
  const defines = new Set<string>();
  for (const s of sourceScript.body) if (s.kind === "define") defines.add(s.name);
  if (defines.size > 0 && !has.has(file)) {
    let calls = false;
    walk(input.parse(block.map((r) => r.text).join("\n"), file).body, (s) => {
      if (s.kind === "command" && defines.has(s.name)) calls = true;
    });
    if (calls) uses.push(file);
  }
  dest.unshift(...uses.map((u) => join(to, `@use ${u}`)));
  while (dest.length > 0 && dest.at(-1)!.text.trim() === "") dest.pop();
  if (dest.length > 0) dest.push({ text: "", origin: null });
  else if (uses.length > 0) dest.push({ text: "", origin: null });
  dest.push(...block);

  // プロジェクト全体から移動対象シーンを指すジャンプ先参照を一括更新する
  const files = new Map<string, Row[]>();
  for (const [name, text] of input.texts) files.set(name, name === file ? source : name === to ? dest : rowsOf(text, name));
  if (!files.has(to)) files.set(to, dest);
  const touched = new Set([file, to]);
  for (const name of moved) {
    const t: LabelTarget = { file, from: name, to: name, toFile: to };
    for (const [f, rows] of files) {
      const n = rewriteRows(rows, f, t, input);
      if (n > 0) touched.add(f);
      lines += n;
    }
  }

  const out = new Map<string, PlannedFile>();
  for (const f of touched) {
    const rows = files.get(f)!;
    out.set(f, { text: rows.map((r) => r.text).join("\n"), origin: rows.map((r) => r.origin) });
  }
  const joinLines = joins.map((j) => ({ file: j.file, line: files.get(j.file)!.indexOf(j.row) + 1, text: j.text }));
  return { files: out, joins: joinLines, lines };
}

/** ファイル分割時に移動対象となるシーン名一覧（選択したシーンからファイル末尾まで）を返す。 */
export function scenesFrom(script: Script, lineCount: number, label: string): string[] {
  const sections = sceneSections(script, lineCount).filter((s) => s.label !== null);
  const i = sections.findIndex((s) => s.label === label);
  return i < 0 ? [] : sections.slice(i).map((s) => s.label!);
}
