import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readNotesFile, signIfAsked } from "../../cli/src/commands/update-manifest.ts";
import { updateModule as u, type Notes, type UpdateManifest } from "../../cli/src/update.ts";
import { PACKAGE_DIR } from "./build.ts";

/**
 * デスクトップ版 Studio の自動更新用配信ディレクトリを生成するスクリプト（pnpm run studio:package 実行後に使用）。
 *
 *   pnpm run studio:update-manifest [--version <版>] [--notes <文> | --notes-file <ファイル>] [--page <URL>] [--out <フォルダ>]
 *
 * out/<版>/ 内の配布用 zip（macOS はアーキテクチャ別または universal、Windows は x64）を out/<版>/update/ へコピーし、
 * 同階層に update.json マニフェストを生成する（スキーマはゲームの lim update-manifest と共通の liminalia-update 形式）。
 * マニフェスト内のアーカイブ URL は update.json からの相対パスで記述されるため、update/ ディレクトリ一式をそのまま配信サーバーへ配置できる。
 */

export const STUDIO_ZIPS = { "mac-arm64": "mac-arm64", "mac-x64": "mac-x64", mac: "mac", windows: "windows-x64" } as const;

export interface StudioManifestOptions {
  version: string;
  /** ビルド成果物が置かれた out/<版>/ ディレクトリのパス。 */
  from: string;
  out: string;
  notes?: Notes;
  page?: string;
  /** マニフェスト署名用の秘密鍵 PEM ファイルパス（LIMINALIA_STUDIO_UPDATE_SIGN_KEY）と、対応する公開鍵（LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY）。 */
  signKey?: string;
  publicKey?: string;
}

export function makeStudioManifest(o: StudioManifestOptions): UpdateManifest {
  rmSync(o.out, { recursive: true, force: true });
  mkdirSync(o.out, { recursive: true });
  const files: Record<string, { url: string; sha256: string; size: number }> = {};
  for (const [key, suffix] of Object.entries(STUDIO_ZIPS)) {
    const zip = join(o.from, `Liminalia-Studio-${o.version}-${suffix}.zip`);
    if (!existsSync(zip)) continue;
    copyFileSync(zip, join(o.out, basename(zip)));
    files[key] = { url: encodeURIComponent(basename(zip)), sha256: u.sha256File(zip), size: statSync(zip).size };
  }
  if (Object.keys(files).length === 0) throw new Error(`${o.from} に Liminalia-Studio-${o.version}-….zip がありません（先に pnpm run studio:package を動かしてください）`);
  let manifest = { format: "liminalia-update", formatVersion: 1, app: { version: o.version, ...(o.page ? { page: o.page } : {}), ...(o.notes !== undefined ? { notes: o.notes } : {}), files } } as UpdateManifest;
  const { problems } = u.validateManifest(manifest, "https://example.invalid/update.json");
  if (problems.length > 0) throw new Error(problems.join("\n"));
  manifest = signIfAsked(manifest, o.publicKey, o.signKey);
  writeFileSync(join(o.out, "update.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const value = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const version = value("--version") ?? (JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")) as { version: string }).version;
    const from = join(PACKAGE_DIR, "out", version);
    const out = resolve(value("--out") ?? join(from, "update"));
    const notesFile = value("--notes-file");
    const notes = notesFile ? readNotesFile(notesFile) : value("--notes");
    const page = value("--page");
    const signKey = process.env.LIMINALIA_STUDIO_UPDATE_SIGN_KEY;
    const publicKey = process.env.LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY;
    const manifest = makeStudioManifest({ version, from, out, ...(notes !== undefined ? { notes } : {}), ...(page ? { page } : {}), ...(signKey ? { signKey } : {}), ...(publicKey ? { publicKey } : {}) });
    if (manifest.signature) console.log("署名: Ed25519");
    console.log(`${out}:`);
    for (const [key, file] of Object.entries(manifest.app?.files ?? {})) console.log(`  ${key}: ${file.url}（${((file.size ?? 0) / 1e6).toFixed(1)} MB、sha256 ${file.sha256.slice(0, 12)}…）`);
    console.log(`\nこのフォルダの中身を配信先に置いてください。アプリには LIMINALIA_STUDIO_UPDATE_URL=<配信先>/update.json を付けてパッケージにします`);
  } catch (e) {
    console.error(`配信物を作れませんでした: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
