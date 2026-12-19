import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { dynamicAssetUses, mediaKindOf, parse, referencedAssetKeys, type Diagnostic, type Script } from "@liminalia/lang";
import { assetAlwaysUsed, assetNameKey, assetTextUses, listScenarioFiles, readAssetTextFiles, readScenarioFile, type AssetTextUse } from "@liminalia/project";
import { loadContext, type Context } from "../context.ts";
import { projectCheck } from "./check.ts";
import { formatBytes } from "./clean.ts";

/**
 * lim unused [プロジェクト] [--all] [--json] — プロジェクト内で参照されていない未使用アセットの候補を検出する。
 *
 * - 明示的な参照は lim check / lim build と同じ静的解析（シナリオのコマンドおよびインラインコマンド、cast.json、liminalia.json の extra / items / ui 設定。@liminalia/lang の referencedAssetKeys）で収集する。
 * - 加えて、アセット名（拡張子あり・なし両方）がシナリオ、データ、設定、カスタム CSS、画面テンプレート、パック、翻訳ファイル、プラグイン（外部や node_modules 内を含む）、立ち絵モデル（Live2D の .model3.json、Spine の .atlas）のいずれかに文字列として出現していれば使用中とみなして除外する（@liminalia/project の assetTextUses。Studio の素材一覧の「未使用」フィルタと同じ判定）。
 * - 連番パターン（@flipbook の slash_{nn}.png など）に一致するファイルや、文字列連結式（"radio_" + n など）のプレフィックス・サフィックスに一致するファイルも除外する。
 * - ファイル名照合は大文字・小文字および Unicode 正規化（濁点の合成・分解）の差異を無視して行う。また有効な UI テーマ用アセット（image/themes/<id>/）も除外する。
 * - 自動連番ボイス（voice/）はシナリオ上にファイル名が現れないため、--all 指定時のみ検査対象に含める。このコマンド自体はファイルの削除を行わない。
 */

export interface UnusedAsset {
  path: string;
  bytes: number;
}

const ASSET_FOLDERS = ["backgrounds", "characters", "images", "bgm", "se", "voice", "video", "others"];

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** アセット型パラメータが動的な式で指定されているコマンド箇所（静的に対象ファイルを特定できないため、lim build --only-used でもこのフォルダ配下は除外しない）。 */
export interface DynamicAssetUse {
  file: string;
  folder: string;
  line: number;
  source: string;
}

/** 完全一致ではなく連番パターンや式の部分文字列一致によって未使用候補から除外されたアセット（how は AssetTextUse["how"]）。 */
export interface GuessedAssetUse {
  path: string;
  where: string;
  line: number;
  how: "pattern" | "fragment";
}

export async function findUnusedAssets(dir: string, o: { all?: boolean } = {}): Promise<{ unused: UnusedAsset[]; checked: number; skippedVoice: number; dynamic: DynamicAssetUse[]; guessed: GuessedAssetUse[] }> {
  const ctx = await loadContext(dir);
  const { project } = ctx;
  const scripts = new Map<string, Script>();
  const texts: { where: string; text: string }[] = [];
  for (const { name, path } of listScenarioFiles(project.paths.scenario)) {
    const { text } = readScenarioFile(path);
    scripts.set(name, parse(text, name, { speakers: ctx.cast.speakers }));
    texts.push({ where: `${relative(project.root, path).split(sep).join("/")}`, text });
  }
  // 大文字・小文字や Unicode 正規化のみ異なる参照も「使用中」として扱う（表記不一致の警告自体は lim check が asset-case-mismatch で報告する）
  const referenced = new Set([...referencedAssetKeys({ scripts, registry: ctx.registry, cast: ctx.cast.cast, castFile: "cast.json", extra: project.config.extra, items: project.config.items, ui: project.config.ui })].map(assetNameKey));
  const candidates: { folder: string; path: string; file: string }[] = [];
  let checked = 0;
  let skippedVoice = 0;
  for (const folder of ASSET_FOLDERS) {
    for (const file of walk(join(project.paths.assets, folder))) {
      // ビルド対象外のソースファイル（.psd など）はアセット数に含めない
      if (!mediaKindOf(file)) continue;
      const rel = relative(join(project.paths.assets, folder), file).split(sep).join("/");
      if (folder === "voice" && !o.all) {
        skippedVoice++;
        continue;
      }
      checked++;
      if (referenced.has(assetNameKey(`${folder}/${rel}`)) || assetAlwaysUsed(folder, rel, project.config.ui)) continue;
      candidates.push({ folder, path: rel, file });
    }
  }
  const uses = assetTextUses([...texts, ...readAssetTextFiles(project)], candidates);
  const unused: UnusedAsset[] = [];
  const guessed: GuessedAssetUse[] = [];
  for (const c of candidates) {
    const found: AssetTextUse[] | undefined = uses.get(`${c.folder}/${c.path}`);
    if (!found) unused.push({ path: `${c.folder}/${c.path}`, bytes: statSync(c.file).size });
    else if (found.every((u) => u.how !== "name")) {
      const u = found[0]!;
      guessed.push({ path: `${c.folder}/${c.path}`, where: u.where, line: u.line, how: u.how as "pattern" | "fragment" });
    }
  }
  unused.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  return { unused, checked, skippedVoice, dynamic: dynamicAssetUses({ scripts, registry: ctx.registry }), guessed };
}

