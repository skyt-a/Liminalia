/**
 * サードパーティ製 OSS ライセンス一覧（src/data/third-party.ts）を、ビルド済みデスクトップ版 Studio と CLI の依存関係から再生成する。
 *
 *   node site/scripts/third-party.mjs "<Liminalia Studio.app のパス>"
 *
 * - STUDIO: アプリバンドル内 Contents/Resources/app/node_modules のパッケージ一覧（内部の @liminalia/* を除く）
 * - CLI: packages/cli の dependencies（@liminalia/* を除く）とローカルにインストール済みのバージョン
 * - Electron / Vite のバージョン: アプリ同梱の Electron Framework と CLI が依存する Vite
 * - VSCODE: VS Code 拡張（.vsix）の生成処理（packages/vscode/scripts/third-party-notices.ts）に合わせて手動管理するため既存の定義を維持する
 * - LICENSES: 一覧に登場する各ライセンス識別子と SPDX ライセンスページ URL の対応表
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const out = join(site, "src/data/third-party.ts");

const app = process.argv[2];
if (!app || !existsSync(join(app, "Contents/Resources/app/node_modules"))) {
  console.error('使い方: node site/scripts/third-party.mjs "<Liminalia Studio.app のパス>"（Mac 版のアプリ）');
  process.exit(1);
}

const json = (p) => JSON.parse(readFileSync(p, "utf8"));

/** package.json の license フィールドを SPDX 式文字列に正規化する（旧形式の { type } や licenses 配列にも対応し、外側の括弧は除去する）。 */
function licenseOf(pkg) {
  if (pkg.name === "@anthropic-ai/claude-agent-sdk") return "Claude Agent SDK";
  let l = pkg.license ?? pkg.licenses;
  if (Array.isArray(l)) l = l.map((x) => (typeof x === "string" ? x : x.type)).join(" OR ");
  else if (l && typeof l === "object") l = l.type;
  if (typeof l !== "string" || l === "") throw new Error(`ライセンスが書かれていません: ${pkg.name}@${pkg.version}`);
  return l.replace(/^\((.*)\)$/, "$1");
}

/** node_modules 配下のサードパーティパッケージを再帰的に収集し、パッケージ名ごとにバージョン一覧をまとめる。 */
function collect(dir, found = new Map()) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (name.startsWith("@")) {
      collect(p, found);
      continue;
    }
    const pj = join(p, "package.json");
    if (!existsSync(pj)) continue;
    const pkg = json(pj);
    if (!pkg.name.startsWith("@liminalia/")) {
      const seen = found.get(pkg.name) ?? { versions: new Set(), licenses: new Set() };
      seen.versions.add(pkg.version);
      seen.licenses.add(licenseOf(pkg));
      found.set(pkg.name, seen);
    }
    if (existsSync(join(p, "node_modules"))) collect(join(p, "node_modules"), found);
  }
  return found;
}

const byVersion = (a, b) => a.localeCompare(b, "en", { numeric: true });
const rows = (found) =>
  [...found.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([name, s]) => [name, [...s.versions].sort(byVersion).join("、"), [...s.licenses].join("、")]);

const resources = join(app, "Contents/Resources/app");
const studioVersion = json(join(resources, "package.json")).version;
const plist = join(app, "Contents/Frameworks/Electron Framework.framework/Resources/Info.plist");
const studioElectron = execFileSync("plutil", ["-extract", "CFBundleVersion", "raw", plist], { encoding: "utf8" }).trim();
const studio = rows(collect(join(resources, "node_modules")));

const cliPkg = json(join(repo, "packages/cli/package.json"));
/** 指定パッケージの package.json を探して読み込む（package.json を exports に公開していないパッケージにも対応するため packages/cli から親ディレクトリの node_modules を順に辿る）。 */
function installed(name) {
  for (let d = join(repo, "packages/cli"); ; d = dirname(d)) {
    const p = join(d, "node_modules", name, "package.json");
    if (existsSync(p)) return json(p);
    if (d === repo || d === dirname(d)) throw new Error(`入っていません: ${name}（npm install を先に）`);
  }
}
const cli = Object.keys(cliPkg.dependencies ?? {})
  .filter((n) => !n.startsWith("@liminalia/"))
  .sort((a, b) => a.localeCompare(b, "en"))
  .map((n) => {
    const pkg = installed(n);
    return [n, pkg.version, licenseOf(pkg)];
  });
const gameElectron = cli.find(([n]) => n === "electron")?.[1];
const gameVite = cli.find(([n]) => n === "vite")?.[1];
if (!gameElectron || !gameVite) throw new Error("lim の依存に electron と vite がありません");

// VS Code 拡張向けのパッケージ一覧は既存ファイルの内容をそのまま維持する
const current = existsSync(out) ? readFileSync(out, "utf8") : "";
const vscode = /export const VSCODE[^=]*= (\[[\s\S]*?\n\]);/.exec(current)?.[1] ?? "[]";

const ids = new Set();
for (const [, , l] of [...studio, ...cli, ...eval(vscode)]) for (const id of l.split(/、| AND | OR /)) ids.add(id.trim());
const licenses = [...ids].sort((a, b) => a.localeCompare(b, "en")).map((id) => [id, id === "Claude Agent SDK" ? "https://code.claude.com/docs/en/legal-and-compliance" : `https://spdx.org/licenses/${id}.html`]);

const list = (r) => `[\n${r.map((x) => `  ${JSON.stringify(x)},`).join("\n")}\n]`;
writeFileSync(
  out,
  `/**
 * オープンソースの部品の表（日本語版と英語版の /license/third-party/ が読む）。
 * VSCODE 以外は site/scripts/third-party.mjs が組み立てた制作アプリ（Mac、Apple Silicon）と lim の依存から作る。手で直さない。
 */

/** 下の STUDIO の表を作った制作アプリの版（エンジンの版 data/version.ts とは別に、表を作り直したときに変わる）。 */
export const STUDIO_LIST_VERSION = ${JSON.stringify(studioVersion)};
/** 制作アプリに入っている Electron の版。 */
export const STUDIO_ELECTRON = ${JSON.stringify(studioElectron)};
/** 書き出したデスクトップ版に入る Electron と、書き出しに使う Vite の版（lim の依存）。 */
export const GAME_ELECTRON = ${JSON.stringify(gameElectron)};
export const GAME_VITE = ${JSON.stringify(gameVite)};
export const STUDIO: [string, string, string][] = ${list(studio)};
export const VSCODE: [string, string, string][] = ${vscode};
export const CLI: [string, string, string][] = ${list(cli)};
export const LICENSES: [string, string][] = ${list(licenses)};
`,
);
console.log(`${out}（制作アプリ ${studioVersion} の部品 ${studio.length} 個、lim ${cli.length} 個、ライセンス ${licenses.length} 種類）`);
