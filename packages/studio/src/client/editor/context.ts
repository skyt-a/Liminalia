import { Facet, StateEffect, StateField, type EditorState, type Extension, type Transaction } from "@codemirror/state";
import type { Cast, CommandSpec, PunctuationConfig } from "@liminalia/lang";
import type { SaveData, StageState, Value } from "@liminalia/runtime";
import {
  afterGame,
  lineAssigned,
  lineChoices,
  lineSave,
  type AfterState,
  type AssetIndex,
  type FileInfo,
  type LineState,
  type Origin,
  type RouteStep,
  type StageMarks,
  type StageTrack,
  type Sweep,
} from "../../protocol.ts";
import { cueGroups, type CueGroup } from "../model/cues.ts";
import { classifyLines, isText, type LineInfo } from "../model/lines.ts";
import type { AssetSuggestRequest, AssetSuggestion } from "../../plugin.ts";

/** シナリオエディタ各拡張が共有するプロジェクトコンテキスト情報（`/project` レスポンスから構築）。 */
export interface ScriptContext {
  /** 現在開いているシナリオファイル名。 */
  file: string;
  /** 文字数の長い順にソートされた話者名一覧（最長一致での話者判定用）。 */
  speakers: readonly string[];
  /** 原文の言語コード（`liminalia.json` の `languages` 先頭、省略時は日本語）。英語（`en`）の場合は話者補完で引用符形式（`Yui "`）を挿入する。 */
  language?: string;
  specs: ReadonlyMap<string, CommandSpec>;
  /** プロジェクト全体の `@define` マクロ仕様一覧（`/project` の `macros`。`@use` 先ファイルのマクロ補完・ホバー説明に使用）。 */
  macros?: readonly CommandSpec[];
  cast: Cast;
  files: readonly FileInfo[];
  /** カテゴリフォルダ別の素材ファイルパス一覧。 */
  assets: AssetIndex;
  /** 素材の配信 URL を生成する関数（`/assets/characters/…` など）。 */
  assetUrl(folder: string, path: string): string;
  /** `@script` コマンドの使用を許可するか（`liminalia.json` の `allowScript`）。 */
  allowScript?: boolean;
  /** 補完候補の先頭に表示するキャラクター顔アイコン要素の生成関数（未指定時はアイコン非表示）。 */
  face?(who: string, appearance: string, variant: string): HTMLElement;
  /** 約物チェック設定（`liminalia.json` の `check.punctuation`）。 */
  punctuation?: PunctuationConfig | undefined;
  /** 診断コード別の重要度オーバーライド設定（`liminalia.json` の `check.severity`。`"off"` は非表示）。 */
  severity?: Readonly<Record<string, string>> | undefined;
  /** 原文の言語コード（`liminalia.json` の `languages` 先頭、省略時は日本語）。 */
  sourceLanguage?: string | undefined;
  /** 執筆中の場面に合う素材候補をプラグインへ問い合わせる関数（補完候補の上部に追加。対応プラグインがなければ `null`）。 */
  suggestAssets?(request: AssetSuggestRequest): Promise<AssetSuggestion[]> | null;
}

export const scriptContext = Facet.define<ScriptContext, ScriptContext>({
  combine: (values) => values[0] ?? { file: "", speakers: [], specs: new Map(), cast: {}, files: [], assets: {}, assetUrl: () => "" },
});

export function ctxOf(state: EditorState): ScriptContext {
  return state.facet(scriptContext);
}

/** ドキュメント全体の行分類・折りたたみグループ解析結果（フル AST は構築せず、単一行の本文編集時は変更行のみ差分更新する）。 */
export interface Analysis {
  lines: string[];
  table: LineInfo[];
  groups: CueGroup[];
}

function analyze(state: EditorState): Analysis {
  const lines = state.doc.toJSON();
  const table = classifyLines(lines, ctxOf(state).speakers);
  return { lines, table, groups: cueGroups(table) };
}

/** 単一の本文行のみが編集され行種別も変化しない場合に、構造解析配列を再利用して高速更新する。 */
function editTextLine(value: Analysis, tr: Transaction, speakers: readonly string[]): Analysis | null {
  if (tr.startState.doc.lines !== tr.newDoc.lines) return null;
  let lineNumber: number | undefined;
  let singleLine = true;
  tr.changes.iterChangedRanges((from, to, newFrom, newTo) => {
    const oldLine = tr.startState.doc.lineAt(from);
    const newLine = tr.newDoc.lineAt(newFrom);
    if (to > oldLine.to || newTo > newLine.to || oldLine.number !== newLine.number ||
      (lineNumber !== undefined && lineNumber !== newLine.number)) singleLine = false;
    lineNumber = newLine.number;
  });
  if (!singleLine || lineNumber === undefined) return null;
  const index = lineNumber - 1;
  const previous = value.table[index]!;
  if (!isText(previous)) return null;
  const text = tr.newDoc.line(lineNumber).text;
  const info = classifyLines([text], speakers)[0]!;
  if (!isText(info)) return null;
  const lines = value.lines.slice();
  const table = value.table.slice();
  lines[index] = text;
  table[index] = { ...info, inDefine: previous.inDefine };
  return { lines, table, groups: value.groups };
}