/**
 * ビルド時の未使用アセット除外（lim build --only-used / build.onlyUsed）で除外対象とするアセット一覧を算出する。
 * lim unused の候補から、動的な式でアセット名を組み立てているフォルダ配下のファイルを保護対象として取り除く（voice/ とテーマ用アセットは元々候補外）。
 * drop は除外するアセット一覧（"backgrounds/a.png" 等）、kept は動的参照があるため保持したフォルダと該当コマンド一覧。
 */
export async function assetsToDropForBuild(dir: string): Promise<{ drop: UnusedAsset[]; kept: { folder: string; uses: DynamicAssetUse[]; files: number }[]; guessed: GuessedAssetUse[] }> {
  const r = await findUnusedAssets(dir);
  const dynamicFolders = new Map<string, DynamicAssetUse[]>();
  for (const d of r.dynamic) dynamicFolders.set(d.folder, [...(dynamicFolders.get(d.folder) ?? []), d]);
  const drop: UnusedAsset[] = [];
  const keptCount = new Map<string, number>();
  for (const a of r.unused) {
    const folder = a.path.split("/")[0]!;
    if (dynamicFolders.has(folder)) keptCount.set(folder, (keptCount.get(folder) ?? 0) + 1);
    else drop.push(a);
  }
  const kept = [...keptCount].map(([folder, files]) => ({ folder, uses: dynamicFolders.get(folder)!, files }));
  return { drop, kept, guessed: r.guessed };
}

/**
 * 除外予定のアセット（drop）が存在しない状態を仮定して lim check と同等の検証（アセット実在確認やプラグイン固有検証: @flipbook の連番フレーム、Live2D Core など）を再実行し、
 * 除外によって新たに発生する診断メッセージが参照しているアセットを抽出して保護対象に戻す（findUnusedAssets とは独立した二重チェックで過剰除外を防ぐ）。
 * 特定のアセット名を指さない診断が発生した場合は安全側に倒して全候補（drop 全体）を保護対象として返す。
 */
export function assetsNeededByCheck(ctx: Context, drop: readonly string[]): { needed: string[]; problems: Diagnostic[] } {
  if (drop.length === 0) return { needed: [], problems: [] };
  const key = (d: Diagnostic) => `${d.code}\0${d.file}\0${d.line}\0${d.message}`;
  const before = new Set(projectCheck(ctx).diagnostics.map(key));
  const fresh = (hidden: readonly string[]) => {
    const set = new Set(hidden.map(assetNameKey));
    return projectCheck(ctx, { hide: (folder, path) => set.has(assetNameKey(`${folder}/${path}`)) }).diagnostics.filter((d) => !before.has(key(d)));
  };
  const problems = fresh(drop);
  if (problems.length === 0) return { needed: [], problems };
  // 診断メッセージおよびヒント文中で言及されている除外候補アセット（"フォルダ/パス" またはフォルダ内の相対パス）を特定する
  const names = (d: Diagnostic) => {
    const text = assetNameKey(`${d.message}\n${d.hint ?? ""}`);
    return drop.filter((rel) => text.includes(assetNameKey(rel)) || text.includes(assetNameKey(rel.slice(rel.indexOf("/") + 1))));
  };
  const needed = new Set(problems.flatMap(names));
  // アセット名を特定できない診断がある場合や、特定できたアセットを戻してもなお新規診断が残る場合は、安全のためすべて保持する
  if (problems.some((d) => names(d).length === 0) || fresh(drop.filter((rel) => !needed.has(rel))).length > 0) return { needed: [...drop], problems };
  return { needed: [...needed], problems };
}

export async function runUnused(dir: string, o: { all?: boolean; json?: boolean }): Promise<boolean> {
  const r = await findUnusedAssets(dir, o);
  const total = r.unused.reduce((n, a) => n + a.bytes, 0);
  if (o.json) {
    console.log(JSON.stringify({ checked: r.checked, unused: r.unused, bytes: total, skippedVoice: r.skippedVoice, dynamic: r.dynamic, guessed: r.guessed }, null, 2));
    return true;
  }
  if (r.unused.length === 0) console.log(`参照の見つからない素材はありません（${r.checked} 件を確かめました）`);
  else {
    console.log("参照の見つからない素材（大きい順）:");
    for (const a of r.unused) console.log(`  ${a.path}（${formatBytes(a.bytes)}）`);
    console.log(`\n${r.checked} 件のうち ${r.unused.length} 件、合わせて ${formatBytes(total)}。`);
    console.log("名前が台本、データ、設定、作品の CSS とテンプレート、パック、訳、プラグイン、立ち絵のモデルのどこにも出てこないものです。式で名前を組み立てて使う素材は、使っていても出ることがあります（消す前に確かめてください）");
  }
  if (r.skippedVoice > 0) console.log(`声（voice/）の ${r.skippedVoice} 件は自動の連番で鳴らすことがあるので見ていません（--all で見る）`);
  if (r.guessed.length > 0) {
    const g = r.guessed[0]!;
    console.log(`連番の型か、式でつなぐ名前の一部が文字に出てくるので、候補に出さなかった素材が ${r.guessed.length} 件あります（最初は ${g.path}。${g.where}:${g.line}）`);
  }
  const folders = [...new Set(r.dynamic.map((d) => d.folder))];
  if (folders.length > 0 && r.unused.some((a) => folders.includes(a.path.split("/")[0]!))) {
    const first = r.dynamic[0]!;
    console.log(`素材の名前を式で組み立てる命令が ${r.dynamic.length} か所（最初は ${first.file}.lim:${first.line} ${first.source}）あります。${folders.join("、")} の候補は使っていることがあります`);
  }
  return true;
}
