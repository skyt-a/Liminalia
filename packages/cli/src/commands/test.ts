import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseScenarioTests, SCENARIO_TEST_EXTENSION, type Diagnostic } from "@liminalia/lang";
import { listScenarioTestFiles, loadScenarioSource, projectTestFiles, SCENARIO_TESTS_FOLDER } from "@liminalia/project";
import {
  collectSaveFixtures,
  DEFAULT_SAVE_CHECK_PAGES,
  DEFAULT_SAVE_FIXTURE_RUNS,
  extractSaveFixtureEntries,
  runScenarioTest,
  unsealSaveText,
  verifySaveFixture,
  type SaveCompatibilityResult,
  type SaveFixture,
  type ScenarioTestResult,
  type TestFailure,
} from "@liminalia/runtime";
import { loadContext, runtimeOptionsOf, type Context } from "../context.ts";
import { githubAnnotation, inEnglish } from "./check.ts";

/** シナリオテストの配置ディレクトリ名（プロジェクト直下。@liminalia/project の SCENARIO_TESTS_FOLDER）。 */
export const TESTS_FOLDER = SCENARIO_TESTS_FOLDER;
/** セーブデータ互換性フィクスチャを配置する既定のサブディレクトリ名（tests/saves）。 */
export const SAVE_FIXTURES_FOLDER = "saves";

export interface TestCliOptions {
  /**
   * 実行対象のテストファイルまたはディレクトリ。カレントディレクトリ基準で探索し、存在しなければプロジェクトルート基準で探索する（外部ディレクトリから `lim test game tests/a.limtest` のように指定可能）。
   * 省略時はプロジェクトの tests/ 配下の全テストを実行する（tests/saves/ 配下にセーブ互換フィクスチャがあれば併せて自動検証する）。
   */
  paths?: string[];
  json?: boolean;
  /** GitHub Actions のアノテーション形式（::error）でもエラーを出力するか。 */
  github?: boolean;
  language?: "ja" | "en";
  /** シナリオの主要地点のセーブフィクスチャを一括生成する（true なら tests/saves/<バージョン>、文字列なら指定ディレクトリに出力）。 */
  recordSaves?: string | true;
  /** 保存済みセーブフィクスチャの互換性検証を実行する（true なら tests/saves、文字列なら指定ファイルまたはディレクトリ）。 */
  checkSaves?: string | true;
  /** --record-saves で探索するルート数の上限（既定 16）。 */
  runs?: number;
  /** --check-saves で各セーブデータからロード後に自動進行して検証する最大ページ数（既定 50）。 */
  maxPages?: number;
}

/** テストファイル 1 件分の実行結果。problems は構文エラー等で解釈できなかった行（bad-test）。 */
export interface TestFileResult {
  file: string;
  problems: Diagnostic[];
  tests: ScenarioTestResult[];
}

export interface SaveFileCheckResult {
  file: string;
  entries: SaveCompatibilityResult[];
}

/**
 * 引数で指定されたファイル・ディレクトリから .limtest ファイル一覧を解決する（カレントディレクトリ → プロジェクトルートの順に探索）。
 * どちらにも存在しないパスが含まれる場合はテストを実行せずエラー終了する（終了コード 2。テスト未検出のまま CI が素通りするのを防ぐため）。
 */
function givenTestFiles(root: string, paths: readonly string[], language: "ja" | "en"): string[] {
  const missing: string[] = [];
  const files = paths.flatMap((p) => {
    const found = [resolve(p), resolve(root, p)].find((x) => existsSync(x));
    if (found === undefined) missing.push(p);
    return found === undefined ? [] : listScenarioTestFiles(found);
  });
  if (missing.length > 0) {
    throw new Error(
      language === "en"
        ? `Test file or folder not found: ${missing.join(", ")} (looked in the current folder and in the project folder)`
        : `テストのファイルかフォルダが見つかりません: ${missing.join("、")}（今のフォルダと、プロジェクトのフォルダから探しました）`,
    );
  }
  return [...new Set(files)];
}

