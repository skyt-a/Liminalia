import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, statSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { containedPath, within } from "./contained-path.ts";
import { imageSize, mediaKindOf } from "@liminalia/lang";

/**
 * 他エンジンのプロジェクト（TyranoScript の `data/`、Ren'Py の `game/` など）から Liminalia プロジェクトの `assets/` へアセットファイルをコピーする（インポート機能用）。
 *
 * - コピー対象はサポート対象メディア拡張子（`@liminalia/lang` の `MEDIA_EXTENSIONS`）を持つファイルのみとし、ビルド対象外ファイル（`.psd`, `.txt` など）は除外する。
 * - インポート元ファイルはシンボリックリンク解決後の実体パスがインポート元ディレクトリ内部にあるもののみを読み取る。
 * - コピー先に既存ファイルがある場合は上書きしない（同サイズなら `same`、サイズが異なる場合はプロジェクト側で差し替え済みとみなして `kept` に記録する）。
 * - APFS 等の Copy-on-Write 対応ファイルシステムでは `COPYFILE_FICLONE` でブロック共有クローンを作成し、大容量アセットでもディスク消費とコピー時間を最小化する。
 */

/** 画像寸法だけを調べるときはヘッダーを読む。長い JPEG のメタデータはセグメント長で飛ばす。 */
export function fileImageSize(path: string): ReturnType<typeof imageSize> {
  const head = Buffer.allocUnsafe(4096);
  const fd = openSync(path, "r");
  try {
    const readAt = (offset: number) => {
      let n = 0;
      while (n < head.length) {
        const count = readSync(fd, head, n, head.length - n, offset + n);
        if (!count) break;
        n += count;
      }
      return head.subarray(0, n);
    };
    return imageSize(readAt(0), readAt);
  } finally {
    closeSync(fd);
  }
}

/** コピー対象 1 件分のパス対応（`from` はインポート元ルート基準、`to` は `assets` ルート基準の `/` 区切り相対パス）。 */
export interface AssetCopy {
  from: string;
  to: string;
}

export interface AssetCopyResult {
  /** 新規コピーしたファイル一覧（`assets` からの相対パス）。 */
  copied: string[];
  /** コピー先に同サイズの同名ファイルが既に存在したためスキップした件数。 */
  same: number;
  /** コピー先にサイズの異なる同名ファイルが存在したため上書きせず維持したファイル一覧（`assets` からの相対パス）。 */
  kept: string[];
  /** インポート元に存在しなかったファイル一覧（インポート元からの相対パス）。 */
  missing: string[];
  /** シンボリックリンク先または出力先がディレクトリ外を指していたため拒否したファイル一覧（インポート元からの相対パス）。 */
  outside: string[];
  /** サポート対象メディア拡張子ではないためコピー対象外としたファイル一覧（インポート元からの相対パス）。 */
  skipped: string[];
  /** 新規コピーしたファイルの合計バイト数。 */
  bytes: number;
}

const emptyResult = (): AssetCopyResult => ({ copied: [], same: 0, kept: [], missing: [], outside: [], skipped: [], bytes: 0 });

function real(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    // ファイルが存在しない場合は null を返す（呼び出し側で missing として処理する）
    return null;
  }
}

