#!/usr/bin/env node
/**
 * npm 公開パッケージと VS Code 拡張機能の依存境界を検証する。
 * 公開ソースが Studio 専用画面やデスクトップアプリに依存していると配布先で読み込めない。
 * --list を指定すると検査対象ファイルの一覧を表示する。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
let tsMod;
const loadTs = () => (tsMod ??= require("typescript"));
const CACHE_VERSION = 1;

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = join(ROOT, "packages");

/** npm パッケージにバンドルされる対象パッケージ名（packages/<名前>）。 */
export const NPM_PACKAGE_DIRS = ["sdk", "lang", "runtime", "plugin-host", "project", "std", "editor", "screens", "web", "cli", "ks-import", "story-import", "agents", "studio"];
/** npm パッケージおよび VS Code 拡張機能から参照してはいけないパッケージ。 */
export const STUDIO_APPS = ["studio-desktop", "studio-mobile"];
/** 公開対象パッケージ内の npm 同梱除外パス定義（scripts/npm-pack-public.mjs と共通）。 */
export { NPM_EXCLUSIONS } from "./npm-pack-public.mjs";
import { NPM_EXCLUSIONS } from "./npm-pack-public.mjs";

const manifests = new Map();
for (const dir of readdirSync(PACKAGES)) {
  const file = join(PACKAGES, dir, "package.json");
  if (!existsSync(file)) continue;
  const json = JSON.parse(readFileSync(file, "utf8"));
  manifests.set(json.name, { dir: join(PACKAGES, dir), json });
}

const asFileCache = new Map();
function asFile(path) {
  if (asFileCache.has(path)) return asFileCache.get(path);
  let found = null;
  for (const c of [path, path.replace(/\.js$/, ".ts"), path.replace(/\.jsx?$/, ".tsx"), path.replace(/\.mjs$/, ".mts"), path.replace(/\.cjs$/, ".cts"), `${path}.ts`, `${path}.tsx`, `${path}.js`, join(path, "index.ts"), join(path, "index.tsx"), join(path, "index.js")]) {
    if (existsSync(c) && statSync(c).isFile()) {
      found = c;
      break;
    }
  }
  asFileCache.set(path, found);
  return found;
}

/** import 指定子（spec）を from からの実ファイルパスに解決する。追跡対象外は null を返す。 */
export function resolveImport(spec, from) {
  if (spec.startsWith(".")) return asFile(resolve(dirname(from), spec));
  const m = spec.match(/^(@liminalia\/[^/]+)(\/.+)?$/);
  if (!m) return null;
  const pkg = manifests.get(m[1]);
  if (!pkg) throw new Error(`${relative(ROOT, from)}: ${spec} の部品がリポジトリにありません`);
  const sub = `.${m[2] ?? ""}`;
  let target = pkg.json.exports?.[sub] ?? (sub === "." ? pkg.json.main : undefined);
  if (target && typeof target === "object") target = target.default ?? target.import;
  if (typeof target !== "string") throw new Error(`${relative(ROOT, from)}: ${spec} は ${m[1]} の exports にありません`);
  return asFile(resolve(pkg.dir, target));
}

const SCRIPT = /\.[cm]?[jt]sx?$/;

/** TypeScript / JavaScript ファイルから静的 import と文字列リテラルの import() / require() を抽出する。 */
export function importsOf(file) {
  return loadTs().preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles.map((ref) => ref.fileName);
}

/**
 * CLI・SDK に同梱されるパッケージと VS Code 拡張機能の公開対象ファイルを集める。
 * 型宣言の参照先も含めるため exports 以外のソースも走査し、テストや配布除外パスを除く。
 */
