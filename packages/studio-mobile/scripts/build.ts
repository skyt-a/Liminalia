/**
 * モバイル / ブラウザ版 Studio を dist/ にビルドする: 各ページ（Vite）と Service Worker（esbuild で単一のクラシックスクリプトにバンドル）。
 *   npx tsx packages/studio-mobile/scripts/build.ts
 * Studio とプレイヤーは import.meta.hot 経由で開発サーバー機能を利用するため、src/hot.ts の BroadcastChannel 実装に差し替える。
 */
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { build as esbuild } from "esbuild";
import { build as vite, type Plugin } from "vite";
import { studioSolid } from "@liminalia/studio/vite-solid";
import { buildExportPlayer } from "./export-player.ts";
import { swBuildOptions } from "./sw-options.ts";
import { distHtmlProblems, pageCspPlugin } from "./page-csp.ts";
import { fileHashes, precacheFiles } from "./precache.ts";
import { copyRecorded, mobileNoticePackages, noticeCoverageProblems, noticeInputsPlugin, renderMobileNotices, THIRD_PARTY_NOTICES_FILE } from "./third-party-notices.ts";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
/** dist に出力したサードパーティ製ファイル（バンドル済みモジュール、フォント、コピーしたバイナリ）のパス集合。THIRD-PARTY-NOTICES.txt の生成元にする（scripts/third-party-notices.ts）。 */
const noticeInputs = new Set<string>();

/** import.meta.hot を BroadcastChannel ベースの代替実装に置換し、Studio とプレイヤーの HMR / 開発サーバー連携をブラウザ内で動作させるプラグイン。 */
const hotPlugin: Plugin = {
  name: "liminalia-mobile-hot",
  enforce: "pre",
  transform(code, id) {
    if (!/packages\/(web|studio|std)\/src\/.*\.ts$/.test(id) || !code.includes("import.meta.hot")) return null;
    return { code: code.replaceAll("import.meta.hot", "globalThis.__LIMINALIA_HOT__"), map: null };
  },
};

/** プロジェクト情報をビルド成果物に埋め込まず、開いているワークスペースから動的に取得する仮想モジュール（標準プラグインを基本とし、同意済みプラグインのみ動的 import）。 */
const virtualPlugin: Plugin = {
  name: "liminalia-mobile-virtual",
  resolveId: (id) => (id === "virtual:liminalia/project" ? `\0${id}` : null),
  load(id) {
    if (id !== "\0virtual:liminalia/project") return null;
    return [
      `import { playerPlugins } from ${JSON.stringify(join(root, "src/app/plugin-session.ts").replaceAll("\\", "/"))};`,
      'import * as lang from "@liminalia/lang";',
      'import * as runtime from "@liminalia/runtime";',
      'import * as sdk from "@liminalia/sdk";',
      // プラグイン向け公開 API（@liminalia/sdk のエントリ）。実体はランタイムに登録された実装を呼び出す
      'import * as sdkWeb from "@liminalia/sdk/web";',
      'import * as sdkStd from "@liminalia/sdk/std";',
      'import * as webModule from "@liminalia/web";',
      'import commands, * as stdCommands from "@liminalia/std/commands";',
      'import web, * as stdWeb from "@liminalia/std/web";',
      // シナリオ編集に即座に追従できるよう、標準コマンドの描画コンポーネントは開発サーバーと同様に再生開始前に一括プリロードする
      'stdWeb.preloadStd("all");',
      // 標準画面テンプレート（メニュー、選択肢など）も起動時に読み込む（エクスポート版では初回表示時に遅延読み込み）
      'void webModule.loadScreenTemplates();',
      'globalThis.__LIM_MODULES__ = { "@liminalia/lang": lang, "@liminalia/runtime": runtime, "@liminalia/sdk": sdk, "@liminalia/sdk/web": sdkWeb, "@liminalia/sdk/std": sdkStd, "@liminalia/web": webModule, "@liminalia/std/commands": stdCommands, "@liminalia/std/web": stdWeb };',
      'export const project = await (await fetch("/__mobile/player")).json();',
      "const plugins = await playerPlugins();",
      "const extra = plugins.url ? await import(/* @vite-ignore */ plugins.url) : { commands: [], web: [] };",
      "plugins.installStylesheet();",
      "export const commandPlugins = [commands, ...extra.commands];",
      "export const webPlugins = [web, ...extra.web];",
    ].join("\n");
  },
};

/**
 * プロジェクトの画面スクリプト（virtual:liminalia/screen-scripts）および後続のカスタム CSS（virtual:liminalia/work-css）の仮想モジュール。
 * - screen-scripts: モバイル / ブラウザ版はプロジェクトコードを Vite で事前バンドルしないため空オブジェクトを返し、テンプレート画面のまま動作させる。
 * - work-css: プロジェクトの ui.css を Service Worker（GET /__mobile/work-css、url() 書き換え済み）から取得し、更新時は再取得してプレイヤーの src/work-css.ts にイベント通知する。
 */
