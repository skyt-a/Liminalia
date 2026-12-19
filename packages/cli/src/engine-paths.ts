import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

/**
 * CLI と連携するエンジン各パッケージ（web, desktop）のパス解決モジュール。以下の 3 つの配布・実行形態すべてに対応する:
 * 1. モノレポ開発環境: packages/cli の兄弟ディレクトリとして packages/web, packages/desktop が存在する。
 * 2. デスクトップ版 Studio 同梱環境: node_modules/@liminalia/cli の隣に @liminalia/web, @liminalia/desktop が配置される。
 * 3. npm パッケージ版 CLI（scripts/npm-pack.mjs）: desktop テンプレートは cli パッケージ直下に同梱され、@liminalia/web 等は cli 内の src/node_modules/@liminalia/ から Node のモジュール解決で検出される。
 */

/** CLI パッケージのルートディレクトリ（モノレポの packages/cli またはインストール先の @liminalia/cli）。 */
export const CLI_ROOT = resolve(import.meta.dirname, "..");

/** デスクトップ版ビルド用の Electron ホストテンプレート（main.cjs 等）のディレクトリパスを返す。 */
export function desktopDir(): string {
  const inside = join(CLI_ROOT, "desktop");
  return existsSync(join(inside, "main.cjs")) ? inside : resolve(CLI_ROOT, "../desktop");
}

/** Web プレイヤー（@liminalia/web）のパッケージディレクトリを返す（Node のモジュール解決を優先し、解決できない場合は兄弟ディレクトリへフォールバック）。 */
export function webDir(): string {
  try {
    return dirname(createRequire(import.meta.url).resolve("@liminalia/web/package.json"));
  } catch {
    // Studio パッケージ同梱時など exports フィールドの制約で ./package.json を直接 resolve できない場合は隣接ディレクトリを参照する
    return resolve(CLI_ROOT, "../web");
  }
}

/** CLI 自身の package.json を読み込む。 */
function cliPackage(): { version?: string; engines?: { node?: string }; liminalia?: { electron?: string } } {
  return JSON.parse(readFileSync(join(CLI_ROOT, "package.json"), "utf8")) as ReturnType<typeof cliPackage>;
}

/** CLI の動作に必要な Node.js バージョン範囲（engines.node）を返す（配布版では cli の package.json、モノレポではルート package.json を参照）。 */
export function nodeEngines(): string {
  const own = cliPackage().engines?.node;
  if (own) return own;
  try {
    return (JSON.parse(readFileSync(resolve(CLI_ROOT, "../../package.json"), "utf8")) as { engines?: { node?: string } }).engines?.node ?? "";
  } catch {
    // ルート package.json が存在しない配置（Studio アプリ同梱時など）では空文字を返してバージョンチェックをスキップする
    return "";
  }
}

/**
 * デスクトップ版ビルドで使用する Electron のバージョンを返す。
 * モノレポ環境では electron パッケージの package.json、Studio 実行時は自身の process.versions.electron、
 * npm 配布版 CLI ではパッケージング時に記録された package.json の liminalia.electron を順に参照する（バイナリ自体はビルド時にダウンロードされる）。いずれも見つからなければ null。
 */
export function electronVersion(): string | null {
  try {
    return (JSON.parse(readFileSync(createRequire(import.meta.url).resolve("electron/package.json"), "utf8")) as { version: string }).version;
  } catch {
    // electron パッケージがローカルに存在しない環境（Studio 同梱や npm 版 CLI）では後続のフォールバックで解決する
  }
  if (process.versions.electron) return process.versions.electron;
  return cliPackage().liminalia?.electron ?? null;
}

/** npm 等から node_modules 配下にインストールされた CLI かどうか判定する（true の場合、lim version でプロジェクト側の Git コミットを誤表示しないよう抑制する）。 */
export function installedFromPackage(): boolean {
  return /[\\/]node_modules[\\/]/.test(CLI_ROOT);
}
