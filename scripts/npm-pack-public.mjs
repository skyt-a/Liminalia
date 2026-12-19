#!/usr/bin/env node
/**
 * SDK と CLI を npm 配布用の構成にステージングして tarball を生成するスクリプト（レジストリへの publish は行わない）。
 *
 *   node scripts/npm-pack-public.mjs [--version 1.2.3] [--out out/npm]
 *
 * 各ワークスペースパッケージの package.json は private のまま維持し、out/npm/stage/<name>/ に配布用ディレクトリを構築する:
 * - src/ は TypeScript ソースのまま同梱し、types/ に生成した型定義（.d.ts）を exports の "types" で公開する。
 *   dist/ にはトランスパイル済み JS も出力し、exports の "node" で指定する（tsx なしの素の Node.js からも読み込めるようにするため）。
 * - 同梱対象ファイルは src と exports エントリから相対参照をたどって自動収集する（packageItems。手動列挙による漏れを防ぐ）。
 * - 内部の @liminalia/* 依存は同一バージョンに固定し、devDependencies は除外する。
 * - 各パッケージに LICENSE ファイルと package.json の license フィールドを含める（パッケージ固有の LICENSE があれば優先）。
 * --version 省略時はワークスペースパッケージの version（全パッケージ共通）を使用する。
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const PACKAGES_DIR = join(ROOT, "packages");
export const SCOPE = "@liminalia/";
const HOMEPAGE = "https://liminalia.skyta.dev/";

/**
 * ビルド対象パッケージの定義一覧（依存順。公開もこの順序で行う）。
 * - js: dist/ に JS ファイルを出力する対象（true なら全エントリ、配列なら指定した exports キーのみ。"node" 条件で参照）
 * - types: false の場合は .d.ts を生成しない（CLI エントリのみのパッケージ）
 * - entries: import 経由ではなくファイル名指定で読み込まれるエントリ（Vite の HTML や設定ファイルなど）。ここからも相対参照をたどる
 * - files: 参照解決を行わずディレクトリごと同梱するパス
 * - peers: CLI 実行時にのみ利用する optional peerDependencies（バージョンは指定値またはリポジトリ内の使用バージョン）
 * 同梱対象は src、entries、files に加え、exports / bin の参照先およびそこから相対参照される全ファイル（packageItems）。
 */
export const NPM_PACKAGES = [
  // プラグイン向け公開 API（型定義と軽量ヘルパーのみ。エンジン実装には依存しない）。lang も API バージョン定数などをここから参照する
  { dir: "sdk", js: true },
  { dir: "lang", js: true },
  { dir: "runtime", js: true },
  // プラグインを読み込んで実行するホスト側ランタイム（コマンド定義の仕様変換とバリデーション）
  { dir: "plugin-host", js: true },
  // 標準システム画面のレイアウト仕様と文言定義（web パッケージが参照）
  { dir: "screens" },
  {
    dir: "web",
    // lim CLI が Vite に渡す HTML エントリと設定ファイル（Studio 画面側の HTML は @liminalia/studio から名前指定で参照）
    entries: ["index.html", "caster.html", "vite.config.ts"],
    // 開発サーバー設定（vite.config.ts）、再インポート API、立ち絵位置調整 API が参照するパッケージ。実行時は @liminalia/cli 側から供給される
    peers: ["@liminalia/project", "@liminalia/ks-import", "@liminalia/studio", "vite"],
  },
  // js: テストヘルパー（@liminalia/cli/testing）が tsx なしの Node.js から標準コマンド定義を読み込めるよう JS を出力する
  { dir: "std", js: ["./commands"] },
  // schemas/ は src/index.ts の new URL(`../schemas/${…}`, import.meta.url) から相対参照検出で自動的に同梱される
  { dir: "project" },
  // Studio と VS Code 拡張で共有するエディタ支援ロジック（project に依存）
  { dir: "editor" },
  { dir: "ks-import", js: true },
  { dir: "story-import" },
  // AI エージェントを git worktree 上で実行・管理するパッケージ（Studio サーバーが参照）
  { dir: "agents" },
  // スクリーンショット撮影と Studio 開発サーバー（lim studio）が使用。peer 依存は @liminalia/cli が供給する
  { dir: "studio", peers: ["playwright-core", "vite"] },
  { dir: "cli", files: ["bin"], types: false },
];

/**
 * npm レジストリへ公開するパッケージ（依存順）。
 * プラグイン開発者向けの @liminalia/sdk（型定義と軽量ヘルパーのみ、MIT）と、制作者向けの @liminalia/cli（lim 本体に加え、
 * NPM_PACKAGES の他パッケージを内部同梱し外部からは直接解決させない構成）の 2 つのみ。
 */
export const NPM_PUBLIC = ["sdk", "cli"];

/** npm パッケージページに表示する公開リポジトリ URL。 */
export const PUBLIC_REPOSITORY = "https://github.com/skyt-a/Liminalia";

/**
 * npm 配布物から除外して CLI を軽量に保つパス・exports・依存の定義。
 * Studio クライアント UI（studio の src/client）と Studio プラグイン連携（src/plugin.ts）はデスクトップ版（studio-desktop）が
 * @liminalia/studio/client として参照するため、パッケージ自体は分割せずステージング時に除外する。
 * 公開境界の整合性は scripts/public-boundary.mjs で検証する。
 */
