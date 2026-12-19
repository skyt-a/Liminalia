import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { buildPack, loadProject, type Project } from "@liminalia/project";
import { encryptContent, encryptionKey, type KeyKind } from "../encrypt.ts";

/**
 * lim pack [プロジェクト] <パックフォルダ> [--out フォルダ] [--encrypt desktop|browser|off]
 * 追加コンテンツ・差分修正用のパックをビルドする（@liminalia/project の buildPack）。
 * プロジェクト内の packs/<id>/（pack.json、scenario、data、assets）を出力先（既定は dist/packs/<id>）へ出力し、ファイル一覧と本体にマージしたフローチャートを生成する。
 * 出力されたフォルダをゲームの packs/（デスクトップ版は Resources/packs/）に配置すると読み込まれる。
 *
 * 暗号化設定:
 * - 本体暗号化（build.encrypt）が有効なプロジェクトでは、デスクトップ版と同じ鍵でシナリオ、データ、翻訳、キャスト、素材を暗号化する（pack.json は平文のまま）。
 * - ブラウザ版のみ暗号化（build.browser.encrypt）が有効な場合はブラウザ版の鍵を使用する。--encrypt で明示的に指定可能。
 */
export type PackEncryption = KeyKind | "off";

/** プロジェクト設定に基づくパック暗号化の既定モードを返す（build.encrypt なら desktop、build.browser.encrypt のみなら browser、それ以外は off）。 */
export function defaultPackEncryption(project: Project): PackEncryption {
  const b = project.config.build;
  return b?.encrypt ? "desktop" : b?.browser?.encrypt ? "browser" : "off";
}

/** ビルド済みパックの出力ディレクトリ内のコンテンツを暗号化する（off の場合は何もしない）。 */
export function encryptPack(project: Project, dest: string, how: PackEncryption): void {
  if (how === "off") return;
  encryptContent(dest, encryptionKey(project.root, how), true);
}

export async function runPack(dir: string, pack: string, out?: string, o: { encrypt?: PackEncryption } = {}): Promise<boolean> {
  const project = loadProject(dir);
  const packDir = resolve(project.root, pack);
  const manifest = JSON.parse(readFileSync(resolve(packDir, "pack.json"), "utf8")) as { id: string };
  const dest = resolve(out ?? resolve(project.paths.out, "packs", manifest.id));
  const r = await buildPack(project, packDir, dest);
  for (const p of r.problems) console.error(`  ${p}`);
  const how = o.encrypt ?? defaultPackEncryption(project);
  encryptPack(project, dest, how);
  const files = r.manifest.files!;
  const at = relative(process.cwd(), dest);
  console.log(
    how === "off"
      ? `${at}: ${r.manifest.id}（シナリオ ${files.scenario.length}、データ ${files.data.length}、素材 ${files.assets.length}）`
      : how === "desktop"
        ? `${at}: ${r.manifest.id}（シナリオ ${files.scenario.length}、データ ${files.data.length}、素材 ${files.assets.length}。デスクトップ版の鍵で暗号化）`
        : `${at}: ${r.manifest.id}（シナリオ ${files.scenario.length}、データ ${files.data.length}、素材 ${files.assets.length}。ブラウザ版の鍵で暗号化）`,
  );
  return r.problems.length === 0;
}
