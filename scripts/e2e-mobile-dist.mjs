/**
 * ブラウザ E2E テスト（LIMINALIA_E2E_BROWSER=1）の実行前に一度だけ呼ばれる Vitest globalSetup。
 * モバイル・ブラウザ版 Studio の E2E テスト（packages/studio-mobile/test/*-e2e.test.ts）は、ビルド成果物（packages/studio-mobile/dist）を
 * scripts/serve.ts で配信して検証する。dist は Git 管理外のため、未ビルドだとログイン画面が表示されずタイムアウトし、
 * 古いビルドが残っていると最新のソースではなく古い成果物をテストしてしまう。
 * そのため、dist が存在しない場合やソースファイルより古い場合はテスト前に再ビルドする。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** studio-mobile のビルド入力となるファイル・ディレクトリ（scripts/build.ts が Vite / esbuild でバンドルする対象）。 */
const SOURCES = ["packages/studio-mobile/src", "packages/studio-mobile/app", "packages/studio-mobile/public", "packages/studio-mobile/scripts/build.ts", "packages/studio-mobile/index.html", "packages/studio-mobile/studio.html", "packages/studio-mobile/player.html", "packages/web/caster.html"];
/** バンドルに含まれるワークスペースパッケージ名（各 packages/<name>/src を監視対象にする）。 */
const PACKAGES = ["studio", "web", "std", "lang", "runtime", "project", "sdk", "editor", "screens"];

/** 指定パス配下で最も新しいファイルの更新時刻（ミリ秒）を返す。存在しない場合は 0。 */
function newest(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.mtimeMs;
  let max = 0;
  for (const name of readdirSync(path)) {
    if (name === "node_modules" || name === "dist") continue;
    max = Math.max(max, newest(join(path, name)));
  }
  return max;
}

/** 再ビルドが必要か判定する（dist のエントリ HTML が未生成、またはいずれかのソースより古い場合に true）。 */
export function mobileDistStale() {
  const built = statSync(join(root, "packages/studio-mobile/dist/app/index.html"), { throwIfNoEntry: false });
  if (!built) return true;
  const sources = [...SOURCES, ...PACKAGES.map((p) => `packages/${p}/src`)].map((p) => newest(join(root, p)));
  return Math.max(...sources) > built.mtimeMs;
}

export default function setup() {
  if (!process.env.LIMINALIA_E2E_BROWSER) return;
  if (!existsSync(join(root, "packages/studio-mobile/scripts/build.ts")) || !mobileDistStale()) return;
  const tsx = join(root, "node_modules/.bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
  console.log("スマホ版を組み立てます（ブラウザのテストが packages/studio-mobile/dist を配るため）");
  execFileSync(tsx, [join(root, "packages/studio-mobile/scripts/build.ts")], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
}
