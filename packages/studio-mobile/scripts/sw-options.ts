/**
 * モバイル / ブラウザ版 Service Worker 用の esbuild 設定（scripts/build.ts の本番ビルドと test/sw-shims.test.ts の整合性テストで共用）。
 * Studio 開発サーバーの処理（packages/studio/src/server など）について、node:* 組み込みモジュールを src/shims 配下の代替実装へ差し替えて単一のクラシックスクリプトにバンドルする。
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BuildOptions } from "esbuild";

const root = resolve(import.meta.dirname, "..");
export const shim = (name: string) => join(root, "src/shims", name);

/** node:* モジュール名 → 差し替え先 shim ファイル名の対応表（未登録モジュールは node-misc.ts にフォールバック）。 */
export const NODE_SHIMS: Readonly<Record<string, string>> = { fs: "node-fs.ts", path: "node-path.ts", crypto: "node-crypto.ts" };

/** 設定検証用 JSON Schema の種別一覧（@liminalia/project の configSchema が参照する対象）。 */
const SCHEMAS = ["liminalia", "cast", "lang"] as const;

/**
 * @liminalia/project の configSchema のインライン代替モジュールを生成する。
 * Service Worker 環境ではファイルシステム上の packages/project/schemas を読み込めないため、ビルド時に JSON Schema をバンドルへ埋め込み、
 * 呼び出しごとにディープコピーを返す（Node.js 版が毎回ファイルを読み直す挙動と揃える）。
 */
export function configSchemaModule(): string {
  const schemas = Object.fromEntries(SCHEMAS.map((name) => [name, JSON.parse(readFileSync(join(root, "../project/schemas", `${name}.schema.json`), "utf8")) as unknown]));
  return `const schemas = ${JSON.stringify(schemas)};\nexport function configSchema(name) { return JSON.parse(JSON.stringify(schemas[name])); }\n`;
}

/**
 * Service Worker バンドル用の esbuild オプションを返す。
 * build はビルド識別子、precache はインストール時のプリキャッシュ対象パス一覧、pinned は Service Worker 内に本文を固定保持する HTML / JSON マップ、
 * hashes は配信アセットの SHA-256 マップ（パス → 16進文字列、scripts/precache.ts の fileHashes）で、キャッシュ応答時の整合性検証（src/sw/integrity.ts）に使用する。
 */
export function swBuildOptions(build: string, precache: string[] = [], pinned: Record<string, string> = {}, hashes: Record<string, string> = {}, startupFiles: string[] = []): BuildOptions {
  return {
    entryPoints: [join(root, "src/sw/index.ts")],
    bundle: true,
    format: "iife",
    target: "es2022",
    platform: "browser",
    minify: true,
    logLevel: "warning",
    conditions: ["import"],
    define: {
      __BUILD__: JSON.stringify(build),
      __STARTUP_FILES__: JSON.stringify(startupFiles),
      __PRECACHE_FILES__: JSON.stringify(precache),
      __PINNED_FILES__: JSON.stringify(pinned),
      __FILE_HASHES__: JSON.stringify(hashes),
      "import.meta.url": JSON.stringify("file:///sw.js"),
    },
    plugins: [
      {
        name: "node-shims",
        setup(b) {
          b.onResolve({ filter: /^node:/ }, (a) => ({ path: shim(NODE_SHIMS[a.path.slice(5)] ?? "node-misc.ts") }));
          b.onResolve({ filter: /^@liminalia\/ks-import\/node$/ }, () => ({ path: shim("ks-import.ts") }));
          // AI エージェント起動パッケージの shim。モバイル / ブラウザ版では実行せず、Studio サーバー側の agents.ts が未対応として応答する
          b.onResolve({ filter: /^@liminalia\/agents$/ }, () => ({ path: shim("agents.ts") }));
          // ヘッドレスブラウザ / デスクトップ制御パッケージの shim。モバイル / ブラウザ版では使用しない（Chromium 未検出扱いとなる）
          b.onResolve({ filter: /^(playwright-core|electron)$/ }, () => ({ path: shim("node-misc.ts") }));
          // 設定ファイルの JSON Schema はディスクから読み込めないためインライン埋め込み版に差し替える（未知プロパティの検証を lim check と同一に動作させる）
          b.onLoad({ filter: /[\\/]packages[\\/]project[\\/]src[\\/]config-schema\.ts$/ }, () => ({ contents: configSchemaModule(), loader: "js" }));
        },
      },
    ],
  };
}