export const analysisField = StateField.define<Analysis>({
  create: analyze,
  update(value, tr) {
    const next = ctxOf(tr.state);
    if (ctxOf(tr.startState) !== next) return analyze(tr.state);
    if (tr.docChanged) return editTextLine(value, tr, next.speakers) ?? analyze(tr.state);
    return value;
  },
});

// ---- 現在位置の実行状態スイープ（sweep） ----

/** 開発サーバーから取得した `sweep` 結果と現在のドキュメント行へのマッピング情報（保存済みテキスト基準の行番号を未保存編集に合わせて追従させる）。 */
export interface SweepInfo {
  sweep: Sweep;
  /** 現在のドキュメント行番号 → その行の表示時点状態（台詞・地の文・選択肢行）。 */
  byLine: Map<number, LineState>;
  /** 現在のドキュメント行番号 → そのコマンド行を実行した直後の状態。 */
  afterByLine: Map<number, AfterState>;
  /** 状態を取得済みの行範囲（大規模ファイルでは表示領域の前後ウィンドウのみを取得する。両端を含む 1 始まり行番号）。 */
  window: { from: number; to: number };
  /**
   * `sweep` 取得後に編集された行番号の集合（現在のドキュメント基準）。該当行およびそれ以降の行の状態は編集前の古い値であることを表す。
   * 保存済みテキストと現在のエディタ本文との初期差分をマッピングした際（`ScriptEditor.setSweep`）にも記録される。
   */
  edited?: ReadonlySet<number>;
}

export const setSweep = StateEffect.define<SweepInfo | null>();

/** トランザクションが改行の追加・削除を伴わない同一行内編集か判定する。 */
function isSameLineChange(tr: Transaction): boolean {
  if (tr.startState.doc.lines !== tr.newDoc.lines) return false;
  let sameLines = true;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    const before = tr.startState.doc.lineAt(fromA);
    const after = tr.newDoc.lineAt(fromB);
    if (before.number !== after.number || toA > before.to || toB > after.to) sameLines = false;
  });
  return sameLines;
}

/** 行番号をキーとするマップをドキュメント変更に合わせてシフトする（行全体が削除されたエントリは破棄）。 */
export function mapLines<T>(byLine: ReadonlyMap<number, T>, tr: Transaction): Map<number, T> {
  // 改行をまたがない同一行編集では行番号が一切動かないため、大規模シナリオのマップコピーを省略する
  if (isSameLineChange(tr) && byLine instanceof Map) return byLine;
  const out = new Map<number, T>();
  const doc = tr.startState.doc;
  for (const [line, s] of byLine) {
    if (line > doc.lines) continue;
    const from = doc.line(line).from;
    const to = doc.line(line).to;
    let deleted = false;
    tr.changes.iterChangedRanges((fa, ta) => {
      if (fa <= from && ta > to) deleted = true;
    });
    if (deleted) continue;
    out.set(tr.state.doc.lineAt(tr.changes.mapPos(from, 1)).number, s);
  }
  return out;
}

/**
 * 編集済み行セット（`SweepInfo.edited`）をトランザクションに合わせてシフトし、今回編集された行を追加する。
 * 変更範囲先頭行のテキストが変更前と同一の場合（行末 Enter で改行のみ挿入した上の行や、行全体削除時の直後行）は編集扱いしない。
 */
function editedLines(edited: ReadonlySet<number> | undefined, tr: Transaction, sameLines: boolean): ReadonlySet<number> {
  const before = tr.startState.doc;
  const doc = tr.state.doc;
  if (sameLines && edited) {
    let allPresent = true;
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const head = doc.lineAt(fromB);
      const last = doc.lineAt(Math.max(fromB, toB - 1)).number;
      const same = head.text === before.lineAt(fromA).text || head.text === before.lineAt(toA).text;
      for (let line = same ? head.number + 1 : head.number; line <= last; line++) {
        if (!edited.has(line)) allPresent = false;
      }
    });
    if (allPresent) return edited;
  }
  const out = sameLines ? new Set(edited) : new Set(mapLines(new Map([...(edited ?? [])].map((line) => [line, true] as const)), tr).keys());
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    const head = doc.lineAt(fromB);
    // 行頭へ「新規行＋改行」が挿入された場合は挿入された行のみを記録し、押し下げられた元の行は編集扱いにしない
    const last = doc.lineAt(Math.max(fromB, toB - 1)).number;
    const same = head.text === before.lineAt(fromA).text || head.text === before.lineAt(toA).text;
    for (let line = same ? head.number + 1 : head.number; line <= last; line++) out.add(line);
  });
  return out;
}

