#!/usr/bin/env node
/**
 * CI のブラウザ E2E テストを実行時間ベースでシャード分割するスクリプト（Vitest 標準の --shard はファイル数均等割りのため、重いテストが偏る）。
 *
 *   node scripts/e2e-shard.mjs <index> <total>      指定シャード（1 始まり）で実行するテストファイル一覧を空白区切りで出力
 *   node scripts/e2e-shard.mjs --plan <total>       各シャードの割り当てファイルと推定実行秒数を表示
 *   node scripts/e2e-shard.mjs --update <JSON …>    CI アーティファクト（e2e-times-*、ファイル → ミリ秒）から重みテーブルを更新
 *   node scripts/e2e-shard.mjs --missing            重み未登録のファイルと、比較基準用の既存ファイル（REFERENCE_COUNT 件）を空白区切りで出力
 *   node scripts/e2e-shard.mjs --fill <JSON …>      ローカル計測結果（LIMINALIA_TEST_TIMES）から未登録ファイルの重みのみを補完する。
 *                                                   同時実行した基準ファイルとの時間比でローカル実行時間を CI 相当へ補正する
 *
 * 対象は packages/web/test/e2e 配下の全テストに加え、他パッケージや site/scripts のテストのうちブラウザ E2E マーカー（BROWSER_MARK、
 * LIMINALIA_E2E_BROWSER=1 時のみ実行）を含むファイル。
 * 各ファイルの基準秒数は scripts/e2e-weights.json（CI Ubuntu ランナーでの実測値）から読み込み、未登録ファイルは既知の中央値で推定する。
 * 重いテストから順にその時点で最も合計時間の短いシャードへ割り当てる（LPT 法、同一入力に対して決定論的）。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEIGHTS = join(root, "scripts/e2e-weights.json");

/** packages/cli のテストのうち、LIMINALIA_E2E_BROWSER=1 のときのみ実行されるブラウザ使用テスト。 */
export const CLI_E2E = ["packages/cli/test/patch.test.ts", "packages/cli/test/profile.test.ts", "packages/cli/test/studio.test.ts", "packages/cli/test/template-browser.test.ts"];

