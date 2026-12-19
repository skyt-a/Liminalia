import { parseTargetText } from "./args.ts";
import { blockAt, commandSiteAt, indentOf, inlineCommands, namedArgs, optionSite, positionalIndex, tokenAt, type CommandSite } from "./line-syntax.ts";
import type { CommandSpec } from "./registry.ts";

/**
 * ジャンプ先への定義移動サポート（VS Code 拡張の「定義へ移動」と Studio の ⌘クリック / F12 で共用）。
 * 行内のジャンプ先表記（@jump / @call の第1パラメータ、target 型パラメータ（インラインの `{@…}` を含む）、選択肢の `->` 以降）を検出し、
 * 記述元ファイルからの相対指定も含めて遷移先のファイルと行番号に解決する（`#ラベル`、`ファイル`、`ファイル#ラベル`、サブフォルダ `part1/chapter2` などに対応）。
 */

/** 行内で検出されたジャンプ先テキストとその文字範囲（0始まりの半開区間 [start, end)）。 */
export interface TargetSite {
  text: string;
  start: number;
  end: number;
}

/** ジャンプ先解決のために参照するプロジェクト内のファイル存在判定とラベル一覧（行番号は1始まり）。 */
export interface TargetFiles {
  has(file: string): boolean;
  labels(file: string): readonly { name: string; line: number }[];
}

/** 解決された遷移先の位置（行番号は1始まり。ラベル指定のないファイルジャンプは1行目）。 */
export interface TargetPlace {
  file: string;
  line: number;
  label: string | null;
}

type SpecOf = (name: string) => CommandSpec | undefined;

/** コマンド呼び出し箇所から target 型のパラメータ位置一覧を抽出する（@jump / @call は第1パラメータ）。 */
function commandTargets(site: CommandSite, specOf: SpecOf): TargetSite[] {
  if (!site.inline && (site.name === "jump" || site.name === "call")) {
    const t = site.args[0];
    return t ? [{ text: t.text, start: t.start, end: t.end }] : [];
  }
  const spec = specOf(site.name);
  if (!spec) return [];
  const out: TargetSite[] = [];
  for (const token of site.args) {
    const name = token.key ?? spec.positional[positionalIndex(site.args, token, token.start)];
    if (name === undefined || spec.params[name]?.type.kind !== "target") continue;
    out.push({ text: namedArgs([token], [name]).get(name)!.value, start: token.valueStart, end: token.end });
  }
  return out;
}

/**
 * lines の line 行目（0始まり）、列オフセット offset の位置にあるジャンプ先を返す。コマンド名上やジャンプ先以外の位置では null。
 * @jump と @call では、コマンド名より後ろであればどこにカーソルがあっても第1パラメータを返す（VS Code の「定義へ移動」と同じ挙動）。
 */
export function targetSiteAt(lines: readonly string[], line: number, offset: number, specOf: SpecOf, block = blockAt(lines, line)): TargetSite | null {
  const text = lines[line] ?? "";
  const site = commandSiteAt(text, offset, block);
  if (site) {
    if (offset <= site.nameEnd) return null;
    if (!site.inline && (site.name === "jump" || site.name === "call")) return commandTargets(site, specOf)[0] ?? null;
    const token = tokenAt(site.args, offset);
    return token ? (commandTargets(site, specOf).find((t) => t.end === token.end) ?? null) : null;
  }
  if (block === "choice") {
    const option = optionSite(text);
    if (option && option.target.text && offset >= option.target.start && offset <= option.target.end) return { text: option.target.text, start: option.target.start, end: option.target.end };
  }
  return null;
}

/** lines の line 行目（0始まり）に含まれるすべてのジャンプ先（コマンド行、選択肢行、本文中のインライン `{@…}`）を先頭から順に返す。 */
export function targetSitesOf(lines: readonly string[], line: number, specOf: SpecOf, block = blockAt(lines, line)): TargetSite[] {
  const text = lines[line] ?? "";
  if (block === "script") return [];
  if (block === "choice") {
    const option = optionSite(text);
    return option?.target.text ? [{ text: option.target.text, start: option.target.start, end: option.target.end }] : [];
  }
  const indent = indentOf(text);
  if (text[indent] === "@") {
    const site = commandSiteAt(text, text.length, block);
    return site ? commandTargets(site, specOf) : [];
  }
  if (text[indent] === "#" || text.startsWith("//", indent)) return [];
  return inlineCommands(text).flatMap((s) => commandTargets(s, specOf));
}

/**
 * ジャンプ先文字列（`#ラベル`、`ファイル`、`ファイル#ラベル`）を fromFile 基準で遷移先のファイルと行番号に解決する。
 * 式指定（`(game.next)`）や存在しないファイル・ラベルの場合は null を返す。
 */
export function resolveTargetText(text: string, fromFile: string, files: TargetFiles): TargetPlace | null {
  const t = parseTargetText(text);
  if (!t) return null;
  const file = t.file ?? fromFile;
  if (!files.has(file)) return null;
  if (t.label === null) return { file, line: 1, label: null };
  const label = files.labels(file).find((l) => l.name === t.label);
  return label ? { file, line: label.line, label: label.name } : null;
}
