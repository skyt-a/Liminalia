import type { StageMarks } from "../../protocol.ts";
import { assetName, namedArgs, parseCommandLine, type ParsedCommand } from "./cues.ts";
import { isText, type LineInfo } from "./lines.ts";
import type { CommandSpec } from "@liminalia/lang";

/**
 * 持続演出トラックの区間計算モデル。各本文・選択肢行におけるステージ状態（`GET /sweep/stage`）から、背景・BGM・ループ SE・立ち絵が
 * 何行目から何行目まで継続しているかを算出する。ステージ状態スナップショットは本文・選択肢行にのみ存在するため、
 * 区間の開始端と終了端はその間にある実際の演出コマンド行（`@bg`・`@stop-bgm` など）まで伸縮して正確な行範囲にする。
 */

export type LaneKind = "bg" | "bgm" | "se" | "ch";

export interface Segment {
  /** 区間の開始行・終了行（1始まり・両端を含む）。 */
  from: number;
  to: number;
  /** レーン上に表示する短いラベル（背景・音声はファイル名、立ち絵はキャスト名）。 */
  label: string;
  /** 区間の識別値（背景・音声は素材パス、立ち絵はキャスト名）。 */
  value: string;
  /** 前ファイルまたは取得範囲より手前から継続して入ってきた区間か。 */
  openStart: boolean;
  /** ファイル末尾（次ファイル）へ終了せず継続していく区間か。 */
  openEnd: boolean;
  /** フェードアウト指定付きで終了する区間か。 */
  fadeOut: boolean;
  /** 同一区間内でのサブ状態切り替え位置リスト（立ち絵の表情差分変更など）。 */
  ticks: { line: number; label: string }[];
}

export interface Lane {
  id: string;
  kind: LaneKind;
  /** レーン識別キー（立ち絵はキャスト名、ループ SE はチャンネル名、背景・BGM は空文字）。 */
  key: string;
  segments: Segment[];
}

export interface BandModel {
  lanes: Lane[];
  /** 本文・選択肢行でありながら実行状態が存在しない（スイープ実行で到達しなかった）未到達行番号リスト。 */
  unreached: number[];
}

export interface BandInput {
  lines: readonly string[];
  table: readonly LineInfo[];
  /** 1始まりの行番号 → その行の持続ステージ状態のマップ（`StageState` をそのまま渡すことも可能）。 */
  states: ReadonlyMap<number, StageMarks>;
  specs: ReadonlyMap<string, CommandSpec>;
  /** 状態を取得済みの行範囲（両端を含む。範囲外の行は未判定として扱い、省略時はファイル全体）。 */
  window?: { from: number; to: number };
}

/** レーン種別ごとの状態値抽出および開始・終了コマンド判定ルール。 */
interface LaneRule {
  value(stage: StageMarks): string | null;
  /** そのコマンドが新しい演出区間を開始しうるか判定する。 */
  starts(cmd: ParsedCommand, args: ReadonlyMap<string, unknown>): boolean;
  /** そのコマンドが現在の演出区間を終了または別値へ切り替えうるか判定する。 */
  ends(cmd: ParsedCommand, args: ReadonlyMap<string, unknown>): boolean;
  label(value: string): string;
  /** 区間内のサブ状態ラベル（立ち絵の現在の表情差分名など）を返す。 */
  detail?(stage: StageMarks): string | null;
}

const argStr = (args: ReadonlyMap<string, unknown>, name: string, fallback: string): string => {
  const v = args.get(name) as { kind: string; value?: unknown } | undefined;
  return v && v.kind !== "expr" && v.value !== undefined ? String(v.value) : fallback;
};

