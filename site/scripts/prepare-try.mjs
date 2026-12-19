/**
 * 「ブラウザで試す」プレイグラウンド（src/pages/try.astro）用の静的アセット一式を public/try/ に生成するスクリプト。
 * - public/try/play/: 埋め込みプレイヤー。標準テンプレート（templates/default）のアセットとキャストに try/sample.lim を組み合わせたプロジェクトを
 *   `lim build browser` でビルドし、index.html のエンジン読み込み前に try/bridge.js を注入する
 *   （エンジン本体には手を加えず、シナリオ取得処理をフックしてエディタ上の編集内容を返す）。
 *   英語ページ（/en/try/）のサンプル（try/sample.en.lim）向けに英語キャラクター名・話者名のエイリアス（try/aliases.en.json）と "en" 言語設定を追加する。
 * - public/try/editor.js: シナリオエディタとリアルタイム構文チェッカー（CodeMirror と @liminalia/lang 等を esbuild で単一バンドル化）。
 *   補完・検証用のキャラクター名とアセット一覧は標準テンプレートの定義を埋め込む。
 * - public/try/kit/ と public/try/kit.json: 「プロジェクトとして保存」の ZIP 生成用テンプレート一式。`lim new` の初期出力からサンプルシナリオと
 *   テストを除いたベース構成（編集中のシナリオを scenario/start.lim として追加する）。英語版では liminalia.en.json と cast.en.json に差し替える。
 * 事前にリポジトリルートで `npm install` しておくこと。
 *   node site/scripts/prepare-try.mjs
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const lim = join(repo, "packages/cli/bin/lim.mjs");
const kit = join(repo, "templates/default");
const out = join(site, "public/try");
const { build } = createRequire(join(repo, "package.json"))("esbuild");

const kitConfig = JSON.parse(readFileSync(join(kit, "liminalia.json"), "utf8"));
const cast = JSON.parse(readFileSync(join(kit, "cast.json"), "utf8"));
// 英語サンプル用の名前マッピング（英語名 → 標準テンプレートの日本語名）。キャラクターは同一立ち絵を参照する別キーとして複製し、話者は一覧へ追加する
const aliases = JSON.parse(readFileSync(join(site, "try/aliases.en.json"), "utf8"));
for (const [en, ja] of Object.entries(aliases.cast)) cast.cast[en] = cast.cast[ja];
cast.speakers = [...new Set([...cast.speakers, ...Object.keys(aliases.speakers)])];
const walk = (dir) => readdirSync(dir).flatMap((n) => (n.startsWith(".") ? [] : statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
/** アセット種別ディレクトリ名 → 相対ファイルパス配列のマップ（例: characters → ["akari/normal.webp", ...]）。 */
const assets = Object.fromEntries(
  readdirSync(join(kit, "assets"))
    .filter((n) => statSync(join(kit, "assets", n)).isDirectory())
    .map((folder) => [folder, walk(join(kit, "assets", folder)).map((f) => relative(join(kit, "assets", folder), f).split(sep).join("/")).sort()]),
);

// ---- 埋め込みプレイヤーのビルド ----
console.log("● 試し書きのプレイヤー");
const work = mkdtempSync(join(tmpdir(), "liminalia-try-"));
try {
  cpSync(join(kit, "assets"), join(work, "assets"), { recursive: true });
  writeFileSync(join(work, "cast.json"), `${JSON.stringify(cast, null, 2)}\n`);
  mkdirSync(join(work, "scenario"));
  cpSync(join(site, "try/sample.lim"), join(work, "scenario", `${kitConfig.entry}.lim`));
  // 編集内容を常に即時反映させるため Service Worker キャッシュ（offline）を無効化し、セーブ領域も他デモと分離する
  const config = { ...kitConfig, id: "liminalia_try", title: "試し書き", languages: ["ja", "en"], build: { ...kitConfig.build, browser: { ...kitConfig.build?.browser, offline: false } } };
  writeFileSync(join(work, "liminalia.json"), `${JSON.stringify(config, null, 2)}\n`);
  execFileSync(process.execPath, [lim, "build", work, "browser", "--no-verify"], { stdio: "inherit", cwd: repo });
  rmSync(out, { recursive: true, force: true });
  cpSync(join(work, "dist/browser", config.id), join(out, "play"), { recursive: true });
} finally {
  rmSync(work, { recursive: true, force: true });
}
const page = join(out, "play/index.html");
const html = readFileSync(page, "utf8");
const at = html.indexOf('<script type="module"');
if (at < 0) throw new Error("書き出しの index.html にエンジンの script が見つかりません");
const bridge = `\n${readFileSync(join(site, "try/bridge.js"), "utf8").trim()}\n`;
// ビルド出力の CSP はインラインスクリプトを SHA-256 ハッシュで許可しているため、注入した bridge スクリプトのハッシュも script-src に追加する
// （追加しないと CSP でブロックされ、エディタの内容ではなくビルド時に同梱した初期サンプルが再生されてしまう）
const hash = `'sha256-${createHash("sha256").update(bridge, "utf8").digest("base64")}'`;
const withCsp = html.replace(/(<meta http-equiv="Content-Security-Policy" content="[^"]*?script-src 'self')/, `$1 ${hash}`);
if (withCsp === html) throw new Error("書き出しの index.html の CSP に script-src が見つかりません");
writeFileSync(page, `${withCsp.slice(0, at + withCsp.length - html.length)}<script>${bridge}</script>\n    ${withCsp.slice(at + withCsp.length - html.length)}`);