function sanitizeSegment(text: string): string {
  const cleaned = text.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "current";
}

function fixtureFileName(index: number, total: number, id: string): string {
  const digits = Math.max(2, String(total).length);
  const safe = id.replace(/[^A-Za-z0-9\u3040-\u30ff\u3400-\u9fff_-]+/g, "_").replace(/^_+|_+$/g, "") || "save";
  return `${String(index + 1).padStart(digits, "0")}-${safe}.json`;
}

function listJsonFiles(target: string): string[] {
  const st = lstatSync(target, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink()) return [];
  if (st.isFile()) return target.endsWith(".json") ? [target] : [];
  if (!st.isDirectory()) return [];
  const out: string[] = [];
  for (const e of readdirSync(target, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(target, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.push(...listJsonFiles(p));
    else if (e.isFile() && e.name.endsWith(".json")) out.push(p);
  }
  return out.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

function resolveRecordDir(projectRoot: string, dirArg: string, target: string | true, version: string, en: boolean): string {
  const outDir =
    target === true
      ? join(projectRoot, TESTS_FOLDER, SAVE_FIXTURES_FOLDER, sanitizeSegment(version || "current"))
      : isAbsolute(target) || dirArg === "."
        ? resolve(target)
        : resolve(projectRoot, target);
  const st = lstatSync(outDir, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isDirectory())) {
    throw new Error(
      en
        ? `Save fixture destination cannot be a file or symlink: ${outDir}`
        : `セーブフィクスチャの出力先にファイルまたはリンクは指定できません: ${outDir}`,
    );
  }
  return outDir;
}

function prunePreviousGeneratedFixtures(outDir: string): void {
  if (!existsSync(outDir)) return;
  for (const e of readdirSync(outDir, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".json")) continue;
    const file = join(outDir, e.name);
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { format?: unknown };
      if (parsed && typeof parsed === "object" && parsed.format === "liminalia-save-fixture") {
        unlinkSync(file);
      }
    } catch {
      // ユーザーが配置した別形式の JSON やパース不能なファイルは誤って削除しないようスキップする
    }
  }
}

/** 現在のプロジェクトから主要地点のセーブフィクスチャを一括生成して書き出す。 */
export async function recordProjectSaveFixtures(
  dir: string,
  o: { out?: string | true; runs?: number; json?: boolean; language?: "ja" | "en" } = {},
): Promise<{ ok: boolean; dir: string; fixtures: SaveFixture[] }> {
  const en = o.language === "en";
  const ctx = await loadContext(dir);
  const version = ctx.project.config.version ?? "";
  const outDir = resolveRecordDir(ctx.project.root, dir, o.out ?? true, version, en);
  const fixtures = await collectSaveFixtures({
    entry: ctx.project.config.entry,
    loadSource: async (file) => loadScenarioSource(ctx.project.paths.scenario, file),
    runtime: runtimeOptionsOf(ctx),
    runs: o.runs ?? DEFAULT_SAVE_FIXTURE_RUNS,
  });
  mkdirSync(outDir, { recursive: true });
  prunePreviousGeneratedFixtures(outDir);
  const writtenFiles: string[] = [];
  for (const [i, fixture] of fixtures.entries()) {
    const fileName = fixtureFileName(i, fixtures.length, fixture.id);
    const fullPath = join(outDir, fileName);
    writeFileSync(fullPath, `${JSON.stringify(fixture, null, 2)}\n`);
    writtenFiles.push(relative(ctx.project.root, fullPath).split(sep).join("/"));
  }
  const shownDir = (relative(ctx.project.root, outDir) || ".").split(sep).join("/");
  const ok = fixtures.length > 0;
  if (o.json) {
    console.log(
      JSON.stringify(
        {
          ok,
          mode: "record-saves",
          version,
          dir: shownDir,
          count: fixtures.length,
          fixtures: fixtures.map((f, i) => ({
            id: f.id,
            kind: f.kind,
            at: f.at,
            file: writtenFiles[i] ?? "",
          })),
        },
        null,
        2,
      ),
    );
  } else if (!ok) {
    console.log(
      en
        ? `No save points were reached from ${ctx.project.config.entry}`
        : `${ctx.project.config.entry} からセーブ可能な本文や選択肢に到達しませんでした`,
    );
  } else {
    const verNote = version ? (en ? ` (version ${version})` : `（バージョン ${version}）`) : "";
    console.log(
      en
        ? `Recorded ${fixtures.length} save ${fixtures.length === 1 ? "fixture" : "fixtures"}${verNote} in ${shownDir}`
        : `${fixtures.length} 件のセーブフィクスチャ${verNote}を ${shownDir} に書き出しました`,
    );
  }
  return { ok, dir: outDir, fixtures };
}

