import { listScenarioFiles, loadScenarioSource } from "@liminalia/project";
import { coverage, DEFAULT_COVERAGE_RUNS } from "@liminalia/runtime";
import type { GateResult } from "@liminalia/editor/agent-types";
import { projectCheck } from "./commands/check.ts";
import { runProjectTests } from "./commands/test.ts";
import { loadContext, runtimeOptionsOf } from "./context.ts";

/**
 * AI の作業コピーを反映する前の品質ゲート検証オプション。
 * lim check のエラー・警告、lim test の実行結果、および変更されたシナリオ行のうち到達不能になった行を検出する。
 * 到達不能行はカバレッジ探索（lim coverage と同等）でどのルートからも通過しない changed 内の行を指し、
 * before 指定時は変更前から到達不能だった同一テキストの行を除外する。プロジェクト内のファイルは一切書き換えない。
 */
export interface GateOptions {
  /** 変更されたシナリオファイルと行番号のマップ（ファイル名 → 行番号配列）。到達不能チェックの対象。 */
  changed?: Map<string, number[]>;
  /** 変更前のプロジェクトディレクトリ（既存の到達不能行を除外するための比較元）。 */
  before?: string;
  runs?: number;
}

export async function runGate(dir: string, o: GateOptions = {}): Promise<GateResult> {
  const result: GateResult = { ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] };
  try {
    const ctx = await loadContext(dir);
    const { diagnostics } = projectCheck(ctx);
    for (const d of diagnostics) {
      if (d.severity === "error") result.check.errors++;
      else if (d.severity === "warning") result.check.warnings++;
      else continue;
      if (result.check.items.length < 200) result.check.items.push({ file: d.file, line: d.line ?? 0, severity: d.severity, code: d.code, message: d.message });
    }
    const tests = await runProjectTests(dir);
    result.tests.files = tests.length;
    for (const f of tests) {
      for (const p of f.problems) result.tests.items.push({ file: f.file, name: "", ok: false, message: p.message });
      for (const t of f.tests) {
        if (t.ok) result.tests.passed++;
        else result.tests.failed++;
        result.tests.items.push({ file: f.file, name: t.name, ok: t.ok, ...(t.ok ? {} : { message: t.failures.map((x) => x.ja).join(" / ") }) });
      }
      if (f.problems.length > 0) result.tests.failed += f.problems.length;
    }
    if (o.changed && o.changed.size > 0) {
      const reached = await reachedLines(dir, o.runs);
      // 変更前のプロジェクトで既に未到達だった行テキストを取得する（同一内容の行は新規の未到達行として扱わない）
      const old = o.before ? await reachedLines(o.before, o.runs).catch(() => null) : null;
      for (const [file, lines] of o.changed) {
        const r = reached.get(file);
        if (!r) continue;
        const before = old?.get(file);
        const stale = new Set(before ? [...before.lines].filter((l) => !before.reached.has(l)).map((l) => before.text[l - 1] ?? "") : []);
        for (const line of lines) {
          if (!r.lines.has(line) || r.reached.has(line)) continue;
          if (stale.has(r.text[line - 1] ?? "")) continue;
          // 探索上限で打ち切られたファイルは未到達と断定できないため、ゲート失敗にはせず maybe フラグのみ付与する
          result.unreachable.push({ file, line, ...(r.complete ? {} : { maybe: true }) });
        }
      }
    }
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
  }
  result.ok = !result.error && result.check.errors === 0 && result.tests.failed === 0 && result.unreachable.every((u) => u.maybe);
  return result;
}

/** シナリオごとのカバレッジ探索結果（実行対象行・到達済み行・行テキスト・全探索完了フラグ）を取得する。 */
async function reachedLines(dir: string, runs = DEFAULT_COVERAGE_RUNS): Promise<Map<string, { lines: Set<number>; reached: Set<number>; text: string[]; complete: boolean }>> {
  const ctx = await loadContext(dir);
  const scenario = ctx.project.paths.scenario;
  const files = listScenarioFiles(scenario).map((f) => f.name);
  const report = await coverage({ files, loadSource: async (f) => loadScenarioSource(scenario, f), runtime: runtimeOptionsOf(ctx), runs, seeds: [1] });
  return new Map(report.files.map((f) => [f.file, { lines: new Set(f.lines), reached: f.reached, text: loadScenarioSource(scenario, f.file).split("\n"), complete: f.complete }]));
}