export function publicEntries() {
  const out = [];
  const skip = new Set(["node_modules", "dist", "out", "test", "tests", "__tests__", "dev"]);
  const walk = (d, pkgDir, hidden) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = relative(pkgDir, p).split(sep).join("/");
      if (e.isDirectory()) {
        if (!skip.has(e.name) && !hidden.some((h) => `${rel}/`.startsWith(h))) walk(p, pkgDir, hidden);
      } else if (SCRIPT.test(p) && !/\.test\.[cm]?[jt]sx?$/.test(p) && !hidden.some((h) => rel.startsWith(h))) out.push(p);
    }
  };
  for (const dir of NPM_PACKAGE_DIRS) {
    const pkgDir = join(PACKAGES, dir);
    if (!existsSync(join(pkgDir, "package.json"))) throw new Error(`packages/${dir} がありません`);
    walk(pkgDir, pkgDir, NPM_EXCLUSIONS[dir]?.paths ?? []);
  }
  walk(join(PACKAGES, "vscode/src"), join(PACKAGES, "vscode"), []);
  return out;
}

/** 公開エントリから依存グラフをたどる。files は到達した全ファイル、from は参照元の逆引きマップ。 */
export function publicClosure(entries = publicEntries(), imports = new Map()) {
  const cachePath = join(ROOT, "node_modules/.cache/liminalia-public-boundary.json");
  let prev = {};
  try {
    if (existsSync(cachePath)) {
      const parsed = JSON.parse(readFileSync(cachePath, "utf8"));
      if (parsed?.version === CACHE_VERSION && parsed.files) prev = parsed.files;
    }
  } catch {
    // キャッシュ破損時は空から再構築する
    prev = {};
  }
  const next = { ...prev };
  let dirty = false;

  const files = new Set();
  const from = new Map();
  const stack = [...entries];
  while (stack.length) {
    const file = stack.pop();
    if (files.has(file)) continue;
    files.add(file);
    if (!SCRIPT.test(file)) continue;
    let edges = imports.get(file);
    if (!edges) {
      const st = statSync(file);
      const key = relative(ROOT, file).split(sep).join("/");
      const hit = prev[key];
      let specs;
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
        specs = hit.specs;
      } else {
        specs = importsOf(file);
        next[key] = { mtimeMs: st.mtimeMs, size: st.size, specs };
        dirty = true;
      }
      edges = specs.map((spec) => [spec, resolveImport(spec, file)]);
      imports.set(file, edges);
    }
    for (const [spec, target] of edges) {
      if (!target || files.has(target)) continue;
      if (!from.has(target)) from.set(target, { file, spec });
      stack.push(target);
    }
  }
  if (dirty) {
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, JSON.stringify({ version: CACHE_VERSION, files: next }));
    } catch {
      // キャッシュ書き込み失敗は境界チェック結果に影響しないため無視する
    }
  }
  return { files, from };
}

const packageOf = (file) => relative(PACKAGES, file).split(sep)[0];

/** 指定ファイルが npm 配布対象外かどうかを判定する。 */
export function isExcludedFile(file) {
  if (relative(ROOT, file).split(sep)[0] === "site") return true;
  const pkg = packageOf(file);
  if (STUDIO_APPS.includes(pkg)) return true;
  const inPkg = relative(join(PACKAGES, pkg), file).split(sep).join("/");
  return (NPM_EXCLUSIONS[pkg]?.paths ?? []).some((p) => inPkg.startsWith(p));
}

/** 公開対象コードから配布除外ファイルへの依存違反を検出し、参照経路つきで返す。 */
export function boundaryViolations() {
  const { files, from } = publicClosure();
  return [...files]
    .filter(isExcludedFile)
    .map((f) => ({ file: relative(ROOT, f), via: from.get(f) ? `${relative(ROOT, from.get(f).file)}（${from.get(f).spec}）` : "入口" }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--list")) {
    for (const f of [...publicClosure().files].map((f) => relative(ROOT, f)).sort()) console.log(f);
  } else {
    const bad = boundaryViolations();
    for (const v of bad) console.log(`${v.file} ← ${v.via}`);
    console.log(bad.length ? `npm 版と拡張機能から配布対象外の部品に ${bad.length} 個届いています` : "npm 版と拡張機能の依存関係に問題はありません");
    process.exitCode = bad.length ? 1 : 0;
  }
}