export const NPM_EXCLUSIONS = {
  studio: {
    paths: ["src/client/"],
    exports: ["./client"],
    dependencies: [
      "@solidjs/compiler",
      "@solidjs/web",
      "solid-js",
      "@codemirror/autocomplete",
      "@codemirror/commands",
      "@codemirror/lang-css",
      "@codemirror/lang-json",
      "@codemirror/language",
      "@codemirror/lint",
      "@codemirror/search",
      "@codemirror/state",
      "@codemirror/view",
      "@fontsource/jetbrains-mono",
      "@fontsource/zen-kaku-gothic-new",
      "@fontsource/zen-old-mincho",
      "@lezer/highlight",
      "@liminalia/story-import",
      "@radix-ui/colors",
    ],
  },
};

/** 指定した exports エントリに対して JS も出力するか判定する（spec.js が true なら全エントリ、配列なら該当キーのみ）。 */
const jsFor = (spec, key) => spec.js === true || (Array.isArray(spec.js) && spec.js.includes(key));

/** パッケージ内で npm 配布から除外する相対パス一覧（末尾 "/" はディレクトリ）。 */
export const hiddenPaths = (dir) => NPM_EXCLUSIONS[dir]?.paths ?? [];
/** パッケージルートからの相対パス rel が npm 除外対象に含まれるか判定する。 */
export const isHidden = (hidden, rel) => hidden.some((p) => (p.endsWith("/") ? rel === p.slice(0, -1) || rel.startsWith(p) : rel === p));

/** package.json オブジェクトから npm 除外対象の exports と dependencies を取り除いたコピーを返す（該当なしならそのまま返す）。 */
export function withoutNpmExclusions(dir, pkg) {
  const part = NPM_EXCLUSIONS[dir];
  if (!part) return pkg;
  const out = structuredClone(pkg);
  for (const key of part.exports) delete out.exports?.[key];
  for (const dep of part.dependencies) delete out.dependencies?.[dep];
  return out;
}

/** パッケージに同梱しないディレクトリ名とファイル名のパターン。 */
const SKIP_DIRS = new Set(["test", "tests", "__tests__", "dev", "scripts", "node_modules", "dist", "out", ".vite", ".vite-temp"]);
const SKIP_FILE = /(\.test\.[cm]?[jt]s|\.DS_Store|\.tsbuildinfo)$/;
/** npm pack が常に自動同梱するため package.json の files 配列に記載しないファイル。 */
const ALWAYS_PACKED = new Set(["package.json", "README.md", "LICENSE"]);
/** 相対パス参照を走査する対象のソースファイル拡張子。 */
const CODE_FILE = /\.(?:[cm]?[jt]s|html|css)$/;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const isTsTarget = (target) => typeof target === "string" && /\.ts$/.test(target) && !/\.d\.ts$/.test(target);
/** "./src/a.ts" → "./types/src/a.d.ts"（パッケージ内の相対パス構造を保ったまま types/ 配下の型定義パスへ変換する）。 */
const typesPath = (target) => `./types/${target.replace(/^\.\//, "").replace(/\.ts$/, ".d.ts")}`;
/** "./src/a.ts" → "./dist/src/a.js"（トランスパイル済み JS の出力先パスへ変換する）。 */
const jsPath = (target) => `./dist/${target.replace(/^\.\//, "").replace(/\.ts$/, ".js")}`;
const toPosix = (p) => p.split("\\").join("/");

/**
 * ソースコード内の相対パス参照を抽出する（クエリ ?raw 等は除去した記述どおりのパス）。抽出対象:
 * - import / export … from / import() / require() / new URL(…, import.meta.url) / register(…, import.meta.url) の "./" または "../" 始まりの文字列
 * - new URL(`../schemas/${name}.json`, import.meta.url) のようなテンプレートリテラルは、変数展開直前までの親ディレクトリ（"../schemas/"、末尾 "/"）
 * - CSS の @import と url()、HTML の src と href（"/" 始まりはパッケージルート基準として扱い、末尾 "/" のページリンクは除外）
 */
