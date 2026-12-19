import { existsSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { mediaKindOf, missingAssets, parse, referencedAssetKeys, unexportedAssets, type AssetSources, type Diagnostic, type Script } from "@liminalia/lang";
import { assetNames, listScenarioFiles, projectPackScripts, readScenarioFile } from "@liminalia/project";
import { compressAssets, missingTools, type CompressResult, type MobileCompression } from "../../compress.ts";
import type { Context } from "../../context.ts";
import { hashFile } from "../../encrypt.ts";
import { writePlaceholders } from "../../placeholder-assets.ts";
import { fail, walk } from "./shared.ts";

const ASSET_KINDS = ["backgrounds", "characters", "images", "bgm", "se", "voice", "video", "others"] as const;

/** ビルド対象アセット 1 件の情報。rel はアセットルートからの論理相対パス（例: "backgrounds/a.png"）、file はコピー元の実ファイルパス。 */
export interface AssetFile {
  rel: string;
  file: string;
}

const sourcesOf = new WeakMap<Context, AssetSources & { scripts: Map<string, Script> }>();

/** アセット参照元の情報一式（下書きを除くビルド対象シナリオ、キャスト定義、liminalia.json 設定）を構築する。同一 Context に対しては結果をキャッシュする。 */
function assetSources(ctx: Context): AssetSources & { scripts: Map<string, Script> } {
  const known = sourcesOf.get(ctx);
  if (known) return known;
  const { project, registry } = ctx;
  const scripts = new Map<string, Script>();
  for (const { name, path } of listScenarioFiles(project.paths.scenario)) {
    const script = parse(readScenarioFile(path).text, name, { speakers: ctx.cast.speakers });
    // 下書きシナリオはビルドに含まれないため、下書きからのみ参照されるアセットは存在しなくてもよい
    if (!script.draft) scripts.set(name, script);
  }
  const sources = { scripts, registry, cast: ctx.cast.cast, castFile: "cast.json", extra: project.config.extra, items: project.config.items, ui: project.config.ui };
  sourcesOf.set(ctx, sources);
  return sources;
}

/**
 * シナリオコマンド・キャスト定義・おまけ設定から参照されるアセットがすべて存在するか検証する（参照抽出ロジックは lim check と共通）。
 * placeholders ディレクトリが指定されている場合（テスト用ビルド時）は、不足している画像・音声のダミーファイル（プレースホルダ画像と無音データ）をそのディレクトリに生成し、生成したアセット一覧を返す（placeholder-assets.ts 参照）。
 * 画像・音声以外（動画など）の欠落や、ファイル名の大文字・小文字不一致はテスト用ビルドでもエラーで中断する。
 */
export function checkAssetReferences(ctx: Context, o: { placeholders?: string } = {}): AssetFile[] {
  const { project } = ctx;
  const sources = assetSources(ctx);
  const { scripts } = sources;
  const where = (d: Diagnostic) => `${d.file}${scripts.has(d.file) ? ".lim" : ""}:${d.line}: ${d.message}`;
  const actual = assetNames(project.paths.assets);
  const exists = (folder: string, path: string) => existsSync(join(project.paths.assets, folder, path));
  // テスト用ビルド: 不足している画像・音声のプレースホルダを生成して補完する
  let made: AssetFile[] = [];
  if (o.placeholders) {
    const lacking = [...referencedAssetKeys(sources)]
      .map((key) => ({ folder: key.slice(0, key.indexOf("/")), path: key.slice(key.indexOf("/") + 1) }))
      .filter((r) => {
        const found = actual(r.folder, r.path);
        return found === null || (found === undefined && !exists(r.folder, r.path));
      });
    made = writePlaceholders(lacking, o.placeholders, project.screen);
  }
  const placed = new Set(made.map((f) => f.rel));
  // ファイル名の大文字・小文字不一致（asset-case-mismatch）もエラーにする（macOS / Windows の大文字小文字を区別しない FS では通っても、Linux サーバーやモバイル実機では読み込めないため）
  const problems = missingAssets({
    ...sources,
    exists: (folder, path) => placed.has(`${folder}/${path}`) || exists(folder, path),
    actual: (folder, path) => (placed.has(`${folder}/${path}`) ? path : actual(folder, path)),
  });
  const missing = problems.filter((d) => d.code !== "asset-case-mismatch").map(where);
  const cased = problems.filter((d) => d.code === "asset-case-mismatch").map(where);
  if (missing.length > 0) fail(`参照されているのに見つからない素材が ${missing.length} 件あります\n${[...missing, ...cased].slice(0, 30).join("\n")}`);
  if (cased.length > 0) fail(`ファイル名の大文字と小文字が異なる素材が ${cased.length} 件あります（Web サーバーやスマホでは読み込めません）\n${cased.slice(0, 30).join("\n")}`);
  if (made.length > 0) {
    console.log(`  テスト版: 不足している素材 ${made.length} 件を仮の素材（画像は名前入りの仮画像、音声は無音）に置き換えて入れます`);
    for (const f of made.slice(0, 30)) console.log(`    ${f.rel}`);
    if (made.length > 30) console.log(`    ほか ${made.length - 30} 件`);
  } else console.log("  シナリオ、キャラクターの定義、おまけの一覧から参照される素材はすべて揃っています");
  // シナリオ等から参照されているがビルド対象外の拡張子を持つファイル（MEDIA_EXTENSIONS 外）があれば黙って除外せず警告を出す
  const unexported = unexportedAssets(sources);
  for (const d of unexported.slice(0, 30)) console.warn(`  警告: ${where(d)}`);
  if (unexported.length > 30) console.warn(`  警告: ほか ${unexported.length - 30} 件`);
  if (unexported.length > 0) console.warn(`  （${unexported[0]!.hint}。書き出したゲームでは読み込めません）`);
  return made;
}

/**
 * ビルド対象アセットのファイル名をシナリオ側の参照表記（Unicode 正規化形式）に揃える（alignAssetNames を使用）。
 * ビルドには追加パックも含まれ、パック内シナリオ（packs/<フォルダ>/scenario、下書きを除く）からも本体側のアセットを参照するため、パック内の参照表記も収集対象に含める
 * （パック独自アセットの存在検証は別処理のため assetSources 本体には混ぜない）。
 */
export function alignBuildAssetNames(ctx: Context, files: readonly AssetFile[]): { files: AssetFile[]; renamed: AssetFile[] } {
  const sources = assetSources(ctx);
  const written = [...referencedAssetKeys(sources)];
  for (const pack of projectPackScripts(ctx.project)) {
    const scripts = new Map([...pack.scripts].filter(([, s]) => !s.script.draft).map(([name, s]) => [name, s.script] as const));
    written.push(...referencedAssetKeys({ ...sources, scripts }));
  }
  return alignAssetNames(files, written);
}

/**
 * 実ファイル名とシナリオ上の参照名で濁点などの Unicode 正規化形式（NFC / NFD）のみが異なるアセットについて、出力時の論理パスを参照側の表記に合わせる
 * （macOS APFS 等では区別なく開けても、Linux サーバー・Windows・assets.asar 内ではバイト列が一致しないと参照できないため）。
 * 同一ファイルに対して複数の異なる正規化形式で参照されている場合は実ファイル名のまま維持する。
 */
export function alignAssetNames(files: readonly AssetFile[], referenced: Iterable<string>): { files: AssetFile[]; renamed: AssetFile[] } {
  const written = new Map<string, Set<string>>();
  for (const key of referenced) {
    const nfc = key.normalize("NFC");
    written.set(nfc, (written.get(nfc) ?? new Set()).add(key));
  }
  const renamed: AssetFile[] = [];
  const out = files.map((f) => {
    const forms = written.get(f.rel.normalize("NFC"));
    if (!forms || forms.size !== 1 || forms.has(f.rel)) return f;
    const moved = { rel: [...forms][0]!, file: f.file };
    renamed.push(moved);
    return moved;
  });
  return { files: out, renamed };
}

/**
 * アセットディレクトリからビルドに含める対象ファイル（画像・音声・動画・字幕・フォント・シェーダー）を選定する。コピーは行わず一覧のみを返す。
 * forbid パターンに一致するファイルがあればエラーで中断し、exclude パターン一致および対象外拡張子のファイルは除外して理由別の件数を skipped に記録する。
 */
export function selectAssets(assetsDir: string, forbid: string[], exclude: string[]): { files: AssetFile[]; skipped: Map<string, number> } {
  const files: AssetFile[] = [];
  const skipped = new Map<string, number>();
  for (const kind of ASSET_KINDS) {
    const dir = join(assetsDir, kind);
    if (!existsSync(dir)) continue;
    for (const file of walk(dir)) {
      const rel = relative(assetsDir, file).split(sep).join("/");
      const hit = forbid.find((p) => rel.includes(p));
      if (hit) fail(`書き出しに含めてはいけない素材が見つかりました（禁止パターン "${hit}"）: ${rel}`);
      const ext = extname(file).toLowerCase();
      // 同梱対象はエンジンが扱うメディア拡張子（@liminalia/lang の MEDIA_EXTENSIONS、Studio のアセット一覧と共通）のファイルのみ
      const reason = exclude.some((p) => rel.includes(p)) ? "除外設定" : !mediaKindOf(file) ? ext || basename(file) : null;
      if (reason) {
        skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
        continue;
      }
      files.push({ rel, file });
    }
  }
  return { files, skipped };
}

/** 指定ディレクトリ配下の全ファイルを AssetFile 配列として列挙する（圧縮済み・暗号化済みアセットディレクトリ用）。 */
export function folderFiles(dir: string): AssetFile[] {
  return existsSync(dir) ? walk(dir).map((file) => ({ rel: relative(dir, file).split(sep).join("/"), file })) : [];
}

/**
 * 各アセットのコンテンツハッシュ（例: "characters/a.png" → SHA-1 先頭 10 文字）を計算する。
 * ランタイムがアセット URL にクエリパラメータとして付与するため、同名ファイルを差し替えた際も CDN やブラウザの古いキャッシュが使われず、手動の cacheKey 更新が不要になる。
 */
export function assetHashes(files: readonly AssetFile[]): Record<string, string> {
  const out: Record<string, string> = {};
  // ストリーム単位でハッシュを計算する（アセット総量が数 GB あるプロジェクトでも大容量動画等を一度にメモリへ読み込まないため）
  for (const f of files) out[f.rel] = hashFile(f.file, "sha1").toString("hex").slice(0, 10);
  return out;
}

/** 圧縮に必要な外部ツールの存在を確認したうえで assets を圧縮し、結果を返す（モバイル版・ブラウザ版・デスクトップ版で共通）。 */
export async function compressFolder(assets: string, settings: MobileCompression, cache: string): Promise<CompressResult> {
  const missing = await missingTools(settings);
  if (missing.length > 0) fail(`素材の圧縮に必要なツール（${missing.join("、")}）が見つかりません。インストールしてからもう一度お試しください`);
  const r = await compressAssets(assets, settings, cache);
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (settings.audio) console.log(`  音声: ${r.audio.files} 件 ${mb(r.audio.before)} → ${mb(r.audio.after)}`);
  if (settings.images) console.log(`  画像: ${r.images.files} 件 ${mb(r.images.before)} → ${mb(r.images.after)}`);
  if (Object.keys(r.scaled).length > 0) console.log(`  解像度: ${Object.keys(r.scaled).length} 件を ${settings.images?.scale} 倍に下げました（遊ぶときは元の大きさで出す）`);
  if (Object.keys(r.loops).length > 0) console.log(`  ループの位置: ${Object.keys(r.loops).length} 件を元の音から引き継ぎました`);
  return r;
}

/**
 * アセット圧縮に伴うメタデータ一覧を出力先の project/ に書き込む。
 * ファイル名が変更されたものは assets-renamed.json に記録し、元音源のループタグ情報は audio-loops.json に保存する
 * （再エンコードで OGG ループタグが消失・変化するため、ランタイムは音声ファイル内タグよりこちらを優先参照する）。
 * あわせてコンテンツハッシュ（assets.json）も圧縮後の実体から再計算する（元の論理名で引けるようリネーム分も反映する）。
 */
export function writeAssetLists(projectDir: string, r: CompressResult): void {
  const assets = join(projectDir, "..", "assets");
  writeFileSync(join(projectDir, "assets-renamed.json"), JSON.stringify(r.renamed));
  writeFileSync(join(projectDir, "audio-loops.json"), JSON.stringify(r.loops));
  // 縮小した画像のスケール比マップ（ランタイム側で元の論理サイズとして描画するために使用）
  writeFileSync(join(projectDir, "assets-scale.json"), JSON.stringify(r.scaled));
  const hashes = assetHashes(folderFiles(existsSync(assets) ? assets : r.dir));
  for (const [from, to] of Object.entries(r.renamed)) if (hashes[to]) hashes[from] = hashes[to]!;
  writeFileSync(join(projectDir, "assets.json"), JSON.stringify(hashes));
}
