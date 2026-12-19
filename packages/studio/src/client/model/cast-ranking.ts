import { castForSpeaker, normalizeBooleanArgs, parseArgs, type CastEntry, type CommandSpec } from "@liminalia/lang";
import type { LineInfo } from "./lines.ts";
import { walkScene } from "./speaker-ranking.ts";

/** カーソル行からの近傍探索範囲（前方行数と後方行数）。 */
export const CAST_NEAR_BEFORE = 40;
export const CAST_NEAR_AFTER = 15;
/** 後方行に対する距離重み係数（同じ行数差なら前方行を優先し、後方行は2倍遠いものとして扱う）。 */
const AFTER_WEIGHT = 2;

/** コマンド行が参照しているキャスト ID を返す（`cast` 型引数を持たないコマンドや未登録キャスト名の場合は `null`）。 */
export function castOfCommand(text: string, name: string, spec: CommandSpec | undefined, cast: Readonly<Record<string, CastEntry>>): string | null {
  if (!spec) return null;
  const param = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "cast");
  if (!param) return null;
  const at = text.indexOf(`@${name}`);
  if (at < 0) return null;
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, parseArgs(text.slice(at + name.length + 1), 1).args)) {
    const key = a.key ?? spec.positional[position++];
    if (key === param && a.value.kind === "string") return a.value.value in cast ? a.value.value : null;
  }
  return null;
}

/**
 * 指定行の近傍に登場するキャラクター一覧を距離の近い順に返す（補完候補の上位ソート用）。
 * 同一シーンの連続区間（`walkScene`: 分岐をまたぎつつラベル・場面転換・無条件ジャンプ・`@return`・`@chara-hide-all` で停止）内で、
 * 台詞の話者および `cast` 型引数を持つコマンドを集計し、前方を優先（後方は2倍の距離換算）して並べる。
 */
export function castNear(
  cast: Readonly<Record<string, CastEntry>>,
  lines: readonly string[],
  table: readonly LineInfo[],
  line: number,
  specOf: (name: string) => CommandSpec | undefined,
): string[] {
  const distance = new Map<string, number>();
  const who = (i: number): string | null => {
    const info = table[i]!;
    if (info.kind === "say" && info.name) return castForSpeaker(cast, info.name);
    if (info.kind === "command" && info.name) return castOfCommand(lines[i] ?? "", info.name, specOf(info.name), cast);
    return null;
  };
  const stop = (info: LineInfo) => info.kind === "command" && info.name === "chara-hide-all";
  for (const [direction, reach] of [[-1, CAST_NEAR_BEFORE], [1, CAST_NEAR_AFTER]] as const) {
    walkScene(
      table,
      line,
      direction,
      reach,
      (index, step) => {
        const name = who(index);
        // 後方行は距離を AFTER_WEIGHT 倍に重み付けし、同距離では前方行が必ず先に来るよう 0.5 を加算する
        const d = direction < 0 ? step : step * AFTER_WEIGHT + 0.5;
        if (name !== null) distance.set(name, Math.min(distance.get(name) ?? Infinity, d));
      },
      stop,
    );
  }
  return [...distance.keys()].sort((a, b) => distance.get(a)! - distance.get(b)!);
}
