import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PACKAGE_DIR } from "./build.ts";
import { appsUnder, forgetApps, registerApp } from "./launch-services.ts";

/**
 * ビルド済みの macOS 版アプリを ~/Applications/Liminalia Studio.app にインストール（既存があれば置換）するスクリプト。
 * macOS 上で pnpm run studio:package を実行した後に自動実行される（--no-install 指定時および CI 環境を除く）。手動実行は以下:
 *
 *   pnpm run studio:install [<バージョン>]    バージョン省略時は out/ 内の最新バージョンを使用
 *
 * macOS の Dock はアプリのフルパスを記憶するため、out/<バージョン>/ から直接起動するとバージョンごとに別アプリ扱いになる。
 * インストール先を ~/Applications に固定することで、Dock に登録したままアップデートできる。
 * 起動中のアプリを直接上書きすると読み込み中のファイルが消えてクラッシュするため、実行中の場合は先に終了を要求して停止を待つ。
 */
const APP = "Liminalia Studio.app";

export function installedAppPath(): string {
  return join(homedir(), "Applications", APP);
}

/** バージョン文字列を新しい順（降順）に比較する。 */
function byVersion(a: string, b: string): number {
  const nums = (v: string) => v.split(".").map(Number);
  const [x, y] = [nums(a), nums(b)];
  return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!;
}

/** out/<バージョン>/ 配下から現在の Mac アーキテクチャで動作する .app バンドルを探す。 */
function builtApp(version?: string): { app: string; version: string } {
  const out = join(PACKAGE_DIR, "out");
  const versions = existsSync(out) ? readdirSync(out).filter((d) => /^\d+\.\d+\.\d+$/.test(d)).sort(byVersion) : [];
  const v = version ?? versions[0];
  if (!v) throw new Error("out/ に版がありません。先に pnpm run studio:package mac を実行します");
  const app = [`mac-${process.arch}`, "mac"].map((d) => join(out, v, d, APP)).find((p) => existsSync(p));
  if (!app) throw new Error(`out/${v}/ にこの Mac（${process.arch}）で動くアプリがありません`);
  return { app, version: v };
}

/**
 * macOS のアプリバンドルを複製する。APFS 同一ボリュームなら Copy-on-Write クローン（cp -cRp）で高速に複製し、
 * クローンできない環境（別ボリューム等）では署名と属性を保つ ditto にフォールバックする。
 */
export function cloneMacApp(from: string, to: string): void {
  const cloned = spawnSync("cp", ["-cRp", from, to], { stdio: "ignore" });
  if (cloned.status === 0) return;
  rmSync(to, { recursive: true, force: true });
  execFileSync("ditto", [from, to]);
}

/** .app バンドルを ~/Applications へ一時パス経由でコピー（APFS クローンまたは ditto で署名・拡張属性を保持）し、完了後にアトミックに置換する。 */
export function installMacApp(app: string): string {
  const to = installedAppPath();
  const running = spawnSync("pgrep", ["-f", join(to, "Contents/MacOS/")]).status === 0;
  if (running) throw new Error(`${to} が動いています。終了してから、もう一度実行します`);
  mkdirSync(join(homedir(), "Applications"), { recursive: true });
  const next = `${to}.installing`;
  rmSync(next, { recursive: true, force: true });
  cloneMacApp(app, next);
  rmSync(to, { recursive: true, force: true });
  renameSync(next, to);
  // 同一 bundle ID のアプリのうちインストール先が優先して開かれるよう、out/ 配下の登録を解除して ~/Applications 側を登録する
  forgetApps(appsUnder(join(PACKAGE_DIR, "out")));
  registerApp(to);
  return to;
}

/** ビルド成果物一覧から現在のホスト CPU で動作する macOS アプリバンドルを選択する（アーキテクチャ専用ビルドを優先し、なければ universal）。 */
export function hostMacApp(made: readonly string[], arch: string = process.arch): string | null {
  const isApp = (dir: string) => (m: string) => m.endsWith(`/${dir}/${APP}`);
  return made.find(isApp(`mac-${arch}`)) ?? made.find(isApp("mac")) ?? null;
}

/** パッケージビルド完了後にローカルインストールを試みる。失敗してもビルド成果物自体は有効なため、エラー終了せず理由と手動手順を表示する。 */
export function installAfterPackage(made: readonly string[]): void {
  if (process.platform !== "darwin") return;
  const app = hostMacApp(made);
  if (!app) return;
  try {
    console.log(`\n置きました: ${installMacApp(app)}`);
  } catch (e) {
    console.warn(`\n注意: ~/Applications には置けませんでした（作ったものは無事です）: ${e instanceof Error ? e.message : String(e)}`);
    console.warn("  あとで pnpm run studio:install で置けます");
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  try {
    if (process.platform !== "darwin") throw new Error("Mac でだけ使えます");
    const { app, version } = builtApp(process.argv[2]);
    console.log(`${version} を置きました: ${installMacApp(app)}`);
  } catch (e) {
    console.error(`置けませんでした: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
