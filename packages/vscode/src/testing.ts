import { dirname, join } from "node:path";
import { parseScenarioTests } from "@liminalia/lang";
import { limCommand, type Launch, type LaunchContext } from "./studio-launch.ts";

/**
 * シナリオテスト（tests/*.limtest）を VS Code の Test Explorer に連携するための VS Code API 非依存ロジック（extension-tests.ts から使用）。
 * - テスト抽出: .limtest 内の `# 名前` 行ごとにテスト項目を列挙する（@liminalia/lang の parseScenarioTests。構文エラー行は problems に格納）
 * - 実行コマンド: プロジェクトの lim CLI で `lim test <プロジェクト> <ファイル…> --json` を組み立てる（CLI の解決は studio-launch.ts の limCommand と共通）
 * - 結果パース: `lim test --json` の出力をファイルパスとテスト開始行番号で引ける構造に変換する
 */

/** 単一テストファイル内のテスト項目（line は1始まり）。 */
export interface TestEntry {
  name: string;
  line: number;
}

/** .limtest テキストからテスト項目一覧と構文エラー行を抽出する。 */
export function testItemsOf(text: string, file: string, entry?: string): { tests: TestEntry[]; problems: { line: number; message: string }[] } {
  const r = parseScenarioTests(text, file, entry !== undefined ? { entry } : {});
  return { tests: r.tests.map((t) => ({ name: t.name, line: t.line })), problems: r.diagnostics.map((d) => ({ line: d.line, message: d.message })) };
}

/** lim test の起動パラメータを組み立てる（c.root がプロジェクトルート、files が空なら tests/ 配下の全テストを実行）。lim が見つからなければ null を返す。 */
export function limTestLaunch(c: LaunchContext, files: readonly string[]): Launch | null {
  return limCommand(c, ["test", c.root, ...files, "--json"]);
}

/** 個別テストケースの実行結果。 */
export interface TestOutcome {
  name: string;
  ok: boolean;
  failures: { line: number; message: string }[];
  pages: number;
  end: string;
}

/** lim test --json のパース結果（ファイルはプロジェクトルートからの相対パス、個別テストは `# 名前` の行番号をキーに保持）。 */
export interface LimTestResults {
  ok: boolean;
  files: Map<string, { problems: { line: number; message: string }[]; tests: Map<number, TestOutcome> }>;
}

/** lim test --json の標準出力をパースする（JSON 本体より前に出力されたログ行はスキップ）。パース失敗時は null を返す。 */
export function parseLimTestJson(out: string): LimTestResults | null {
  const at = out.search(/^\{/m);
  if (at < 0) return null;
  let json: { ok?: unknown; files?: unknown };
  try {
    json = JSON.parse(out.slice(at)) as typeof json;
  } catch {
    // 有効な JSON でない場合（CLI のエラー出力など）はパース失敗として null を返す
    return null;
  }
  if (!Array.isArray(json.files)) return null;
  const files: LimTestResults["files"] = new Map();
  for (const f of json.files as { file: string; problems?: { line: number; message: string }[]; tests?: (TestOutcome & { line: number })[] }[]) {
    const tests = new Map<number, TestOutcome>();
    for (const t of f.tests ?? []) tests.set(t.line, { name: t.name, ok: t.ok, failures: t.failures ?? [], pages: t.pages, end: t.end });
    files.set(f.file, { problems: (f.problems ?? []).map((p) => ({ line: p.line, message: p.message })), tests });
  }
  return { ok: json.ok === true, files };
}

/** 指定ファイルの親ディレクトリを上方向にたどり、プロジェクトルート（liminalia.json のあるディレクトリ）を探す。見つからなければ null を返す。 */
export function projectRootOf(file: string, exists: (path: string) => boolean): string | null {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (exists(join(dir, "liminalia.json"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}