const screenScriptsPlugin: Plugin = {
  name: "liminalia-mobile-screen-scripts",
  resolveId: (id) => (id === "virtual:liminalia/screen-scripts" ? `\0${id}` : null),
  load: (id) => (id === "\0virtual:liminalia/screen-scripts" ? "export const screenScripts = {};" : null),
};

const workCssPlugin: Plugin = {
  name: "liminalia-mobile-work-css",
  resolveId: (id) => (id === "virtual:liminalia/work-css" ? `\0${id}` : null),
  load(id) {
    if (id !== "\0virtual:liminalia/work-css") return null;
    return [
      'const load = async () => { try { const r = await fetch("/__mobile/work-css"); return r.ok ? await r.json() : []; } catch (e) { console.warn("作品の CSS を読めません", e); return []; } };',
      "export const workCss = await load();",
      'globalThis.__LIMINALIA_HOT__?.on("liminalia:work-css-changed", async () => window.dispatchEvent(new CustomEvent("liminalia:work-css", { detail: await load() })));',
    ].join("\n");
  },
};

/**
 * 標準コマンドの描画コンポーネント（@liminalia/std の web/index.ts が動的 import() するモジュール）を静的 import に変換して最初から読み込む。
 * モバイル / ブラウザ版は開発サーバーと同様に全コンポーネントを使用するためチャンク分割しない。動的 import のままだとプレイヤー（main.ts）の先頭 await により
 * 共通モジュールや CSS が細分化されて読み込み順が変わってしまうが、エントリの import 末尾に静的 import を追加することで元の CSS 順序を維持できる。
 */
const stdEagerPlugin: Plugin = {
  name: "liminalia-mobile-std-eager",
  enforce: "pre",
  transform(code, id) {
    if (!/packages\/std\/src\/web\/index\.ts$/.test(id)) return null;
    const imports: string[] = [];
    const out = code.replace(/import\("(\.\/[\w-]+\.ts)"\)/g, (_m, spec: string) => {
      const name = `__stdPart${imports.length}`;
      imports.push(`import * as ${name} from ${JSON.stringify(spec)};`);
      return `Promise.resolve(${name})`;
    });
    return { code: `${out}\n${imports.join("\n")}\n`, map: null };
  },
};

/**
 * 立ち絵の位置調整ページ（caster.html）。開発サーバーと共通の packages/web/caster.html を参照し、スクリプトパスのみ packages/web 基準に書き換える
 * （複製ファイルを持たないため）。
 */
const casterPage = join(root, "caster.html");
const casterPlugin: Plugin = {
  name: "liminalia-mobile-caster",
  enforce: "pre",
  resolveId: (id) => (id === casterPage ? id : null),
  load(id) {
    if (id !== casterPage) return null;
    return readFileSync(join(root, "../web/caster.html"), "utf8").replaceAll('"/src/caster/', '"../web/src/caster/');
  },
};

await vite({
  root,
  configFile: false,
  define: { "import.meta.env.VITE_LIMINALIA_DEFAULT_MUTED": JSON.stringify("1") },
  logLevel: "warn",
  publicDir: join(root, "public"),
  // ページごとの CSP 埋め込み（scripts/page-csp.ts）と、THIRD-PARTY-NOTICES.txt 用のサードパーティ製パッケージ収集
  plugins: [studioSolid(), hotPlugin, stdEagerPlugin, virtualPlugin, workCssPlugin, screenScriptsPlugin, casterPlugin, pageCspPlugin(root), noticeInputsPlugin(noticeInputs)],
  build: {
    outDir: dist,
    emptyOutDir: true,
    assetsDir: "m",
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: { index: join(root, "index.html"), app: join(root, "app/index.html"), studio: join(root, "studio.html"), player: join(root, "player.html"), caster: casterPage },
    },
  },
});

await buildExportPlayer(dist, [noticeInputsPlugin(noticeInputs)]);

// プロジェクトプラグインをブラウザ内でバンドルするための esbuild-wasm（サイズが大きいため使用時に遅延読み込み）
copyRecorded(noticeInputs, join(root, "../../node_modules/esbuild-wasm/esbuild.wasm"), join(dist, "esbuild.wasm"));
// プロジェクト未作成時のエントリ画面背景として、デフォルトテンプレートの背景画像をコピーする
copyFileSync(join(root, "../../templates/default/assets/backgrounds/hill_dusk.webp"), join(dist, "sample-hero.webp"));
// サンプルを開くときだけ取得する。両言語で同じ素材は一度だけ配る。
for (const [target, source, paths] of [
  ["shared", "default", ["assets", "icon.png"]],
  ["sample-ja", "default", ["liminalia.json", "cast.json", "scenario", "tests", "素材について.txt"]],
  ["sample-en", "default-en", ["liminalia.json", "cast.json", "scenario", "tests", "SAMPLE-ASSETS.txt"]],
] as const) {
  for (const path of paths) cpSync(join(root, "../../templates", source, path), join(dist, "template", target, path), { recursive: true });
}

