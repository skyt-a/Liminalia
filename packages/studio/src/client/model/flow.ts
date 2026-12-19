import { parseInline, parseLiteral, type CommandSpec, type Inline, type Literal } from "@liminalia/lang";
import { S } from "../strings.ts";
import { namedArgs, summarize, type ParsedCommand } from "./cues.ts";

/**
 * 1ページ（1本文行）内の演出タイムライン計算モデル。
 * ページ直前の演出コマンド群・本文の文字送り・クリック待ち・本文中のインラインコマンドを時間軸レーン（ms）に変換する。
 * 時刻 `0` はページ先頭コマンドの開始時点とし、クリック待ちは時間幅を持たない待機マーカーとして配置する。
 */

export interface FlowBlock {
  start: number;
  duration: number;
  label: string;
  /** このブロックの完了まで後続の進行を待機するか。 */
  wait: boolean;
  /** 対応するシナリオ上の行番号（1始まり）。 */
  line: number;
}

export interface FlowLane {
  name: string;
  blocks: FlowBlock[];
}

export interface FlowModel {
  /** ページ演出全体の総所要時間（ミリ秒）。 */
  total: number;
  text: { start: number; duration: number; text: string }[];
  clicks: number[];
  lanes: FlowLane[];
}

export interface FlowCommand extends ParsedCommand {
  line: number;
}

/** 文字送りの既定速度目安（1文字あたりのミリ秒）。 */
export const DEFAULT_PER_CHAR = 40;

const durationOf = (v: Literal | undefined): number | null => (v && v.kind === "duration" ? v.ms : null);

/** コマンドの所要時間を決定する引数名（`"time"` または `"fade"`）を返す（該当なしは `null`）。 */
export function durationParam(cmd: ParsedCommand, spec: CommandSpec | undefined): string | null {
  const args = namedArgs(cmd, spec);
  return ["time", "fade"].find((p) => args.has(p) || spec?.params[p]?.type.kind === "duration") ?? null;
}

/** コマンドの所要時間（ms）と完了待機フラグ（明示 `wait` 引数、なければコマンド仕様の `waits`）を算出する。 */
export function timing(cmd: ParsedCommand, spec: CommandSpec | undefined): { duration: number; wait: boolean } {
  const args = namedArgs(cmd, spec);
  if (cmd.name === "scene-change") {
    // @scene-change は暗転（fade-out）＋待機（hold）＋明転（fade-in）の合計時間とし、常に完了まで待機する
    const of = (name: string) => durationOf(args.get(name)) ?? (spec?.params[name]?.default ? (durationOf(parseLiteral(spec.params[name]!.default!)) ?? 0) : null);
    const time = of("time") ?? 0;
    return { duration: (of("fade-out") ?? time) + (of("hold") ?? 0) + (of("fade-in") ?? time), wait: true };
  }
  const param = durationParam(cmd, spec);
  let duration = 0;
  if (param) {
    duration = durationOf(args.get(param)) ?? (spec?.params[param]?.default ? (durationOf(parseLiteral(spec.params[param]!.default!)) ?? 0) : 0);
  }
  const given = spec?.params.wait ? args.get("wait") : undefined;
  const wait = given?.kind === "bool" ? given.value : (spec?.waits ?? false);
  return { duration, wait };
}

/** タイムライン上の表示レーン名を返す（同一対象のコマンドを同じ横レーンにまとめる）。 */
export function laneName(cmd: ParsedCommand, spec: CommandSpec | undefined): string {
  const args = namedArgs(cmd, spec);
  const c = S.cue;
  switch (cmd.name) {
    case "chara":
    case "chara-hide": {
      const who = args.get("who");
      return who?.kind === "string" ? who.value : S.lanes.ch;
    }
    case "chara-hide-all":
      return S.lanes.ch;
    case "bg":
    case "scene-change":
      return S.lanes.bg;
    case "bgm":
    case "stop-bgm":
      return S.lanes.bgm;
    case "se":
    case "stop-se":
      return S.lanes.se;
    case "voice":
    case "voice-auto":
    case "voice-auto-off":
    case "stop-voice":
    case "wait-voice":
      return S.lanes.voice;
    case "camera":
    case "reset-camera":
      return c.camera;
    case "mask":
    case "mask-off":
      return c.maskPair;
    case "window":
      return c.window;
    case "wait":
      return c.wait;
    default:
      return cmd.name;
  }
}

/** ページ直前の演出コマンド列 `before` と本文 `text`（話者名を除く）から1ページ分の演出フロータイムラインを算出する。 */
export function computeFlow(before: readonly FlowCommand[], text: string, line: number, specs: ReadonlyMap<string, CommandSpec>, perChar = DEFAULT_PER_CHAR): FlowModel {
  const lanes = new Map<string, FlowLane>();
  const add = (cmd: ParsedCommand, at: number, start: number): number => {
    const spec = specs.get(cmd.name);
    const { duration, wait } = timing(cmd, spec);
    const name = laneName(cmd, spec);
    let lane = lanes.get(name);
    if (!lane) lanes.set(name, (lane = { name, blocks: [] }));
    lane.blocks.push({ start, duration, label: summarize(cmd, spec).text, wait, line: at });
    return wait ? start + duration : start;
  };

  let t = 0;
  for (const cmd of before) t = add(cmd, cmd.line, t);

  const segments: FlowModel["text"] = [];
  const clicks: number[] = [];
  let run: { start: number; duration: number; text: string } | null = null;
  const flush = () => {
    if (run && run.text !== "") segments.push(run);
    run = null;
  };
  const walk = (nodes: Inline[], speed: number) => {
    for (const n of nodes) {
      switch (n.kind) {
        case "text":
        case "ruby": {
          const s = n.kind === "text" ? n.text : n.base;
          run ??= { start: t, duration: 0, text: "" };
          run.text += s;
          run.duration += [...s].length * speed;
          t += [...s].length * speed;
          break;
        }
        case "value":
          run ??= { start: t, duration: 0, text: "" };
          run.text += "…";
          run.duration += speed;
          t += speed;
          break;
        case "click":
          flush();
          clicks.push(t);
          break;
        case "br":
          break;
        case "command": {
          const before = t;
          t = add({ name: n.name, args: n.args }, line, t);
          if (t !== before) flush();
          break;
        }
        case "speed":
          walk(n.children, n.perChar);
          break;
        case "style":
        case "color":
        case "size":
        case "mark":
        case "fx":
        case "emphasis":
          walk(n.children, speed);
          break;
      }
    }
  };
  walk(parseInline(text).content, perChar);
  flush();

  let total = t;
  for (const lane of lanes.values()) for (const b of lane.blocks) total = Math.max(total, b.start + b.duration);
  return { total, text: segments, clicks, lanes: [...lanes.values()] };
}
