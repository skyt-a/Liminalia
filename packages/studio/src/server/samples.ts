import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE } from "@liminalia/project";
import type { SampleAssetsResult } from "../protocol.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

/** 日本語プロジェクトに追加するサンプル素材ライセンス説明ファイル名（CC0 1.0 表記等、`lim new` と共通）。 */
const SAMPLE_ASSETS_NOTE = "素材について.txt";
/** 英語プロジェクトに追加するサンプル素材ライセンス説明ファイル名（`templates/default-en` 用、`lim new --lang en` と共通）。 */
const SAMPLE_ASSETS_NOTE_EN = "SAMPLE-ASSETS.txt";
/** 英語テンプレートのディレクトリ名（`templates/default` と並列）。 */
const ENGLISH_SAMPLE = "default-en";

/**
 * プロジェクトの原文言語（`languages` の先頭要素）に応じたサンプル素材説明ファイルのコピー元パスと配置ファイル名を返す（英語なら英語版、それ以外は日本語版）。
 */
export function sampleAssetsNote(template: string, language: string | undefined): { from: string; name: string } {
  if (language !== undefined && /^en(?:-|$)/i.test(language)) return { from: join(dirname(template), ENGLISH_SAMPLE, SAMPLE_ASSETS_NOTE_EN), name: SAMPLE_ASSETS_NOTE_EN };
  return { from: join(template, SAMPLE_ASSETS_NOTE), name: SAMPLE_ASSETS_NOTE };
}

/**
 * `lim new` 用プロジェクトテンプレート（`templates/default`）のディレクトリパスを解決する。
 * モノレポ開発時はリポジトリ直下、デスクトップ版パッケージでは `cli` 同梱先、グローバル npm 導入時は `LIMINALIA_TEMPLATES` 環境変数を参照し、未検出時は null を返す（スマホ版は非同梱）。
 */
export function sampleTemplateDir(): string | null {
  // スマホ版バンドラが `import.meta.url` のみを置換する仕様に合わせ、`fileURLToPath(import.meta.url)` 起点で解決する（catalog.ts と同様）
  const here = dirname(fileURLToPath(import.meta.url));
  const given = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.LIMINALIA_TEMPLATES;
  for (const root of [...(given ? [given] : []), resolve(here, "../../../../templates"), resolve(here, "../../../cli/templates")]) {
    const dir = join(root, "default");
    if (existsSync(join(dir, CONFIG_FILE)) && existsSync(join(dir, "assets"))) return dir;
  }
  return null;
}

/**
 * テンプレート同梱のサンプル素材（CC0 1.0: 背景・立ち絵・BGM・効果音）をプロジェクトの素材ディレクトリへコピーする（同名ファイルが既にある場合は上書きせずスキップ）。
 * あわせてライセンス説明ファイル（`素材について.txt` または `SAMPLE-ASSETS.txt`）がプロジェクト直下に無ければ配置する（ビルド成果物には含まれない）。
 */
export function addSampleAssets(ws: StudioWorkspace, template = sampleTemplateDir()): SampleAssetsResult {
  if (!template) throw new StudioError(404, "サンプル素材が見つかりません");
  const from = join(template, "assets");
  const added: string[] = [];
  const skipped: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const src = join(dir, e.name);
      if (e.isDirectory()) {
        walk(src);
        continue;
      }
      const rel = relative(from, src).split(sep).join("/");
      const dest = join(ws.project.paths.assets, ...rel.split("/"));
      if (existsSync(dest)) {
        skipped.push(rel);
        continue;
      }
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      added.push(rel);
    }
  };
  if (existsSync(from) && statSync(from).isDirectory()) walk(from);
  const note = sampleAssetsNote(template, ws.project.config.languages?.[0]);
  if (added.length > 0 && existsSync(note.from) && !existsSync(join(ws.project.root, note.name))) copyFileSync(note.from, join(ws.project.root, note.name));
  ws.forgetAssets();
  return { added, skipped, note: note.name };
}
