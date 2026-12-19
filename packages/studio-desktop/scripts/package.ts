import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { packager } from "@electron/packager";
import { parseStudioSigningInput, SIGNING_ERRORS, studioWindowsSignEnv } from "../../../scripts/studio-release-env.mjs";
import { checkMacSigning, notarizeMacApp, notMachO, signMacApp } from "../../cli/src/sign/mac.ts";
import { signError, signWindowsFile } from "../../cli/src/sign/windows.ts";
import { zipFolder } from "../../cli/src/zip.ts";
import { ELECTRON_LICENSE_FILES, macAppZip } from "../../cli/src/commands/build.ts";
import { applyFuses } from "../../cli/src/fuses.ts";
import { buildInstaller, fileVersion, findMakensis, makensisHowTo } from "../../cli/src/installer/nsis.ts";
import { BUNDLE_ID, WINDOWS_APP_ENTRIES } from "../src/main/app-update.ts";
import { buildDesktop, buildEngine, PACKAGE_DIR } from "./build.ts";
import { buildStudioBundle } from "./studio-bundle.ts";
import { distributionFields, studioRelease, type StudioRelease, type Target } from "./signing.ts";
import { cloneMacApp, installAfterPackage } from "./install.ts";
import { appsUnder, forgetApps } from "./launch-services.ts";
import { runSmoke } from "./smoke.ts";
import { appPackages, renderAppNotices, THIRD_PARTY_NOTICES_FILE } from "./third-party-notices.ts";
import { assertNativeIntegrity, nativeIntegrity } from "./native-integrity.ts";

/**
 * デスクトップ版 Studio の配布パッケージをビルドするスクリプト。
 *
 *   pnpm run studio:package <mac|windows|all> [--no-verify] [--universal | --arch arm64|x64] [--version <版>] [--no-install]
 *
 * 出力先は packages/studio-desktop/out/<版>/（既定バージョンはリポジトリ直下 package.json のエンジンバージョン。--version 指定時は同梱エンジンも同じバージョンに揃える）:
 *   - mac-arm64/Liminalia Studio.app（Apple Silicon 用）、mac-x64/（Intel 用。署名証明書未設定時は ad-hoc 署名のみ）
 *   - Liminalia-Studio-<版>-mac-arm64.zip / .dmg、-mac-x64.zip / .dmg
 *     （アーキテクチャ別ビルドでは Electron バイナリが単一アーキテクチャ分になりサイズを約半分に抑えられる。
 *      --universal 指定時は両対応の mac/Liminalia Studio.app と -mac.zip / .dmg を生成、--arch 指定時は片方のみ生成）
 *   - windows/Liminalia Studio/（x64）および Liminalia-Studio-<版>-windows-x64.zip
 *   - Liminalia-Studio-<版>-windows-x64-Setup.exe（NSIS インストーラー。makensis 導入時のみ、LIMINALIA_INSTALLER=0 でスキップ）
 *
 * macOS 上でのビルド時はホスト CPU 向けの .app を ~/Applications へ自動インストールする（--no-install または CI 環境を除く。scripts/install.ts）。
 *
 * 環境変数（scripts/signing.ts。設定に不足がある場合はビルド開始前にエラー終了する）:
 *   - LIMINALIA_STUDIO_UPDATE_URL: アプリ更新マニフェスト（update.json）の配信 URL（package.json の liminaliaStudio.updateUrl でも指定可。未設定時は自動更新機能を無効化）
 *   - LIMINALIA_STUDIO_REPORT_URL: 問題報告の送信先 URL（https、{title} と {body} を置換して開く。未設定時は GitHub Issues）
 *   - LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY: update.json の署名検証用公開鍵（Ed25519 base64、lim update-key と同一形式。設定時は署名検証を通過したマニフェストのみ適用）
 *   - LIMINALIA_MAC_SIGN_IDENTITY, LIMINALIA_NOTARY_*, LIMINALIA_NOTARIZE: macOS の Developer ID 署名および公証設定（docs/distribution.md）
 *   - LIMINALIA_WIN_PFX, LIMINALIA_WIN_PFX_PASSWORD, LIMINALIA_WIN_SIGN_COMMAND: Windows の Authenticode 署名設定
 *
 * アプリ内部（Resources/app）の構成（ユーザー環境に Node.js や npm のインストールは不要）:
 *   - package.json: エントリポイントは dist/main.cjs
 *   - THIRD-PARTY-NOTICES.txt: 同梱サードパーティ製パッケージ（node_modules および dist/ バンドル分）のライセンス全文（ヘルプの「オープンソースのライセンス」から表示）
 *   - dist/: メインプロセス、preload、初期画面のバンドル・ミニファイ済みコード（ソースマップなし）
 *   - src/engine/: エンジン側プロセス（entry.mjs, hooks.mjs、バンドル済み run.mjs とコード分割チャンク。entry.mjs のパスは AI アシスタント設定から参照されるため固定）
 *   - node_modules/: エンジン各パッケージ、vite、esbuild、tsx、Studio のランタイム依存（dependencies をたどって収集し、electron 等の開発用パッケージは除外）
 *
 * esbuild、Rolldown、lightningcss、Solid コンパイラ等の OS/CPU 別ネイティブバイナリパッケージ（@esbuild/darwin-arm64 など）は、
 * ビルド実行ホストの OS によらずターゲットプラットフォーム用のものを npm から取得し、ロックファイルのハッシュを照合して同梱する。
 */

/** macOS ビルドの対象 CPU アーキテクチャ（universal は arm64 と x64 の両対応バイナリ）。 */
type MacArch = "arm64" | "x64" | "universal";
interface Platform {
  os: string;
  cpu: string;
}
const PLATFORMS: Record<Target, Platform[]> = {
  mac: [
    { os: "darwin", cpu: "arm64" },
    { os: "darwin", cpu: "x64" },
  ],
  windows: [{ os: "win32", cpu: "x64" }],
};

const ROOT = resolve(PACKAGE_DIR, "../..");
const NAME = "Liminalia Studio";
const FILE_NAME = "Liminalia-Studio";
/** アプリアイコンのベースパス（拡張子なし。macOS は .icns、Windows は .ico を参照。scripts/icons.ts で生成）。 */
const ICON = join(PACKAGE_DIR, "resources/icon");
/**
 * アプリに同梱しない開発・テスト専用パッケージ一覧。
 * ゲームエクスポート機能で使用するパッケージャ（@electron/packager, @electron/asar）は同梱する（ゲーム用 Electron バイナリ本体は初回エクスポート時にダウンロード）。
 */
const DENY = new Set(["electron", "typescript", "vitest", "steamworks.js"]);
/**
 * パッケージコピー時に除外するディレクトリ名一覧。
 * .v8-cache は ag-psd の npm パッケージに含まれている Node.js V8 コンパイルキャッシュ（約 21MB）で、実行時に参照されないため除外する。
 */