function rules(defines: ReadonlySet<string>, channels: readonly string[], cast: readonly string[]): { id: string; kind: LaneKind; key: string; rule: LaneRule }[] {
  const isDefine = (c: ParsedCommand) => defines.has(c.name);
  const out: { id: string; kind: LaneKind; key: string; rule: LaneRule }[] = [
    {
      id: "bg",
      kind: "bg",
      key: "",
      rule: {
        value: (s) => s.background,
        starts: (c) => c.name === "bg" || c.name === "scene-change" || isDefine(c),
        ends: (c) => c.name === "bg" || c.name === "scene-change" || isDefine(c),
        label: assetName,
      },
    },
    {
      id: "bgm",
      kind: "bgm",
      key: "",
      rule: {
        value: (s) => s.bgm?.file ?? null,
        starts: (c) => c.name === "bgm" || isDefine(c),
        ends: (c) => c.name === "bgm" || c.name === "stop-bgm" || isDefine(c),
        label: assetName,
      },
    },
  ];
  for (const ch of channels) {
    out.push({
      id: `se:${ch}`,
      kind: "se",
      key: ch,
      rule: {
        value: (s) => s.loopingSe[ch]?.file ?? null,
        starts: (c, a) => (c.name === "se" && argStr(a, "channel", "0") === ch) || isDefine(c),
        ends: (c, a) => ((c.name === "se" || c.name === "stop-se") && argStr(a, "channel", "0") === ch) || isDefine(c),
        label: assetName,
      },
    });
  }
  for (const who of cast) {
    out.push({
      id: `ch:${who}`,
      kind: "ch",
      key: who,
      rule: {
        value: (s) => (s.sprites[who] ? who : null),
        starts: (c, a) => (c.name === "chara" && argStr(a, "who", "") === who) || isDefine(c),
        ends: (c, a) => ((c.name === "chara-hide" || c.name === "chara") && argStr(a, "who", "") === who) || c.name === "chara-hide-all" || c.name === "scene-change" || isDefine(c),
        label: (v) => v,
        detail: (s) => {
          const sp = s.sprites[who];
          return sp ? `${sp.variant}${sp.appearance ? `/${sp.appearance}` : ""}@${sp.at}${sp.flip ? "~" : ""}` : null;
        },
      },
    });
  }
  return out;
}

/** シナリオ行とステージ状態マップから全演出レーンの継続区間と未到達行を算出する。 */
export function computeBands(input: BandInput): BandModel {
  const { lines, table, states, specs } = input;
  const total = lines.length;
  const lo = Math.max(1, input.window?.from ?? 1);
  const hi = Math.min(total, input.window?.to ?? total);
  const textLines: number[] = [];
  const defines = new Set<string>();
  for (let i = 0; i < table.length; i++) {
    const info = table[i]!;
    if (i + 1 >= lo && i + 1 <= hi && (isText(info) || info.kind === "option" || (info.kind === "flow" && info.name === "choice"))) {
      if (isText(info) || states.has(i + 1)) textLines.push(i + 1);
    }
    if (info.kind === "flow" && info.name === "define") {
      const m = /@define\s+([a-z][a-z0-9-]*)/.exec(lines[i]!);
      if (m) defines.add(m[1]!);
    }
  }
  const unreached = textLines.filter((l) => !states.has(l) && isText(table[l - 1]));

  // このファイル内に登場するループ SE チャンネル名と立ち絵キャスト名を出現順に収集する
  const channels: string[] = [];
  const cast: string[] = [];
  for (const l of textLines) {
    const s = states.get(l);
    if (!s) continue;
    for (const ch of Object.keys(s.loopingSe)) if (!channels.includes(ch)) channels.push(ch);
    for (const who of Object.keys(s.sprites)) if (!cast.includes(who)) cast.push(who);
  }

  // キー入力ごとの再計算負荷を抑えるため、コマンド行の引数パースは必要になった行だけ遅延実行してキャッシュする
  const parsed = new Map<number, { cmd: ParsedCommand; args: Map<string, unknown> } | null>();
  const command = (line: number) => {
    let p = parsed.get(line);
    if (p === undefined) {
      const info = table[line - 1];
      const cmd = info && info.kind === "command" ? parseCommandLine(lines[line - 1]!) : null;
      p = cmd ? { cmd, args: namedArgs(cmd, specs.get(cmd.name)) } : null;
      parsed.set(line, p);
    }
    return p;
  };
  /** 開区間 `(after, before)` 内で条件 `test` に一致するコマンド行を探す（`last: true` なら最も後ろの行）。 */
  const find = (after: number, before: number, test: (c: ParsedCommand, a: Map<string, unknown>) => boolean, last: boolean): number | null => {
    let found: number | null = null;
    for (let l = after + 1; l < before; l++) {
      const p = command(l);
      if (p && test(p.cmd, p.args)) {
        if (!last) return l;
        found = l;
      }
    }
    return found;
  };
  const hasFade = (line: number): boolean => {
    const p = command(line);
    const f = (p?.args.get("time") ?? p?.args.get("fade")) as { kind: string; ms?: number } | undefined;
    return !!f && f.kind === "duration" && (f.ms ?? 0) > 0;
  };

  const lanes: Lane[] = [];
  for (const { id, kind, key, rule } of rules(defines, channels, cast)) {
    const segments: Segment[] = [];
    let open: (Segment & { detail: string | null; lastLine: number }) | null = null;
    let prev = 0;
    let prevReached = false;
    const firstReached = textLines.find((l) => states.has(l)) ?? 0;
    // 取得ウィンドウの先頭から探索を開始する（ウィンドウより手前のコマンド行は参照しない）
    prev = lo - 1;
    const closeAt = (to: number, fade: boolean, openEnd: boolean) => {
      if (!open) return;
      const { detail: _d, lastLine: _l, ...seg } = open;
      segments.push({ ...seg, to, fadeOut: fade, openEnd });
      open = null;
    };
    for (const line of textLines) {
      const stage = states.get(line);
      if (!stage) {
        // 実行状態が欠落している未到達行に遭遇した時点で進行中の区間を閉じる
        if (open) closeAt(open.lastLine, false, false);
        prev = line;
        prevReached = false;
        continue;
      }
      const value = rule.value(stage);
      if (open && value === open.value) {
        const detail = rule.detail?.(stage) ?? null;
        if (detail !== open.detail) {
          const at = find(prev, line, rule.starts, true) ?? prev;
          open.ticks.push({ line: at, label: detail ?? "" });
          open.detail = detail;
        }
        open.lastLine = line;
      } else {
        const start: number | null = value !== null ? find(prev, line, rule.starts, true) : null;
        if (open) {
          const end = find(prev, line, rule.ends, false);
          // 次の区間が同じコマンド行から始まる場合は、区間が重ならないよう直前の行を終端にする
          const to = end === null ? open.lastLine : start !== null && end >= start ? start - 1 : end;
          closeAt(Math.max(to, open.lastLine), end !== null && to === end && hasFade(end), false);
        }
        if (value !== null) {
          open = {
            from: start ?? line,
            to: line,
            label: rule.label(value),
            openStart: start === null && line === firstReached,
            openEnd: false,
            fadeOut: false,
            ticks: [],
            value,
            detail: rule.detail?.(stage) ?? null,
            lastLine: line,
          };
        }
      }
      prev = line;
      prevReached = true;
    }
    if (open) {
      const end = find(prev, hi + 1, rule.ends, false);
      const last = open as Segment & { lastLine: number };
      if (end !== null) closeAt(end, hasFade(end), false);
      else closeAt(prevReached ? hi : last.lastLine, false, prevReached);
    }
    if (segments.length > 0) lanes.push({ id, kind, key, segments });
  }
  return { lanes, unreached };
}