/** ブラウザ E2E テストを識別する正規表現（LIMINALIA_E2E_BROWSER=1 のときのみ実行されるテストにマッチ）。 */
export const BROWSER_MARK = /LIMINALIA_E2E_BROWSER|skipIf\(!e2e\)/;
/** ビルド成果物や node_modules を避け、各パッケージと site/scripts のテストディレクトリのみを走査して対象テストを列挙する。 */
export function testFiles() {
  const dirs = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/test`);
  const files = [];
  for (const dir of [...dirs, "site/scripts/test"]) {
    if (!existsSync(join(root, dir))) continue;
    for (const name of readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })) {
      if (!name.endsWith(".test.ts")) continue;
      const file = `${dir}/${name.replaceAll("\\", "/")}`;
      if (file.startsWith("packages/web/test/e2e/") || BROWSER_MARK.test(readFileSync(join(root, file), "utf8"))) files.push(file);
    }
  }
  return files.sort();
}

function readWeights() {
  return JSON.parse(readFileSync(WEIGHTS, "utf8"));
}

/** --missing 実行時にローカル環境と CI 環境の速度比を算出するため同時実行する既知ファイルの件数。 */
export const REFERENCE_COUNT = 5;

/** 重みテーブルに未登録のファイルと、速度補正用の基準ファイル（軽いものから重いものまで等間隔に抽出）を返す。 */
export function missingFiles(files, weights, references = REFERENCE_COUNT) {
  const missing = files.filter((f) => !(f in weights));
  const known = files.filter((f) => f in weights).sort((a, b) => weights[a] - weights[b] || a.localeCompare(b));
  const picked = new Set();
  for (let k = 1; k <= references && known.length > 0; k++) picked.add(known[Math.min(known.length - 1, Math.floor((known.length * k) / (references + 1)))]);
  return { missing, references: [...picked] };
}

/**
 * 重みテーブルに未登録のファイルのみをローカル計測時間（ファイル → ミリ秒）から追加する。
 * 既知のファイルも計測結果に含まれていれば、その比率（テーブルの秒数 ÷ ローカル秒数）の中央値を掛けて CI 相当の秒数へ補正する。
 * 既知ファイルが含まれない場合はローカル秒数をそのまま使う（scale は null）。
 */
export function fillWeights(weights, times, files) {
  const known = new Set(files);
  const ratios = Object.entries(times)
    .filter(([f, ms]) => f in weights && ms > 0)
    .map(([f, ms]) => weights[f] / (ms / 1000))
    .sort((a, b) => a - b);
  const scale = ratios.length > 0 ? ratios[Math.floor(ratios.length / 2)] : null;
  const next = { ...weights };
  const added = [];
  for (const [f, ms] of Object.entries(times)) {
    if (f in weights || !known.has(f)) continue;
    next[f] = Math.max(1, Math.round((ms / 1000) * (scale ?? 1)));
    added.push(f);
  }
  return { weights: Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))), scale, added };
}

/** 1 つ以上の計測結果 JSON を読み込み、リポジトリルート相対パス → ミリ秒のマップに集約する（同一ファイルが複数ある場合は平均値）。 */
function readTimes(reports) {
  const seen = new Map();
  for (const report of reports) {
    const times = JSON.parse(readFileSync(report, "utf8"));
    for (const [file, ms] of Object.entries(times)) {
      const rel = file.startsWith("/") ? relative(root, file) : file;
      seen.set(rel, [...(seen.get(rel) ?? []), ms]);
    }
  }
  return Object.fromEntries([...seen].map(([f, list]) => [f, list.reduce((a, b) => a + b, 0) / list.length]));
}

/** files を実行時間の合計が均等になるよう count 個のシャードに分割し、[{ files, seconds }] を返す。 */
export function plan(files, weights, count) {
  const known = Object.values(weights).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 10;
  const weight = (f) => weights[f] ?? median;
  const shards = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  const order = [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  for (const f of order) {
    let min = shards[0];
    for (const s of shards) if (s.seconds < min.seconds) min = s;
    min.files.push(f);
    min.seconds += weight(f);
  }
  for (const s of shards) s.files.sort();
  return shards;
}

function main(args) {
  if (args[0] === "--missing") {
    const { missing, references } = missingFiles(testFiles(), readWeights());
    console.log([...missing, ...references].join(" "));
    return 0;
  }
  if (args[0] === "--fill") {
    if (args.length < 2) {
      console.error("使い方: node scripts/e2e-shard.mjs --fill <LIMINALIA_TEST_TIMES で書いた JSON …>");
      return 2;
    }
    const r = fillWeights(readWeights(), readTimes(args.slice(1)), testFiles());
    writeFileSync(WEIGHTS, `${JSON.stringify(r.weights, null, 2)}\n`);
    const how = r.scale === null ? "表にあるファイルを一緒に流していないので、手元の秒のまま" : `表にあるファイルとの比 ${r.scale.toFixed(2)} を掛けて`;
    console.log(`${WEIGHTS} に ${r.added.length} 個を足しました（${how}）`);
    for (const f of r.added) console.log(`  ${f}: ${r.weights[f]} 秒`);
    const left = missingFiles(testFiles(), r.weights, 0).missing;
    if (left.length > 0) console.log(`まだ表に無いもの: ${left.length} 個（${left.join(" ")}）`);
    return 0;
  }
  if (args[0] === "--update") {
    const weights = readWeights();
    const files = new Set(testFiles());
    // 複数回分の計測 JSON が渡された場合はファイルごとの平均ミリ秒から秒数（最低 1 秒）に丸めて登録する
    for (const [f, ms] of Object.entries(readTimes(args.slice(1)))) if (files.has(f)) weights[f] = Math.max(1, Math.round(ms / 1000));
    // 削除されたテストファイルは重みテーブルから除外する
    for (const f of Object.keys(weights)) if (!files.has(f)) delete weights[f];
    const sorted = Object.fromEntries(Object.entries(weights).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(WEIGHTS, `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`${WEIGHTS} を書き直しました（${Object.keys(sorted).length} 個）`);
    return 0;
  }
  if (args[0] === "--plan") {
    const count = Number(args[1] ?? 3);
    plan(testFiles(), readWeights(), count).forEach((s, i) => {
      console.log(`シャード ${i + 1}: ${s.files.length} 個、およそ ${s.seconds} 秒`);
      for (const f of s.files) console.log(`  ${f}`);
    });
    return 0;
  }
  const [index, count] = args.map(Number);
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
    console.error("使い方: node scripts/e2e-shard.mjs <番号> <数> | --plan <数> | --update <JSON …> | --missing | --fill <JSON …>");
    return 2;
  }
  console.log(plan(testFiles(), readWeights(), count)[index - 1].files.join(" "));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
