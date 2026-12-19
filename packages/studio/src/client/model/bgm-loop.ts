import type { Argument, CommandSpec, Script, Statement } from "@liminalia/lang";
import type { LineEdit } from "./line-edits.ts";
import { rewriteCommandLine } from "./rewrite.ts";

/**
 * BGM ループポイント編集の計算モデル（UI 非依存）。シナリオ内の `@bgm` 行の抽出、ループ開始・終了位置のクランプ、コマンド引数書き換え、
 * ループ再生位置計算、および波形ピーク集計を担う。時刻はすべて秒単位で扱い、`@bgm` 引数にはミリ秒精度の `12.5s` 形式で書き出す。
 */

/** ループ区間の開始秒と終了秒。 */
export interface LoopMarks {
  start: number;
  end: number;
}

/** 指定 BGM を再生するシナリオ行情報（`start` / `end` は明示指定秒、`isExpr` は式指定のため静的に秒数を読み取れない行）。 */
export interface BgmLine {
  file: string;
  line: number;
  text: string;
  start: number | null;
  end: number | null;
  isExpr: boolean;
}

/** ループ開始と終了の間に確保する最小間隔（秒。極端なゼロ長ループを防ぐ）。 */
export const MIN_LOOP_SECONDS = 0.05;

function seconds(arg: Argument | undefined): { value: number | null; expr: boolean } {
  if (!arg) return { value: null, expr: false };
  const v = arg.value;
  if (v.kind === "duration") return { value: v.ms / 1000, expr: false };
  if (v.kind === "number") return { value: v.value / 1000, expr: false };
  return { value: null, expr: v.kind === "expr" };
}

/**
 * シナリオ内から指定パス `path` をリテラル指定で再生する `@bgm` 行をすべて抽出する
 * （`loop=false` のワンショット再生行はループポイント対象外のため除外）。
 */
export function bgmLines(script: Script, text: string, path: string): BgmLine[] {
  const lines = text.split("\n");
  const out: BgmLine[] = [];
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "command" && s.name === "bgm") {
        const file = s.args.find((a) => a.key === "file") ?? s.args.find((a) => a.key === null);
        if (file?.value.kind !== "string" || file.value.value !== path) continue;
        const loop = s.args.find((a) => a.key === "loop");
        if (loop?.value.kind === "bool" && !loop.value.value) continue;
        const start = seconds(s.args.find((a) => a.key === "loop-start"));
        const end = seconds(s.args.find((a) => a.key === "loop-end"));
        out.push({ file: script.file, line: s.line, text: lines[s.line - 1] ?? "", start: start.value, end: end.value, isExpr: start.expr || end.expr });
      } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  return out;
}

/** 複数の `@bgm` 行の間でループ位置指定が食い違っているか判定する（式指定の行が含まれる場合も不一致とみなす）。 */
export function loopValuesDiffer(lines: readonly BgmLine[]): boolean {
  if (lines.some((l) => l.isExpr)) return true;
  const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 0.0005);
  return lines.some((l) => !same(l.start, lines[0]!.start) || !same(l.end, lines[0]!.end));
}

/** ループ開始・終了位置を曲長 `[0, duration]` と最小ループ間隔内にクランプする（ドラッグした側 `moved` を基準に補正）。 */
export function clampMarks(marks: LoopMarks, duration: number, moved: "start" | "end" = "end"): LoopMarks {
  const gap = Math.min(MIN_LOOP_SECONDS, duration);
  if (moved === "start") {
    const end = Math.min(Math.max(marks.end, gap), duration);
    return { start: Math.max(0, Math.min(marks.start, end - gap)), end };
  }
  const start = Math.max(0, Math.min(marks.start, duration - gap));
  return { start, end: Math.min(duration, Math.max(marks.end, start + gap)) };
}

/** 引数省略時の既定ループ範囲を返す（音声ファイルの埋め込みループタグがあれば優先し、なければ `0`〜曲末尾）。 */
export function defaultMarks(tags: { start?: number; end?: number } | null, duration: number): LoopMarks {
  return { start: tags?.start ?? 0, end: tags?.end ?? duration };
}

