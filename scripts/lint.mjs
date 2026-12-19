#!/usr/bin/env node
/**
 * リポジトリ全体のカスタム lint 実行スクリプト。
 * - Biome（biome.json）: 未処理の Promise、未使用の変数・import、理由コメントのない空ブロック（catch {} や .catch(() => {})）を検出する。
 * - scripts/silent-catch.mjs: エラー値を使わずに握り潰す catch（catch { return null; } や .catch(() => undefined) など）を検出する（liminalia/noSilentCatch）。
 * 既存の検出件数は scripts/lint-baseline.json（ルール → ファイル → 件数）に記録されており、ベースラインより増加した場合のみエラー終了する。
 *
 *   pnpm run lint                 ベースラインから増加した箇所を表示（増加があれば終了コード 1）
 *   pnpm run lint --update     現在の検出件数でベースラインを更新（修正による減少の反映、または新規許容時）
 *
 * 空ブロックは内部に理由コメントを書けば対象外になる（Biome の noEmptyBlockStatements）。
 * エラーを捨てる catch も、理由コメントを添えるかロガー等で通知・記録していれば対象外になる。
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { silentCatchDiagnostics } from "./silent-catch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(root, "scripts/lint-baseline.json");
const bin = join(root, "node_modules/.bin", process.platform === "win32" ? "biome.cmd" : "biome");
const changedOnly = process.argv.includes("--changed");
const LINTABLE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx|json|jsonc|css)$/;

function gitChangedFiles() {
  const raw = execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: root, encoding: "utf8" });
  const files = [];
  for (const line of raw.split("\n")) {
    if (!line || line.length < 4) continue;
    const status = line.slice(0, 2);
    if (status.includes("D")) continue;
    let file = line.slice(3).trim();
    if (file.includes(" -> ")) file = file.split(" -> ").pop();
    if (file.startsWith('"') && file.endsWith('"')) file = JSON.parse(file);
    if (LINTABLE.test(file) && existsSync(join(root, file))) files.push(file);
  }
  return [...new Set(files)];
}

function runBiome(files = null) {
  const args = ["lint", "--reporter=json", "--max-diagnostics=none", ...(files ?? [])];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
    const chunks = [];
    child.stdout.on("data", (c) => chunks.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      const out = Buffer.concat(chunks).toString("utf8");
      if (!out && code !== 0) return reject(new Error(`biome が終了コード ${code} で失敗しました`));
      resolve(out ? JSON.parse(out).diagnostics : []);
    });
  });
}

const targetFiles = changedOnly ? gitChangedFiles() : null;
if (changedOnly && targetFiles.length === 0) {
  console.log("変更された lint 対象ファイルはありません");
  process.exit(0);
}

// Biome（別プロセス）と silent-catch（Node 側）を並列で走らせる
const biomePromise = runBiome(targetFiles);
const silentDiagnostics = silentCatchDiagnostics(root, targetFiles);
const diagnostics = [...(await biomePromise), ...silentDiagnostics];
const broken = diagnostics.filter((d) => !d.category?.startsWith("lint/"));
const counts = {};
for (const d of diagnostics.filter((x) => x.category?.startsWith("lint/"))) {
  const rule = d.category.slice("lint/".length);
  const file = d.location.path;
  counts[rule] ??= {};
  counts[rule][file] = (counts[rule][file] ?? 0) + 1;
}
const sortDeep = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, typeof v === "object" ? sortDeep(v) : v]));
const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);

if (process.argv.includes("--update")) {
  writeFileSync(BASELINE, `${JSON.stringify(sortDeep(counts), null, 2)}\n`);
  for (const [rule, files] of Object.entries(sortDeep(counts))) console.log(`${rule}: ${total(files)} 件`);
  console.log(`${BASELINE} を書き直しました`);
  process.exit(0);
}

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
const github = !!process.env.GITHUB_ACTIONS;
const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
let failed = false;
for (const d of broken) {
  failed = true;
  console.error(`${d.location?.path ?? "biome"}: ${d.message}`);
}
const rules = [...new Set([...Object.keys(baseline), ...Object.keys(counts)])].sort();
for (const rule of rules) {
  const now = counts[rule] ?? {};
  const before = baseline[rule] ?? {};
  const grown = Object.keys(now).filter((f) => now[f] > (before[f] ?? 0));
  if (!changedOnly) console.log(`${rule}: ${total(now)} 件（記録 ${total(before)} 件）`);
  for (const file of grown) {
    failed = true;
    for (const d of diagnostics.filter((x) => x.category === `lint/${rule}` && x.location.path === file)) {
      const line = d.location.start?.line ?? 1;
      console.log(`  ${file}:${line} ${d.message}`);
      if (github) console.log(`::error file=${file},line=${line},title=${rule}::${esc(`${d.message}（このファイルで記録の ${before[file] ?? 0} 件から増えました）`)}`);
    }
  }
}
if (failed) {
  console.log("増えた所を直してください。空のブロックと失敗を捨てる catch は、理由をコメントで書けば数えません（失敗は記録して知らせるのがよい所もあります）。認めるときは pnpm run lint --update で記録を書き直します");
  process.exit(1);
}
if (changedOnly) {
  console.log(`変更ファイル ${targetFiles.length} 件の lint に問題ありません`);
  process.exit(0);
}
const shrunk = rules.some((r) => total(counts[r] ?? {}) < total(baseline[r] ?? {}));
if (shrunk) console.log("記録より減りました。pnpm run lint --update で記録を書き直せます");
