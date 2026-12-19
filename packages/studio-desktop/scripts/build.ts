// デスクトップ版 Studio のメインプロセス、preload、初期画面（welcome / status / export / update）を esbuild で dist/ にバンドルする。
// エンジン側プロセス（src/engine/）は開発時はバンドルせず tsx で直接読み込み、配布パッケージ作成時のみ buildEngine でバンドルする。
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build as esbuild, type BuildOptions, type BuildResult } from "esbuild";

export const PACKAGE_DIR = resolve(import.meta.dirname, "..");

/** esbuild でビルドを実行し、バンドルされた入力ファイル一覧（metafile の inputs を絶対パス化したもの）を inputs に記録するラッパー。 */
function recording(inputs: Set<string>): (o: BuildOptions) => Promise<BuildResult> {
  return async (o) => {
    const r = await esbuild({ ...o, metafile: true });
    for (const i of Object.keys(r.metafile?.inputs ?? {})) inputs.add(resolve(i));
    return r;
  };
}

/**
 * Electron 45 のランタイム環境（Node 24 / Chromium 140）向けにデスクトップ版 Studio 本体をビルドする。
 * 配布用ビルド（dev: false、scripts/package.ts から呼び出し）ではミニファイを行い、ライセンスコメントやソースマップを出力しない。
 * 戻り値の inputs（バンドルされた全入力ファイルの絶対パス）は、配布パッケージの THIRD-PARTY-NOTICES.txt 生成時にサードパーティ製パッケージを抽出するために使用する
 * （legalComments: "none" で省略した著作権表示をそちらに集約する。scripts/third-party-notices.ts）。
 */
export async function buildDesktop({ dev = false }: { dev?: boolean } = {}): Promise<{ dist: string; inputs: string[] }> {
  const inputs = new Set<string>();
  const build = recording(inputs);
  const src = join(PACKAGE_DIR, "src");
  const dist = join(PACKAGE_DIR, "dist");
  rmSync(dist, { recursive: true, force: true });
  const common: BuildOptions = { bundle: true, logLevel: "warning", sourcemap: dev ? "inline" : false, minify: !dev, legalComments: "none", charset: "utf8" };
  await Promise.all([
    build({ ...common, entryPoints: [join(src, "main/main.ts")], outfile: join(dist, "main.cjs"), platform: "node", format: "cjs", target: "node22", external: ["electron", "esbuild"] }),
    build({ ...common, entryPoints: [join(src, "main/preload.ts")], outfile: join(dist, "preload.cjs"), platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
    build({ ...common, entryPoints: [join(src, "main/preload-export.ts")], outfile: join(dist, "preload-export.cjs"), platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
    build({ ...common, entryPoints: [join(src, "main/preload-studio.ts")], outfile: join(dist, "preload-studio.cjs"), platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
    build({ ...common, entryPoints: [join(src, "main/preload-test-play.ts")], outfile: join(dist, "preload-test-play.cjs"), platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
    build({ ...common, entryPoints: [join(src, "main/preload-update.ts")], outfile: join(dist, "preload-update.cjs"), platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
    build({ ...common, entryPoints: [join(src, "main/update-extract.ts")], outfile: join(dist, "update-extract.cjs"), platform: "node", format: "cjs", target: "node22" }),
    build({ ...common, entryPoints: [join(src, "pages/welcome.ts"), join(src, "pages/status.ts"), join(src, "pages/export.ts"), join(src, "pages/update.ts")], outdir: join(dist, "pages"), platform: "browser", format: "iife", target: "chrome140" }),
    // 画面用 CSS は Radix Colors とフォントの @import をバンドルする（フォントは woff2 のみを fonts/ に出力し、旧ブラウザ用の woff は除外）
    build({
      ...common,
      sourcemap: false,
      entryPoints: [join(src, "pages/pages.css")],
      outfile: join(dist, "pages/pages.css"),
      loader: { ".css": "css", ".woff2": "file", ".woff": "empty" },
      assetNames: "fonts/[name]-[hash]",
    }),
  ]);
  mkdirSync(join(dist, "pages"), { recursive: true });
  for (const f of readdirSync(join(src, "pages")).filter((f) => f.endsWith(".html"))) copyFileSync(join(src, "pages", f), join(dist, "pages", f));
  // プロジェクト未作成時のスタート画面用にデフォルトテンプレートの背景画像をコピーする
  copyFileSync(join(PACKAGE_DIR, "../../templates/default/assets/backgrounds/hill_dusk.webp"), join(dist, "pages/sample-hero.webp"));
  return { dist, inputs: [...inputs] };
}

/**
 * 配布パッケージ用のエンジン側コード（Resources/app/src/engine/）を out ディレクトリにビルドする。
 * run.ts と src/shared/ をバンドル・ミニファイして出力し、entry.mjs と hooks.mjs もミニファイして配置する（元の .ts ファイルは含めない）。
 *
 * entry.mjs のパスは外部 AI アシスタントの MCP 設定から参照されるため変更しないこと（src/main/assistants.ts）。
 * run.mjs を entry.mjs と単一ファイルにまとめないのは、静的 import が先頭に巻き上げられて tsx ローダー登録前に @liminalia/* が評価されるのを防ぐため。
 * @liminalia/* 等のパッケージはバンドルせず、プロジェクトのプラグインと同一インスタンスを共有できるようアプリ内の node_modules から読み込む。
 * バンドルされた入力ファイルの絶対パス一覧を返す（THIRD-PARTY-NOTICES.txt の生成に使用）。
 */
export async function buildEngine(out: string): Promise<string[]> {
  const inputs = new Set<string>();
  const build = recording(inputs);
  const engine = join(PACKAGE_DIR, "src/engine");
  rmSync(out, { recursive: true, force: true });
  const common: BuildOptions = { platform: "node", format: "esm", target: "node22", minify: true, sourcemap: false, legalComments: "none", charset: "utf8", logLevel: "warning" };
  // 起動されたサブコマンドが必要とするモジュールのみを読み込めるよう、動的 import 先をコード分割（splitting）して出力する
  await Promise.all([
    build({
      ...common,
      entryPoints: { run: join(engine, "run.ts") },
      outdir: out,
      outExtension: { ".js": ".mjs" },
      bundle: true,
      splitting: true,
      packages: "external",
    }),
    build({
      ...common,
      entryPoints: [join(engine, "entry.mjs")],
      outfile: join(out, "entry.mjs"),
      bundle: true,
      packages: "external",
      plugins: [{ name: "engine-run", setup: (b) => b.onResolve({ filter: /^\.\/run\.ts$/ }, () => ({ path: "./run.mjs", external: true })) }],
    }),
    build({ ...common, entryPoints: [join(engine, "hooks.mjs")], outfile: join(out, "hooks.mjs") }),
  ]);
  return [...inputs];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildDesktop({ dev: process.argv.includes("--dev") });
  console.log("dist/ を作りました");
}
