import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PACKAGE_DIR } from "./build.ts";
import { appsUnder, forgetApps } from "./launch-services.ts";

/**
 * デスクトップ版 Studio のビルド成果物（out/<バージョン>/、1 バージョンあたり Mac / Windows 合計で 1GB 超）の古いバージョンを削除するスクリプト。
 * out/ は .gitignore 対象のため、パッケージビルドを繰り返すとディスク容量を圧迫する。
 *
 *   pnpm run studio:clean-out                 削除対象とサイズを表示するのみ（最新 2 バージョンを保持）
 *   pnpm run studio:clean-out --keep 3     最新 3 バージョンを保持
 *   pnpm run studio:clean-out --yes        実際に削除を実行
 *
 * セマンティックバージョン形式（0.1.12 など）のディレクトリのみを対象とし、smoke 用や手動作成ディレクトリは削除しない（サイズ一覧のみ表示）。
 * ~/Applications 内のアプリはコピー済み（install.ts）のため、out/ を削除しても影響しない。
 */

/** バージョン文字列を新しい順（降順）に比較する。 */
export function byVersion(a: string, b: string): number {
  const nums = (v: string) => v.split(".").map(Number);
  const [x, y] = [nums(a), nums(b)];
  return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!;
}

/** out/ 配下のディレクトリ名一覧から、保持件数（keep）を超えて古いバージョンのディレクトリ名リストを返す（バージョン形式以外の名前は除外）。 */
export function oldVersions(names: string[], keep: number): string[] {
  return names.filter((d) => /^\d+\.\d+\.\d+$/.test(d)).sort(byVersion).slice(keep);
}

function sizeOf(path: string): number {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0);
}

const human = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

function main(argv: string[]): number {
  const keepAt = argv.indexOf("--keep");
  const keep = keepAt >= 0 ? Number(argv[keepAt + 1]) : 2;
  if (!Number.isInteger(keep) || keep < 1) {
    console.error("--keep には 1 以上の数を書きます");
    return 2;
  }
  const out = join(PACKAGE_DIR, "out");
  const names = statSync(out, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(out) : [];
  const old = oldVersions(names, keep);
  const others = names.filter((d) => !/^\d+\.\d+\.\d+$/.test(d) && !d.startsWith("."));
  let total = 0;
  for (const v of old) {
    const size = sizeOf(join(out, v));
    total += size;
    console.log(`  ${v}（${human(size)}）`);
  }
  if (old.length === 0) console.log(`消す版はありません（版は ${names.filter((d) => /^\d+\.\d+\.\d+$/.test(d)).length} 個。新しい ${keep} 版を残します）`);
  for (const d of others) console.log(`  残すもの: ${d}（版の名前でないので消しません。${human(sizeOf(join(out, d)))}）`);
  if (old.length === 0) return 0;
  if (!argv.includes("--yes")) {
    console.log(`古い ${old.length} 版、${human(total)} を消せます。消すときは --yes を付けます`);
    return 0;
  }
  for (const v of old) {
    // 削除前に macOS の LaunchServices 登録を解除する（登録が残ると bundle ID 指定での起動時に存在しないパスを参照してしまうため）
    forgetApps(appsUnder(join(out, v)));
    rmSync(join(out, v), { recursive: true, force: true });
  }
  console.log(`古い ${old.length} 版、${human(total)} を消しました`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));
