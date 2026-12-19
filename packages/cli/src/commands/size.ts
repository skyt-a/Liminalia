import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { extractFile, listPackage, statFile } from "@electron/asar";
import { mediaKindOf } from "@liminalia/lang";
import { loadProject } from "@liminalia/project";
import { formatBytes, STAMPED_TARGETS } from "./clean.ts";

/**
 * lim size [プロジェクト] [ビルド出力パス] [--top 20] [--json] — ビルド成果物のサイズ内訳（種別ごと、フォルダごと、サイズ上位ファイル）を集計する。
 * ビルド出力パス（ブラウザ版フォルダ、macOS の .app、Windows / Linux 版フォルダ、またはタイムスタンプ付き親フォルダ）を省略した場合は、
 * 出力先（paths.out）内の最新ビルドを対象とする。デスクトップ版の assets.asar / app.asar はアーカイブ内部のファイルを展開集計する。
 */

export interface SizeEntry {
  /** ビルド成果物内の相対パス（asar アーカイブ内のエントリは assets.asar/… 形式）。 */
  path: string;
  bytes: number;
}

export type SizeKind = "image" | "audio" | "video" | "font" | "other-asset" | "scenario" | "engine" | "runtime";

export interface SizeReport {
  root: string;
  total: number;
  kinds: Record<SizeKind, number>;
  /** アセットフォルダ（backgrounds, voice など）、エンジン、ランタイム（Electron 等）ごとのサイズ合計。 */
  folders: { folder: string; bytes: number }[];
  largest: SizeEntry[];
}

const KIND_NAMES: Record<SizeKind, string> = { image: "画像", audio: "音", video: "動画", font: "フォント", "other-asset": "ほかの素材", scenario: "シナリオとデータ", engine: "エンジン（プレイヤー）", runtime: "アプリの実行環境（Electron など）" };

/** ディレクトリ配下の全ファイルとサイズを列挙する（シンボリックリンクは除外し、assets.asar / app.asar は内部エントリごとに展開して集計する）。 */
export function listSized(root: string): SizeEntry[] {
  const out: SizeEntry[] = [];
  const visit = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(p);
      else if (e.name.endsWith(".asar")) {
        for (const f of listPackage(p, { isPack: false })) {
          const st = statFile(p, f.replace(/^[/\\]/, ""), false) as { size?: number; files?: unknown };
          if (typeof st.size === "number" && !st.files) out.push({ path: `${relative(root, p).split(sep).join("/")}/${f.replace(/\\/g, "/").replace(/^\//, "")}`, bytes: st.size });
        }
      } else out.push({ path: relative(root, p).split(sep).join("/"), bytes: lstatSync(p).size });
    }
  };
  if (statSync(root).isDirectory()) visit(root);
  else out.push({ path: basename(root), bytes: statSync(root).size });
  return out;
}

/** ファイルパスからサイズ分類（SizeKind）と集計先フォルダ名を判定する。 */
export function classify(path: string, desktop = true): { kind: SizeKind; folder: string } {
  const parts = path.split("/");
  const a = parts.findIndex((p) => p === "assets" || p === "assets.asar");
  if (a >= 0 && parts.length > a + 2) {
    const folder = parts[a + 1]!;
    const media = mediaKindOf(path);
    const kind: SizeKind = media === "image" ? "image" : media === "audio" ? "audio" : media === "video" ? "video" : media === "font" ? "font" : "other-asset";
    return { kind, folder: `assets/${folder}` };
  }
  const p = parts.findIndex((x) => x === "project");
  if (p >= 0 && parts.length > p + 1) return { kind: "scenario", folder: "project" };
  const k = parts.findIndex((x) => x === "packs");
  if (k >= 0 && parts.length > k + 2) {
    const media = mediaKindOf(path);
    return { kind: media === "image" ? "image" : media === "audio" ? "audio" : media === "video" ? "video" : media === "font" ? "font" : "scenario", folder: `packs/${parts[k + 1]}` };
  }
  // デスクトップ版の起動スクリプト（app.asar 直下の main.cjs など）と Web プレイヤーは "engine"、Electron 本体等は "runtime" に分類する
  const inApp = parts.indexOf("app.asar");
  if (parts.includes("engine") || parts.at(-1) === "index.html" || parts.at(-1) === "lm-sw.js" || (inApp >= 0 && !parts.includes("node_modules"))) return { kind: "engine", folder: "engine" };
  if (!desktop) return { kind: "engine", folder: "engine" };
  return { kind: "runtime", folder: "Electron など" };
}

export function sizeReport(root: string, top = 20): SizeReport {
  const files = listSized(root);
  const kinds = Object.fromEntries(Object.keys(KIND_NAMES).map((k) => [k, 0])) as Record<SizeKind, number>;
  const folders = new Map<string, number>();
  // Electron アプリ（app.asar を含む）でないブラウザ版ビルドでは、アセットとシナリオ以外のファイルをすべて "engine" として扱う
  const desktop = files.some((f) => f.path.split("/").includes("app.asar"));
  for (const f of files) {
    const c = classify(f.path, desktop);
    kinds[c.kind] += f.bytes;
    folders.set(c.folder, (folders.get(c.folder) ?? 0) + f.bytes);
  }
  return {
    root,
    total: files.reduce((n, f) => n + f.bytes, 0),
    kinds,
    folders: [...folders].map(([folder, bytes]) => ({ folder, bytes })).sort((a, b) => b.bytes - a.bytes),
    largest: [...files].sort((a, b) => b.bytes - a.bytes).slice(0, top),
  };
}

/** バンドルの合計サイズ（生バイト数とファイル単位の gzip 圧縮サイズ合計）。 */
export interface BundleSize {
  bytes: number;
  gzip: number;
  files: number;
}