/** 区間内で指定行 `line` の現在の見た目を決定した起点行（区間開始行、または `line` 以前の直近の差分切替行）を返す。 */
export function segmentOrigin(seg: Pick<Segment, "from" | "ticks">, line: number): number {
  return Math.max(seg.from, ...seg.ticks.filter((t) => t.line <= line).map((t) => t.line));
}

/**
 * 指定行で表示中の背景（`kind = "bg"`）または立ち絵（`kind = "ch"`, `key = キャスト名`）の起点行と値をレーン情報から逆引きする。
 * 前ファイルからの引き継ぎやマクロ内コマンドで開始された場合は、その区間の先頭本文行が起点行として返る。
 */
export function stageOriginAt(lanes: readonly Lane[], line: number, kind: "bg" | "ch", key = ""): { line: number; value: string } | null {
  const seg = lanes.find((l) => l.kind === kind && l.key === key)?.segments.find((x) => x.from <= line && line <= x.to);
  return seg ? { line: segmentOrigin(seg, line), value: seg.value } : null;
}

/** 指定行（1始まり）におけるレーン上の区間位置情報。 */
export interface BandMark {
  segment: Segment;
  start: boolean;
  end: boolean;
  tick: string | null;
}

/** 指定行がレーン内のどの区間に属するかを二分探索で求める（区間外なら `null`）。 */
export function markAt(lane: Lane, line: number): BandMark | null {
  const segs = lane.segments;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segs[mid]!;
    if (line < s.from) hi = mid - 1;
    else if (line > s.to) lo = mid + 1;
    else {
      const tick = s.ticks.find((t) => t.line === line);
      return { segment: s, start: line === s.from, end: line === s.to, tick: tick ? tick.label : null };
    }
  }
  return null;
}
