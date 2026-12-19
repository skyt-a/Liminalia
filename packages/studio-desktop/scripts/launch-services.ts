import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * macOS の LaunchServices（Spotlight、Finder、`open -b` がアプリを検索するデータベース）への登録・解除ヘルパー。
 * パッケージビルドを行うと out/<バージョン>/ やスモークテスト用一時ディレクトリに同一 bundle ID の .app が生成され、LaunchServices に自動登録される。
 * そのまま残ると bundle ID 指定や Spotlight からの起動時に ~/Applications ではなく out/ 内の古いビルドが起動してしまうため、
 * ビルド出力側の登録を解除し、インストール先のアプリのみを登録する。
 */
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

const usable = () => process.platform === "darwin" && existsSync(LSREGISTER);

/** dir 配下（最大深さ depth まで）の .app バンドルを列挙する（.app バンドル内部へは再帰しない）。 */
export function appsUnder(dir: string, depth = 3): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name.endsWith(".app")) out.push(p);
    else if (depth > 1 && statSync(p, { throwIfNoEntry: false })?.isDirectory()) out.push(...appsUnder(p, depth - 1));
  }
  return out;
}

/** 指定した .app パス群を LaunchServices から登録解除する（macOS 以外や解除失敗時はビルドを止めず無視する）。 */
export function forgetApps(apps: readonly string[]): void {
  if (!usable()) return;
  for (const app of apps) spawnSync(LSREGISTER, ["-u", app], { stdio: "ignore" });
}

/** インストール先の .app を LaunchServices に再登録し、同一 bundle ID の優先起動対象にする。 */
export function registerApp(app: string): void {
  if (!usable() || !existsSync(app)) return;
  spawnSync(LSREGISTER, ["-f", app], { stdio: "ignore" });
}
