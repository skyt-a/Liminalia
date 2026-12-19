import { parse } from "@liminalia/lang";
import { buildProgram, createState, initialStage, type SaveData, type StageState, type Value } from "@liminalia/runtime";
import { afterGame, lineSave, type Sweep } from "./protocol.ts";
import { classifyLines } from "./lines.ts";

/**
 * 「ここからテストプレイ」機能向けに、指定行の直前状態を再現した再開用セーブデータを構築するロジック（UI・ファイル I/O 非依存）。
 *
 * プレイヤー URL の `?start=ファイル#ラベル&skip=N` は対象シーン先頭から初期状態（変数は初期値、背景・立ち絵・BGM なし）で開始して
 * N ページ早送りするだけのため、前シーンや他ファイルから引き継がれる演出状態や変数が失われる。
 * そこで、シナリオ先頭からルートに沿って静的評価した各行のスナップショット（`Sweep`）から対象行実行直前の状態を抽出し、
 * その行のコマンドから再開するセーブデータを構築する（タイムラインの途中再生と同じ仕組み）。
 *
 * - 台詞・地の文・`@choice` 行は、その行のページ再開用セーブデータをそのまま使用する
 * - その他のコマンド行は、同一ファイル内の近傍ページのセーブデータをベース（コールスタックやローカル変数の骨格）にし、実行位置を対象コマンドへ差し替え、
 *   ステージ状態とゲーム変数を直前のスナップショット行の状態（なければファイル突入時の状態）に設定する
 * - 選択肢項目や `@script` / `@html` 内の行が指定された場合はそのブロック先頭（`@choice` / `@script` 等）から、空行・コメント行は次の実行コマンドから開始する
 * - マクロ定義（`@define`）内部の行からは開始できないため null を返す
 */

export interface PlayStart {
  save: SaveData;
  /** 実際に再生を開始する行番号（空行・コメント指定時は次のコマンド行、選択肢項目指定時は `@choice` 行）。 */
  line: number;
  /**
   * ステージ・変数状態の取得元。
   * - line: 対象行自身のスナップショット（対象行に到達している）
   * - before: 対象行より手前にある直近のスナップショット行
   * - entry: ファイル突入時点の状態（手前にスナップショット行が存在しない、または取得範囲外にある場合）
   */
  basis: "line" | "before" | "entry";
}

/** 指定行に対応する実際の開始コマンド行番号を返す（選択肢や `@script` ブロック内部ならその開始行、開始不能な `@define` 内などは null）。 */
export function startLine(lines: readonly string[], speakers: readonly string[], line: number, table = classifyLines(lines, speakers)): number | null {
  let at = Math.min(Math.max(line, 1), lines.length);
  if (table[at - 1]?.inDefine) return null;
  while (at > 1 && (table[at - 1]?.kind === "option" || table[at - 1]?.kind === "script" || (table[at - 1]?.kind === "comment" && table[at - 2]?.kind === "option"))) at--;
  return at;
}

/** 指定行より手前で状態が記録されている最も近い行から、ステージ状態と全ゲーム変数を取得する（該当行がなければ null）。 */
function stateBefore(sweep: Pick<Sweep, "base" | "lines" | "after" | "stages">, line: number): { stage: StageState; game: Record<string, Value> } | null {
  let best = -1;
  for (const l of Object.keys(sweep.lines)) if (Number(l) < line && Number(l) > best) best = Number(l);
  for (const l of Object.keys(sweep.after)) if (Number(l) < line && Number(l) > best) best = Number(l);
  if (best < 0) return null;
  const page = sweep.lines[best];
  if (page) {
    const save = lineSave(sweep, page);
    return { stage: save.stage, game: save.game };
  }
  const after = sweep.after[best]!;
  const stage = sweep.stages[after.stage];
  return stage ? { stage, game: afterGame(sweep, after) } : null;
}

/**
 * シナリオテキスト `text` の `line` 行目からテストプレイを開始するためのセーブデータを構築する。
 * `sweep` には対象ファイルの行状態スナップショット（範囲絞り込み済みでもよいが、`line` より手前の状態保持行を含むこと）を渡す。
 * 実行可能な後続コマンドがない場合（ファイル末尾の空行など）や `@define` マクロ内の場合は null を返す。
 */
