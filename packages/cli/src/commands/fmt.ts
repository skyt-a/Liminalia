import { renameSync, writeFileSync } from "node:fs";
import { formatLim, indentUnit, type FormatOptions, type Registry } from "@liminalia/lang";
import { assertProjectScenariosUtf8, listPackScenarioFiles, listScenarioFiles, readScenarioFile } from "@liminalia/project";
import { loadContext } from "../context.ts";

/** --check 時にファイルごとに差分を表示する最大行数（超過分は件数のみ表示）。 */
const SHOWN_CHANGES = 10;

/** フォーマット前後で変化した行を抽出する（formatLim は行数を変えないため同一行番号同士を比較する）。 */
export function changedLines(before: string, after: string): { line: number; before: string; after: string }[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  const out: { line: number; before: string; after: string }[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push({ line: i + 1, before: a[i] ?? "", after: b[i] ?? "" });
  return out;
}

/** フォーマット対象のシナリオ 1 件。name はシナリオ名（パースおよび識別用）、place は表示用パス（パック内シナリオなら packs/<フォルダ>/scenario/<シナリオ名>）、pack は所属パック名。 */
export interface FmtTarget {
  name: string;
  path: string;
  place: string;
  speakers: readonly string[];
  pack?: string;
}

/**
 * フォーマット対象の全シナリオ（本体シナリオに続けて packs/<フォルダ>/scenario 内のパックシナリオ）を列挙する。lim fmt と MCP の fmt で共通利用する。
 * speakers は本体側の話者一覧（パック内シナリオにはパック側 cast.json の話者も追加してパースする）。
 */
export function fmtTargets(project: { root: string; paths: { scenario: string } }, speakers: readonly string[]): FmtTarget[] {
  return [
    ...listScenarioFiles(project.paths.scenario).map((x) => ({ ...x, place: x.name, speakers })),
    ...listPackScenarioFiles(project.root).map((x) => ({ name: x.name, path: x.path, place: x.place, pack: x.pack, speakers: [...new Set([...speakers, ...x.speakers])] })),
  ];
}

/** 単一シナリオにフォーマッタを適用する（lim fmt と MCP の fmt で共通）。fmt は liminalia.json のフォーマット設定（indent と expressions）。 */
export function formatTarget(source: string, t: FmtTarget, o: { registry: Registry; fmt?: { indent?: number | "tab"; expressions?: boolean } | undefined }) {
  const options: FormatOptions = { registry: o.registry, speakers: t.speakers, ...(o.fmt?.indent !== undefined ? { indent: o.fmt.indent } : {}), ...(o.fmt?.expressions === false ? { expressions: false } : {}) };
  return formatLim(source, t.name, options);
}

/**
 * lim fmt [プロジェクト] [--check] [--indent 2|tab|keep] — シナリオ内のコマンド行と条件式・代入式を整形する（本文テキストは変更しない。実装は @liminalia/lang の formatLim）。
 * --check 指定時はファイルを書き換えず、未整形のファイルがあれば差分行（各ファイル最大 10 件、超過分は件数）を表示して false を返す。
 * 構文エラーのあるファイルは整形をスキップして通知する。
 * インデントは --indent または liminalia.json の fmt.indent（ブロック 1 段あたりのスペース数または "tab"。"keep" または未指定時は既存インデントを維持）に従う。
 * 追加パック（packs/<フォルダ>/scenario）のシナリオも対象に含め、パック側 cast.json の話者定義も加味して整形する。
 * UTF-8 で読み込めないシナリオファイル（Shift_JIS 等、パック内を含む）がある場合は文字化けの上書きを防ぐため一切書き込まずに中断する。
 */
export async function runFmt(dir: string, check: boolean, indentFlag?: string): Promise<boolean> {
  const ctx = await loadContext(dir);
  const indent = indentFlag === undefined ? ctx.project.config.fmt?.indent : indentFlag === "keep" ? undefined : indentFlag === "tab" ? "tab" : Number(indentFlag);
  if (indentFlag !== undefined && indentFlag !== "keep" && indentUnit(indent) === null) throw new Error("--indent には 0 から 8 の空白の数か、tab か keep を指定してください");
  const scenario = ctx.project.paths.scenario;
  assertProjectScenariosUtf8(ctx.project.root, scenario);
  const changed: string[] = [];
  /** --check 時に表示するファイル別の差分メッセージ一覧。 */
  const diffs: string[] = [];
  const skipped: string[] = [];
  // 本体シナリオと追加パック内シナリオを順に処理する（表示パスは packs/<フォルダ>/scenario/<シナリオ名>）
  const fmt = { ...(indent !== undefined ? { indent } : {}), ...(ctx.project.config.fmt?.expressions === false ? { expressions: false } : {}) };
  for (const t of fmtTargets(ctx.project, ctx.cast.speakers)) {
    const { path, place } = t;
    const f = `${place}.lim`;
    const source = readScenarioFile(path).text;
    const r = formatTarget(source, t, { registry: ctx.registry, fmt });
    if (!r.ok) {
      skipped.push(`  ${f}: ${r.reason}`);
      continue;
    }
    if (!r.changed) continue;
    changed.push(f);
    if (check) {
      const lines = changedLines(source, r.text);
      for (const d of lines.slice(0, SHOWN_CHANGES)) diffs.push(`  ${f}:${d.line}`, `    - ${d.before}`, `    + ${d.after}`);
      if (lines.length > SHOWN_CHANGES) diffs.push(`  ${f}: ほか ${lines.length - SHOWN_CHANGES} か所`);
    }
    if (!check) {
      // 一時ファイルへ書き出してからアトミックに置き換える
      writeFileSync(`${path}.tmp`, r.text);
      renameSync(`${path}.tmp`, path);
    }
  }
  if (check && changed.length > 0) {
    console.log("整形されていないファイル:");
    for (const line of diffs) console.log(line);
    console.log("lim fmt で整形します（--check を外すと書き換えます）");
  } else if (!check && changed.length > 0) console.log(`整形しました: ${changed.join("、")}`);
  else if (skipped.length === 0) console.log(check ? "すべて整形済みです" : "変更はありませんでした");
  if (skipped.length) console.log(`構文エラーがあるため整形しなかったファイル:\n${skipped.join("\n")}`);
  return check ? changed.length === 0 && skipped.length === 0 : skipped.length === 0;
}
