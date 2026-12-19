/**
 * CI のブラウザ E2E テストで使用するカスタム Vitest レポーター（`--reporter=default --reporter=./scripts/vitest-flaky.mjs`）。
 *
 * - `--retry` のリトライを経て成功した不安定なテスト（flaky test）を集計し、GitHub Actions の warning アノテーションと GITHUB_STEP_SUMMARY に出力する。
 *   ジョブ自体は失敗させずに記録を残し、再現傾向のある待機処理などの改善につなげる。
 * - `LIMINALIA_TEST_TIMES=<path>` が指定されている場合、テストファイルごとの実行時間（ミリ秒）を JSON に書き出す。
 *   CI アーティファクト（e2e-times-*）として保存し、`node scripts/e2e-shard.mjs --update` によるシャード重みテーブル更新に利用する。
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";

const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => esc(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

export default class FlakyReporter {
  root = process.cwd();
  /** @type {{ file: string; name: string; retries: number }[]} */
  flaky = [];

  onInit(vitest) {
    this.root = vitest.config.root;
  }

  onTestCaseResult(test) {
    const d = test.diagnostic();
    if (d?.flaky) this.flaky.push({ file: relative(this.root, test.module.moduleId).split("\\").join("/"), name: test.fullName, retries: d.retryCount });
  }

  onTestRunEnd(modules) {
    const out = process.env.LIMINALIA_TEST_TIMES;
    if (out) {
      const times = {};
      for (const m of modules) times[relative(this.root, m.moduleId).split("\\").join("/")] = Math.round(m.diagnostic().duration);
      writeFileSync(out, `${JSON.stringify(times, null, 2)}\n`);
    }
    if (this.flaky.length === 0) return;
    console.log(`\n揺れたテスト（試し直して通ったもの）: ${this.flaky.length} 件`);
    for (const f of this.flaky) console.log(`  ${f.file} > ${f.name}（${f.retries} 回試し直した）`);
    if (process.env.GITHUB_ACTIONS) {
      for (const f of this.flaky) console.log(`::warning file=${escProp(f.file)},title=揺れたテスト::${esc(`${f.name}（${f.retries} 回試し直して通りました）`)}`);
    }
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) {
      const rows = this.flaky.map((f) => `| ${f.file} | ${f.name.replace(/\|/g, "\\|")} | ${f.retries} |`);
      appendFileSync(summary, ["", "### 揺れたテスト", "", "| ファイル | テスト | 試し直し |", "| --- | --- | --- |", ...rows, ""].join("\n"));
    }
  }
}
