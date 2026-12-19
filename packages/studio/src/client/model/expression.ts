import { normalizeBooleanArgs } from "@liminalia/lang";
import type { CommandSpec } from "@liminalia/lang";
import { parseCommandLine } from "./cues.ts";
import type { LineInfo } from "./lines.ts";
import { formatValue, rewriteCommandLine } from "./rewrite.ts";

/**
 * 台詞行の立ち絵表情差分を変更する（エディタ行番号右クリックの「（名前）の表情」アクション用: `app/assemble.ts`）。
 * その台詞ページ区間（直前の本文行の次行〜対象台詞行）に該当キャラクターの `@chara` 行がすでにあれば差分引数を書き換え、
 * なければ台詞行の直前に `@chara 人物 差分` を挿入する（既表示キャラなら立ち位置・立ち絵セットを維持し、未表示なら標準位置に表示）。
 * `line` は 1始まりで、編集後の台詞行番号を `cursor` として返す。
 */
export function setExpression(lines: readonly string[], table: readonly LineInfo[], line: number, who: string, variant: string, spec: CommandSpec | undefined): { lines: string[]; cursor: number } | null {
  if (!spec || line < 1 || line > lines.length) return null;
  const whoParam = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "cast") ?? spec.positional[0];
  const variantParam = Object.keys(spec.params).find((n) => spec.params[n]!.type.kind === "variant") ?? spec.positional[1];
  if (!whoParam || !variantParam) return null;
  // 同一ページ区間の先頭（直前の本文・ラベル・フロー制御コマンドの次行）まで遡り、台詞に最も近い該当キャラの @chara 行を探す
  for (let l = line - 1; l >= 1; l--) {
    const info = table[l - 1];
    if (!info || (info.kind !== "command" && info.kind !== "blank" && info.kind !== "comment")) break;
    if (info.kind !== "command" || info.name !== "chara" || info.inDefine) continue;
    const cmd = parseCommandLine(lines[l - 1]!);
    if (!cmd) continue;
    let position = 0;
    let named: string | null = null;
    for (const a of normalizeBooleanArgs(spec, cmd.args)) {
      const n = a.key ?? spec.positional[position++];
      if (n === whoParam && a.value.kind === "string") named = a.value.value;
    }
    if (named !== who) continue;
    const next = [...lines];
    next[l - 1] = rewriteCommandLine(lines[l - 1]!, spec, { [variantParam]: formatValue(spec.params[variantParam]!.type, variant) });
    return next[l - 1] === lines[l - 1] ? null : { lines: next, cursor: line };
  }
  const indent = /^[ \t]*/.exec(lines[line - 1]!)![0];
  const next = [...lines];
  next.splice(line - 1, 0, `${indent}@${spec.name} ${formatValue(spec.params[whoParam]!.type, who)} ${formatValue(spec.params[variantParam]!.type, variant)}`);
  return { lines: next, cursor: line + 1 };
}
