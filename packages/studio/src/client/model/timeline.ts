import { parse, type CommandSpec } from "@liminalia/lang";
import { buildProgram } from "@liminalia/runtime";
import { parseCommandLine, type CueGroup } from "./cues.ts";
import { computeFlow, DEFAULT_PER_CHAR, durationParam, timing, type FlowCommand, type FlowModel } from "./flow.ts";
import { isText, textContent, type LineInfo } from "./lines.ts";
import { rewriteCommandLine } from "./rewrite.ts";

/**
 * 演出タイムラインパネルのデータモデルとバーのドラッグ編集処理。
 * 1 ページ（本文 1 行）の演出は、直前に連続する演出コマンド群（cueGroups）および本文中のインラインコマンドで構成される。
 * 所要時間は fade / time パラメータ、開始オフセットは直前の @wait、完了待機有無は wait パラメータ（未指定時は仕様の既定値）で決まり、
 * タイムライン上の操作はすべて対応する .lim のコマンド行テキストへの書き換えとして反映する。
 */

/** ドラッグ操作時の時間スナップ単位（ミリ秒）。 */
export const TIMELINE_SNAP = 50;

/** タイムラインバーの編集可能属性（本文内のインラインコマンドは編集対象外のため null）。 */
export interface BlockEdit {
  /** 所要時間を表すパラメータ名（fade または time、時間を持たないコマンドは null）。 */
  param: string | null;
  /** wait パラメータをサポートするか（待機あり／なしのトグル可否）。 */
  canWait: boolean;
  /** 開始時刻を前方（早める方向）へシフト可能な最大量（直前の @wait のミリ秒、無ければ 0）。 */
  earlier: number;
}

export interface TimelineModel {
  span?: number[];
  /** 対象の本文行番号。 */
  page: number;
  /** その本文ページの直前に属する演出コマンド行番号リスト。 */
  lines: number[];
  flow: FlowModel;
  /** 行番号 → 編集可能属性のマップ（直前の演出コマンド行のみ登録）。 */
  edits: Map<number, BlockEdit>;
}

/** カーソル行に対応するタイムライン対象ページ行番号を返す（本文行ならその行、直前の演出コマンド行なら後続の本文行、該当なしは null）。 */
export function pageAt(table: readonly LineInfo[], groups: readonly CueGroup[], cursor: number): number | null {
  const info = table[cursor - 1];
  if (isText(info)) return cursor;
  if (info?.kind === "command") return groups.find((g) => g.lines.includes(cursor))?.host ?? null;
  return null;
}

/** ファイル内の全本文ページ行番号を先頭から順に列挙する。 */
export function pageLines(table: readonly LineInfo[]): number[] {
  const out: number[] = [];
  table.forEach((info, i) => {
    if (isText(info) && !info.inDefine) out.push(i + 1);
  });
  return out;
}

/** @wait 行の待機時間（ミリ秒）を返す（式指定等で静的に解決できない場合は null）。 */
function waitMs(line: string): number | null {
  const cmd = parseCommandLine(line);
  if (!cmd || cmd.name !== "wait") return null;
  const first = cmd.args.find((a) => a.key === "time") ?? cmd.args.find((a) => a.key === null);
  return first?.value.kind === "duration" ? first.value.ms : null;
}

/** 指定ページのタイムラインモデルを構築する。spec はそのファイルで有効なコマンド仕様（@define マクロを含む）を引く関数。 */
export function timelineModel(lines: readonly string[], table: readonly LineInfo[], groups: readonly CueGroup[], page: number, spec: (name: string) => CommandSpec | undefined, perChar = DEFAULT_PER_CHAR): TimelineModel {
  const group = groups.find((g) => g.host === page);
  const before: FlowCommand[] = (group?.lines ?? []).flatMap((l) => {
    const cmd = parseCommandLine(lines[l - 1]!);
    return cmd ? [{ ...cmd, line: l }] : [];
  });
  const specs = new Map<string, CommandSpec>();
  for (const c of before) {
    const s = spec(c.name);
    if (s) specs.set(c.name, s);
  }
  const { text } = textContent(lines[page - 1]!, table[page - 1]!);
  for (const name of inlineNames(text)) {
    const s = spec(name);
    if (s) specs.set(name, s);
  }
  const flow = computeFlow(before, text, page, specs, perChar);
  const edits = new Map<number, BlockEdit>();
  before.forEach((cmd, i) => {
    const s = specs.get(cmd.name);
    if (!s) return;
    const prev = i > 0 ? before[i - 1]! : null;
    const wait = prev && prev.name === "wait" ? waitMs(lines[prev.line - 1]!) : null;
    edits.set(cmd.line, { param: durationParam(cmd, s), canWait: !!s.params.wait, earlier: wait ?? 0 });
  });
  return { page, lines: before.map((c) => c.line), flow, edits };
}

