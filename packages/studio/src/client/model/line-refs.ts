import { blockLookup } from "@liminalia/lang/line-syntax";
import { normalizeBooleanArgs } from "@liminalia/lang";
import { targetSitesOf, type CommandSpec } from "@liminalia/lang";
import { parseCommandLine, parseCommandText, type ParsedCommand } from "./cues.ts";
import type { LineInfo } from "./lines.ts";
import { findInlineCommands } from "./rewrite.ts";

/**
 * 指定行範囲が参照している要素（キャラクター・素材・シーン・変数）の抽出モデル（行番号右クリックの「…を開く」メニュー用: `app/assemble.ts`）。
 * 台詞話者と `cast` 型引数からキャラクター、`asset` 型引数（`folder=` 指定対応）から素材、`targetSitesOf` からジャンプ先シーン、
 * `game.` / `system.` / `temp.` プレフィックスから変数を重複なく出現順に収集する。
 */
export type LineRef = { kind: "cast"; who: string } | { kind: "asset"; folder: string; path: string } | { kind: "scene"; target: string } | { kind: "variable"; path: string };

const VARIABLE = /(?<![\w.$])(game|system|temp)\.[A-Za-z_$][\w$]*/g;

/** 行範囲 `[from, to]`（1始まり）内で参照されている要素一覧を重複なしの出現順で返す（`castOf` は話者名からキャスト ID への解決関数）。 */
export function lineRefs(lines: readonly string[], table: readonly LineInfo[], from: number, to: number, specOf: (name: string) => CommandSpec | undefined, castOf: (speaker: string) => string | null): LineRef[] {
  const out: LineRef[] = [];
  const seen = new Set<string>();
  const add = (ref: LineRef, key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(ref);
  };
  const fromCommand = (cmd: ParsedCommand | null) => {
    const spec = cmd ? specOf(cmd.name) : undefined;
    if (!cmd || !spec) return;
    const given = new Map<string, string>();
    let position = 0;
    for (const a of normalizeBooleanArgs(spec, cmd.args)) {
      const n = a.key ?? spec.positional[position++];
      if (n !== undefined && a.value.kind === "string") given.set(n, a.value.value);
    }
    for (const [name, value] of given) {
      const t = spec.params[name]?.type;
      if (!t || value === "") continue;
      if (t.kind === "cast") add({ kind: "cast", who: value }, `c:${value}`);
      else if (t.kind === "asset") {
        const folder = given.get("folder") || t.folder;
        add({ kind: "asset", folder, path: value }, `a:${folder}/${value}`);
      }
    }
  };
  const block = blockLookup(lines);
  for (let l = Math.max(1, from); l <= Math.min(to, lines.length); l++) {
    const info = table[l - 1];
    const text = lines[l - 1] ?? "";
    if (!info || info.kind === "comment" || info.kind === "blank" || info.kind === "script" || info.kind === "label") continue;
    if (info.kind === "say" && info.name) {
      const who = castOf(info.name);
      if (who) add({ kind: "cast", who }, `c:${who}`);
    }
    if (info.kind === "command" || info.kind === "flow") fromCommand(parseCommandLine(text));
    for (const c of findInlineCommands(text)) fromCommand(parseCommandText(c.source));
    for (const site of targetSitesOf(lines, l - 1, specOf, block(l - 1))) if (!site.text.startsWith("(")) add({ kind: "scene", target: site.text }, `s:${site.text}`);
    for (const m of text.matchAll(VARIABLE)) add({ kind: "variable", path: m[0] }, `v:${m[0]}`);
  }
  return out;
}
