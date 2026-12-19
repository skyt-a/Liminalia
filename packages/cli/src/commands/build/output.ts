import { appendFileSync, cpSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { plainName } from "@liminalia/project/contained-path";
import { browserBuildName } from "./browser.ts";

/**
 * 今回のビルド対象ターゲットで生成されるディレクトリ名・ファイル名の構成要素（ID、バージョン、エディション名などから組み立てた名前）を列挙する。
 * 実際にビルドするターゲットで使用される名前のみを検証対象にする（例: ブラウザ版のみならタイトル由来の fileSafeName は出力パスに使われない）。
 */
export function exportPathNames(o: { targets: readonly string[]; id: string; variant: string | undefined; feedback: boolean; fileSafeName: string; version: string; linuxExe: string }): string[] {
  return [
    ...(o.targets.includes("browser") ? [browserBuildName(o.id, o.variant, o.feedback)] : []),
    ...(o.targets.some((t) => t !== "browser") ? [o.fileSafeName] : []),
    ...(o.targets.includes("windows") ? [`${o.fileSafeName}_${o.version}_Setup.exe`] : []),
    ...(o.targets.includes("linux") ? [o.linuxExe, `${o.id}.desktop`] : []),
  ];
}

/** 出力ディレクトリ名・ファイル名の候補から、単一のパス要素として安全でないもの（区切り文字や制御文字、".." 等を含むもの）を抽出する。 */
export function unsafeExportNames(names: readonly string[]): string[] {
  return names.filter((n) => !plainName(n));
}

/** 出力先ルート直下に保存されるビルド履歴ファイル名（1 行 1 ビルドの JSON Lines 形式）。 */
export const BUILD_HISTORY = "build-history.jsonl";

/** ビルド履歴（build-history.jsonl）の 1 レコード。 */
export interface BuildRecord {
  date: string;
  id: string;
  /** プロジェクトのバージョン（liminalia.json の version または環境変数 LIMINALIA_VERSION、未設定時は "1.0.0"）。 */
  version: string;
  /** ビルドに使用したエンジンのバージョン（lim --version と同一）。 */
  engine: string;
  targets: string[];
  variant?: string;
  /** フィードバック機能を組み込んだテスト用ビルド（lim build --feedback）かどうか。 */
  feedback?: boolean;
  /** 生成されたビルド成果物のパス一覧（出力先ルートからの "/" 区切り相対パス）。 */
  outputs: string[];
}

/** ビルド履歴レコードを出力先の build-history.jsonl に 1 行追記し、履歴ファイルのパスを返す。 */
export function recordBuild(out: string, r: Omit<BuildRecord, "date"> & { date?: string }): string {
  const file = join(out, BUILD_HISTORY);
  const record: BuildRecord = { date: r.date ?? new Date().toISOString(), id: r.id, version: r.version, engine: r.engine, targets: r.targets, ...(r.variant ? { variant: r.variant } : {}), ...(r.feedback ? { feedback: true } : {}), outputs: r.outputs.map((p) => (isAbsolute(p) ? relative(out, p) : p).split(sep).join("/")) };
  mkdirSync(out, { recursive: true });
  appendFileSync(file, `${JSON.stringify(record)}\n`);
  return file;
}

/** ビルド成果物パス（ディレクトリ内のアプリや zip 等）が属するタイムスタンプ付きルートディレクトリ（<out>/<target>/<名前>_<日時>）を返す。 */
export function stampedRoot(out: string, path: string): string {
  const [target, name] = relative(out, path).split(sep);
  return join(out, target!, name!);
}

/**
 * ファイルまたはディレクトリを移動する（Windows を含むクロスプラットフォーム対応）。
 * 作業用一時ディレクトリと出力先が別ボリュームの場合（EXDEV、Windows の別ドライブ等）、または Windows で他プロセスが一時的にハンドルを掴んでいて rename できない場合（EPERM）は、
 * 再帰コピーしてから元を削除する。macOS アプリバンドル内のシンボリックリンクはリンクのままコピーする。
 */
export function movePath(from: string, to: string, rename: (from: string, to: string) => void = renameSync): void {
  try {
    rename(from, to);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EXDEV" && code !== "EPERM") throw e;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    rmSync(from, { recursive: true, force: true });
  }
}