const SKIP_DIRS = new Set(["test", "tests", "__tests__", "docs", ".github", "example", "examples", "node_modules", ".vite", ".vite-temp", ".v8-cache", ".git", ".liminalia", ".ssh"]);
/**
 * デスクトップ版 Studio の Electron Fuses 設定。エクスポートされるゲームと同様に NODE_OPTIONS 環境変数は無効化する。
 * 一方、外部 AI アシスタントからの MCP サーバー起動やゲームエクスポート処理でアプリ実行ファイルを Node.js ランタイムとして使用するため RunAsNode は有効のまま維持する
 * （src/main/assistants.ts および src/engine/entry.mjs）。またパッケージ済みアプリの自動検証（smoke.ts の Playwright 接続）で使用する --inspect も有効にする。
 * アプリ本体は asar アーカイブ化しないため asar 関連の Fuse は使用しない。
 */
const STUDIO_FUSES = { RunAsNode: true, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: true };
/** アプリに残す Electron ロケールファイル（日本語および英語のみ保持）。 */
const KEEP_LOCALES = { mac: new Set(["ja.lproj", "en.lproj", "Base.lproj"]), windows: new Set(["ja.pak", "en-US.pak"]) };
const PRIVATE_FILE = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519)(?:\.pub)?)$|\.(?:pfx|p12|pem|key)$/i;
const SKIP_FILE = /(\.map|\.d\.ts|\.d\.mts|\.d\.cts|\.tsbuildinfo|CHANGELOG\.md|README\.md|\.DS_Store)$/i;
/**
 * Studio 用フォントパッケージ（@fontsource）のうち同梱対象とするファイルパターン。
 * パッケージには全ウェイトの woff / woff2 が含まれるため、Studio の CSS（packages/studio/src/client/fonts.css）が実際に使用するウェイトの woff2 のみに絞る。
 */
const FONT_FILES: Record<string, RegExp> = {
  "zen-kaku-gothic-new": /-(400|500|700)-normal\.woff2$/,
  "zen-old-mincho": /-700-normal\.woff2$/,
  "jetbrains-mono": /-(400|500)-normal\.woff2$/,
};

const step = (m: string) => console.log(`\n● ${m}`);

type BuildRelease = StudioRelease & { privateSigning: boolean };

class PackageError extends Error {
  readonly status: number;
  constructor(message: string, status = 1) {
    super(message);
    this.status = status;
  }
}

// 公開用のときは、ツール出力や設定値を含みうる診断を評価せず工程名だけを返す。
function signingFailed(hidden: boolean, stage: keyof typeof SIGNING_ERRORS, details: () => string): never {
  if (!hidden) throw new PackageError(details());
  const { message, status } = SIGNING_ERRORS[stage];
  throw new PackageError(message, status);
}
const fail = (m: string): never => {
  throw new PackageError(m);
};

/** ディレクトリ配下の通常ファイル一覧を再帰的に取得する（シンボリックリンクは追跡しない）。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function size(path: string): string {
  const bytes = statSync(path).isDirectory() ? walk(path).reduce((a, f) => a + statSync(f).size, 0) : statSync(path).size;
  return bytes > 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

/** 配布用テンプレートは Git 管理下の通常ファイルだけを同梱する。現在の作業ツリーの内容を使う。 */
function copyTrackedTree(source: string, dest: string): void {
  const output = execFileSync("git", ["ls-files", "--stage", "-z", "--", source], { cwd: ROOT, encoding: "utf8" });
  const seen = new Set<string>();
  for (const entry of output.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, , stage] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (stage !== "0" || (mode !== "100644" && mode !== "100755") || !path.startsWith(`${source}/`)) fail(`配布用テンプレートに通常ファイル以外が含まれています: ${path}`);
    const parts = path.slice(source.length + 1).split("/");
    if (parts.some((part) => PRIVATE_FILE.test(part))) fail(`配布用テンプレートに同梱できないファイルがあります: ${path}`);
    const from = join(ROOT, path);
    const expected = join(realpathSync(ROOT), path);
    if (!lstatSync(from).isFile() || realpathSync(from) !== expected) fail(`配布用テンプレートのパスを確かめてください: ${path}`);
    const to = join(dest, ...parts);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    seen.add(path);
  }
  if (!seen.size) fail(`配布用テンプレートが見つかりません: ${source}`);
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;