export function playStart(sweep: Pick<Sweep, "file" | "base" | "lines" | "after" | "stages">, text: string, speakers: readonly string[], line: number): PlayStart | null {
  const lines = text.split("\n");
  const from = startLine(lines, speakers, line);
  if (from === null) return null;
  const program = buildProgram(parse(text, sweep.file, { speakers }));
  const list = program.main.instructions;
  let index = list.findIndex((i) => i.line === from);
  if (index < 0) index = list.findIndex((i) => i.line >= from);
  if (index < 0) return null;
  const at = list[index]!.line;
  // 台詞・地の文・選択肢（@choice）行は、その行に記録されたページセーブデータをそのまま使う（現在地プレビューと同一）
  const own = sweep.lines[at];
  if (own) return { save: lineSave(sweep, own), line: at, basis: "line" };
  const beforeCommand = sweep.after[at]?.before;
  const exactStage = beforeCommand ? sweep.stages[beforeCommand.stage] : undefined;
  if (beforeCommand && exactStage) {
    const game = { ...sweep.base.game, ...beforeCommand.save.game };
    for (const key of beforeCommand.unset ?? []) delete game[key];
    return { save: { ...beforeCommand.save, game, stage: exactStage }, line: at, basis: "line" };
  }
  // コールスタック等の骨格として使う同一ファイル内のページを探す（対象行より後ろの最初のページ、なければ手前の最後のページ）
  const pages = Object.keys(sweep.lines)
    .map(Number)
    .filter((l) => sweep.lines[l]!.save.position.unit === sweep.file)
    .sort((a, b) => a - b);
  const frame = pages.find((l) => l > at) ?? pages.filter((l) => l < at).at(-1);
  const skeleton: SaveData = frame !== undefined ? lineSave(sweep, sweep.lines[frame]!) : createState(sweep.file);
  // ラベル自体は状態を変更しないため、ラベル通過直後の記録（sweep.after[at]）がそのシーンへのジャンプ合流時点の状態になる
  const label = list[index]!.op === "label" ? sweep.after[at] : undefined;
  const labelStage = label ? sweep.stages[label.stage] : undefined;
  const before = label && labelStage ? { stage: labelStage, game: afterGame(sweep, label) } : stateBefore(sweep, at);
  const save: SaveData = {
    ...structuredClone(skeleton),
    position: { unit: sweep.file, index },
    stage: structuredClone(before?.stage ?? sweep.base.stage ?? initialStage()),
    game: structuredClone(before?.game ?? sweep.base.game),
    ...(sweep.base.temp ? { temp: structuredClone(sweep.base.temp) } : {}),
    ...(sweep.base.system ? { system: structuredClone(sweep.base.system) } : {}),
  };
  return { save, line: at, basis: label || sweep.after[at] ? "line" : before ? "before" : "entry" };
}

/** 初回の状態取得で指定行の前後に確保する行幅。手前の状態保持行がこの範囲内に見つからなければファイル先頭から再取得する。 */
export const PLAY_MARGIN = 400;

/** 行状態スナップショット（Sweep）の取得インターフェース（開発サーバーの `GET /sweep`・`GET /sweep/reach`、または VS Code 拡張のローカル計算）。 */
export interface PlaySweeps {
  sweep(file: string, range: { from: number; to: number }): Promise<Pick<Sweep, "file" | "base" | "lines" | "after" | "stages">>;
  /** 指定行へ到達するルートを探索して Sweep を再構築する（現在のルートで未到達の場合に使用。到達ルートが見つからなければ `sweep: null`）。 */
  reach(file: string, line: number, range: { from: number; to: number }): Promise<{ sweep: Pick<Sweep, "file" | "base" | "lines" | "after" | "stages"> | null }>;
}

/**
 * Sweep を取得しながら `text` の `line` 行目から開始するテストプレイ用セーブデータを構築する（Studio と VS Code 拡張の「ここからテストプレイ」で共用）。
 * 現在のルートで到達しない行は到達ルートを探索して再構築し（`note.searching` を通知）、どのルートからも到達できない場合は手前行の状態から開始する（`note.noRoute` を通知）。
 * `@define` マクロ内など開始不能な行は null を返す。
 */
export async function findPlayStart(sweeps: PlaySweeps, file: string, text: string, speakers: readonly string[], line: number, note: { searching?(line: number): void; noRoute?(line: number): void } = {}): Promise<PlayStart | null> {
  let range = { from: Math.max(1, line - PLAY_MARGIN), to: line + PLAY_MARGIN };
  let sweep = await sweeps.sweep(file, range);
  let start = playStart(sweep, text, speakers, line);
  if (start?.basis === "entry" && range.from > 1) {
    // 手前の状態保持行が初回取得範囲より前にある可能性があるため、ファイル先頭（1 行目）から再取得する
    range = { from: 1, to: range.to };
    sweep = await sweeps.sweep(file, range);
    start = playStart(sweep, text, speakers, line);
  }
  if (start && !(start.line in sweep.lines || start.line in sweep.after)) {
    // 現在の選択ルートでは通過しない分岐行（@if の別分岐や他ファイルの変数条件で分岐する先）のため、到達ルートを探索する
    note.searching?.(start.line);
    const r = await sweeps.reach(file, start.line, range);
    if (r.sweep) start = playStart(r.sweep, text, speakers, line);
    else note.noRoute?.(start.line);
  }
  return start;
}