export function relativeReferences(text, file) {
  const out = [];
  const add = (spec) => {
    const s = spec.replace(/[?#].*$/, "");
    if (s) out.push(s);
  };
  if (/\.css$/.test(file)) {
    for (const m of text.matchAll(/(?:@import\s+(?:url\(\s*)?|url\(\s*)["']?(\.{1,2}\/[^"')\s]+)/g)) add(m[1]);
    return out;
  }
  if (/\.html$/.test(file)) {
    for (const m of text.matchAll(/\s(?:src|href)=["']((?:\.{1,2})?\/[^"']*)["']/g)) if (!m[1].endsWith("/")) add(m[1]);
  }
  const patterns = [
    /(?:^|[\s;{}(),])(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["'](\.{1,2}\/[^"'\n]+)["']/g,
    /\b(?:import|require)\s*\(\s*["'](\.{1,2}\/[^"'\n]+)["']\s*\)/g,
    /["'](\.{1,2}\/[^"'\n]+)["']\s*,\s*import\.meta\.url/g,
    /`(\.{1,2}\/(?:[^`$\n]*\/)?)[^`/$\n]*\$\{[^`]*`\s*,\s*import\.meta\.url/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) add(m[1]);
  return out;
}

/**
 * パッケージ内ファイル file からの相対参照 spec をパッケージルート基準の正規化パスに解決する（パッケージ外は "../" 始まり、ディレクトリは末尾 "/"）。
 * HTML 内の "/" 始まりパスはパッケージルート基準に解決し、型定義（.d.ts）内の "./a.js" 参照は対応する ".d.ts" へ読み替える。
 */
export function referenceTarget(file, spec) {
  let target = posix.normalize(spec.startsWith("/") ? `.${spec}` : posix.join(posix.dirname(file), spec));
  if (/\.d\.[cm]?ts$/.test(file)) target = target.replace(/\.([cm]?)js$/, ".d.$1ts");
  return target === "." || target === "./" ? "" : target;
}

/** referenceTarget の解決結果がパッケージディレクトリ外を指しているか判定する。 */
const outside = (target) => target === ".." || target.startsWith("../");

/** パッケージルート相対パス rel が同梱除外対象のディレクトリまたはファイルに該当するか判定する。 */
const skippedPath = (rel) => rel.split("/").some((part, i, all) => (i < all.length - 1 ? SKIP_DIRS.has(part) : SKIP_FILE.test(part)));

/** 指定したファイル・ディレクトリ群（パッケージルート相対パス）に含まれる全同梱対象ファイルを列挙する。 */
export function itemFiles(from, items, hidden = []) {
  const out = new Set();
  for (const item of items) {
    const path = join(from, item);
    if (!existsSync(path)) continue;
    const files = statSync(path).isDirectory() ? walk(path).map((f) => toPosix(relative(from, f))) : [toPosix(item)];
    for (const f of files) if (!skippedPath(f) && !isHidden(hidden, f)) out.add(f);
  }
  return out;
}

/**
 * 同梱ファイル集合 files 内の相対参照のうち、パッケージ内に含まれていない欠落参照を検出してエラーメッセージ配列を返す。
 * パッケージ外への参照（モノレポルート参照など）および HTML 内の実ファイルを持たない仮想パス（Vite が配信時に解決するもの）は検査対象外とする。
 */
export function missingReferences(root, files) {
  const problems = [];
  for (const file of files) {
    if (!CODE_FILE.test(file)) continue;
    for (const spec of relativeReferences(readFileSync(join(root, file), "utf8"), file)) {
      const target = referenceTarget(file, spec);
      if (target === "" || outside(target)) continue;
      // .d.ts 内に残る CSS 等の副作用 import（import "./a.css"）は型解決の対象外なのでスキップする
      if (/\.d\.[cm]?ts$/.test(file) && !/\.d\.[cm]?ts$/.test(target)) continue;
      if (target.endsWith("/")) {
        if (![...files].some((f) => f.startsWith(target))) problems.push(`${file} が読む ${spec} のフォルダが入っていません`);
        continue;
      }
      if (files.has(target) || ALWAYS_PACKED.has(target)) continue;
      const path = join(root, target);
      if (existsSync(path) && statSync(path).isDirectory()) continue;
      if (/\.html$/.test(file) && !existsSync(path)) continue;
      problems.push(`${file} が読む ${spec} が入っていません`);
    }
  }
  return problems;
}

/**
 * パッケージに同梱するエントリ一覧（パッケージルート相対パス）を決定する。
 * src、spec.entries、spec.files に加え、exports / bin の参照先およびそこから相対参照（import、new URL、HTML の src 等）されるファイルを再帰的に収集する。
 * パッケージ外の実ファイルや同梱除外ディレクトリ（test、dev 等）を参照している場合はエラーを投げる。
 */
export function packageItems(spec, from = join(PACKAGES_DIR, spec.dir)) {
  const pkg = withoutNpmExclusions(spec.dir, readJson(join(from, "package.json")));
  const hidden = hiddenPaths(spec.dir);
  const items = [];
  const files = new Set();
  const queue = [];
  const include = (item) => {
    if (items.includes(item)) return;
    if (!existsSync(join(from, item))) throw new Error(`${relative(ROOT, join(from, item))} がありません`);
    items.push(item);
    for (const f of itemFiles(from, [item], hidden)) {
      if (files.has(f)) continue;
      files.add(f);
      queue.push(f);
    }
  };
  for (const item of ["src", ...(spec.entries ?? []), ...(spec.files ?? [])]) include(item);
  const targets = (v) => (typeof v === "string" ? [v] : Object.values(v ?? {}).flatMap(targets));
  for (const t of [...targets(pkg.exports), ...targets(pkg.bin)]) {
    // "./src/*" のようなワイルドカード exports（内部サブパス参照用）は個別ファイル走査の対象外とする
    if (t.includes("*")) continue;
    const rel = posix.normalize(t);
    if (!files.has(rel) && !ALWAYS_PACKED.has(rel)) include(rel);
  }
  const where = (file) => `packages/${spec.dir}/${file}`;
  while (queue.length > 0) {
    const file = queue.shift();
    if (!CODE_FILE.test(file)) continue;
    for (const ref of relativeReferences(readFileSync(join(from, file), "utf8"), file)) {
      const target = referenceTarget(file, ref);
      const path = join(from, target);
      const isDir = existsSync(path) && statSync(path).isDirectory();
      if (target === "" || ALWAYS_PACKED.has(target) || files.has(target)) continue;
      if (outside(target)) {
        // パッケージ外のディレクトリ参照（リポジトリルートの探索など）は許容するが、パッケージ外の実ファイル参照は tarball に含まれないためエラーにする
        if (existsSync(path) && !isDir) throw new Error(`${where(file)} がパッケージの外の ${ref} を読んでいます（配る形に入りません）`);
        continue;
      }
      if (target.endsWith("/")) {
        const folder = target.slice(0, -1);
        if (isDir && ![...files].some((f) => f.startsWith(target))) include(folder);
        continue;
      }
      if (isDir) continue;
      if (!existsSync(path)) {
        // HTML から参照される未存在パスは Vite が実行時に解決する仮想エントリのため許容する
        if (/\.html$/.test(file)) continue;
        throw new Error(`${where(file)} が読む ${ref} がありません`);
      }
      if (skippedPath(target)) throw new Error(`${where(file)} が、配る形に入れない ${target} を読んでいます`);
      if (isHidden(hidden, target)) throw new Error(`${where(file)} が、配布対象外の部分（NPM_EXCLUSIONS）の ${target} を読んでいます`);
      include(target);
    }
  }
  return items;
}


/**
 * リポジトリ内の package.json から配布用の package.json マニフェストを生成する。オプション o:
 * - version: 配布バージョン、packed: 同時ビルド対象パッケージ名一覧、spec: パッケージ定義、engines: ルート package.json の engines
 * - license: LICENSE 同梱有無（文字列指定時はその SPDX 識別子で上書き）、peerVersions: peerDependencies のバージョンマップ
 * - items: packageItems で収集した同梱パス一覧（省略時は src, spec.entries, spec.files）
 * - electron: ビルド基準の Electron バージョン（cli のみ liminalia.electron フィールドに記録）
 * Electron バイナリ本体（100MB 超）は同梱せず、デスクトップ書き出し時に @electron/packager が liminalia.electron のバージョンを取得する。
 * Steam 連携はユーザー側で別途追加する構成とし、cli にはプロジェクトテンプレートやデスクトップランタイム外枠を files で同梱する。
 * NPM_EXCLUSIONS に指定された除外対象の exports と dependencies は出力に含めない。
 */
export function publishManifest(rawPkg, o) {
  const { spec } = o;
  const pkg = withoutNpmExclusions(spec.dir, rawPkg);
  const omit = ["electron"];
  const extraFiles = spec.dir === "cli" ? ["templates", "desktop"] : [];
  const liminalia = o.electron ? { electron: o.electron } : undefined;
  const pin = (deps) => Object.fromEntries(Object.entries(deps ?? {}).map(([name, range]) => [name, name.startsWith(SCOPE) ? o.version : range]));
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    if (name.startsWith(SCOPE) && !o.packed.includes(name)) throw new Error(`${pkg.name} の依存 ${name} は配るパッケージに入っていません`);
  }
  const dependencies = pin(pkg.dependencies);
  for (const name of omit) delete dependencies[name];
  const peerDependencies = {};
  for (const name of spec.peers ?? []) peerDependencies[name] = name.startsWith(SCOPE) ? o.version : (o.peerVersions?.[name] ?? "*");
  let exports;
  if (pkg.exports) {
    exports = {};
    for (const [key, target] of Object.entries(pkg.exports)) {
      if (!isTsTarget(target)) {
        exports[key] = target;
        continue;
      }
      exports[key] = {
        ...(spec.types === false ? {} : { types: typesPath(target) }),
        ...(jsFor(spec, key) ? { node: jsPath(target) } : {}),
        default: target,
      };
    }
    // require.resolve("<pkg>/package.json") でパッケージディレクトリを解決できるようにする
    if (!exports["./package.json"]) exports["./package.json"] = "./package.json";
  }
  const items = (o.items ?? ["src", ...(spec.entries ?? []), ...(spec.files ?? [])]).filter((i) => i !== "src");
  const files = ["src", ...(spec.types === false ? [] : ["types"]), ...(spec.js ? ["dist"] : []), ...items, ...extraFiles];
  const out = {
    name: pkg.name,
    version: o.version,
    ...(pkg.description ? { description: pkg.description } : {}),
    // LICENSE ファイルと合わせて SPDX ライセンス識別子を設定する
    ...(o.license ? { license: typeof o.license === "string" ? o.license : pkg.license } : {}),
    homepage: HOMEPAGE,
    ...(NPM_PUBLIC.includes(spec.dir) ? { repository: { type: "git", url: `git+${PUBLIC_REPOSITORY}.git`, directory: `packages/${spec.dir}` } } : {}),
    type: pkg.type ?? "module",
    ...(pkg.bin ? { bin: pkg.bin } : {}),
    ...(exports ? { exports } : {}),
    files,
    engines: { ...(o.engines ? { node: o.engines } : {}) },
    ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    ...(Object.keys(peerDependencies).length > 0
      ? { peerDependencies, peerDependenciesMeta: Object.fromEntries(Object.keys(peerDependencies).map((n) => [n, { optional: true }])) }
      : {}),
    ...(liminalia ? { liminalia } : {}),
    // スコープ付きパッケージ（@liminalia/*）は npm の既定が restricted になるため明示的に public を指定する
    publishConfig: { access: "public" },
  };
  if (Object.keys(out.engines).length === 0) delete out.engines;
  return out;
}

/** パッケージディレクトリから配布対象（items）をステージング先へコピーする。 */
function stageSources(from, to, items, hidden = []) {
  const filter = (src) => {
    const name = basename(src);
    if (isHidden(hidden, toPosix(relative(from, src)))) return false;
    if (statSync(src).isDirectory()) return src === from || !SKIP_DIRS.has(name);
    return !SKIP_FILE.test(name);
  };
  for (const item of items) {
    const src = join(from, item);
    if (!existsSync(src)) throw new Error(`${relative(ROOT, src)} がありません`);
    cpSync(src, join(to, item), { recursive: true, filter });
  }
}

export function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function tsc(work, name, compilerOptions, include, exclude = []) {
  const config = join(work, `tsconfig.${name}.json`);
  writeFileSync(
    config,
    JSON.stringify(
      {
        extends: join(ROOT, "tsconfig.json"),
        compilerOptions: { rootDir: PACKAGES_DIR, typeRoots: [join(ROOT, "node_modules/@types")], noUnusedLocals: false, noUnusedParameters: false, allowJs: false, ...compilerOptions },
        include,
        ...(exclude.length > 0 ? { exclude } : {}),
      },
      null,
      2,
    ),
  );
  const r = spawnSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", config], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`型の宣言（${name}）を作れません\n${r.stdout}${r.stderr}`);
}

/** 生成された .d.ts 内の相対 ".ts" インポートを NodeNext 解決用の ".js" 拡張子に書き換える。 */
export function rewriteDeclarationImports(text) {
  return text.replace(/((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+?)\.ts(["'])/g, "$1$2.js$3");
}


/**
 * ステージングディレクトリで `npm pack` を実行し、tarball 内の収録ファイル一覧を検証して出力情報を返す。
 * allowTests には配布物としてテストディレクトリ（tests/ 等）の同梱を許可するパスのプレフィックスを、required には必須ファイルを指定する。
 */
export function pack(stage, dest, manifest, allowTests = [], required = []) {
  const r = spawnSync("npm", ["pack", "--json", "--pack-destination", dest], { cwd: stage, encoding: "utf8", shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`${manifest.name} を npm pack できません\n${r.stderr}`);
  const [info] = JSON.parse(r.stdout);
  const files = new Set(info.files.map((f) => f.path));
  const problems = [];
  const want = (path, why) => {
    const p = path.replace(/^\.\//, "");
    if (!files.has(p)) problems.push(`${why} の ${p} が入っていません`);
  };
  const targets = (v) => (typeof v === "string" ? [v] : Object.values(v ?? {}).flatMap(targets));
  for (const [key, value] of Object.entries(manifest.exports ?? {})) for (const t of targets(value)) if (!t.includes("*")) want(t, `exports の ${key}`);
  for (const [name, t] of Object.entries(manifest.bin ?? {})) want(t, `bin の ${name}`);
  for (const t of required) want(t, "中に入れる部品");
  for (const f of files) if (!allowTests.some((p) => f.startsWith(p)) && /(^|\/)(test|tests|dev|node_modules)\/|\.test\.[cm]?[jt]s$|\.DS_Store$/.test(f)) problems.push(`入れてはいけないもの: ${f}`);
  if (["cli", "sdk"].some((name) => manifest.name === SCOPE + name)) {
    for (const f of files) if (/^(plugins|catalog)\//.test(f)) problems.push(`公式のプラグインのファイル: ${f}`);
  }
  // 収録ファイルからの相対参照（import、new URL、HTML の src 等）がすべて tarball 内に揃っているか検証する
  problems.push(...missingReferences(stage, files));
  if (problems.length > 0) throw new Error(`${manifest.name}:\n  ${problems.join("\n  ")}`);
  return { file: join(dest, info.filename), size: info.size, unpacked: info.unpackedSize, count: info.entryCount };
}

/**
 * 指定されたパッケージ定義配列 specs をステージング・ビルドして `npm pack` を実行する。オプション o:
 * - specs: 対象パッケージ定義、version: バージョン（省略時は package.json の値）、out: 出力先（既定 out/npm）、peerVersions: peer 依存バージョン
 * - stageExtra(spec, stage, version): 追加ファイルのコピー処理、manifestOptions(spec): publishManifest への追加オプション、allowTests(spec): pack の allowTests
 */
export function buildPackages(o) {
  const specs = o.specs;
  const versions = new Set(specs.map((p) => readJson(join(PACKAGES_DIR, p.dir, "package.json")).version));
  const version = o.version ?? (versions.size === 1 ? [...versions][0] : null);
  if (!version) throw new Error(`パッケージの版がそろっていません（${[...versions].join("、")}）。--version で配る版を渡します`);
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`版は 1.2.3 の形で書きます: ${version}`);
  const out = resolve(o.out ?? join(ROOT, "out/npm"));
  const work = join(out, "work");
  const stageRoot = join(out, "stage");
  const tarballDir = join(out, "tarballs");
  rmSync(out, { recursive: true, force: true });
  for (const d of [work, stageRoot, tarballDir]) mkdirSync(d, { recursive: true });

  const license = join(ROOT, "LICENSE");
  const hasLicense = existsSync(license);
  const rootPkg = readJson(join(ROOT, "package.json"));
  const packed = specs.map((p) => readJson(join(PACKAGES_DIR, p.dir, "package.json")).name);

  // 各パッケージの同梱ファイル一覧を相対参照グラフから決定する
  const itemsOf = new Map(specs.map((p) => [p.dir, packageItems(p)]));
  // 全対象パッケージの型定義（.d.ts）と JS を一括コンパイルする
  const typed = specs.filter((p) => p.types !== false);
  // 配布除外パス（NPM_EXCLUSIONS）は .d.ts 出力・JS 出力の両方から除外する
  const excluded = specs.flatMap((p) => hiddenPaths(p.dir).map((h) => join(PACKAGES_DIR, p.dir, h.endsWith("/") ? `${h}**/*` : h)));
  tsc(work, "types", { noEmit: false, declaration: true, emitDeclarationOnly: true, outDir: join(work, "types"), rewriteRelativeImportExtensions: true }, [
    ...typed.map((p) => join(PACKAGES_DIR, p.dir, "src/**/*.ts")),
    ...typed.flatMap((p) => itemsOf.get(p.dir).filter((f) => /\.ts$/.test(f) && !/\.d\.ts$/.test(f)).map((f) => join(PACKAGES_DIR, p.dir, f))),
  ], excluded);
  const withJs = specs.filter((p) => p.js);
  if (withJs.length > 0) tsc(work, "js", { noEmit: false, declaration: false, outDir: join(work, "js"), allowImportingTsExtensions: false, rewriteRelativeImportExtensions: true, sourceMap: false }, [
      ...withJs.flatMap((p) => {
        if (p.js === true) return [join(PACKAGES_DIR, p.dir, "src/**/*.ts")];
        // エントリ指定配列のパッケージは該当 exports のソースのみを起点にする（依存先は tsc が自動でたどる）
        const pkgExports = readJson(join(PACKAGES_DIR, p.dir, "package.json")).exports ?? {};
        return p.js.map((key) => join(PACKAGES_DIR, p.dir, pkgExports[key]));
      }),
      // JS コンパイル時に参照される他パッケージの手書き型定義（Vite 型拡張など src 配下の .d.ts）を含める
      ...specs.map((p) => join(PACKAGES_DIR, p.dir, "src/**/*.d.ts")),
    ], excluded);

  const made = [];
  for (const spec of specs) {
    const from = join(PACKAGES_DIR, spec.dir);
    const pkg = readJson(join(from, "package.json"));
    const stage = join(stageRoot, spec.dir);
    mkdirSync(stage, { recursive: true });
    const items = itemsOf.get(spec.dir);
    const hidden = hiddenPaths(spec.dir);
    stageSources(from, stage, items, hidden);
    if (spec.types !== false) {
      const types = join(work, "types", spec.dir);
      for (const f of walk(types)) {
        const to = join(stage, "types", relative(types, f));
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, rewriteDeclarationImports(readFileSync(f, "utf8")));
      }
      // src 配下の手書き型定義ファイル（.d.ts）も types/ ディレクトリへコピーする
      for (const f of walk(join(from, "src")).filter((x) => x.endsWith(".d.ts") && !isHidden(hidden, toPosix(relative(from, x))))) {
        const to = join(stage, "types", relative(from, f));
        mkdirSync(dirname(to), { recursive: true });
        cpSync(f, to);
      }
    }
    if (spec.js) cpSync(join(work, "js", spec.dir), join(stage, "dist"), { recursive: true });
    o.stageExtra?.(spec, stage, version);
    const ownLicense = join(PACKAGES_DIR, spec.dir, "LICENSE");
    if (existsSync(ownLicense)) cpSync(ownLicense, join(stage, "LICENSE"));
    else if (hasLicense) cpSync(license, join(stage, "LICENSE"));
    const ownReadme = join(from, "README.md");
    if (existsSync(ownReadme)) cpSync(ownReadme, join(stage, "README.md"));
    const manifest = publishManifest(pkg, { spec, items, version, packed, engines: rootPkg.engines?.node, license: existsSync(ownLicense) ? pkg.license : hasLicense, peerVersions: o.peerVersions, ...(o.manifestOptions?.(spec) ?? {}) });
    writeFileSync(join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    made.push({ name: manifest.name, stage, ...pack(stage, tarballDir, manifest, o.allowTests?.(spec) ?? []) });
  }
  return { version, out, tarballs: made, hasLicense };
}

function electronVersion() {
  return readJson(join(ROOT, "node_modules/electron/package.json")).version;
}

/** CLI に同梱するプロジェクト用 CI ワークフローテンプレートをコピーし、LIMINALIA_ENGINE_VERSION を配布バージョンに書き換える。 */
function stageCiTemplates(to, version) {
  const from = join(ROOT, "templates/ci");
  for (const file of walk(from).filter((path) => path.endsWith(".yml"))) {
    const name = relative(from, file);
    const source = readFileSync(file, "utf8");
    const line = /^(\s*LIMINALIA_ENGINE_VERSION:\s*)(?:"[^"]*"|'[^']*'|\S*)(.*)$/m;
    if (!line.test(source)) throw new Error(`CI のひな形の LIMINALIA_ENGINE_VERSION が見つかりません: ${name}`);
    const text = source.replace(line, (_m, head, tail) => `${head}"${version}"${tail}`);
    if (text.includes(".liminalia-engine") || text.includes("skyt-a/liminalia")) throw new Error(`CI のひな形にソースから入れる手順が残っています: ${name}`);
    const dest = join(to, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }
}


/** NPM_PACKAGES の全パッケージをステージングして個別 tarball をビルドする。 */

function buildParts(o) {
  const cliDeps = readJson(join(PACKAGES_DIR, "cli/package.json")).dependencies;
  return buildPackages({
    specs: NPM_PACKAGES,
    version: o.version,
    out: o.out,
    // optional peerDependencies のバージョン指定を @liminalia/cli の dependencies と揃える
    peerVersions: { vite: cliDeps.vite, "playwright-core": cliDeps["playwright-core"] },
    manifestOptions: (spec) => (spec.dir === "cli" ? { electron: electronVersion() } : {}),
    // プロジェクトテンプレート（templates/）内のサンプルテスト（tests/*.limtest）は lim new でコピーされるため同梱を許可する
    allowTests: (spec) => (spec.dir === "cli" ? ["templates/"] : []),
    stageExtra: (spec, stage, version) => {
      if (spec.dir !== "cli") return;
      const templates = join(stage, "templates");
      cpSync(join(ROOT, "templates/default"), join(templates, "default"), { recursive: true, filter: (f) => basename(f) !== ".DS_Store" && !relative(join(ROOT, "templates/default"), f).startsWith("dist") });
      // 英語プロジェクトテンプレート（lim new --lang en 用。アセットは default テンプレートと共有）
      cpSync(join(ROOT, "templates/default-en"), join(templates, "default-en"), { recursive: true, filter: (f) => basename(f) !== ".DS_Store" });
      stageCiTemplates(join(templates, "ci"), version);
      // デスクトップ版ゲームの Electron エントリスクリプト（.cjs）。lim は cli パッケージ内の desktop/ を優先参照する（packages/cli/src/engine-paths.ts）
      mkdirSync(join(stage, "desktop"), { recursive: true });
      for (const f of readdirSync(join(PACKAGES_DIR, "desktop")).filter((n) => n.endsWith(".cjs"))) cpSync(join(PACKAGES_DIR, "desktop", f), join(stage, "desktop", f));
    },
  });
}

/**
 * @liminalia/sdk の型定義（types/）から参照されている内部エンジンパッケージ（@liminalia/*）の .d.ts を、
 * 到達可能な範囲だけ sdk の types/engine/<pkg>/ にベンダリングし、import 指定子を相対パスに書き換える。
 * エンジン内部パッケージは npm に個別公開しない（@liminalia/cli 内部にのみ同梱する）ため、
 * プラグイン開発者が @liminalia/sdk 単体をインストールするだけで型解決が完結するようにする（実装コードは含めない）。
 */
export function vendorEngineTypes(stageRoot, sdkStage) {
  const dirOf = new Map();
  for (const spec of NPM_PACKAGES) dirOf.set(readJson(join(stageRoot, spec.dir, "package.json")).name, spec.dir);
  const engine = join(sdkStage, "types", "engine");
  const done = new Set();
  const queue = walk(join(sdkStage, "types")).filter((f) => f.endsWith(".d.ts"));
  /** @liminalia/<pkg>[/<subpath>] のコピー元 .d.ts パスと sdk 内コピー先パスを解決する。 */
  const target = (name, sub) => {
    const dir = dirOf.get(name);
    if (!dir) throw new Error(`sdk の型が、配る部品に無い ${name} を読んでいます`);
    const manifest = readJson(join(stageRoot, dir, "package.json"));
    const entry = manifest.exports?.[sub ? `.${sub}` : "."];
    const types = typeof entry === "object" ? entry?.types : undefined;
    if (typeof types !== "string") throw new Error(`${name}${sub ?? ""} の型の宣言（exports の types）がありません`);
    return { src: join(stageRoot, dir, types), dest: join(engine, dir, types.replace(/^\.\/types\//, "")) };
  };
  const relSpec = (from, to) => {
    const r = toPosix(relative(dirname(from), to)).replace(/\.d\.ts$/, ".js");
    return r.startsWith(".") ? r : `./${r}`;
  };
  while (queue.length > 0) {
    const file = queue.shift();
    if (done.has(file)) continue;
    done.add(file);
    let text = readFileSync(file, "utf8");
    text = text.replace(/((?:from|import)\s*\(?\s*["'])(@liminalia\/[a-z-]+)(\/[a-z-]+)?(["'])/g, (all, pre, name, sub, post) => {
      if (name === "@liminalia/sdk") {
        // @liminalia/sdk 自身のサブパス参照は sdk 内の types/ エントリへの相対パスに書き換える
        const own = target(name, sub).src;
        return `${pre}${relSpec(file, own.replace(join(stageRoot, "sdk"), sdkStage))}${post}`;
      }
      const t = target(name, sub);
      if (!existsSync(t.dest)) {
        mkdirSync(dirname(t.dest), { recursive: true });
        cpSync(t.src, t.dest);
        queue.push(t.dest);
      }
      return `${pre}${relSpec(file, t.dest)}${post}`;
    });
    // ベンダリングしたエンジン側 .d.ts がさらに相対参照している型定義（"./a.js" → "a.d.ts"）も連鎖的にコピーする
    if (file.startsWith(engine)) {
      const rel = toPosix(relative(engine, file));
      const [dir] = rel.split("/");
      const srcFile = join(stageRoot, dir, "types", rel.slice(dir.length + 1));
      for (const spec of relativeReferences(text, file)) {
        const to = referenceTarget(rel.slice(dir.length + 1), spec);
        if (to === "" || !to.endsWith(".d.ts")) continue;
        const src = join(dirname(srcFile), relative(dirname(rel.slice(dir.length + 1)), to));
        const dest = join(engine, dir, to);
        if (!existsSync(dest) && existsSync(src)) {
          mkdirSync(dirname(dest), { recursive: true });
          cpSync(src, dest);
          queue.push(dest);
        }
      }
    }
    writeFileSync(file, text);
  }
  return [...done].filter((f) => f.startsWith(engine)).length;
}

/** @liminalia/cli パッケージ内で内部エンジンパッケージ群を配置する相対ディレクトリパス。 */
export const CLI_ENGINE_DIR = "src/node_modules/@liminalia";

/**
 * @liminalia/cli のステージングディレクトリ内（src/node_modules/@liminalia/）に内部パッケージ群を展開して同梱する。
 * npm の bundleDependencies は publish 時にそれらのパッケージ名を `"*"` で dependencies に自動追加してしまい、
 * レジストリ上で非公開の内部パッケージへの依存が残ってしまうため使用しない。
 * パッケージルート直下ではなく src/node_modules/ に配置することで npm pack に通常ファイルとして収録させ、
 * Node.js / Vite の親ディレクトリ探索（および bin/hooks.mjs の解決フック）で src/ 配下から解決させる。
 * 内部パッケージが使用するサードパーティ製 dependencies は cli の dependencies に集約し（バージョン範囲の衝突があればエラー）、@liminalia/* への依存記述は除去する。
 */
export function bundleCli(cliStage, parts) {
  const into = join(cliStage, CLI_ENGINE_DIR);
  rmSync(join(cliStage, "node_modules"), { recursive: true, force: true });
  rmSync(join(cliStage, "src", "node_modules"), { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  const manifest = readJson(join(cliStage, "package.json"));
  const deps = Object.fromEntries(Object.entries(manifest.dependencies ?? {}).filter(([name]) => !name.startsWith(SCOPE)));
  for (const part of parts) {
    const dest = join(into, part.dir);
    mkdirSync(dest, { recursive: true });
    const r = spawnSync("tar", ["-xzf", part.file, "-C", dest, "--strip-components=1"], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`${part.name} を cli の中に展開できません\n${r.stderr}`);
    const pm = readJson(join(dest, "package.json"));
    for (const [name, range] of Object.entries(pm.dependencies ?? {})) {
      if (name.startsWith(SCOPE)) continue;
      if (deps[name] !== undefined && deps[name] !== range) throw new Error(`${pm.name} の依存 ${name}（${range}）が、cli の ${deps[name]} と違います`);
      deps[name] = range;
    }
  }
  // Studio 専用 SDK が CLI のインストール時に解決されないよう混入を検査する
  for (const name of [...Object.keys(deps), ...Object.keys(manifest.optionalDependencies ?? {})]) {
    if (name === "@anthropic-ai/claude-agent-sdk" || name.startsWith("@anthropic-ai/claude-agent-sdk-")) {
      throw new Error("CLI の依存に Studio 用の SDK が含まれています: " + name);
    }
  }
  manifest.dependencies = Object.fromEntries(Object.entries(deps).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  delete manifest.bundleDependencies;
  writeFileSync(join(cliStage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * npm 公開用パッケージ一式をビルドして tarball を生成する。
 * 全内部パッケージ（NPM_PACKAGES）をビルドして out/parts に出力したのち、
 * sdk へのエンジン型定義ベンダリングと cli への内部パッケージ同梱を行い、公開対象の 2 パッケージ（NPM_PUBLIC）を out/tarballs に出力する。
 */
export function buildNpmPackages(o = {}) {
  const built = buildParts(o);
  const parts = join(built.out, "parts");
  const tarballs = join(built.out, "tarballs");
  rmSync(parts, { recursive: true, force: true });
  mkdirSync(parts, { recursive: true });
  const partsMade = built.tarballs.map((t) => {
    const to = join(parts, basename(t.file));
    cpSync(t.file, to);
    rmSync(t.file);
    return { ...t, file: to, dir: NPM_PACKAGES.find((p) => readJson(join(built.out, "stage", p.dir, "package.json")).name === t.name).dir };
  });
  const stageRoot = join(built.out, "stage");
  // sdk: 公開 API の型定義から参照されるエンジン側の .d.ts をベンダリングする
  const sdkStage = join(stageRoot, "sdk");
  const vendored = vendorEngineTypes(stageRoot, sdkStage);
  const sdkManifest = readJson(join(sdkStage, "package.json"));
  if (Object.keys(sdkManifest.dependencies ?? {}).some((n) => n.startsWith(SCOPE))) throw new Error("sdk がエンジンの部品に依っています（約束だけにする）");
  const sdk = { name: sdkManifest.name, stage: sdkStage, ...pack(sdkStage, tarballs, sdkManifest), vendored };
  // cli: 他の内部パッケージを src/node_modules/@liminalia/ に同梱する
  const cliStage = join(stageRoot, "cli");
  const cliManifest = bundleCli(cliStage, partsMade.filter((p) => p.dir !== "cli"));
  if (cliManifest.bundleDependencies || Object.keys(cliManifest.dependencies ?? {}).some((n) => n.startsWith(SCOPE))) throw new Error("cli の依存の欄にエンジンの部品が残っています（npm の上で部品に依ることになる）");
  const cli = { name: cliManifest.name, stage: cliStage, ...pack(cliStage, tarballs, cliManifest, ["templates/", `${CLI_ENGINE_DIR}/`], partsMade.filter((p) => p.dir !== "cli").map((p) => `${CLI_ENGINE_DIR}/${p.dir}/package.json`)) };
  return { ...built, tarballs: [sdk, cli], parts: partsMade };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const r = buildNpmPackages({ version: value("--version"), out: value("--out") });
    const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
    console.log(`版 ${r.version}（${relative(process.cwd(), r.out) || "."}/tarballs）`);
    for (const t of r.tarballs) console.log(`  ${t.name}: ${basename(t.file)}（${mb(t.size)}、展開して ${mb(t.unpacked)}、${t.count} ファイル）`);
    if (!r.hasLicense) console.log("注意: リポジトリの直下に LICENSE が無いので、パッケージに利用条件の文書と license を入れていません");
  } catch (e) {
    console.error(`npm のパッケージを作れませんでした: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