/** `source` 配下の指定ファイル群を安全性・重複チェック付きで `assets` 配下へコピーする。 */
export function copyAssets(source: string, assets: string, list: readonly AssetCopy[]): AssetCopyResult {
  const out = emptyResult();
  const root = real(source);
  const seen = new Set<string>();
  for (const { from, to } of list) {
    if (seen.has(to)) continue;
    seen.add(to);
    if (!mediaKindOf(to) || !mediaKindOf(from)) {
      out.skipped.push(from);
      continue;
    }
    const file = join(source, from);
    const target = join(assets, to);
    // コピー先パスが assets ディレクトリ外へ出る場合（".." を含むパスなど）は拒否する
    if (!containedPath(assets, target)) {
      out.outside.push(from);
      continue;
    }
    if (!existsSync(file)) {
      out.missing.push(from);
      continue;
    }
    const actual = real(file);
    if (root === null || actual === null || !within(root, actual) || !statSync(actual).isFile()) {
      out.outside.push(from);
      continue;
    }
    if (existsSync(target)) {
      if (lstatSync(target).isFile() && statSync(target).size === statSync(actual).size) out.same++;
      else out.kept.push(to);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(actual, target, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    const st = statSync(actual);
    // 再インポート時に元ファイルの更新有無を判別できるよう、元のタイムスタンプ（atime / mtime）を引き継ぐ
    utimesSync(target, st.atime, st.mtime);
    out.copied.push(to);
    out.bytes += st.size;
  }
  return out;
}

/**
 * `source` 配下の各ディレクトリを `map`（例: `{ "data/bgimage": "backgrounds" }`）に従って `assets` 配下の対応ディレクトリへ再帰的にコピーする。
 * ドットで始まる隠しファイル（`.DS_Store` など）は除外する。
 */
export function copyAssetFolders(source: string, assets: string, map: Readonly<Record<string, string>>, skip: (from: string) => boolean = () => false): AssetCopyResult {
  const list: AssetCopy[] = [];
  const root = real(source);
  for (const [from, to] of Object.entries(map)) {
    const dir = join(source, from);
    if (!existsSync(dir) || root === null) continue;
    const walk = (rel: string) => {
      let names: string[] = [];
      try {
        names = readdirSync(join(dir, rel)).sort();
      } catch {
        // 存在しない・読み取れないディレクトリはスキップする（不足アセットは後続の lim check で検出される）
        return;
      }
      for (const name of names) {
        if (name.startsWith(".")) continue;
        const sub = rel === "" ? name : `${rel}/${name}`;
        const path = join(dir, sub);
        const stat = lstatSync(path);
        // ディレクトリのシンボリックリンクは辿らない（外部ディレクトリへの逸脱防止。ファイル単位のシンボリックリンクは copyAssets 側で実体パスを検証する）
        if (stat.isDirectory()) walk(sub);
        else if (!skip(`${from}/${sub}`)) list.push({ from: `${from}/${sub}`, to: `${to}/${sub}` });
      }
    };
    walk("");
  }
  return copyAssets(source, assets, list);
}

/** アセットコピー結果の 1 行サマリー文字列を生成する（インポートレポートおよび `lim import` のコンソール出力用、`--lang en` 対応）。 */
export function assetCopySummary(r: AssetCopyResult, language: "ja" | "en" = "ja"): string {
  const mb = (r.bytes / 1024 / 1024).toFixed(1);
  if (language === "en") {
    const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
    const en = [`Copied ${n(r.copied.length, "asset")} (${mb} MB)`];
    if (r.same > 0) en.push(`${r.same} already there`);
    if (r.kept.length > 0) en.push(`${r.kept.length} not overwritten because the project's file differs`);
    if (r.missing.length > 0) en.push(`${r.missing.length} not found in the source`);
    if (r.outside.length > 0) en.push(`${r.outside.length} pointing outside the source folder`);
    return en.join(", ");
  }
  const parts = [`素材 ${r.copied.length} 件をコピーしました（${mb} MB）`];
  if (r.same > 0) parts.push(`同じものがあった ${r.same} 件`);
  if (r.kept.length > 0) parts.push(`中身の違うものがあったので上書きしなかった ${r.kept.length} 件`);
  if (r.missing.length > 0) parts.push(`インポート元に見つからなかった ${r.missing.length} 件`);
  if (r.outside.length > 0) parts.push(`インポート元のフォルダ外を指していた ${r.outside.length} 件`);
  return parts.join("、");
}

/** インポートレポート（Markdown）に追記する「素材」セクションを生成する。`names` はファイル名変換があった項目の対応表（元の名前 → コピー先パス）。 */
export function assetCopyReport(r: AssetCopyResult, names: readonly { name: string; to: string }[] = []): string {
  const lines = ["", "## 素材", "", `- ${assetCopySummary(r)}`];
  const list = (title: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push("", `### ${title}`, "", ...items.slice(0, 200).map((x) => `- ${x}`));
    if (items.length > 200) lines.push(`- ほか ${items.length - 200} 件`);
  };
  if (names.length > 0) {
    lines.push("", "### 名前の対応", "", "| 元の名前 | 素材 |", "|---|---|");
    for (const n of names.slice(0, 500)) lines.push(`| ${n.name.replace(/\|/g, "\\|")} | ${n.to.replace(/\|/g, "\\|")} |`);
    if (names.length > 500) lines.push(`| ほか ${names.length - 500} 件 | |`);
  }
  list("上書きしなかった素材（プロジェクトの素材を残しました）", r.kept);
  list("インポート元に見つからなかった素材", r.missing);
  list("インポート元のフォルダ外を指していた素材（読み込んでいません）", r.outside);
  return `${lines.join("\n")}\n`;
}