/** 本文テキスト内のインラインコマンド（`{@name …}`）のコマンド名一覧を抽出する。 */
function inlineNames(text: string): string[] {
  return [...text.matchAll(/\{@([a-z][a-z0-9-]*)/g)].map((m) => m[1]!);
}

/** ミリ秒数値を .lim の時間リテラル（1000 の倍数は `Ns`、それ以外は `Nms`）にフォーマットする。 */
export function formatMs(ms: number): string {
  const n = Math.max(0, Math.round(ms));
  return n > 0 && n % 1000 === 0 ? `${n / 1000}s` : `${n}ms`;
}

/** ミリ秒数値を指定ステップ単位に丸める。 */
export function snapMs(ms: number, step = TIMELINE_SNAP): number {
  return Math.round(ms / step) * step;
}

/** コマンド行の所要時間パラメータを書き換えた行文字列を返す（時間パラメータを持たないコマンドは null、既定値と一致する場合はパラメータを省略）。 */
export function setDuration(line: string, spec: CommandSpec, ms: number): string | null {
  const cmd = parseCommandLine(line);
  if (!cmd) return null;
  const param = durationParam(cmd, spec);
  if (!param) return null;
  return rewriteCommandLine(line, spec, { [param]: formatMs(ms) });
}

/** コマンド行の wait パラメータを書き換えた行文字列を返す（仕様の既定値と一致する場合はパラメータを省略）。 */
export function setWait(line: string, spec: CommandSpec, wait: boolean): string {
  return rewriteCommandLine(line, spec, { wait: String(wait) });
}

/** コマンド行が演出完了を待機する設定か判定する（明示された wait パラメータまたはコマンド仕様の既定値）。 */
export function waitsOf(line: string, spec: CommandSpec | undefined): boolean {
  const cmd = parseCommandLine(line);
  return cmd ? timing(cmd, spec).wait : false;
}

/**
 * 指定コマンド行の開始タイミングを delta ミリ秒前後させる。直前の演出コマンドが @wait であればその時間を増減し（0 以下になれば @wait 行を削除）、
 * @wait が無ければ後方シフト（delta > 0）時のみ直前に @wait 行を新規挿入する（後続コマンドの開始も .lim の実行順序どおり連動してシフトする）。
 * 更新後の全行配列と対象コマンドの新しい行番号（1 始まり）を返し、移動不能な場合は null を返す。
 */
export function shiftStart(lines: readonly string[], group: readonly number[], line: number, delta: number, waitSpec: CommandSpec): { lines: string[]; line: number } | null {
  const at = group.indexOf(line);
  if (at < 0 || delta === 0) return null;
  const out = [...lines];
  const prev = at > 0 ? group[at - 1]! : null;
  const old = prev !== null ? waitMs(lines[prev - 1]!) : null;
  if (prev !== null && old !== null) {
    const next = Math.round(old + delta);
    if (next <= 0) {
      out.splice(prev - 1, 1);
      return { lines: out, line: line - 1 };
    }
    out[prev - 1] = rewriteCommandLine(lines[prev - 1]!, waitSpec, { time: formatMs(next) });
    return { lines: out, line };
  }
  if (delta < 0) return null;
  const indent = /^[ \t]*/.exec(lines[line - 1]!)![0];
  out.splice(line - 1, 0, `${indent}@wait ${formatMs(delta)}`);
  return { lines: out, line: line + 1 };
}

/**
 * ページ演出を先頭からプレビュー再生する際の開始インデックス（メイン実行ユニット内の instructions 配列添字）を返す。
 * プレイヤー側と同じ保存済みテキストをコンパイルして該当行の実行ステップ位置を特定する（見つからなければ -1）。
 */
export function instructionIndex(text: string, file: string, speakers: readonly string[], line: number): number {
  const program = buildProgram(parse(text, file, { speakers }));
  return program.main.instructions.findIndex((i) => i.line === line);
}

export const TIMELINE_PAGE_HOLD = 700;

/** 同一実行パス上に連続する複数ページを単一の時間軸に連結したシーンタイムラインを構築する（分岐を含む場合はカーソル位置を通る経路を表示）。 */
export function sceneTimeline(lines: readonly string[], table: readonly LineInfo[], groups: readonly CueGroup[], page: number, spec: (name: string) => CommandSpec | undefined, speed: (line: number) => number): TimelineModel {
  const cut = (row: LineInfo) => row.kind === "label" || row.kind === "option" || row.kind === "script" || (row.kind === "flow" && row.name !== "set" && row.name !== "let");
  let first = page - 1;
  let end = page;
  while (first > 0 && !cut(table[first - 1]!)) first--;
  while (end < table.length && !cut(table[end]!)) end++;
  const span = pageLines(table).filter((line) => line > first && line <= end);
  if (span.length < 2) return timelineModel(lines, table, groups, page, spec, speed(page));
  const result: TimelineModel = { page, span, lines: [], flow: { total: 0, text: [], clicks: [], lanes: [] }, edits: new Map() };
  const lanes = new Map<string, FlowModel["lanes"][number]>();
  for (const line of span) {
    const m = timelineModel(lines, table, groups, line, spec, speed(line));
    const offset = result.flow.total;
    for (const lane of m.flow.lanes) {
      let into = lanes.get(lane.name);
      if (!into) lanes.set(lane.name, (into = { name: lane.name, blocks: [] }));
      for (const block of lane.blocks) into.blocks.push({ ...block, start: block.start + offset });
    }
    for (const entry of m.edits) result.edits.set(...entry);
    result.lines.push(...m.lines);
    result.flow.text.push(...m.flow.text.map((item) => ({ ...item, start: item.start + offset })));
    result.flow.clicks.push(...m.flow.clicks.map((time) => time + offset));
    result.flow.total += m.flow.total;
    if (line !== span.at(-1)) {
      result.flow.clicks.push(result.flow.total);
      result.flow.total += TIMELINE_PAGE_HOLD;
    }
  }
  result.flow.lanes = [...lanes.values()];
  return result;
}