interface PackageJson {
  name: string;
  version: string;
  os?: string[];
  cpu?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** from ディレクトリを起点に Node.js のモジュール解決順でパッケージ name の実体パスを検索する。 */
function findPackage(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

/** package.json の os / cpu 制約が対象プラットフォームのいずれかで動作可能か判定する（制約未指定時は true）。 */
function runsOn(pkg: PackageJson, platforms: Platform[]): boolean {
  const ok = (list: string[] | undefined, v: string) => !list || list.length === 0 || (list.some((x) => !x.startsWith("!")) ? list.includes(v) : !list.includes(`!${v}`));
  return platforms.some((p) => ok(pkg.os, p.os) && ok(pkg.cpu, p.cpu));
}

/** 未インストールの optional 依存パッケージ名が、対象プラットフォーム向けのネイティブバイナリパッケージ（例: @esbuild/win32-x64, @rolldown/binding-win32-x64-msvc）かどうかを判定する。 */
function nativeFor(name: string, platforms: Platform[]): boolean {
  if (/-(gnu|musl|gnueabihf|musleabihf)$/.test(name)) return false;
  return platforms.some((p) => new RegExp(`(^|[/-])${p.os}-${p.cpu}($|-)`).test(name));
}

/** npm の取得結果を照合してから新しい一時ディレクトリへ展開し、配布物へコピーする。 */
function copyFetchedPackage(name: string, version: string, dest: string): void {
  const ref = `${name}@${version}`;
  const digest = nativeIntegrity(readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8"), name, version);
  const work = mkdtempSync(join(tmpdir(), "liminalia-studio-native-"));
  try {
    console.log(`  取ってくる: ${ref}`);
    const r = spawnSync("npm", ["pack", ref, "--ignore-scripts", "--silent"], { cwd: work, encoding: "utf8", shell: process.platform === "win32" });
    if (r.status !== 0) fail(`${ref} を npm から取れません（ネットにつながっているか確かめてください）`);
    const archives = readdirSync(work).filter((f) => f.endsWith(".tgz"));
    if (archives.length !== 1) fail(`${ref} の .tgz が1件だけ必要です`);
    const tarball = join(work, archives[0]!);
    if (!lstatSync(tarball).isFile()) fail(`${ref} の .tgz が通常ファイルではありません`);
    assertNativeIntegrity(readFileSync(tarball), digest, ref);
    execFileSync("tar", ["-xzf", tarball, "-C", work]);
    const pkgDir = join(work, "package");
    if (!lstatSync(pkgDir).isDirectory()) fail(`${ref} の展開先が通常のフォルダではありません`);
    copyPackage(pkgDir, dest);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// @electron/packager が参照する @electron/windows-sign パッケージ自体は残し、同梱の signtool.exe バイナリのみ除外する（署名はホスト環境のツールを使用）
const isSignTool = (file: string) => basename(file).toLowerCase() === "signtool.exe";

export function copyPackage(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      if (src === from) return true;
      const name = basename(src);
      if (PRIVATE_FILE.test(name) || lstatSync(src).isSymbolicLink()) return false;
      if (statSync(src).isDirectory()) return !SKIP_DIRS.has(name);
      if (isSignTool(src)) return false;
      const font = /[\\/]@fontsource[\\/]([^\\/]+)[\\/]files[\\/]/.exec(src);
      if (font) return FONT_FILES[font[1]!]?.test(name) ?? true;
      return !SKIP_FILE.test(name) || /^license/i.test(name);
    },
  });
}

// copyPackage の除外ルールを変更した場合は、古いキャッシュが再利用されないようバージョン番号をインクリメントすること
const STAGE_CACHE_VERSION = 5;

/** stageNodeModules 用の外部パッケージキャッシュキーを算出する（pnpm-lock.yaml、ワークスペース依存関係、対象プラットフォームから計算）。 */
function stageCacheKey(platforms: Platform[]): string {
  const hash = createHash("sha256");
  hash.update(`v${STAGE_CACHE_VERSION}\n`);
  hash.update(platforms.map((p) => `${p.os}-${p.cpu}`).sort().join(",") + "\n");
  for (const name of ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json"]) {
    hash.update(readFileSync(join(ROOT, name)));
  }
  for (const dir of readdirSync(join(ROOT, "packages")).sort()) {
    const pkgFile = join(ROOT, "packages", dir, "package.json");
    if (!existsSync(pkgFile)) continue;
    const p = readJson<PackageJson>(pkgFile);
    hash.update(`${dir}:${JSON.stringify(p.dependencies ?? {})}:${JSON.stringify(p.optionalDependencies ?? {})}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * アプリ同梱用の node_modules をステージング構築する。dependencies と optionalDependencies をたどり、モノレポと同じ階層構造
 * （ルート node_modules → app/node_modules、ワークスペースパッケージ → app/node_modules/@liminalia/*、ネストされた node_modules → 各配下）で配置する。
 * サードパーティ依存パッケージは pnpm-lock.yaml ベースのキャッシュから APFS クローン（macOS 以外は cpSync）で高速復元し、
 * ワークスペースパッケージ（@liminalia/*）のみ毎回最新のビルドからコピーする。
 */
function stageNodeModules(appDir: string, platforms: Platform[], allowCache: boolean): { packages: number; fetched: string[] } {
  const appModules = join(appDir, "node_modules");
  const cacheDir = join(ROOT, "node_modules/.cache/liminalia-studio-stage", stageCacheKey(platforms));
  const cacheModules = join(cacheDir, "node_modules");
  const cacheMeta = join(cacheDir, "meta.json");
  const useCache = allowCache && existsSync(cacheModules) && existsSync(cacheMeta);

  if (useCache) {
    mkdirSync(appDir, { recursive: true });
    if (process.platform === "darwin") cloneMacApp(cacheModules, appModules);
    else cpSync(cacheModules, appModules, { recursive: true, verbatimSymlinks: true });
  }

  const workspaces = new Map<string, string>(); // 実体パス → ステージング先パス
  const destOf = (real: string, name: string): string => {
    const rootModules = join(ROOT, "node_modules") + sep;
    if (real.startsWith(rootModules)) return join(appModules, real.slice(rootModules.length));
    for (const [ws, dest] of workspaces) if (real.startsWith(join(ws, "node_modules") + sep)) return join(dest, real.slice(ws.length + 1));
    if (real.startsWith(join(ROOT, "packages") + sep)) {
      const dest = join(appModules, name);
      workspaces.set(real, dest);
      return dest;
    }
    return fail(`リポジトリの外のパッケージは入れられません: ${real}`);
  };
  const seen = new Set<string>();
  const fetched: string[] = [];
  const queue: { dir: string; dest: string }[] = [{ dir: PACKAGE_DIR, dest: appDir }];
  while (queue.length > 0) {
    const { dir, dest: parentDest } = queue.shift()!;
    const pkg = readJson<PackageJson>(join(dir, "package.json"));
    const deps: [string, string, boolean][] = [
      ...Object.entries(pkg.dependencies ?? {}).map(([n, v]) => [n, v, false] as [string, string, boolean]),
      ...Object.entries(pkg.optionalDependencies ?? {}).map(([n, v]) => [n, v, true] as [string, string, boolean]),
    ];
    for (const [name, spec, optional] of deps) {
      // Claude Code はユーザー環境にインストール済みの CLI を使用するため、SDK の optionalDependencies に含まれる CLI バイナリ本体は同梱しない
      if (optional && pkg.name === "@anthropic-ai/claude-agent-sdk" && name.startsWith("@anthropic-ai/claude-agent-sdk-")) continue;
      if (DENY.has(name)) continue;
      const real = findPackage(name, dir);
      if (real) {
        const depPkg = readJson<PackageJson>(join(real, "package.json"));
        if (!runsOn(depPkg, platforms)) continue;
        if (seen.has(real)) continue;
        seen.add(real);
        const dest = destOf(real, name);
        const isWorkspace = real.startsWith(join(ROOT, "packages") + sep);
        // キャッシュヒット時は外部パッケージは複製済みのため、ワークスペースパッケージまたは未配置パッケージのみコピーする
        if (!useCache || isWorkspace || !existsSync(dest)) copyPackage(real, dest);
        queue.push({ dir: real, dest });
        continue;
      }
      if (!optional) fail(`${pkg.name} の依存 ${name} が入っていません（pnpm install --frozen-lockfile を実行してください）`);
      if (!nativeFor(name, platforms)) continue;
      // ビルド実行ホストの OS にはインストールされていないターゲット OS 向けネイティブパッケージを取得し、親パッケージと同じ node_modules 階層に配置する
      const key = `${name}@${spec}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const modules = parentDest.slice(0, parentDest.lastIndexOf(`${sep}node_modules${sep}`) + `${sep}node_modules`.length);
      const dest = join(modules, name);
      if (!useCache || !existsSync(dest)) {
        copyFetchedPackage(name, spec, dest);
      }
      fetched.push(key);
    }
  }

  if (allowCache && !useCache) {
    try {
      const tmp = `${cacheDir}.tmp-${process.pid}`;
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(tmp, { recursive: true });
      const tmpModules = join(tmp, "node_modules");
      if (process.platform === "darwin") cloneMacApp(appModules, tmpModules);
      else cpSync(appModules, tmpModules, { recursive: true, verbatimSymlinks: true });
      // ワークスペースパッケージは毎回最新をコピーするためキャッシュから除外する
      rmSync(join(tmpModules, "@liminalia"), { recursive: true, force: true });
      writeFileSync(join(tmp, "meta.json"), JSON.stringify({ packages: seen.size, fetched }));
      rmSync(cacheDir, { recursive: true, force: true });
      renameSync(tmp, cacheDir);
    } catch {
      // キャッシュ保存に失敗してもパッケージ生成本体には影響しないため無視する
    }
  }
  return { packages: seen.size, fetched };
}

/** エンジンのバージョン番号を取得する（リポジトリ直下の package.json。pnpm run engine-version で全パッケージと同期。docs/versioning.md）。 */
export function engineVersion(): string {
  return readJson<{ version: string }>(join(ROOT, "package.json")).version;
}

/** コピーされた各エンジンパッケージ（dir 配下の package.json）の version を指定バージョンに書き換え、更新したパッケージ数を返す。 */
export function stampEngineVersion(dir: string, version: string): number {
  let changed = 0;
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const file = join(dir, name, "package.json");
    if (!existsSync(file)) continue;
    const pkg = readJson<Record<string, unknown>>(file);
    if (pkg.version === version) continue;
    writeFileSync(file, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`);
    changed++;
  }
  return changed;
}

/** アプリ本体のリソースディレクトリ（Resources/app の元になるフォルダ）をステージング構築する。 */
function stageApp(work: string, target: Target, version: string, release: StudioRelease, bundled: readonly string[], platforms: Platform[] = PLATFORMS[target]): string {
  const appDir = join(work, `app-${target}-${platforms.map((p) => p.cpu).join("-")}`);
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  cpSync(join(PACKAGE_DIR, "dist"), join(appDir, "dist"), { recursive: true });
  cpSync(join(work, "engine"), join(appDir, "src/engine"), { recursive: true });
  writeFileSync(
    join(appDir, "package.json"),
    `${JSON.stringify({ name: "liminalia-studio", productName: NAME, version, private: true, type: "module", main: "dist/main.cjs", author: "Liminalia", liminaliaStudio: distributionFields(release, target) }, null, 2)}\n`,
  );
  const { packages, fetched } = stageNodeModules(appDir, platforms, !process.env.CI && !release.mac && !release.windows && !release.updateUrl);
  // 画面のバンドルはハッシュ付き URL から同梱済みフォントを引く。ウェイトの除外漏れを出荷前に検出する。
  const fonts = readJson<Record<string, string>>(join(appDir, "src/engine/bundles/editor/fonts.json"));
  for (const file of Object.values(fonts)) if (!existsSync(join(appDir, "node_modules/@fontsource", file))) fail(`制作画面のフォントがありません: ${file}`);
  // Studio 本体および同梱 CLI がエクスポートするゲーム用テンプレートの両方に LICENSE ファイルを配置する
  cpSync(join(ROOT, "LICENSE"), join(appDir, "LICENSE"));
  cpSync(join(ROOT, "LICENSE"), join(appDir, "node_modules/@liminalia/cli/LICENSE"));
  // 同梱エンジンパッケージ（lim --version やビルドメタデータが参照）のバージョンもアプリのバージョンに揃える（--version 指定時用）
  stampEngineVersion(join(appDir, "node_modules/@liminalia"), version);
  // デスクトップ版ゲームエクスポート用のランタイムテンプレート（packages/cli/src/commands/build.ts が参照）を配置する
  copyTrackedTree("packages/desktop", join(appDir, "node_modules/@liminalia/desktop"));
  // lim new 用のデフォルトプロジェクトテンプレート（packages/cli/src/commands/new.ts が参照）を配置する
  const templates = join(appDir, "node_modules/@liminalia/cli/templates");
  copyTrackedTree("templates/default", join(templates, "default"));
  // 英語プロジェクト用テンプレート（新規作成時に原文言語 English を選択した際に使用。アセットは default と共有）
  copyTrackedTree("templates/default-en", join(templates, "default-en"));
  // lim new --ci がコピーする GitHub Actions ワークフローテンプレート
  copyTrackedTree("templates/ci", join(templates, "ci"));
  // 同梱必須ファイルの欠落や除外対象パッケージの混入がないか検証する
  const stagedFiles = walk(appDir);
  const sdk = "@anthropic-ai/claude-agent-sdk";
  if (!existsSync(join(appDir, "node_modules", sdk, "sdk.mjs")) || !existsSync(join(appDir, "node_modules", sdk, "LICENSE.md"))) {
    fail("Claude Agent SDK の本体またはライセンスがありません");
  }
  if (stagedFiles.some((f) => relative(appDir, f).split(sep).join("/").includes("node_modules/" + sdk + "-"))) {
    fail("Studio に Claude Code 本体が含まれています");
  }
  const steamFile = stagedFiles.find((f) => /^(?:steam_api(?:64)?\.(?:dll|lib)|libsteam_api\.(?:so|dylib)|steamworksjs\..+\.node)$/i.test(basename(f)));
  if (steamFile) fail(`アプリに Steam のライブラリが入っています: ${relative(appDir, steamFile)}`);
  const signTool = stagedFiles.find(isSignTool);
  if (signTool) fail(`アプリに SignTool が入っています: ${relative(appDir, signTool)}`);
  for (const banned of ["electron", "typescript", "vitest"]) {
    if (existsSync(join(appDir, "node_modules", banned))) fail(`アプリに開発用のパッケージ ${banned} が入っています`);
  }
  // npm が esbuild/bin/esbuild に配置するホスト OS 用 CLI バイナリを削除する（アプリ実行時は @esbuild/* パッケージ側を使用する）
  rmSync(join(appDir, "node_modules/esbuild/bin"), { recursive: true, force: true });
  // ロックファイルの解決結果によっては esbuild/node_modules/@esbuild/* にネスト配置される場合がある（Windows CI 等。どちらでも esbuild から解決可能）
  for (const p of platforms) {
    const name = `@esbuild/${p.os}-${p.cpu}`;
    const places = [join(appDir, "node_modules", name), join(appDir, "node_modules/esbuild/node_modules", name)];
    if (!places.some((dir) => existsSync(join(dir, "package.json")))) fail(`esbuild の ${p.os}-${p.cpu} の実行ファイルが入っていません`);
    // Studio の .tsx（Solid 2）を開発サーバーで変換するためのプラットフォーム別ネイティブコンパイラ（@liminalia/studio の vite-solid.ts）の存在を確認
    const solid = `@solidjs/compiler-${p.os}-${p.cpu}${p.os === "win32" ? "-msvc" : ""}`;
    if (!existsSync(join(appDir, "node_modules", solid, "package.json"))) fail(`Solid の変換器の ${p.os}-${p.cpu} の実行ファイル（${solid}）が入っていません`);
    // 開発サーバーおよびゲームビルドで使用する Vite バンドラ（Rolldown）と CSS トランスパイラ（lightningcss）のネイティブバイナリを確認
    for (const [what, name] of [
      ["Vite の束ね（Rolldown）", `@rolldown/binding-${p.os}-${p.cpu}${p.os === "win32" ? "-msvc" : ""}`],
      ["Vite の CSS の変換（lightningcss）", `lightningcss-${p.os}-${p.cpu}${p.os === "win32" ? "-msvc" : ""}`],
    ] as const) {
      if (!existsSync(join(appDir, "node_modules", name, "package.json"))) fail(`${what}の ${p.os}-${p.cpu} の実行ファイル（${name}）が入っていません`);
    }
  }
  // サードパーティ製パッケージのライセンス一覧を生成する（ライセンスファイル欠落等があればここでエラー停止する）
  let notices: ReturnType<typeof appPackages>;
  try {
    notices = appPackages(join(appDir, "node_modules"), bundled);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  writeFileSync(join(appDir, THIRD_PARTY_NOTICES_FILE), renderAppNotices(notices));
  console.log(`  パッケージ ${packages} 個${fetched.length ? `（取ってきたもの: ${fetched.join("、")}）` : ""}、第三者の部品のライセンス ${notices.length} 個、中身 ${size(appDir)}`);
  return appDir;
}

function electronVersion(): string {
  return readJson<{ version: string }>(createRequire(import.meta.url).resolve("electron/package.json")).version;
}

const MAC_LABELS: Record<MacArch, string> = { arm64: "Apple Silicon", x64: "Intel", universal: "universal: Apple Silicon と Intel" };

/** ローカルビルド用のコード署名証明書の既定名（環境変数 LIMINALIA_STUDIO_LOCAL_IDENTITY で変更可）。 */
export const LOCAL_SIGNING_IDENTITY = "Liminalia Local";
/**
 * ローカルの macOS パッケージビルドに使用するコード署名証明書を検索する。
 * LIMINALIA_STUDIO_LOCAL_IDENTITY が指定されていればその名前（"-" または空文字なら証明書不使用）、
 * 未指定なら既定の「Liminalia Local」、それもなければキーチェーン内の有効な「Apple Development: ...」証明書を選択する。
 * いずれも見つからない場合は null（ad-hoc 署名にフォールバック）。同名証明書が複数ある場合も一意に指定できるよう SHA-1 ハッシュ（hash）を返す。
 */
export function localSigningIdentity(env: Record<string, string | undefined> = process.env): { name: string; hash: string } | null {
  // 信頼設定が未完了の自己署名証明書も検出できるよう -v を付けずに一覧取得する（実際に署名可能かは codesign 実行時に判定）
  const all = spawnSync("security", ["find-identity", "-p", "codesigning"], { encoding: "utf8" });
  if (all.status !== 0) return null;
  const identities = [...all.stdout.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/gm)].map((m) => ({ hash: m[1]!, name: m[2]! }));
  const byName = (name: string) => identities.find((i) => i.name === name) ?? null;
  const requested = env.LIMINALIA_STUDIO_LOCAL_IDENTITY?.trim();
  if (requested !== undefined) return requested === "" || requested === "-" ? null : byName(requested);
  const local = byName(LOCAL_SIGNING_IDENTITY);
  if (local) return local;
  // Apple Development 証明書は期限切れや失効済みを除外するため有効な証明書（-v）のみから選択する
  const valid = spawnSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
  if (valid.status !== 0) return null;
  const dev = [...valid.stdout.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(Apple Development: [^"]+)"/gm)][0];
  return dev ? { hash: dev[1]!, name: dev[2]! } : null;
}

const MAC_BASE_CACHE_VERSION = 1;

/** ローカル Mac ビルド用のベース .app キャッシュキー（Electron 本体・バージョン・Fuses・アイコン・署名証明書から計算）。 */
function macBaseCacheKey(arch: Exclude<MacArch, "universal">, version: string, signId: string): string {
  const hash = createHash("sha256");
  hash.update(`v${MAC_BASE_CACHE_VERSION}\n${electronVersion()}\n${arch}\n${version}\n${BUNDLE_ID}\n${JSON.stringify(STUDIO_FUSES)}\n${signId}\n`);
  const icns = `${ICON}.icns`;
  if (existsSync(icns)) {
    const st = statSync(icns);
    hash.update(`${st.mtimeMs}:${st.size}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

/** Electron の不要なロケール・利用許可文言を削除し、Fuses を焼き込む。 */
async function prepareMacBundle(built: string): Promise<void> {
  const plist = join(built, "Contents/Info.plist");
  // Electron のロケールリソースは日本語と英語のみを残して削除する
  for (const dir of [join(built, "Contents/Resources"), join(built, "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources")]) {
    for (const f of readdirSync(dir)) if (f.endsWith(".lproj") && !KEEP_LOCALES.mac.has(f)) rmSync(join(dir, f), { recursive: true, force: true });
  }
  // Electron 既定の Info.plist に含まれる未使用のプライバシー権限説明キーを 1 回の PlistBuddy 呼び出しで一括削除する
  spawnSync(
    "/usr/libexec/PlistBuddy",
    ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription", "NSAudioCaptureUsageDescription"].flatMap((key) => ["-c", `Delete :${key}`]).concat(plist),
    { stdio: "ignore" },
  );
  // Fuses の書き換えは実行バイナリを変更するためコード署名の前に実行する
  await applyFuses(built, STUDIO_FUSES);
}

/** ローカル開発用のコード署名を実行する（deep=false の場合は内部フレームワーク署名済みのベース .app に対し外側バンドルのみ再署名する）。 */
function signLocalMacApp(built: string, local: { name: string; hash: string } | null, deep: boolean): void {
  const flags = deep ? ["--force", "--deep", "--sign"] : ["--force", "--sign"];
  const signed = local !== null && spawnSync("codesign", [...flags, local.hash, built], { stdio: "ignore" }).status === 0;
  if (signed) {
    console.log(`  署名（手元用の証明書「${local.name}」${deep ? "" : "・差分"}）`);
    return;
  }
  if (local !== null) console.log(`  注意: 手元用の証明書「${local.name}」で署名できなかったので、ad-hoc で署名します（キーチェーンでその証明書のコード署名を「常に信頼」にすると使えます）`);
  console.log(`  署名（最低限の ad-hoc${deep ? "" : "・差分"}）`);
  // 拡張属性（resource fork 等）が付いていると codesign が失敗するため、xattr -cr で除去して 1 度だけ再試行する
  const adhoc = () => spawnSync("codesign", [...flags, "-", built], { encoding: "utf8" });
  let r = adhoc();
  if (r.status !== 0) {
    console.log(`  注意: ad-hoc の署名に失敗したので、拡張属性を消して試し直します（${(r.stderr || "").trim()}）`);
    spawnSync("xattr", ["-cr", built], { stdio: "ignore" });
    r = adhoc();
  }
  if (r.status !== 0) throw new Error(`codesign（ad-hoc）に失敗しました: ${(r.stderr || "").trim()}`);
}

async function buildMac(work: string, out: string, version: string, verify: boolean, arch: MacArch, release: BuildRelease, bundled: readonly string[], archive = true): Promise<string[]> {
  step(`Mac 版（${MAC_LABELS[arch]}）`);
  const platforms = arch === "universal" ? PLATFORMS.mac : PLATFORMS.mac.filter((p) => p.cpu === arch);
  const appDir = stageApp(work, "mac", version, release, bundled, platforms);
  // 出力ファイル名用のサフィックス（universal ビルドは従来通り "mac"）
  const suffix = arch === "universal" ? "mac" : `mac-${arch}`;
  const packagerOpts = (dir: string) => ({
    dir,
    out: join(work, suffix),
    name: NAME,
    platform: "darwin" as const,
    arch,
    electronVersion: electronVersion(),
    appVersion: version,
    appBundleId: BUNDLE_ID,
    icon: ICON,
    appCategoryType: "public.app-category.developer-tools",
    darwinDarkModeSupport: true,
    asar: false,
    prune: false,
    overwrite: true,
    quiet: true,
    // universal ビルド: node_modules 内には arm64 / x64 両方のネイティブパッケージを配置済みのため lipo マージ対象外としてそのまま保持する
    ...(arch === "universal" ? { osxUniversal: { x64ArchFiles: "**/node_modules/**" } } : {}),
    // プロジェクトフォルダや liminalia.json をアプリアイコンへのドラッグ＆ドロップや「このアプリケーションで開く」で開けるよう関連付ける（既定ハンドラにはしない）
    extendInfo: {
      CFBundleDocumentTypes: [
        { CFBundleTypeName: "Liminalia の作品", CFBundleTypeRole: "Editor", LSHandlerRank: "Alternate", LSItemContentTypes: ["public.folder", "public.json"] },
      ],
      NSHumanReadableCopyright: "Liminalia",
    },
  });

  let built: string;
  let licenseDir: string;
  const useLocalBaseCache = !release.mac && !process.env.CI && arch !== "universal";
  if (useLocalBaseCache) {
    const local = localSigningIdentity();
    const cacheDir = join(ROOT, "node_modules/.cache/liminalia-studio-mac-base", macBaseCacheKey(arch, version, local?.hash ?? "-"));
    const cacheApp = join(cacheDir, `${NAME}.app`);
    const workParent = join(work, suffix);
    mkdirSync(workParent, { recursive: true });
    built = join(workParent, `${NAME}.app`);
    licenseDir = workParent;
    if (existsSync(cacheApp)) {
      cloneMacApp(cacheApp, built);
      for (const f of ELECTRON_LICENSE_FILES) if (existsSync(join(cacheDir, f))) cpSync(join(cacheDir, f), join(workParent, f));
    } else {
      // ダミーの空アプリで Electron 本体だけを組み立ててキャッシュし、155MB の appDir 再コピーを省く
      const dummy = join(work, `dummy-${suffix}`);
      mkdirSync(dummy, { recursive: true });
      writeFileSync(join(dummy, "package.json"), JSON.stringify({ name: "liminalia-studio", version, main: "index.js" }));
      writeFileSync(join(dummy, "index.js"), "");
      const [parent] = await packager(packagerOpts(dummy));
      built = join(parent!, `${NAME}.app`);
      licenseDir = parent!;
      await prepareMacBundle(built);
      // 内部フレームワーク群をベース側で一度だけ --deep 署名しておく
      signLocalMacApp(built, local, true);
      rmSync(join(built, "Contents/Resources/app"), { recursive: true, force: true });
      try {
        const tmp = `${cacheDir}.tmp-${process.pid}`;
        rmSync(tmp, { recursive: true, force: true });
        mkdirSync(tmp, { recursive: true });
        cloneMacApp(built, join(tmp, `${NAME}.app`));
        for (const f of ELECTRON_LICENSE_FILES) if (existsSync(join(licenseDir, f))) cpSync(join(licenseDir, f), join(tmp, f));
        rmSync(cacheDir, { recursive: true, force: true });
        renameSync(tmp, cacheDir);
      } catch {
        // キャッシュ保存に失敗してもビルド本体には影響しないため無視する
      }
    }
    moveFolder(appDir, join(built, "Contents/Resources/app"));
    signLocalMacApp(built, local, false);
    if (verify) execFileSync("codesign", ["--verify", "--deep", "--strict", built]);
  } else {
    const [parent] = await packager(packagerOpts(appDir));
    built = join(parent!, `${NAME}.app`);
    licenseDir = parent!;
    await prepareMacBundle(built);
    if (release.mac) {
      // 配布用 Developer ID 署名: 実行バイナリとネイティブライブラリに対し内側から順に Hardened Runtime と entitlements を付与して署名する。
      // Studio はプロジェクトのプラグインを読み込むため、サードパーティ署名ライブラリもロード可能な entitlements を設定する
      console.log(`  署名（${release.privateSigning ? "Developer ID" : release.mac.identity}、hardened runtime）`);
      await signMacApp(built, release.mac, join(work, `sign-${suffix}`), { thirdPartyLibraries: true, ignore: notMachO }).catch((e: unknown) => signingFailed(release.privateSigning, "mac", () => `Mac 版に署名できませんでした\n${signError(e)}`));
    } else {
      const local = process.env.CI ? null : localSigningIdentity();
      signLocalMacApp(built, local, true);
      execFileSync("codesign", ["--verify", "--deep", "--strict", built]);
    }
  }
  const dest = join(out, suffix);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const app = join(dest, `${NAME}.app`);
  execFileSync("mv", [built, app]);
  for (const f of ELECTRON_LICENSE_FILES) if (existsSync(join(licenseDir, f))) execFileSync("mv", [join(licenseDir, f), join(dest, f)]);
  // Apple 公証（認証情報がある場合）: 失敗時は未公証アプリを誤配布しないようエラー停止する。チケットを staple した後に zip / dmg を作成する
  if (release.mac?.notary) {
    try {
      notarizeMacApp(app, release.mac.notary, join(work, `notarize-${suffix}`), release.privateSigning ? () => undefined : undefined);
    } catch (e) {
      signingFailed(release.privateSigning, "notary", () => e instanceof Error ? e.message : String(e));
    }
  } else if (release.mac) console.log("  注意: 公証の資格が無いため署名だけです。ダウンロードして開くと Gatekeeper に止められます");
  console.log(`  ${relative(ROOT, app)}（${size(app)}）`);
  const lipo = execFileSync("lipo", ["-archs", join(app, "Contents/MacOS", NAME)], { encoding: "utf8" }).trim();
  console.log(`  実行ファイルの CPU: ${lipo}`);

  // 起動スモークテストは現在のホスト CPU で実行可能なビルドのみ実施する（universal は両アーキテクチャで実行可）
  if (verify && (arch === "universal" || arch === process.arch)) {
    step("Mac 版を起動して確かめる");
    // モノレポの node_modules を誤って親ディレクトリから解決しないよう、一時ディレクトリへコピーしてから起動検証する
    const copy = join(work, "verify", `${NAME}.app`);
    mkdirSync(dirname(copy), { recursive: true });
    cloneMacApp(app, copy);
    await runSmoke({ executable: join(copy, "Contents/MacOS", NAME), shots: join(out, `smoke-${suffix}`), bundles: true });
    // 起動・終了後もアプリバンドル内にファイル書き込みが発生せずコード署名が破損していないことを検証する
    execFileSync("codesign", ["--verify", "--deep", "--strict", copy]);
    console.log("  ok: 動かしたあとも署名はそのまま（アプリの中に書き込んでいません）");
  }

  if (!archive) return [app];

  step("Mac 版を配る形にする");
  // zip と dmg には .app と同階層に出力された Electron のライセンスファイル群も同梱する（自動更新時は zip 内の .app のみを使用）
  const licenses = ELECTRON_LICENSE_FILES.map((f) => join(dest, f));
  const dmg = join(out, `${FILE_NAME}-${version}-${suffix}.dmg`);
  const dmgRoot = join(work, "dmg");
  rmSync(dmgRoot, { recursive: true, force: true });
  mkdirSync(dmgRoot);
  cloneMacApp(app, join(dmgRoot, `${NAME}.app`));
  for (const f of licenses) if (existsSync(f)) cpSync(f, join(dmgRoot, basename(f)));
  symlinkSync("/Applications", join(dmgRoot, "アプリケーション"));
  rmSync(dmg, { force: true });
  // dmg（hdiutil）と zip（ditto）を並列に生成する
  const dmgDone = new Promise<{ status: number | null; stderr: string }>((resolve) => {
    const child = spawn("hdiutil", ["create", "-volname", NAME, "-srcfolder", dmgRoot, "-fs", "HFS+", "-format", "UDZO", "-ov", dmg], { stdio: ["ignore", "ignore", "pipe"] });
    const errs: Buffer[] = [];
    child.stderr?.on("data", (d) => errs.push(d as Buffer));
    child.on("close", (status) => resolve({ status, stderr: Buffer.concat(errs).toString("utf8") }));
    child.on("error", (e) => resolve({ status: 1, stderr: e.message }));
  });
  const zip = macAppZip(app, join(out, `${FILE_NAME}-${version}-${suffix}.zip`), licenses);
  console.log(`  ${relative(ROOT, zip)}（${size(zip)}）`);
  const made = [app, zip];
  const r = await dmgDone;
  if (r.status === 0) {
    console.log(`  ${relative(ROOT, dmg)}（${size(dmg)}）`);
    made.push(dmg);
  } else {
    console.log(`  注意: dmg を作れませんでした（zip は作りました）\n${r.stderr}`);
  }
  return made;
}

/** ディレクトリを移動する（作業領域と出力先が別ドライブに分かれる Windows CI 環境等ではコピー＋削除にフォールバック）。 */
function moveFolder(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

async function buildWindows(work: string, out: string, version: string, verify: boolean, release: BuildRelease, bundled: readonly string[], signEnv: NodeJS.ProcessEnv): Promise<string[]> {
  step("Windows 版（x64）");
  const appDir = stageApp(work, "windows", version, release, bundled);
  const [built] = await packager({
    dir: appDir,
    out: join(work, "windows"),
    name: NAME,
    platform: "win32",
    arch: "x64",
    electronVersion: electronVersion(),
    // Packager は appVersion をアプリ内の package.json にも書く。更新時の版と一致させる。
    appVersion: version,
    buildVersion: fileVersion(version),
    appCopyright: "Liminalia",
    icon: ICON,
    win32metadata: { ProductName: NAME, FileDescription: NAME, InternalName: "LiminaliaStudio", CompanyName: "Liminalia" },
    asar: false,
    prune: false,
    overwrite: true,
    quiet: true,
  });
  const dest = join(out, "windows");
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const folder = join(dest, NAME);
  moveFolder(built!, folder);
  checkWindowsAppVersion(folder, version);
  for (const f of readdirSync(join(folder, "locales"))) if (!KEEP_LOCALES.windows.has(f)) rmSync(join(folder, "locales", f));
  if (!existsSync(join(folder, `${NAME}.exe`))) fail(`${NAME}.exe がありません`);
  await applyFuses(join(folder, `${NAME}.exe`), STUDIO_FUSES);
  if (release.windows) {
    console.log(`  署名（${release.windows.kind}）`);
    try {
      signWindowsFile(release.windows, join(folder, `${NAME}.exe`), { name: NAME, env: signEnv });
    } catch (e) {
      signingFailed(release.privateSigning, "windows", () => `${NAME}.exe に署名できませんでした\n${signError(e)}`);
    }
  }
  console.log(`  ${relative(ROOT, folder)}（${size(folder)}）`);
  if (verify && process.platform === "win32") {
    step("Windows 版を起動して確かめる");
    // macOS と同様、リポジトリ外のディレクトリへコピーしてからスモークテストを実行する
    const copy = join(work, "verify", NAME);
    cpSync(folder, copy, { recursive: true, verbatimSymlinks: true });
    await runSmoke({ executable: join(copy, `${NAME}.exe`), shots: join(out, "smoke-windows"), bundles: true });
  } else console.log("  確認: Windows 版の起動は Windows 機で確かめてください（ここでは書き出しまで）");
  const zip = join(out, `${FILE_NAME}-${version}-windows-x64.zip`);
  rmSync(zip, { force: true });
  await zipFolder(dest, NAME, zip);
  console.log(`  ${relative(ROOT, zip)}（${size(zip)}）`);
  const setup = buildWindowsInstaller(work, out, folder, version, release, signEnv);
  return [folder, zip, ...(setup ? [setup] : [])];
}

/** 旧版の更新機能は package.json の版を更新情報と完全一致で照合する。 */
export function checkWindowsAppVersion(folder: string, version: string): void {
  const pkg = readJson<{ name?: string; version?: string }>(join(folder, "resources/app/package.json"));
  if (pkg.name !== "liminalia-studio" || pkg.version !== version) {
    throw new Error(`Windows 版のアプリ情報が違います: ${pkg.name} ${pkg.version}（必要: liminalia-studio ${version}）`);
  }
}

/**
 * Windows 版の NSIS インストーラーを生成する（ゲームエクスポートと共通の packages/cli/src/installer/nsis.ts を使用）。
 * 管理者権限不要でアプリ自身の自動更新によるファイル置換が可能なユーザー別領域（%LOCALAPPDATA%\\Programs）へインストールし、
 * スタートメニューとデスクトップのショートカットおよび「アプリと機能」のアンインストーラーを登録する。
 * makensis が未導入の環境ではスキップして導入手順を表示する（macOS は `brew install makensis`、CI は .github/workflows/studio-windows.yml）。
 */
function buildWindowsInstaller(work: string, out: string, folder: string, version: string, release: BuildRelease, signEnv: NodeJS.ProcessEnv): string | null {
  if (process.env.LIMINALIA_INSTALLER === "0") return null;
  const makensis = findMakensis();
  if (!makensis) {
    console.log(`  注意: makensis が無いので、インストーラーは作りません（${makensisHowTo()}）`);
    return null;
  }
  console.log("  インストーラーを作成（NSIS）");
  const setup = join(out, `${FILE_NAME}-${version}-windows-x64-Setup.exe`);
  rmSync(setup, { force: true });
  const dirs = new Set(["locales", "resources", "swiftshader"]);
  try {
    buildInstaller(
      makensis,
      {
        title: NAME,
        id: "LiminaliaStudio",
        version,
        publisher: "Liminalia",
        folderName: NAME,
        exeName: NAME,
        sourceDir: folder,
        outFile: setup,
        icon: `${ICON}.ico`,
        config: { perMachine: false, desktopShortcut: true, languages: ["ja", "en"] },
        owned: { dirs: [...dirs], files: [`${NAME}.exe`, ...WINDOWS_APP_ENTRIES.filter((e) => !dirs.has(e))] },
      },
      join(work, "studio-installer.nsi"),
    );
  } catch (e) {
    fail(`インストーラーを作れませんでした\n${signError(e)}`);
  }
  if (release.windows) {
    try {
      signWindowsFile(release.windows, setup, { name: NAME, env: signEnv });
    } catch (e) {
      signingFailed(release.privateSigning, "installer", () => `インストーラーに署名できませんでした\n${signError(e)}`);
    }
  }
  console.log(`  ${relative(ROOT, setup)}（${size(setup)}）`);
  return setup;
}

export async function packageStudio(targets: Target[], o: { verify: boolean; macArchs?: MacArch[]; version?: string; archive?: boolean; releaseSigning?: Record<string, string> }): Promise<string[]> {
  const pkg = readJson<{ version: string; liminaliaStudio?: { updateUrl?: unknown; reportUrl?: unknown } }>(join(PACKAGE_DIR, "package.json"));
  // バージョン未指定時はエンジンのバージョンを使用する（「このアプリについて」と内蔵 CLI の lim --version を一致させる）
  const version = o.version ?? engineVersion();
  if (version !== engineVersion()) console.log(`警告: --version ${version} はエンジンの版（package.json の ${engineVersion()}）と違います。アプリと中のエンジンを ${version} として組み立てます（版を上げるなら pnpm run engine-version set ${version}）`);
  if (existsSync(join(PACKAGE_DIR, "out", version))) console.log(`out/${version} はすでにあります。同じ名前のファイルは上書きします`);
  // 配信先 URL やコード署名証明書の環境変数をビルド開始前に検証する
  let release: BuildRelease;
  try {
    // 公式配布の署名設定は process.env に置かず、バンドル・検証アプリなどの子には継承させない。
    const settings = o.releaseSigning ? { ...process.env, ...o.releaseSigning } : process.env;
    release = { ...studioRelease(targets, ROOT, pkg.liminaliaStudio?.updateUrl, settings, pkg.liminaliaStudio?.reportUrl), privateSigning: !!o.releaseSigning };
  } catch (e) {
    return signingFailed(!!o.releaseSigning, "settings", () => e instanceof Error ? e.message : String(e));
  }
  if (release.mac) {
    const problem = checkMacSigning(release.mac);
    if (problem) signingFailed(release.privateSigning, "identity", () => problem);
    console.log(`Mac 版の署名: ${release.privateSigning ? "Developer ID" : release.mac.identity}${release.mac.notary ? "（公証して staple する）" : "（公証の資格が無いため署名だけ）"}`);
  }
  if (release.windows) console.log(`Windows 版の署名: ${release.windows.kind}`);
  if (release.updateUrl) console.log(`更新の配信先: ${release.updateUrl}`);
  const out = join(PACKAGE_DIR, "out", version);
  const work = join(tmpdir(), `liminalia-studio-package-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  try {
    step("メインのプロセスとはじめの画面を束ねる");
    const [desktop, engine] = await Promise.all([buildDesktop(), buildEngine(join(work, "engine"))]);
    const studio = await buildStudioBundle(join(work, "engine/bundles"));
    const bundled = [...desktop.inputs, ...engine, ...studio];
    const made: string[] = [];
    if (targets.includes("mac")) {
      if (process.platform !== "darwin") fail("Mac 版は Mac で作ってください（署名と dmg に Mac の道具を使います）");
      for (const arch of o.macArchs ?? ["arm64", "x64"]) made.push(...(await buildMac(work, out, version, o.verify, arch, release, bundled, o.archive ?? true)));
    }
    if (targets.includes("windows")) {
      const signEnv = studioWindowsSignEnv(process.env, o.releaseSigning, release.windows);
      made.push(...(await buildWindows(work, out, version, o.verify, release, bundled, signEnv)));
    }
    return made;
  } finally {
    // ビルド作業中および out/<版>/ に生成された .app は LaunchServices から登録解除する（そのまま残ると Spotlight 等から ~/Applications ではなく out/ 側が起動するため。
    // ~/Applications へのインストール分は install.ts 側であらためて登録される）
    forgetApps([...appsUnder(work), ...appsUnder(out)]);
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const what = (args.find((a) => !a.startsWith("--")) ?? "").toLowerCase();
  const targets: Target[] | null = what === "all" ? ["mac", "windows"] : what === "mac" || what === "macos" ? ["mac"] : what === "windows" || what === "win" ? ["windows"] : null;
  if (!targets) {
    console.error("使い方: pnpm run studio:package <mac|windows|all> [--no-verify] [--universal | --arch arm64|x64] [--version <版>] [--no-install]");
    process.exit(2);
  }
  const versionAt = args.indexOf("--version");
  const version = versionAt >= 0 ? args[versionAt + 1] : undefined;
  if (versionAt >= 0 && !/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version ?? "")) {
    console.error("--version は 1.2.3 の形で書きます");
    process.exit(2);
  }
  const archAt = args.indexOf("--arch");
  const arch = archAt >= 0 ? args[archAt + 1] : undefined;
  if (arch !== undefined && arch !== "arm64" && arch !== "x64") {
    console.error("--arch は arm64 か x64 です");
    process.exit(2);
  }
  const macArchs: MacArch[] = args.includes("--universal") ? ["universal"] : arch ? [arch] : ["arm64", "x64"];
  try {
    const releaseSigning = args.includes("--release-signing-stdin") ? parseStudioSigningInput(readFileSync(0, "utf8")) : undefined;
    const made = await packageStudio(targets, { verify: !args.includes("--no-verify"), archive: !args.includes("--no-archive"), macArchs, ...(version ? { version } : {}), ...(releaseSigning ? { releaseSigning } : {}) });
    console.log("\n作りました:");
    for (const m of made) console.log(`- ${relative(ROOT, m)}（${size(m)}）`);
    if (!args.includes("--no-install") && !process.env.CI) installAfterPackage(made);
  } catch (e) {
    if (args.includes("--release-signing-stdin")) process.exit(e instanceof PackageError ? e.status : 1);
    console.error(`\n配布物を作れませんでした: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
