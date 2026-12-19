import { existsSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { containedPath } from "@liminalia/project/contained-path";

/**
 * 開発サーバーの静的配信エンドポイント（/project/scenario、/project/lang、/assets など: vite.config.ts の serve）向けにリクエスト URL を実ファイルパスへ解決する。
 * 配信対象外の場合は null を返し後続ミドルウェアへ委譲する。
 * - ディレクトリトラバーサル（..）、ドット始まりの隠しディレクトリ・隠しファイル（.ssh / .git / .liminalia 等）、NUL 文字やバックスラッシュ、不正なパーセントエンコーディングは拒否する。
 * - exts 指定時は許可された拡張子のみ通す（シナリオの .lim、翻訳の .json など）。
 * - confine 指定時（制限モード）はシンボリックリンク解決後の実パスが confine（プロジェクトルート）内に収まるファイルのみ許可する（通常モードでは assets 内の外部シンボリックリンクも許可: dev-allow.ts）。
 * - single 指定時は target 単一ファイル（cast.json 等）をそのまま返す。
 */
export function servedFile(url: string, target: string, o: { single?: boolean; exts?: readonly string[]; confine?: string } = {}): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(url.split("?")[0]!);
  } catch {
    // 不正なパーセントエンコーディング（%E0%A4%A など）は拒否する
    return null;
  }
  if (/[\0\\]/.test(rel) || rel.split("/").some((s) => s.startsWith("."))) return null;
  const file = o.single ? target : normalize(join(target, rel));
  if (!o.single && file !== target && !file.startsWith(target + sep)) return null;
  if (!existsSync(file) || !statSync(file).isFile()) return null;
  if (o.exts && !o.exts.includes(extname(file).toLowerCase())) return null;
  if (o.confine !== undefined && !containedPath(o.confine, file)) return null;
  return file;
}