/**
 * エンジンバンドル（エンジン本体およびプラグインを Vite でバンドルした engine/*.js, *.css）の合計サイズと gzip サイズを計測する。
 * - root はブラウザ版ビルドのルートまたは web ディレクトリ（デスクトップ版の場合は内部の app.asar から web/engine を読み取る）。
 * - initial は初期ロード対象のサイズ: index.html から直接参照されるチャンク、preload 指定された標準機能チャンク（engine/<機能名>-<ハッシュ>.js）、およびそれらの静的 import 依存チャンクの合計（動的 import() で遅延ロードされる未使用機能チャンクは含まない）。見つからなければ null を返す。
 */
export function engineBundle(root: string, preload: readonly string[] = []): (BundleSize & { initial: BundleSize }) | null {
  const sum = (contents: Buffer[]): BundleSize => ({ bytes: contents.reduce((n, b) => n + b.length, 0), gzip: contents.reduce((n, b) => n + gzipSync(b).length, 0), files: contents.length });
  const bundled = (name: string) => /\.(js|css)$/.test(name);
  let files: Map<string, Buffer>;
  let page = "";
  const folder = join(root, "engine");
  if (existsSync(folder) && statSync(folder).isDirectory()) {
    files = new Map(readdirSync(folder).filter(bundled).map((f) => [f, readFileSync(join(folder, f))]));
    if (existsSync(join(root, "index.html"))) page = readFileSync(join(root, "index.html"), "utf8");
  } else {
    const asar = existsSync(root) && statSync(root).isDirectory() ? findAppAsar(root) : null;
    if (!asar) return null;
    const list = listPackage(asar, { isPack: false }).map((f) => f.replace(/\\/g, "/").replace(/^\//, ""));
    files = new Map(list.filter((f) => /^web\/engine\/[^/]+$/.test(f) && bundled(f)).map((f) => [f.slice("web/engine/".length), extractFile(asar, f)]));
    if (list.includes("web/index.html")) page = extractFile(asar, "web/index.html").toString("utf8");
  }
  if (files.size === 0) return null;
  // index.html のエントリチャンクおよび preload 対象チャンクから静的 import のみをたどる（動的 import() は除外）
  const initial = new Set<string>();
  const queue = [...page.matchAll(/engine\/([\w.-]+\.(?:js|css))/g)].map((m) => m[1]!);
  for (const feature of preload) for (const f of files.keys()) if (f.startsWith(`${feature}-`) && /^[\w-]+\.js$/.test(f.slice(feature.length + 1))) queue.push(f);
  while (queue.length > 0) {
    const f = queue.pop()!;
    const data = files.get(f);
    if (!data || initial.has(f)) continue;
    initial.add(f);
    if (f.endsWith(".js")) for (const m of data.toString("utf8").matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([\w.-]+\.js)["']/g)) queue.push(m[1]!);
  }
  return { ...sum([...files.values()]), initial: sum([...initial].map((f) => files.get(f)!)) };
}

/** ディレクトリ配下から app.asar を探索する（macOS の Contents/Resources、Windows / Linux の resources 配下など）。 */
function findAppAsar(dir: string, depth = 0): string | null {
  if (depth > 5) return null;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "app.asar" && e.isFile()) return join(dir, e.name);
    if (e.isDirectory() && !e.isSymbolicLink() && !e.name.endsWith(".framework") && e.name !== "locales") {
      const hit = findAppAsar(join(dir, e.name), depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** paths.out 配下で最も更新日時が新しいビルドディレクトリ（タイムスタンプ付きフォルダまたはブラウザ版フォルダ）を返す。 */
export function latestBuild(out: string): string | null {
  const candidates: string[] = [];
  for (const t of [...STAMPED_TARGETS, "browser"]) {
    const dir = join(out, t);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir)) if (!e.startsWith(".") && !e.endsWith(".png") && !e.endsWith(".zip")) candidates.push(join(dir, e));
  }
  candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return candidates[0] ?? null;
}

export function runSize(dir: string, o: { target?: string; top?: number; json?: boolean }): boolean {
  const project = loadProject(dir);
  const target = o.target ? resolve(o.target) : latestBuild(project.paths.out);
  if (!target || !existsSync(target)) throw new Error(o.target ? `${o.target} がありません` : `書き出したものが ${relative(process.cwd(), project.paths.out) || "."} にありません（先に lim build を）`);
  const r = sizeReport(target, o.top ?? 20);
  if (o.json) {
    console.log(JSON.stringify(r, null, 2));
    return true;
  }
  const pct = (n: number) => `${((n / Math.max(1, r.total)) * 100).toFixed(1)}%`;
  const shown = relative(process.cwd(), target);
  console.log(`${shown.startsWith("..") ? target : shown}: 合わせて ${formatBytes(r.total)}\n`);
  console.log("種類別:");
  for (const [k, n] of (Object.entries(r.kinds) as [SizeKind, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])) console.log(`  ${KIND_NAMES[k]}: ${formatBytes(n)}（${pct(n)}）`);
  console.log("\nフォルダ別:");
  for (const f of r.folders) console.log(`  ${f.folder}: ${formatBytes(f.bytes)}（${pct(f.bytes)}）`);
  console.log(`\n大きいファイル（上から ${r.largest.length} 件）:`);
  for (const f of r.largest) console.log(`  ${formatBytes(f.bytes).padStart(9)}  ${f.path}`);
  const engine = engineBundle(target);
  if (engine) console.log(`\nエンジンとプラグインの束: ${formatBytes(engine.bytes)}（gzip で ${formatBytes(engine.gzip)}）`);
  console.log("\n音と画像は build.browser.compress、build.desktop.compress で縮められます。使っていない素材の候補は lim unused で出せます");
  return true;
}
