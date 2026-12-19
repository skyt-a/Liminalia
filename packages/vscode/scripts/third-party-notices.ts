// node_modules から dist/ にバンドルされたサードパーティ依存パッケージのライセンス表記を THIRD-PARTY-NOTICES.txt に集約するモジュール。
// MIT や ISC ライセンスの著作権表示・許諾文同梱要件を満たすため、生成ファイルを .vsix パッケージに含める。
// 対象一覧は手書きせず esbuild の metafile（実際にバンドルされた入力ファイル一覧）から自動抽出し、ライセンスファイルが見つからない依存があればエラーで停止する。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface BundledPackage {
  name: string;
  version: string;
  license: string;
  /** ライセンス全文（パッケージ内の LICENSE / COPYING 等ファイルの内容）。 */
  text: string;
}

/** バンドルされたファイルのパスから、所属する node_modules 内パッケージのルートディレクトリを返す（node_modules 外のファイルは undefined）。 */
export function packageDirOf(file: string): string | undefined {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf("node_modules");
  const first = parts[at + 1];
  if (at < 0 || first === undefined) return undefined;
  const scoped = first.startsWith("@");
  if (scoped && at + 2 >= parts.length) return undefined;
  return parts.slice(0, at + (scoped ? 3 : 2)).join("/");
}

const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[.-].*)?$/i;

/** パッケージディレクトリからパッケージ名・バージョン・ライセンス全文を読み取る。ライセンスファイルが存在しない場合は例外を投げる。 */
export function readBundledPackage(dir: string): BundledPackage {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name: string; version: string; license?: string | { type?: string } };
  const file = readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort()[0];
  if (!file) throw new Error(`${pkg.name}@${pkg.version} に利用条件の文のファイル（LICENSE など）がありません（${dir}）`);
  const license = typeof pkg.license === "string" ? pkg.license : (pkg.license?.type ?? "UNKNOWN");
  return { name: pkg.name, version: pkg.version, license, text: readFileSync(join(dir, file), "utf8").trim() };
}

/** esbuild metafile の inputs パス一覧（cwd からの相対パス）から、バンドルされた依存パッケージを名前順・重複なしで返す。 */
export function bundledPackages(inputs: Iterable<string>, cwd: string, read: (dir: string) => BundledPackage = readBundledPackage): BundledPackage[] {
  const dirs = new Set<string>();
  for (const input of inputs) {
    const dir = packageDirOf(input);
    if (dir) dirs.add(resolve(cwd, dir));
  }
  const byId = new Map<string, BundledPackage>();
  for (const dir of dirs) {
    if (!existsSync(join(dir, "package.json"))) continue;
    const p = read(dir);
    byId.set(`${p.name}@${p.version}`, p);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** パッケージ一覧から THIRD-PARTY-NOTICES.txt の全文テキストを生成する。 */
export function renderNotices(packages: readonly BundledPackage[]): string {
  const head = [
    "THIRD-PARTY NOTICES",
    "",
    "The Liminalia extension bundles the following third-party packages.",
    "Their copyright notices and license terms are reproduced below.",
    "",
    ...packages.map((p) => `- ${p.name}@${p.version} (${p.license})`),
  ];
  const body = packages.map((p) => ["", "=".repeat(72), `${p.name}@${p.version} (${p.license})`, "=".repeat(72), "", p.text].join("\n"));
  return `${[...head, ...body].join("\n")}\n`;
}