// 先に Service Worker を仮バンドルして依存パッケージを収集する（プリキャッシュ一覧はまだ空。後段で一覧を確定させてから再バンドルする）
const swInputs = (await esbuild({ ...swBuildOptions("", []), write: false, metafile: true })).metafile!.inputs;
for (const input of Object.keys(swInputs)) noticeInputs.add(resolve(input));
// サードパーティ製パッケージのライセンス全文を収集・検証する（ライセンス文を解決できないパッケージがあればここでビルドを中断。@zip.js/zip.js なども対象）
const notices = mobileNoticePackages(noticeInputs);
const missing = noticeCoverageProblems(readdirSync(dist, { recursive: true, encoding: "utf8" }), notices);
if (missing.length > 0) throw new Error(`第三者のライセンスの一覧が足りません:\n${missing.join("\n")}`);
copyFileSync(join(root, "../../LICENSE"), join(dist, "LICENSE.txt"));
writeFileSync(join(dist, THIRD_PARTY_NOTICES_FILE), renderMobileNotices(notices));
const htmlProblems = distHtmlProblems(dist);
if (htmlProblems.length > 0) throw new Error(`ページの CSP が足りません:\n${htmlProblems.join("\n")}`);

const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
// ブラウザで開くひな形と同じファイルだけを ZIP にする。編集したファイルや Studio 用の状態は含めない。
for (const lang of ["ja", "en"]) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { level: 0, useWebWorkers: false });
  for (const part of ["shared", `sample-${lang}`]) {
    const dir = join(dist, "template", part);
    for (const file of walk(dir).sort()) {
      const path = relative(dir, file).replaceAll("\\", "/");
      await zip.add(path, new Uint8ArrayReader(readFileSync(file)), { lastModDate: new Date(2020, 0, 1), extendedTimestamp: false });
    }
  }
  writeFileSync(join(dist, "template", `liminalia-sample-${lang}.zip`), await zip.close());
}
// オフラインでも起動できるよう、ページと静的アセットをプリキャッシュ対象として列挙する
const files = walk(dist).map((f) => `/${relative(dist, f)}`);
// フォントはファイル数が多いため使用分のみ Service Worker がオンデマンドでキャッシュし、テンプレートは新規作成時に取得する。配信されない _headers は除外する
const pages = precacheFiles(files);
writeFileSync(join(dist, "precache.json"), JSON.stringify(pages));
// ハッシュ付きファイル名を持たない HTML シェルやエクスポート用ファイル一覧は、Service Worker 自身と同一バージョンの内容を固定埋め込み（pinned）にする
const pinned = Object.fromEntries(pages.filter((name) => name === "/app/" || name.endsWith(".html") || name === "/export-player/files.json")
  .map((name) => [name, readFileSync(join(dist, name === "/app/" ? "/app/index.html" : name), "utf8")]));
// 配信アセットの SHA-256 マップ。Cache Storage は同意済みプラグインから書き換えられ得るため、Service Worker が応答前に整合性を検証する（src/sw/integrity.ts）
const hashes = fileHashes(files, (f) => readFileSync(join(dist, f)), Object.keys(pinned));
// 初回は小さなチャンクをまとめて取得する。大きなファイルは JSON の展開時に複製しない。
// 一括取得用の JSON 自体はキャッシュせず、展開後に通常と同じファイル単位で検証、保存する。
const startupFiles = pages.filter((name) => /\.(?:js|css)$/.test(name) && hashes[name] && statSync(join(dist, name)).size <= 128 * 1024);
writeFileSync(join(dist, "startup.json"), JSON.stringify(Object.fromEntries(
  startupFiles.map((name) => [name, readFileSync(join(dist, name), "utf8")]),
)));
const marker = "__liminalia_mobile_build_marker__";
const worker = (await esbuild({ ...swBuildOptions(marker, pages, pinned, hashes, startupFiles), write: false })).outputFiles![0]!.text;
if (!worker.includes(marker)) throw new Error("Studio worker build marker missing");
const build = createHash("sha256");
for (const f of files.sort()) build.update(f).update(readFileSync(join(dist, f)));
build.update(worker);
writeFileSync(join(dist, "sw.js"), worker.replaceAll(marker, build.digest("hex").slice(0, 12)));
console.log(`dist: ${files.length} ファイル`);
