/**
 * サイトビルド前にエンジン本体から各種データ・試遊デモ・配布 ZIP を一括生成するスクリプト（ビルドごとに再生成してエンジン仕様と同期させる）:
 * - src/data/reference.json: コマンドリファレンスデータ（コマンドレジストリから生成）
 * - src/data/functions.json: 式で使える組み込み関数データ（scripts/functions.ts）
 * - public/schemas/: 設定ファイル用 JSON Schema（packages/project/schemas、`lim new` が出力する "$schema" の参照先）
 * - public/play/: トップページ埋め込みのインタラクティブガイド（site/guide/ のブラウザ向けビルド）
 * - public/play-tutorial/: チュートリアル完成版ゲームの試遊ビルド（site/tutorial/）
 * - public/downloads/tutorial-assets.zip: チュートリアル用配布アセット（site/tutorial-kit/）
 * - public/play-examples/<name>/ と public/downloads/example-<name>.zip: サンプルプロジェクト（examples/lighthouse, lighthouse-en）の試遊ビルドとプロジェクト ZIP
 * 事前にリポジトリルートで `npm install` しておくこと。
 */
import prepareReference from "./prepare-reference.mjs";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lim = resolve(site, "../packages/cli/bin/lim.mjs");
const run = (args) => execFileSync(process.execPath, [lim, ...args], { stdio: "inherit", cwd: resolve(site, "..") });

// このプロセスからビルドする試遊用プレイヤーだけを初期状態で消音する。
process.env.VITE_LIMINALIA_DEFAULT_MUTED = "1";

console.log("● コマンドのリファレンス");
prepareReference();
// 設定ファイル用の JSON Schema をコピーする（liminalia.json 等の "$schema" の配信先）
execFileSync(process.execPath, [join(site, "scripts/prepare-schemas.mjs")], { stdio: "inherit", cwd: site });
// コマンドリファレンス「この例を再生」用のデモプロジェクトを生成して public/play-ref/ にビルドする（reference.json 生成後に実行）
execFileSync(process.execPath, [join(site, "scripts/prepare-ref-demo.mjs")], { stdio: "inherit", cwd: site });
// AI 向けシナリオ記述ガイドを出力する（`lim mcp` の scenario_guide と同一内容、llms-full.txt から参照）
execFileSync(process.execPath, ["--import", "tsx", join(site, "scripts/scenario-guide.ts"), join(site, "src/data/scenario-guide.md")], { stdio: "inherit", cwd: resolve(site, "..") });

const games = [
  { dir: "guide", id: "liminalia_guide", out: "play" },
  { dir: "tutorial", id: "library_shiori", out: "play-tutorial" },
  // ショーケース掲載のサンプルプロジェクト（プロシージャル生成の画像・音声アセットを使用）
  { dir: "../examples/lighthouse", id: "lighthouse", out: "play-examples/lighthouse" },
  { dir: "../examples/lighthouse-en", id: "lighthouse_en", out: "play-examples/lighthouse-en" },
];
for (const g of games) {
  const root = join(site, g.dir);
  if (!existsSync(join(root, "liminalia.json"))) continue;
  console.log(`● ${g.dir} のゲーム`);
  rmSync(join(root, "dist/browser", g.id), { recursive: true, force: true });
  run(["build", root, "browser", "--no-verify"]);
  rmSync(join(site, "public", g.out), { recursive: true, force: true });
  cpSync(join(root, "dist/browser", g.id), join(site, "public", g.out), { recursive: true });
}

// 記事内スクリーンショットの縮小版（幅 900px / 640px、srcset 配信用）を生成する
execFileSync(process.execPath, [join(site, "scripts/shots-small.mjs")], { stdio: "inherit", cwd: site });

// チュートリアルで使用する素材一式（tutorial-kit/）を ZIP 化する
const zip = join(site, "public/downloads/tutorial-assets.zip");
mkdirSync(dirname(zip), { recursive: true });
rmSync(zip, { force: true });
execFileSync("zip", ["-q", "-r", "-X", zip, "."], { cwd: join(site, "tutorial-kit") });

// サンプルプロジェクトの配布用 ZIP を作成する（ビルド出力 dist/ や Studio 用メタデータ .liminalia/ は除外）
for (const name of ["lighthouse", "lighthouse-en"]) {
  const out = join(site, `public/downloads/example-${name}.zip`);
  rmSync(out, { force: true });
  execFileSync("zip", ["-q", "-r", "-X", out, name, "-x", `${name}/dist/*`, `${name}/.liminalia/*`, `${name}/exports/*`, "*/.DS_Store"], { cwd: join(site, "../examples") });
}

// 「ブラウザで試す」ページの埋め込みプレイヤーとエディタ（public/try/）を生成する
execFileSync(process.execPath, [join(site, "scripts/prepare-try.mjs")], { stdio: "inherit" });

// チュートリアル各章の完了時点プロジェクト ZIP（public/downloads/tutorial-chNN.zip）と試遊ビルド（public/play-tutorial-chNN/）を生成する
execFileSync(process.execPath, [join(site, "scripts/prepare-chapters.mjs")], { stdio: "inherit" });