/** `sweep` 情報をドキュメント編集に追従して保持する `StateField`（削除行の状態破棄と `edited` 行の追跡を行う）。 */
export const sweepField = StateField.define<SweepInfo | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setSweep)) return e.value;
    if (!value || !tr.docChanged) return value;
    const sameLines = isSameLineChange(tr);
    const edited = editedLines(value.edited, tr, sameLines);
    if (sameLines && edited === value.edited) return value;
    const doc = tr.startState.doc;
    const moveLine = (line: number, assoc: -1 | 1) => tr.state.doc.lineAt(tr.changes.mapPos(doc.line(Math.min(Math.max(line, 1), doc.lines)).from, assoc)).number;
    const window = sameLines ? value.window : { from: moveLine(value.window.from, -1), to: value.window.to >= doc.lines ? tr.state.doc.lines : moveLine(value.window.to, 1) };
    return { sweep: value.sweep, byLine: sameLines ? value.byLine : mapLines(value.byLine, tr), afterByLine: sameLines ? value.afterByLine : mapLines(value.afterByLine, tr), window, edited };
  },
});

/** 指定行のステージ状態を返す（本文・選択肢行は表示直前、コマンド行は実行直後の状態。未保持なら `null`）。 */
export function stageAt(info: SweepInfo, line: number): StageState | null {
  const page = info.byLine.get(line);
  if (page) return page.save.stage;
  const after = info.afterByLine.get(line);
  return after ? (info.sweep.stages[after.stage] ?? null) : null;
}

/**
 * 単一行の実行状態ビュー（変数マップと定義元情報を全体状態に展開したもの）。
 * `kind` は本文・選択肢行（`"page"`: そのページから再開可能なセーブデータ付き）またはコマンド実行直後（`"after"`: セーブなし）を表す。
 */
export type LineView = {
  stage: StageState;
  game: Record<string, Value>;
  temp: Record<string, Value>;
  assigned: Record<string, Origin>;
  choices: RouteStep[];
} & ({ kind: "page"; save: SaveData } | { kind: "after"; save: null });

export function lineView(sweep: Pick<Sweep, "base" | "runs">, state: LineState): Extract<LineView, { kind: "page" }> {
  const save = lineSave(sweep, state);
  return { kind: "page", save, stage: save.stage, game: save.game, temp: state.temp, assigned: lineAssigned(sweep, state), choices: lineChoices(sweep, state) };
}

export function afterView(sweep: Pick<Sweep, "base" | "runs" | "stages">, state: AfterState): LineView {
  return {
    kind: "after",
    save: null,
    stage: sweep.stages[state.stage]!,
    game: afterGame(sweep, state),
    temp: state.temp,
    assigned: lineAssigned(sweep, state),
    choices: lineChoices(sweep, state),
  };
}

/** 指定行が現在の到達ルート上で実行状態を持っているか返す（取得ウィンドウ外の場合は `null`）。 */
export function lineHasState(state: EditorState, line: number): boolean | null {
  const info = state.field(sweepField, false);
  if (!info || line < info.window.from || line > info.window.to) return null;
  return info.byLine.has(line) || info.afterByLine.has(line);
}

/** `line` 行以前で実行状態を持つ最も近い行とその状態を返す。 */
export function nearestState(state: EditorState, line: number): { line: number; state: LineView } | null {
  const info = state.field(sweepField, false);
  // 取得ウィンドウ外の行は再取得が完了するまで判定しない
  if (!info || line < info.window.from || line > info.window.to) return null;
  // 大半のケースでは直近の数十行以内に状態があるため、まず後方64行を下向き走査して O(1) で見つける
  let best: number | null = null;
  const floor = Math.max(info.window.from, line - 64);
  for (let l = line; l >= floor; l--) {
    if (info.byLine.has(l) || info.afterByLine.has(l)) {
      best = l;
      break;
    }
  }
  if (best === null && floor > info.window.from) {
    for (const l of info.byLine.keys()) if (l <= line && (best === null || l > best)) best = l;
    for (const l of info.afterByLine.keys()) if (l <= line && (best === null || l > best)) best = l;
  }
  if (best === null) return null;
  const page = info.byLine.get(best);
  return { line: best, state: page ? lineView(info.sweep, page) : afterView(info.sweep, info.afterByLine.get(best)!) };
}

// ---- ファイル全体のステージ持続トラック ----

/** `GET /sweep/stage` で取得したファイル全体の演出トラック情報（行番号は `sweep` と同様に現在のドキュメント編集へ追従させる）。 */
export interface TrackInfo {
  track: StageTrack;
  byLine: Map<number, StageMarks>;
}

export const setTrack = StateEffect.define<TrackInfo | null>();

export const trackField = StateField.define<TrackInfo | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTrack)) return e.value;
    if (!value || !tr.docChanged) return value;
    const byLine = mapLines(value.byLine, tr);
    return byLine === value.byLine ? value : { track: value.track, byLine };
  },
});

export function contextExtensions(ctx: ScriptContext): Extension {
  return [scriptContext.of(ctx), analysisField, sweepField, trackField];
}