/** エディタ表示時の初期ループ範囲を決定する（シナリオ先頭参照行の指定値を優先し、未指定なら既定ループ範囲）。 */
export function initialMarks(lines: readonly BgmLine[], tags: { start?: number; end?: number } | null, duration: number): LoopMarks {
  const d = defaultMarks(tags, duration);
  const written = lines.find((l) => l.start !== null || l.end !== null);
  return clampMarks({ start: written?.start ?? d.start, end: written?.end ?? d.end }, duration);
}

/** 秒数を `@bgm` 引数用の文字列（ミリ秒精度、末尾ゼロ省略の `12.5s` 形式）にフォーマットする。 */
export function formatLoopSeconds(sec: number): string {
  const ms = Math.round(sec * 1000);
  return `${ms % 1000 === 0 ? ms / 1000 : (ms / 1000).toFixed(3).replace(/0+$/, "")}s`;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.0005;

/**
 * 新しいループ位置を各 `@bgm` 行へ反映するための編集リストを生成する（実際に値が変わる行のみ出力し、既定値と一致する引数は削除）。
 * 式指定の引数がある行もリテラル値で上書きする（呼び出し側で事前確認ダイアログを表示）。
 */
export function loopEdits(lines: readonly BgmLine[], marks: LoopMarks, defaults: LoopMarks, spec: CommandSpec): (LineEdit & { file: string })[] {
  const startGone = near(marks.start, defaults.start);
  const endGone = near(marks.end, defaults.end);
  const start = startGone ? null : formatLoopSeconds(marks.start);
  const end = endGone ? null : formatLoopSeconds(marks.end);
  const same = (now: number | null, gone: boolean, want: number) => (gone ? now === null : now !== null && near(now, want));
  const out: (LineEdit & { file: string })[] = [];
  for (const l of lines) {
    // 変更前後でループ開始・終了の実効値が変わらない行はテキストを書き換えない
    if (!l.isExpr && same(l.start, startGone, marks.start) && same(l.end, endGone, marks.end)) continue;
    out.push({ file: l.file, from: l.line, to: l.line, expect: l.text, text: rewriteCommandLine(l.text, spec, { "loop-start": start, "loop-end": end }) });
  }
  return out;
}

/** 再生開始オフセットと経過秒数から、ループ折り返しを考慮した現在の曲内再生位置（秒）を算出する（`AudioBufferSourceNode` と同一挙動）。 */
export function loopPosition(offset: number, elapsed: number, marks: LoopMarks): number {
  const at = offset + elapsed;
  if (at < marks.end) return at;
  const length = marks.end - marks.start;
  return length > 0 ? marks.start + ((at - marks.start) % length) : marks.start;
}

/** 試聴開始オフセットを補正する（ループ終了点より後ろから再生すると折り返さず末尾まで流れてしまうためループ開始点へ戻す）。 */
export function playOffset(at: number, marks: LoopMarks): number {
  return at >= marks.end ? marks.start : Math.max(0, at);
}

/** 秒数を `"1:23.45"` 形式のタイムコード文字列に整形する。 */
export function formatClock(sec: number): string {
  const whole = Math.max(0, sec);
  const m = Math.floor(whole / 60);
  return `${m}:${(whole - m * 60).toFixed(2).padStart(5, "0")}`;
}

/** 波形描画用に全チャンネルを横断して `buckets` 区間ごとの最小・最大振幅ピークを算出する（長尺音源でも高速なよう区間内を間引いて走査）。 */
export function computePeaks(channels: readonly Float32Array[], buckets: number): { min: Float32Array; max: Float32Array } {
  const min = new Float32Array(buckets);
  const max = new Float32Array(buckets);
  const length = channels[0]?.length ?? 0;
  if (length === 0 || buckets <= 0) return { min, max };
  const size = length / buckets;
  const step = Math.max(1, Math.floor(size / 256));
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * size);
    const to = Math.max(from + 1, Math.floor((b + 1) * size));
    let lo = 0;
    let hi = 0;
    for (const data of channels) {
      for (let i = from; i < to && i < length; i += step) {
        const v = data[i]!;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    min[b] = lo;
    max[b] = hi;
  }
  return { min, max };
}
