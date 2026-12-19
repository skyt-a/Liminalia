/**
 * ブラウザ版に含まれるサードパーティ製パッケージのライセンス表記を単一ファイルに集約する（dist/THIRD-PARTY-NOTICES.txt。エントリ画面から参照）。
 * 対象一覧は手動管理せず、実際のビルド入力・バンドル結果から自動収集する:
 *   - アプリ本体のバンドル（dist/m）: Vite 出力モジュールおよび元アセット（CSS の url() 経由で取り込まれるフォントの woff2 など）
 *   - エクスポート用プレイヤー（dist/export-player）: 同じく Vite 出力（配布ゲーム同梱用の THIRD_PARTY_LICENSES.txt とは別にアプリ全体用にも集約）
 *   - Service Worker（sw.js）: esbuild の metafile 入力一覧
 *   - 直接コピーするバイナリ（esbuild.wasm）: コピー時にコピー元パスを記録
 * ライセンス本文の抽出はデスクトップ版と共通の仕組み（packages/studio-desktop/scripts/third-party-notices.ts の readPackageNotice とフォールバック表）を使い、
 * ライセンスを解決できないパッケージがあればビルドを中断する。
 * また、esbuild.wasm には Go ランタイムと標準ライブラリ、esbuild-wasm の JS には Go の wasm_exec.js が含まれるが、
 * esbuild-wasm パッケージの LICENSE には esbuild 本体分しか記載されていないため、Go のライセンス文をここで補完する。
 */
import { copyFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import type { Plugin, Rollup } from "vite";

type OutputBundle = Rollup.OutputBundle;
import { liminaliaLicenseText } from "../../cli/src/build-licenses.ts";
import { bundledPackages } from "../../vscode/scripts/third-party-notices.ts";
import { readPackageNotice, type BundledPackage } from "../../studio-desktop/scripts/third-party-notices.ts";

export const THIRD_PARTY_NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

/**
 * Go のライセンス全文（3条項 BSD ライセンス）。golang/go 公式リポジトリの LICENSE と同一文面（2026-12 時点の Go 1.27.3 配布物で確認済み。
 * 旧版の「Google Inc.」表記が「Google LLC」に更新された版）。esbuild-wasm のビルドに使用された Go バージョンの LICENSE と一字一句同一かまでは保証しない。
 */
export const GO_LICENSE = `Copyright 2009 The Go Authors.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const GO_NOTICE: BundledPackage = {
  name: "Go",
  version: "",
  license: "BSD-3-Clause",
  text: `The Go runtime and standard library compiled into esbuild.wasm, and the Go WebAssembly loader (wasm_exec.js) included in esbuild-wasm.\nhttps://go.dev/\n\n${GO_LICENSE}`,
};

const strip = (id: string): string => id.replace(/^\0/, "").replace(/\?.*$/, "");

/**
 * Vite（rolldown）の OutputBundle から、バンドルされたモジュールと元アセットのファイルパスを収集する（先頭の \\0 と ?query は除去）。
 * アセットの originalFileNames は Vite の root からの相対パスのため、root 基準で絶対パスに解決する。
 */
export function inputsFromBundle(bundle: OutputBundle, root = "/"): string[] {
  const out: string[] = [];
  for (const item of Object.values(bundle)) {
    if (item.type === "chunk") out.push(...item.moduleIds.map(strip));
    else out.push(...(item.originalFileNames ?? []).map((f) => resolve(root, strip(f))));
  }
  return out;
}

const require = createRequire(import.meta.url);

/**
 * node_modules 上の実ファイルパスを持たない仮想モジュール ID のうち、サードパーティ製コードを含むものを該当パッケージの package.json パスに解決する。
 *   - vite/preload-helper.js, vite/modulepreload-polyfill.js: Vite がバンドルに注入するプリロード補助コード
 *   - rolldown/runtime.js: rolldown がバンドルに注入するランタイムヘルパー（Vite が依存する rolldown から解決）
 */
