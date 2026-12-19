import { copyFileSync, lstatSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Project, ProjectConfig } from "@liminalia/project";
import type { CompressResult } from "../../compress.ts";
import type { IosExportMethod } from "../../mobile/ios.ts";
import type { AssetFile } from "./assets.ts";

/** ビルドターゲット。 */
export type BuildTarget = "browser" | "mac" | "windows" | "linux" | "android" | "ios";

export interface BuildOptions {
  targets: BuildTarget[];
  import: boolean;
  verify: boolean;
  seed?: { target: string; slot: number; mode: "successful_route" | "fresh"; title?: string; id?: string; overwrite: boolean };
  /**
   * iOS 版を実機へインストールして起動する（lim build ios --device [名前または ID]）。
   * true の場合は接続中の対象端末が 1 台のみのときに自動選択し、開発チーム署名でビルド・インストール・起動を行う。
   */
  device?: string | true;
  /** 生成されたビルド成果物（ディレクトリやアーカイブの絶対パス）の追記先配列（デスクトップ版 Studio が「フォルダを開く」で使用）。 */
  results?: string[];
  /**
   * Steam ビルド設定の選択（build.steam.variants のキー名または App ID の数値。"off" 指定時は Steam 非連携ビルド）。
   * 省略時は環境変数 LIMINALIA_STEAM、さらに未設定なら build.steam.appId を使用する。
   */
  steam?: string;
  /** ビルドするエディション名（build.variants のキー名）。 */
  variant?: string;
  /**
   * テスト用ビルドを有効にする（lim build --feedback）。プレイ中に任意の場面でフィードバックを記録・送信する UI（build.feedback）を組み込む。
   * 省略時は対象エディション（build.variants）の feedback が true の場合のみ有効になり、通常の本番ビルドには含まれない。
   */
  feedback?: boolean;
  /**
   * 使用中のアセットのみを同梱する（lim build --only-used）。省略時は liminalia.json の build.onlyUsed に従う。
   * 除外対象は lim unused の未使用候補のうち、動的な文字列結合で参照される可能性のあるディレクトリを除いたもの（unused.ts の assetsToDropForBuild 参照）。
   */
  onlyUsed?: boolean;
  /** ビルド出力先ディレクトリ（省略時は liminalia.json の paths.out。lim patch が差分比較用の一時ビルドを別ディレクトリに作る際などに指定）。 */
  outDir?: string;
  /**
   * 配布用アーカイブ出力の指定（lim build --zip / --dmg）。macZip は macOS 版 zip、macDmg は macOS 版 dmg、browserZip はブラウザ版 zip（Windows 版 zip にも連動）。
   * 未指定項目は環境変数 LIMINALIA_ZIP / LIMINALIA_DMG、次いで liminalia.json の build.mac.zip / build.mac.dmg / build.browser.zip の優先順で決定する。
   */
  packaging?: { macZip?: boolean; macDmg?: boolean; browserZip?: boolean };
  /**
   * lim patch が既存ビルドとの差分比較用に生成するブラウザ版ビルドの種別。
   * アセット圧縮設定を既存ビルドの種別（browser または desktop）に合わせ、ブラウザ版の暗号化はスキップする（パッチ自体は既存ビルドのキーで暗号化する）。
   */
  forPatch?: "browser" | "desktop";
  /**
   * iOS 版の Xcode Archive 作成とエクスポート設定（lim build ios --archive [--export app-store|ad-hoc|development] [--upload]）。
   * upload が true の場合は App Store Connect API キーを用いてアップロードする。
   */
  iosArchive?: { method: IosExportMethod; upload: boolean };
  /** Android 版で App Bundle（.aab）も併せて生成するか（lim build android --aab。省略時は LIMINALIA_AAB、build.androidAab の順）。 */
  aab?: boolean;
}

export class BuildError extends Error {}

export const fail = (message: string): never => {
  throw new BuildError(message);
};

export const step = (message: string): void => console.log(`\n● ${message}`);

export function envFlag(name: string, fallback: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (v === "") return fallback;
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fail(`${name} には true か false を指定してください`);
}

export function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 小さなファイル（シナリオ・キャスト・翻訳・デスクトップ版ランタイムファイル等）をコピーする。アセット類は CoW クローンと容量チェックを行う copyAssets を使う。 */
export function copyFile(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

export function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** ディレクトリ（配下の合計）または単一ファイルのサイズを人間向けの単位で返す。 */
export function sizeOf(path: string): string {
  // シンボリックリンク（macOS フレームワーク内の Versions/Current など）は二重計上を防ぐためリンク先を辿らない
  const bytes = statSync(path).isDirectory() ? walk(path).reduce((a, f) => a + lstatSync(f).size, 0) : statSync(path).size;
  return bytes > 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

/** 各ターゲット別ビルドモジュールが共有するビルドセッション情報。 */
export interface BuildSession {
  project: Project;
  config: ProjectConfig;
  build: NonNullable<ProjectConfig["build"]>;
  options: BuildOptions;
  out: string;
  work: string;
  webDir: string;
  appName: string;
  fileName: string;
  fileSafeName: string;
  linuxExe: string;
  version: string;
  feedback: boolean;
  assets: AssetFile[];
  copyAssets: (files: readonly AssetFile[], toDir: string) => void;
  assetsFolder: () => string;
  compressedFor: (kind: "browser" | "desktop") => Promise<(CompressResult & { dir: string }) | null>;
  addCsp: (index: string) => void;
  licensesText: string;
  collected: { crashReport: boolean; analytics: boolean; feedback: boolean };
}
