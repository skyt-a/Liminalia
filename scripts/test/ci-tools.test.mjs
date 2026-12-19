import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_E2E, fillWeights, missingFiles, plan, testFiles } from "../e2e-shard.mjs";

/** CI 支援スクリプト（scripts/）のテスト: 実行時間ベースのシャード分割（e2e-shard.mjs）と flaky テスト集計レポーター（vitest-flaky.mjs）。 */

const root = resolve(import.meta.dirname, "../..");

describe("ブラウザのテストを時間で分ける", () => {
  it("どのファイルもちょうど一つのシャードに入り、同じ入力なら同じ分け方になる", () => {
    const files = testFiles();
    expect(files).toEqual(expect.arrayContaining(CLI_E2E));
    expect(files.some((f) => f.startsWith("packages/web/test/e2e/"))).toBe(true);
    const weights = JSON.parse(readFileSync(join(root, "scripts/e2e-weights.json"), "utf8"));
    const a = plan(files, weights, 3);
    expect(a.flatMap((s) => s.files).sort()).toEqual([...files].sort());
    expect(plan(files, weights, 3)).toEqual(a);
  });

  it("重いファイルが寄らないように分ける（ファイルの数ではなく時間で）", () => {
    const files = ["a", "b", "c", "d", "e", "f", "g"];
    const weights = { a: 190, b: 100, c: 95, d: 40, e: 30, f: 30, g: 30 };
    const shards = plan(files, weights, 3);
    expect(shards.map((s) => s.seconds)).toEqual([190, 160, 165]);
    // 重みテーブルに未登録のファイルは既知ファイルの中央値（40 秒）で推定される
    expect(plan(["a", "new"], { a: 10, b: 40, c: 90 }, 2).map((s) => s.seconds)).toEqual([40, 10]);
  });

  it("手元で流した時間で、表に無いファイルだけを足す（一緒に流した表にあるファイルとの比で CI の秒に寄せる）", () => {
    const weights = { a: 10, b: 20, c: 40 };
    const files = ["a", "b", "c", "new1", "new2"];
    const { missing, references } = missingFiles(files, weights, 2);
    expect(missing).toEqual(["new1", "new2"]);
    // 比較基準ファイルは軽いものから重いものまで等間隔に抽出される
    expect(references).toEqual(["b", "c"]);
    // ローカル環境が基準テーブルの 2 倍速（scale = 2）のケース: 既存エントリは上書きせず、未登録ファイルのみ補正して追加する
    const r = fillWeights(weights, { a: 5000, b: 10_000, new1: 3000, gone: 4000 }, files);
    expect(r.scale).toBe(2);
    expect(r.added).toEqual(["new1"]);
    expect(r.weights).toEqual({ a: 10, b: 20, c: 40, new1: 6 });
    // 既知の基準ファイルが計測結果に含まれない場合は、ローカル秒数をそのまま採用する（scale = null）
    expect(fillWeights(weights, { new2: 2500 }, files)).toMatchObject({ scale: null, added: ["new2"], weights: { new2: 3 } });
  });

  it("ブラウザを起こすテスト（playwright-core の chromium、webkit、_electron か、harness の browsers()）は、どれも CI のブラウザのテストに入る", () => {
    // Playwright（chromium / webkit / _electron）や E2E ハーネスの browsers() を使用する全テストが CI シャード対象から漏れていないか検証する
    const included = new Set(testFiles());
    const walk = (dir) =>
      readdirSync(join(root, dir), { recursive: true })
        .map(String)
        .map((f) => `${dir}/${f.split("\\").join("/")}`)
        .filter((f) => f.endsWith(".test.ts") && !/\/(node_modules|dist)\//.test(f));
    const tests = [...readdirSync(join(root, "packages")).filter((p) => existsSync(join(root, "packages", p, "test"))).flatMap((p) => walk(`packages/${p}/test`)), ...(existsSync(join(root, "site/scripts/test")) ? walk("site/scripts/test") : [])];
    const launches = (f) => {
      const text = readFileSync(join(root, f), "utf8").replace(/\btype\s+\w+\s*,?/g, "");
      return /import\s*\{[^}]*\b(chromium|webkit|_electron)\b[^}]*\}\s*from\s*"playwright-core"/.test(text) || /\bbrowsers\(\)/.test(text);
    };
    const launching = tests.filter(launches);
    expect(launching.length).toBeGreaterThan(30);
    expect(launching.filter((f) => !included.has(f))).toEqual([]);
  });

  it("重みの表のファイルは、今あるテストのファイルだけ", () => {
    const weights = JSON.parse(readFileSync(join(root, "scripts/e2e-weights.json"), "utf8"));
    const files = new Set(testFiles());
    expect(Object.keys(weights).filter((f) => !files.has(f))).toEqual([]);
  });
});

describe("揺れたテストの記録", () => {
  it("試し直して通ったテストを一覧にし、まとめとファイルごとの時間を書く", () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-flaky-"));
    try {
      writeFileSync(join(dir, "flaky.test.mjs"), 'import { it } from "vitest";\nlet n = 0;\nit("一度目は落ちる", () => {\n  n++;\n  if (n < 2) throw new Error("一度目");\n});\nit("落ちない", () => {});\n');
      const summary = join(dir, "summary.md");
      const times = join(dir, "times.json");
      const r = spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", "--root", dir, "--retry=2", "--reporter=default", `--reporter=${join(root, "scripts/vitest-flaky.mjs")}`], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary, LIMINALIA_TEST_TIMES: times },
      });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("揺れたテスト（試し直して通ったもの）: 1 件");
      expect(r.stdout).toContain("::warning file=flaky.test.mjs,title=揺れたテスト::一度目は落ちる（1 回試し直して通りました）");
      expect(readFileSync(summary, "utf8")).toContain("| flaky.test.mjs | 一度目は落ちる | 1 |");
      expect(Object.keys(JSON.parse(readFileSync(times, "utf8")))).toEqual(["flaky.test.mjs"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