export function virtualPackageFile(id: string): string | undefined {
  if (/^vite\//.test(id)) return require.resolve("vite/package.json");
  if (/^rolldown\//.test(id)) return createRequire(require.resolve("vite/package.json")).resolve("rolldown/package.json");
  return undefined;
}

const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']([^"']+)["']/g;

/**
 * Vite ビルドの出力モジュールとアセットを sink に記録するプラグイン。
 * CSS の @import で取り込まれたファイル（Radix Colors や @fontsource の CSS など）は単一 CSS に結合されてモジュール一覧に残らないため、
 * CSS 読み込み時に @import を同じ解決ロジックでたどって明示的に記録する。
 */
export function noticeInputsPlugin(sink: Set<string>): Plugin {
  let root = "/";
  return {
    name: "liminalia-mobile-notice-inputs",
    apply: "build",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    async transform(code, id) {
      if (!/\.css(?:$|\?)/.test(id)) return null;
      const seen = new Set<string>();
      const walk = async (css: string, from: string): Promise<void> => {
        for (const [, spec] of css.matchAll(CSS_IMPORT)) {
          if (/^(?:[a-z]+:)?\/\//i.test(spec!)) continue;
          const resolved = (await this.resolve(spec!, from))?.id;
          if (!resolved || seen.has(resolved)) continue;
          seen.add(resolved);
          const file = strip(resolved);
          if (/[\\/]node_modules[\\/]/.test(file)) sink.add(file);
          if (/\.css$/.test(file)) await walk(readFileSync(file, "utf8"), file);
        }
      };
      await walk(code, strip(id));
      return null;
    },
    generateBundle(_options, bundle) {
      for (const id of inputsFromBundle(bundle, root)) sink.add(virtualPackageFile(id) ?? id);
    },
  };
}

/** ファイルをコピーしつつコピー元パスを sink に記録する（esbuild.wasm などバンドラーを通さず dist に配置するサードパーティ製ファイル用）。 */
export function copyRecorded(sink: Set<string>, from: string, to: string): void {
  copyFileSync(from, to);
  sink.add(from);
}

const isOwn = (file: string): boolean => /[\\/]node_modules[\\/]@liminalia[\\/]/.test(file);
const isFont = (name: string): boolean => /^@fontsource(?:-variable)?\//.test(name);

/**
 * 収集したファイルパス群から、ライセンス記載対象のサードパーティ製パッケージ一覧を名前順・重複なしで返す（自社パッケージ @liminalia/* は除外）。
 * esbuild-wasm が含まれる場合は末尾に Go のライセンスを追加する。
 * フォントパッケージに SIL Open Font License が含まれない場合や、ライセンス文を解決できない場合、対象が0件の場合はエラーを投げる。
 */
export function mobileNoticePackages(inputs: Iterable<string>, read: (dir: string) => BundledPackage = readPackageNotice): BundledPackage[] {
  const list = [...inputs].filter((f) => !isOwn(f));
  const packages = bundledPackages(list, "/", read);
  if (packages.length === 0) throw new Error("第三者の部品が一つも見つかりません（組み立ての出力から部品を集められていません）");
  for (const p of packages) {
    if (isFont(p.name) && !/SIL Open Font License/i.test(p.text)) throw new Error(`${p.name}@${p.version} のライセンスの文に SIL Open Font License が見つかりません`);
  }
  // esbuild.wasm（Go ランタイム・標準ライブラリを含む）および esbuild-wasm の JS（Go の wasm_exec.js を内包）には Go のライセンス表記が必要
  return packages.some((p) => p.name === "esbuild-wasm") ? [...packages, GO_NOTICE] : packages;
}

/**
 * dist の出力ファイル群に対してライセンス一覧の網羅性を検証する（収集ロジックの退行による記載漏れ防止）。
 * フォント（.woff / .woff2）が出力されているのに SIL Open Font License パッケージがない場合や、esbuild.wasm があるのに Go が欠けている場合にエラー理由を返す。
 */
export function noticeCoverageProblems(distFiles: readonly string[], packages: readonly BundledPackage[]): string[] {
  const out: string[] = [];
  if (distFiles.some((f) => /\.woff2?$/.test(f)) && !packages.some((p) => isFont(p.name) && /SIL Open Font License/i.test(p.text))) out.push("書体のファイルを出していますが、SIL Open Font License の部品が一覧にありません");
  if (distFiles.some((f) => basename(f) === "esbuild.wasm") && !packages.some((p) => p === GO_NOTICE)) out.push("esbuild.wasm を出していますが、Go のライセンスが一覧にありません");
  return out;
}

const label = (p: BundledPackage): string => `${p.version ? `${p.name}@${p.version}` : p.name} (${p.license})`;

/** THIRD-PARTY-NOTICES.txt の全文テキストを生成する。 */
export function renderMobileNotices(packages: readonly BundledPackage[]): string {
  const head = [
    "Liminalia Studio",
    "",
    liminaliaLicenseText(),
    "",
    "THIRD-PARTY NOTICES",
    "",
    "Liminalia Studio（ブラウザ版）には、次のオープンソースの部品が入っています。それぞれのライセンスの全文を下に載せます。",
    "Liminalia Studio (browser version) includes the following open source software.",
    "Their copyright notices and license terms are reproduced below.",
    "",
    ...packages.map((p) => `- ${label(p)}`),
  ];
  const body = packages.map((p) => ["", "=".repeat(72), label(p), "=".repeat(72), "", p.text].join("\n"));
  return `${[...head, ...body].join("\n")}\n`;
}