// ---- 「プロジェクトとして保存」用テンプレートの生成 ----
console.log("● 試し書きのプロジェクトのひな形");
const kitWork = mkdtempSync(join(tmpdir(), "liminalia-try-kit-"));
try {
  const dir = join(kitWork, "my-story");
  execFileSync(process.execPath, [lim, "new", dir, "--title", "試し書き", "--id", "my_story"], { stdio: "ignore", cwd: repo });
  // テンプレート既定のサンプルシナリオとテストは除外する（保存時にエディタ上のシナリオを start.lim として書き込むため）
  rmSync(join(dir, "scenario"), { recursive: true, force: true });
  rmSync(join(dir, "tests"), { recursive: true, force: true });
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8"));
  if (config.entry !== kitConfig.entry) throw new Error(`ひな形の entry が ${config.entry} です（試し書きは ${kitConfig.entry} に書く）`);
  writeFileSync(join(dir, "liminalia.en.json"), `${JSON.stringify({ ...config, title: "My story", languages: ["en"] }, null, 2)}\n`);
  const kitCast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8"));
  const enCast = {
    ...kitCast,
    speakers: Object.keys(aliases.speakers),
    cast: Object.fromEntries(Object.entries(aliases.cast).map(([en, ja]) => [en, kitCast.cast[ja]])),
  };
  writeFileSync(join(dir, "cast.en.json"), `${JSON.stringify(enCast, null, 2)}\n`);
  const kitOut = join(out, "kit");
  rmSync(kitOut, { recursive: true, force: true });
  cpSync(dir, kitOut, { recursive: true });
  // ドット始まりのファイルを除外する静的ホスティング環境に備えて "gitignore" にリネームして配置する（ZIP 生成時に ".gitignore" へ戻す）
  if (existsSync(join(kitOut, ".gitignore"))) renameSync(join(kitOut, ".gitignore"), join(kitOut, "gitignore"));
  const kitFiles = walk(kitOut).map((f) => relative(kitOut, f).split(sep).join("/")).filter((f) => !f.endsWith(".en.json")).sort();
  writeFileSync(join(out, "kit.json"), `${JSON.stringify({ folder: "my-story", entry: config.entry, files: kitFiles })}\n`);
} finally {
  rmSync(kitWork, { recursive: true, force: true });
}

// ---- エディタと構文チェッカーのバンドル ----
console.log("● 試し書きの書く欄");
/** 仮想モジュール "try:kit" としてキャラクター定義とアセット一覧をエディタへ埋め込む esbuild プラグイン。 */
const kitPlugin = {
  name: "try-kit",
  setup(b) {
    b.onResolve({ filter: /^try:kit$/ }, () => ({ path: "kit", namespace: "try-kit" }));
    b.onLoad({ filter: /.*/, namespace: "try-kit" }, () => ({
      contents: `export const KIT = ${JSON.stringify({ cast: cast.cast, speakers: cast.speakers, assets })};`,
      loader: "js",
    }));
  },
};
const common = { bundle: true, format: "esm", target: "es2022", platform: "browser", minify: true, legalComments: "none", logLevel: "warning" };
await build({
  ...common,
  entryPoints: [join(site, "try/editor.ts")],
  outfile: join(out, "editor.js"),
  loader: { ".lim": "text" },
  plugins: [kitPlugin],
});

const size = (p) => (statSync(p).isDirectory() ? readdirSync(p).reduce((n, f) => n + size(join(p, f)), 0) : statSync(p).size);
const kb = (n) => `${Math.round(n / 1024)} KB`;
console.log(`  public/try/play（${kb(size(join(out, "play")))}）、public/try/editor.js（${kb(size(join(out, "editor.js")))}）`);
if (!existsSync(join(out, "play/project/scenario", `${kitConfig.entry}.lim`))) throw new Error("プレイヤーにシナリオが入っていません");
