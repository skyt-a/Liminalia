// デスクトップ版 Studio に同梱するサードパーティ製パッケージのライセンス表記を単一ファイル（Resources/app/THIRD-PARTY-NOTICES.txt、macOS / Windows 共通）に集約する。
// 同梱対象は以下の 2 系統から成る:
//   - アプリ内 node_modules に配置されるパッケージ（solid-js, @solidjs/web, CodeMirror 等、開発サーバーの Vite が配信・参照するランタイム依存）
//   - esbuild で dist/ や src/engine/ にバンドルされるパッケージ（cross-spawn、CSS の Radix Colors、フォント等。ビルド時に legalComments を除去するためここに集約）
// 対象一覧は手書きせず、ステージングされた node_modules の実体と esbuild の metafile から自動収集する。
// MIT 等の著作権表示・許諾文同梱要件を満たすため、npm パッケージに LICENSE ファイルが含まれない場合は LICENSE_FALLBACKS で補完し、
// そこにも定義がないパッケージが見つかった場合はビルドをエラー停止させて記載漏れを防ぐ。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { liminaliaLicenseText } from "../../cli/src/build-licenses.ts";
import { bundledPackages, type BundledPackage, packageDirOf } from "../../vscode/scripts/third-party-notices.ts";

export type { BundledPackage };
export const THIRD_PARTY_NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[.-].*)?$/i;

const MIT_BODY = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** 指定された著作権表示行リストから MIT License の全文テキストを生成する。 */
export function mitText(copyrights: readonly string[]): string {
  return copyrights.map((c) => `MIT License\n\n${c}\n\n${MIT_BODY}`).join("\n\n");
}

/**
 * npm パッケージに LICENSE ファイルが同梱されていない場合のフォールバック定義（パッケージ名パターンで照合）。
 *   - borrow: 同一アップストリームリポジトリから公開されている親パッケージの LICENSE ファイルを流用する（OS/CPU 別ネイティブバイナリパッケージ用）
 *   - mit:    アップストリームリポジトリの LICENSE（またはソース冒頭ヘッダー）で確認した著作権表示行を保持し、MIT License 本文と結合する
 *             （package.json の license フィールドが MIT 以外の場合はエラー停止する）
 * 各著作権表示はアップストリームリポジトリで確認済み:
 *   - solid-js, @solidjs/*: github.com/solidjs/solid の LICENSE
 *   - @napi-rs/wasm-runtime: github.com/napi-rs/napi-rs の LICENSE（2 件の MIT License を併記）
 *   - err-code: アップストリーム（IndigoUnited/js-err-code）にも LICENSE ファイルがなく README に MIT と記載。package.json の author を使用
 *   - woff2sfnt-sfnt2woff: index.js および woff2sfnt.js 冒頭の「MIT License Copyright(c) 2014 Onur Demiralay」を使用
 */
export const LICENSE_FALLBACKS: readonly { name: RegExp; borrow?: string; mit?: readonly string[] }[] = [
  { name: /^@esbuild\/[\w-]+$/, borrow: "esbuild" },
  { name: /^@rolldown\/binding-[\w-]+$/, borrow: "rolldown" },
  { name: /^(?:solid-js|@solidjs\/web|@solidjs\/compiler(?:-[\w-]+)?)$/, mit: ["Copyright (c) 2016-2025 Ryan Carniato"] },
  { name: /^@napi-rs\/wasm-runtime$/, mit: ["Copyright (c) 2020-present LongYinan", "Copyright (c) 2018 GitHub"] },
  { name: /^err-code$/, mit: ["Copyright (c) IndigoUnited <hello@indigounited.com> (http://indigounited.com)"] },
  { name: /^woff2sfnt-sfnt2woff$/, mit: ["Copyright (c) 2014 Onur Demiralay"] },
];

interface PackageJson {
  name: string;
  version: string;
  license?: string | { type?: string };
}

const licenseOf = (pkg: PackageJson): string => (typeof pkg.license === "string" ? pkg.license : (pkg.license?.type ?? "UNKNOWN"));

/** dir の親階層にある node_modules を内側から順にたどり、パッケージ name のディレクトリを検索する（Node.js の解決順に準拠）。 */
function findUp(name: string, dir: string): string | undefined {
  for (let d = dirname(dir); ; d = dirname(d)) {
    if (basename(d) === "node_modules" && existsSync(join(d, name, "package.json"))) return join(d, name);
    if (dirname(d) === d) return undefined;
  }
}

function licenseFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort();
}