function givenSaveTargets(root: string, target: string | true, extraPaths: readonly string[], en: boolean): string[] {
  const specs = [
    ...(typeof target === "string" ? [target] : []),
    ...extraPaths,
  ];
  if (specs.length === 0) {
    const def = join(root, TESTS_FOLDER, SAVE_FIXTURES_FOLDER);
    return existsSync(def) ? listJsonFiles(def) : [];
  }
  const missing: string[] = [];
  const files = specs.flatMap((p) => {
    const found = [resolve(p), resolve(root, p)].find((x) => existsSync(x));
    if (found === undefined) missing.push(p);
    return found === undefined ? [] : listJsonFiles(found);
  });
  if (missing.length > 0) {
    throw new Error(
      en
        ? `Save fixture file or folder not found: ${missing.join(", ")}`
        : `セーブフィクスチャのファイルかフォルダが見つかりません: ${missing.join("、")}`,
    );
  }
  return [...new Set(files)];
}

async function runSaveChecks(
  ctx: Context,
  files: readonly string[],
  maxPages: number,
  en: boolean,
): Promise<SaveFileCheckResult[]> {
  const loadSource = async (file: string) => loadScenarioSource(ctx.project.paths.scenario, file);
  const runtime = runtimeOptionsOf(ctx);
  const out: SaveFileCheckResult[] = [];
  for (const path of files) {
    const name = (relative(ctx.project.root, path) || path).split(sep).join("/");
    let entries: SaveCompatibilityResult[];
    try {
      const rawText = readFileSync(path, "utf8").trim();
      const jsonText = rawText.startsWith("lm1:") ? unsealSaveText(rawText, ctx.project.config.id) : rawText;
      if (jsonText === null) throw new Error(en ? "Cannot decode protected save" : "保護されたセーブを復号できません");
      const parsed = JSON.parse(jsonText) as unknown;
      const extracted = extractSaveFixtureEntries(parsed, name);
      entries = [];
      for (const item of extracted) {
        entries.push(await verifySaveFixture(item, { loadSource, runtime, maxPages }));
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      entries = [
        {
          id: name,
          fromVersion: "",
          toVersion: ctx.project.config.version ?? "",
          ok: false,
          relocated: false,
          relocations: [],
          failures: [
            {
              line: 1,
              ja: `セーブフィクスチャを読めません（${detail}）`,
              en: "Invalid or unreadable save fixture JSON",
            },
          ],
          pages: 0,
          end: "error",
        },
      ];
    }
    out.push({ file: name, entries });
  }
  return out;
}

/** プロジェクトのシナリオテストを実行して結果配列を返す（コンソール出力は行わない）。指定パスが見つからない場合は例外を投げる。 */
export async function runProjectTests(dir: string, paths?: readonly string[], language: "ja" | "en" = "ja"): Promise<TestFileResult[]> {
  const ctx = await loadContext(dir);
  return runScenarioTestFiles(ctx, paths, language);
}

async function runScenarioTestFiles(ctx: Context, paths: readonly string[] | undefined, language: "ja" | "en"): Promise<TestFileResult[]> {
  const scenario = ctx.project.paths.scenario;
  const files = paths && paths.length > 0 ? givenTestFiles(ctx.project.root, paths, language) : projectTestFiles(ctx.project.root);
  const loadSource = async (file: string) => loadScenarioSource(scenario, file);
  const out: TestFileResult[] = [];
  for (const path of files) {
    const name = relative(ctx.project.root, path).split(sep).join("/");
    const { tests, diagnostics } = parseScenarioTests(readFileSync(path, "utf8"), name, { entry: ctx.project.config.entry });
    const results: ScenarioTestResult[] = [];
    for (const [i, test] of tests.entries()) {
      const result = await runScenarioTest(test, {
        loadSource,
        entry: ctx.project.config.entry,
        runtime: { ...runtimeOptionsOf(ctx), onError: "continue" },
        readState: (p) => JSON.parse(readFileSync(resolve(dirname(path), p), "utf8")),
      });
      // テストブロック内に解釈できない行（構文エラーの expect など）がある場合は未検証項目があるため合格扱いにしない
      const end = tests[i + 1]?.line ?? Number.POSITIVE_INFINITY;
      const unread = diagnostics.filter((d) => d.line !== undefined && d.line > test.line && d.line < end);
      if (unread.length > 0) {
        result.ok = false;
        result.failures.unshift(
          ...unread.map((d) => ({
            line: d.line ?? test.line,
            ja: "読めない行があるため、このテストを確かめられません",
            en: "This test can't be checked because this line is unreadable",
          })),
        );
      }
      results.push(result);
    }
    out.push({ file: name, problems: diagnostics, tests: results });
  }
  return out;
}

/**
 * lim test [プロジェクト] [テストファイルまたはフォルダ…] [--json] [--github] [--lang en]
 * lim test [プロジェクト] --record-saves|--check-saves [フォルダまたはファイル] [--runs 16] [--max-pages 50] [--json] [--github] [--lang en]
 *
 * シナリオの自動テスト（tests/*.limtest）および保存済みセーブフィクスチャ（tests/saves/*.json）の互換性回帰テストを実行する。
 */
export async function runTest(dir: string, o: TestCliOptions = {}): Promise<boolean> {
  const en = o.language === "en";
  if (o.recordSaves !== undefined) {
    const recorded = await recordProjectSaveFixtures(dir, {
      out: o.recordSaves,
      ...(o.runs !== undefined ? { runs: o.runs } : {}),
      ...(o.json !== undefined ? { json: o.json } : {}),
      ...(o.language !== undefined ? { language: o.language } : {}),
    });
    return recorded.ok;
  }

  const ctx = await loadContext(dir);
  const message = (x: TestFailure) => (en ? (x.diagnostic ? `${x.en}: ${inEnglish(x.diagnostic).message}` : x.en) : x.ja);
  const maxPages = o.maxPages ?? DEFAULT_SAVE_CHECK_PAGES;

  if (o.checkSaves !== undefined) {
    const saveFiles = givenSaveTargets(ctx.project.root, o.checkSaves, o.paths ?? [], en);
    if (saveFiles.length === 0) {
      if (o.json) {
        console.log(JSON.stringify({ ok: false, tests: 0, failed: 0, saves: [] }, null, 2));
      } else {
        console.log(
          en
            ? `No save fixture JSON files found (generate them first with lim test --record-saves)`
            : `セーブフィクスチャの JSON ファイルがありません（先に lim test --record-saves で生成してください）`,
        );
      }
      return false;
    }
    const saveResults = await runSaveChecks(ctx, saveFiles, maxPages, en);
    const allEntries = saveResults.flatMap((f) => f.entries);
    const totalSaves = allEntries.length;
    const failedSaves = allEntries.filter((e) => !e.ok).length;
    const relocatedSaves = allEntries.filter((e) => e.relocated).length;
    const ok = failedSaves === 0;
    if (o.json) {
      console.log(
        JSON.stringify(
          {
            ok,
            tests: totalSaves,
            failed: failedSaves,
            relocated: relocatedSaves,
            saves: saveResults.map((f) => ({
              file: f.file,
              entries: f.entries.map((e) => ({
                id: e.id,
                fromVersion: e.fromVersion,
                toVersion: e.toVersion,
                ok: e.ok,
                relocated: e.relocated,
                pages: e.pages,
                end: e.end,
                failures: e.failures.map((x) => ({ line: x.line, message: message(x) })),
              })),
            })),
          },
          null,
          2,
        ),
      );
    } else {
      printSaveResults(saveResults, en, message);
      const relNote = relocatedSaves > 0 ? (en ? ` (${relocatedSaves} relocated)` : `（うち位置補正 ${relocatedSaves} 件）`) : "";
      console.log(
        en
          ? `\n${totalSaves - failedSaves} of ${totalSaves} save ${totalSaves === 1 ? "fixture" : "fixtures"} passed${relNote}`
          : `\nセーブ互換検査: ${totalSaves} 件中 ${totalSaves - failedSaves} 件が通りました${relNote}`,
      );
    }
    if (o.github) emitSaveGithubAnnotations(ctx.project.root, saveResults, en, message);
    return ok;
  }

  const files = await runScenarioTestFiles(ctx, o.paths, en ? "en" : "ja");
  const given = (o.paths?.length ?? 0) > 0;
  const autoSaveFiles = !given ? givenSaveTargets(ctx.project.root, true, [], en) : [];
  const saveResults = autoSaveFiles.length > 0 ? await runSaveChecks(ctx, autoSaveFiles, maxPages, en) : [];
  const saveEntries = saveResults.flatMap((f) => f.entries);

  const scenarioCount = files.reduce((n, f) => n + f.tests.length, 0);
  const scenarioFailed = files.reduce((n, f) => n + f.tests.filter((t) => !t.ok).length, 0);
  const saveCount = saveEntries.length;
  const saveFailed = saveEntries.filter((e) => !e.ok).length;
  const count = scenarioCount + saveCount;
  const failed = scenarioFailed + saveFailed;
  const problems = files.reduce((n, f) => n + f.problems.length, 0);
  // パスを明示指定したにもかかわらず .limtest が 1 件も見つからなかった場合は失敗とする（パス指定ミスや非テストファイル指定のまま CI が通過するのを防ぐため）
  const ok = failed === 0 && problems === 0 && !(given && files.length === 0);

  if (o.json) {
    console.log(
      JSON.stringify(
        {
          ok,
          tests: count,
          failed,
          files: files.map((f) => ({
            file: f.file,
            problems: (en ? f.problems.map(inEnglish) : f.problems).map((d) => ({ line: d.line, message: d.message, ...(d.hint ? { hint: d.hint } : {}) })),
            tests: f.tests.map((t) => ({ name: t.name, line: t.line, ok: t.ok, failures: t.failures.map((x) => ({ line: x.line, message: message(x) })), pages: t.pages, end: t.result.reason, choices: t.choices, game: t.game })),
          })),
          ...(saveResults.length > 0
            ? {
                saves: saveResults.map((f) => ({
                  file: f.file,
                  entries: f.entries.map((e) => ({
                    id: e.id,
                    fromVersion: e.fromVersion,
                    toVersion: e.toVersion,
                    ok: e.ok,
                    relocated: e.relocated,
                    pages: e.pages,
                    end: e.end,
                    failures: e.failures.map((x) => ({ line: x.line, message: message(x) })),
                  })),
                })),
              }
            : {}),
        },
        null,
        2,
      ),
    );
  } else if (files.length === 0 && given) {
    const list = o.paths!.join(en ? ", " : "、");
    console.log(en ? `No ${SCENARIO_TEST_EXTENSION} files in: ${list}` : `${SCENARIO_TEST_EXTENSION} のファイルがありません: ${list}`);
  } else if (files.length === 0 && saveResults.length === 0) {
    console.log(en ? `No tests (${TESTS_FOLDER}/*${SCENARIO_TEST_EXTENSION})` : `テストがありません（${TESTS_FOLDER}/*${SCENARIO_TEST_EXTENSION}）`);
  } else {
    for (const f of files) {
      console.log(f.file);
      for (const d of en ? f.problems.map(inEnglish) : f.problems) console.log(`  ${f.file}:${d.line} ${d.message}${d.hint ? `\n    → ${d.hint}` : ""}`);
      for (const t of f.tests) {
        console.log(`  ${t.ok ? (en ? "pass" : "通過") : en ? "FAIL" : "失敗"}  ${t.name}${en ? ` (${t.pages} ${t.pages === 1 ? "page" : "pages"})` : `（${t.pages} ページ）`}`);
        for (const x of t.failures) console.log(`        ${f.file}:${x.line} ${message(x)}`);
      }
    }
    if (saveResults.length > 0) printSaveResults(saveResults, en, message);
    console.log(
      en
        ? `\n${count - failed} of ${count} ${count === 1 ? "test" : "tests"} passed${problems > 0 ? `, ${problems} unreadable ${problems === 1 ? "line" : "lines"}` : ""}`
        : `\n${count} 件中 ${count - failed} 件が通りました${problems > 0 ? `。読めない行が ${problems} 行あります` : ""}`,
    );
  }
  if (o.github) {
    const ctxRoot = ctx.project.root;
    const pathOf = (file: string) => relative(process.cwd(), join(ctxRoot, file)).split(sep).join("/");
    for (const f of files) {
      for (const d of f.problems) console.log(githubAnnotation(en ? inEnglish(d) : d, pathOf(f.file)));
      for (const t of f.tests) for (const x of t.failures) console.log(githubAnnotation({ severity: "error", code: "test", message: `${t.name}: ${message(x)}`, file: f.file, line: x.line }, pathOf(f.file), "lim test"));
    }
    if (saveResults.length > 0) emitSaveGithubAnnotations(ctxRoot, saveResults, en, message);
  }
  return ok;
}

function printSaveResults(
  saveResults: readonly SaveFileCheckResult[],
  en: boolean,
  message: (x: TestFailure) => string,
): void {
  for (const f of saveResults) {
    console.log(f.file);
    for (const e of f.entries) {
      const ver = e.fromVersion ? (en ? `, v${e.fromVersion}` : `、v${e.fromVersion}`) : "";
      const rel = e.relocated ? (en ? ", relocated" : "、位置補正あり") : "";
      const detail = en ? ` (${e.pages} ${e.pages === 1 ? "page" : "pages"}${ver}${rel})` : `（${e.pages} ページ${ver}${rel}）`;
      console.log(`  ${e.ok ? (en ? "pass" : "通過") : en ? "FAIL" : "失敗"}  ${e.id}${detail}`);
      for (const x of e.failures) console.log(`        ${f.file}:${x.line} ${message(x)}`);
    }
  }
}

function emitSaveGithubAnnotations(
  ctxRoot: string,
  saveResults: readonly SaveFileCheckResult[],
  _en: boolean,
  message: (x: TestFailure) => string,
): void {
  const pathOf = (file: string) => relative(process.cwd(), join(ctxRoot, file)).split(sep).join("/");
  for (const f of saveResults) {
    for (const e of f.entries) {
      for (const x of e.failures) {
        console.log(
          githubAnnotation(
            { severity: "error", code: "save-compat", message: `${e.id}: ${message(x)}`, file: f.file, line: x.line },
            pathOf(f.file),
            "lim test",
          ),
        );
      }
    }
  }
}
