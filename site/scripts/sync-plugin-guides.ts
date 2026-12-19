/**
 * 公式プラグインリポジトリ（liminalia-plugin の plugins/<id>/guide/）の導入ガイドを、サイトのプラグイン詳細ページ（/plugins/<id>/）向けに同期する。
 *   npx tsx site/scripts/sync-plugin-guides.ts [liminalia-plugin のパス（省略時は ../liminalia-plugin）]
 * 同期前にガイド原稿のバリデーション（packages/studio/dev/plugin-guide-check.ts）を実行し、エラーがあれば出力せず中断する。
 * 生成ファイル:
 * - site/src/data/plugin-guides/<id>.json: パース済みガイド本文（コマンド仕様表は本体定義から展開）と画像パス情報
 * - site/public/plugins/<id>/: guide/images/ 配下の画像（ガイド画像がない場合のみ Studio 一覧用サムネイルを thumbnail.webp としてコピー）
 * サイトのビルドはこの同期済みデータのみを参照するため、隣接リポジトリがない環境でもビルドできる。ガイド更新時は再実行してコミットする。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { guideImageFiles, parseGuide } from "../../packages/studio/src/plugin-guide.ts";
import { commandTable, enabledStdCommands } from "../../packages/studio/src/server/plugin-guide.ts";
import { guideProblems } from "../../packages/studio/dev/plugin-guide-check.ts";
import type { SitePluginGuide } from "../src/data/plugin-guides.ts";

const SITE = resolve(import.meta.dirname, "..");
const root = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../liminalia-plugin"));
const THUMBNAILS = resolve(import.meta.dirname, "../../packages/studio/src/client/plugin-thumbnails");
const DATA = join(SITE, "src/data/plugin-guides");
const PUBLIC = join(SITE, "public/plugins");

const catalog = JSON.parse(readFileSync(join(root, "catalog.json"), "utf8")) as { plugins: { id: string; name: string; nameEn: string }[] };
const problems = catalog.plugins.flatMap((entry) => guideProblems({ id: entry.id, dir: join(root, "plugins", entry.id), catalog: entry }));
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  console.error(`${problems.length} 件の問題があるため、写しません`);
  process.exit(1);
}

rmSync(DATA, { recursive: true, force: true });
rmSync(PUBLIC, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
for (const entry of catalog.plugins) {
  const dir = join(root, "plugins", entry.id);
  const guide = parseGuide(JSON.parse(readFileSync(join(dir, "guide", "guide.json"), "utf8")));
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string };
  const out = join(PUBLIC, entry.id);
  mkdirSync(out, { recursive: true });
  // 画像ファイルは guide/ からの相対パスの "/" を "-" に置換した名前で /plugins/<id>/ 配下にコピーする
  const src = new Map<string, string>();
  for (const file of guideImageFiles(guide)) {
    const name = file.replace(/\//g, "-");
    copyFileSync(join(dir, "guide", file), join(out, name));
    src.set(file, `/plugins/${entry.id}/${name}`);
  }
  // ガイド内に固有の画像が1枚もない場合のみ、Studio カタログ用のサムネイル画像をフォールバックとして配置する
  const thumb = join(THUMBNAILS, `${entry.id}.webp`);
  const useThumb = src.size === 0 && existsSync(thumb);
  if (useThumb) copyFileSync(thumb, join(out, "thumbnail.webp"));
  const { images, features, commands: _, ...rest } = guide;
  const data: SitePluginGuide = {
    id: entry.id,
    version: pkg.version,
    ...(useThumb ? { thumbnail: `/plugins/${entry.id}/thumbnail.webp` } : {}),
    guide: {
      ...rest,
      images: (images ?? []).map((im) => ({ src: src.get(im.file)!, caption: im.caption })),
      features: (features ?? []).map((f) => ({ title: f.title, body: f.body, ...(f.image ? { image: src.get(f.image)! } : {}) })),
      commands: await commandTable(guide, enabledStdCommands(dir)),
    },
  };
  writeFileSync(join(DATA, `${entry.id}.json`), `${JSON.stringify(data, null, 2)}\n`);
  if (readdirSync(out).length === 0) rmSync(out, { recursive: true });
  console.log(`${entry.id}: 画像 ${src.size} 枚${useThumb ? "（一覧の画像を使う）" : ""}`);
}
console.log(`${catalog.plugins.length} 本を ${basename(DATA)} に写しました`);