/** パッケージディレクトリから名前・バージョン・ライセンス全文を読み取る。LICENSE ファイルが存在せず LICENSE_FALLBACKS にも該当しない場合は例外を投げる。 */
export function readPackageNotice(dir: string): BundledPackage {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageJson;
  const license = licenseOf(pkg);
  const id = `${pkg.name}@${pkg.version}`;
  const files = licenseFiles(dir);
  if (files.length > 0) return { name: pkg.name, version: pkg.version, license, text: files.map((f) => readFileSync(join(dir, f), "utf8").trim()).join("\n\n") };
  const fallback = LICENSE_FALLBACKS.find((f) => f.name.test(pkg.name));
  if (fallback?.borrow) {
    const from = findUp(fallback.borrow, dir);
    const borrowed = from ? licenseFiles(from) : [];
    if (!from || borrowed.length === 0) throw new Error(`${id} のライセンスの文を ${fallback.borrow} から借りようとしましたが、${fallback.borrow} の LICENSE が見つかりません（${dir}）`);
    return { name: pkg.name, version: pkg.version, license, text: borrowed.map((f) => readFileSync(join(from, f), "utf8").trim()).join("\n\n") };
  }
  if (fallback?.mit) {
    if (license !== "MIT") throw new Error(`${id} のライセンスが ${license} になりました（補いの表は MIT として持っています）。上流の LICENSE を確かめて scripts/third-party-notices.ts の LICENSE_FALLBACKS を直してください`);
    return { name: pkg.name, version: pkg.version, license, text: mitText(fallback.mit) };
  }
  throw new Error(`${id} にライセンスの文のファイル（LICENSE など）がありません（${dir}）。上流の LICENSE を確かめて scripts/third-party-notices.ts の LICENSE_FALLBACKS に足してください`);
}

/** node_modules 配下の全パッケージディレクトリをネストされた node_modules も含めて列挙する（.bin や .cache などの隠しディレクトリは除外）。 */
export function packageDirsUnder(modules: string): string[] {
  const out: string[] = [];
  if (!existsSync(modules)) return out;
  for (const e of readdirSync(modules, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const dirs = e.name.startsWith("@")
      ? readdirSync(join(modules, e.name), { withFileTypes: true })
          .filter((s) => s.isDirectory())
          .map((s) => join(modules, e.name, s.name))
      : [join(modules, e.name)];
    for (const dir of dirs) {
      if (existsSync(join(dir, "package.json"))) out.push(dir);
      out.push(...packageDirsUnder(join(dir, "node_modules")));
    }
  }
  return out;
}

/** 自前ワークスペースパッケージ（@liminalia/*）自身のファイルかどうかを判定する（その配下の node_modules 内にあるサードパーティパッケージは false）。 */
const ownFile = (file: string): boolean => /(?:^|[\\/])node_modules[\\/]@liminalia$/.test(dirname(packageDirOf(file) ?? ""));

/**
 * アプリに同梱された全サードパーティ製パッケージを名前順・重複なし（同一パッケージ名＋バージョンを集約）で返す。
 * appModules はステージング済みの node_modules パス、bundled は esbuild metafile の inputs を絶対パス化したリスト。
 */
export function appPackages(appModules: string, bundled: Iterable<string>, read: (dir: string) => BundledPackage = readPackageNotice): BundledPackage[] {
  const inputs = [...packageDirsUnder(appModules).map((d) => join(d, "package.json")), ...bundled].filter((f) => !ownFile(f));
  return bundledPackages(inputs, "/", read);
}

// MPL-2.0 のソースコード案内用に、メインパッケージと各 OS 用バイナリパッケージの gitHead が一致することを確認済みのバージョンのみ登録する
const lightningSources = new Map([
  ["1.33.0", "https://github.com/parcel-bundler/lightningcss/tree/1d680fa14e9a089c92dc0929f869d6757ae91c30"],
]);

function sourceNotice(p: BundledPackage): string[] {
  if (p.license !== "MPL-2.0") return [];
  const source = /^lightningcss(?:-|$)/.test(p.name) && lightningSources.get(p.version);
  if (!source) throw new Error(`${p.name}@${p.version} の MPL-2.0 ソース入手先を確認してください`);
  return ["この版のソースコードは次の場所から入手できます。", "Source code for this version is available at", source, ""];
}

/** デスクトップ版 Studio 用の THIRD-PARTY-NOTICES.txt 全文を生成する。 */
export function renderAppNotices(packages: readonly BundledPackage[]): string {
  const head = [
    "Liminalia Studio",
    "",
    liminaliaLicenseText(),
    "",
    "THIRD-PARTY NOTICES",
    "",
    "Liminalia Studio には、次の第三者の部品が入っています。それぞれのライセンスの全文を下に載せます。",
    "Liminalia Studio includes the following third-party software.",
    "Their copyright notices and license terms are reproduced below.",
    "",
    ...packages.map((p) => `- ${p.name}@${p.version} (${p.license})`),
  ];
  const body = packages.map((p) => ["", "=".repeat(72), `${p.name}@${p.version} (${p.license})`, "=".repeat(72), "", ...sourceNotice(p), p.text].join("\n"));
  return `${[...head, ...body].join("\n")}\n`;
}
