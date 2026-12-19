import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join, relative, sep } from "node:path";
import type { WindowsInstallerConfig } from "@liminalia/project";

/**
 * Windows 版インストーラー生成モジュール（build.windows.installer）。NSIS（makensis）で単一のセットアップ exe を作成する。
 *
 * - 日本語 / 英語 UI（Windows の表示言語に応じて自動選択）およびインストール先ディレクトリの選択に対応
 * - スタートメニューおよびデスクトップのショートカット作成（完了画面のチェックボックスで選択）と完了後のアプリ起動に対応
 * - Windows の「アプリと機能」への登録とアンインストーラーの同梱。アンインストール時はインストールしたファイルのみ削除し、セーブデータは保持する
 * - 旧バージョンが存在する場合は先にそのアンインストーラーを実行し、不要ファイルの残存を防ぐ
 * - デフォルトは現在のユーザーのみ（管理者権限不要、%LOCALAPPDATA%\Programs）、perMachine 指定時は全ユーザー向け（Program Files）にインストールする
 */

type Env = Record<string, string | undefined>;

export type InstallerConfig = WindowsInstallerConfig;

export interface NsisOptions {
  /** アプリの表示名（インストーラー画面およびショートカット名に使用）。 */
  title: string;
  /** プロジェクト ID（アンインストール情報のレジストリキー名に使用）。 */
  id: string;
  version: string;
  publisher?: string;
  /** インストール先末尾のフォルダ名（exeName は拡張子なしの実行ファイル名）。 */
  folderName: string;
  exeName: string;
  /** パッケージ化対象のディレクトリ（ビルド済み Windows 版の出力フォルダ）。 */
  sourceDir: string;
  /** 生成するインストーラー exe の出力パス。 */
  outFile: string;
  /** インストーラーに設定するアイコン（.ico）のパス。 */
  icon?: string | null;
  config: InstallerConfig;
  /**
   * インストール先直下でアプリ自身の自動更新によって書き換わるディレクトリとファイル（デスクトップ版 Studio 用: packages/studio-desktop/scripts/package.ts）。
   * インストール後に構成ファイルが変化するため、アンインストール時は dirs を再帰削除し files を個別削除する（$INSTDIR 外には触れない）。
   */
  owned?: { dirs: string[]; files: string[] };
}

/** makensis 実行ファイルを探す（環境変数 LIMINALIA_MAKENSIS → PATH → 既定のインストール先の順）。 */
export function findMakensis(env: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (env.LIMINALIA_MAKENSIS) return existsSync(env.LIMINALIA_MAKENSIS) ? env.LIMINALIA_MAKENSIS : null;
  const exe = platform === "win32" ? "makensis.exe" : "makensis";
  const candidates = (env.PATH ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean).map((d) => join(d, exe));
  if (platform === "darwin") candidates.push("/opt/homebrew/bin/makensis", "/usr/local/bin/makensis");
  if (platform === "linux") candidates.push("/usr/bin/makensis", "/usr/local/bin/makensis");
  if (platform === "win32") candidates.push(join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "NSIS", "makensis.exe"), join(env.ProgramFiles ?? "C:\\Program Files", "NSIS", "makensis.exe"));
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** makensis が見つからない場合のインストール案内文を返す。 */
export function makensisHowTo(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "NSIS（makensis）をインストールしてからもう一度お試しください";
  if (platform === "linux") return "NSIS（nsis）をインストールしてからもう一度お試しください";
  return "NSIS の公式サイト（https://nsis.sourceforge.io/Download）からインストールしてください";
}

/** NSIS 文字列リテラル用に $, ", 改行をエスケープする。 */
function nsisEscape(s: string): string {
  return s.replace(/\$/g, "$$$$").replace(/"/g, '$\\"').replace(/\r?\n/g, "$\\n");
}

/** エスケープ済みの NSIS 文字列リテラル（"…"）を返す。 */
export function nsisString(s: string): string {
  return `"${nsisEscape(s)}"`;
}

/** NSIS 変数（$INSTDIR 等）を先頭にしたパス文字列（"$INSTDIR\…"）を返す。相対パス部分はエスケープする。 */
export function nsisPath(variable: string, rest: string): string {
  return `"${variable}\\${nsisEscape(rest)}"`;
}

/** バージョン文字列を Windows ファイルバージョン形式（4 桁の数値 x.x.x.x）に正規化する。 */
export function fileVersion(version: string): string {
  const parts = version
    .split(/[.+-]/)
    .map((x) => Number.parseInt(x, 10))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .slice(0, 4);
  while (parts.length < 4) parts.push(0);
  return parts.map((n) => Math.min(n, 65535)).join(".");
}

/** ディレクトリ内の全サブディレクトリ（浅い順）とファイルを `/` 区切りの相対パスで列挙する。 */
export function listInstallFiles(dir: string): { dirs: string[]; files: string[] } {
  const dirs: string[] = [];
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d).sort()) {
      const full = join(d, e);
      const rel = relative(dir, full).split(sep).join("/");
      if (lstatSync(full).isDirectory()) {
        dirs.push(rel);
        walk(full);
      } else files.push(rel);
    }
  };
  walk(dir);
  return { dirs, files };
}

const LANG = { ja: "Japanese", en: "English" } as const;
/** 完了画面のデスクトップショートカット作成チェックボックスのラベル文言。 */
const DESKTOP_SHORTCUT: Record<"ja" | "en", string> = { ja: "デスクトップにショートカットを作成する", en: "Create a desktop shortcut" };

/** NSIS インストーラースクリプト（.nsi）の内容を生成する。 */
export function nsisScript(o: NsisOptions, list = listInstallFiles(o.sourceDir)): string {
  const perMachine = o.config.perMachine === true;
  const languages = o.config.languages && o.config.languages.length > 0 ? [...new Set(o.config.languages)] : (["ja", "en"] as const);
  const root = perMachine ? "HKLM" : "HKCU";
  const exe = `${o.exeName}.exe`;
  const win = (rel: string) => rel.split("/").join("\\");
  const src = (rel: string) => join(o.sourceDir, ...rel.split("/"));
  const shortcut = `${o.title.replace(/[\\/:*?"<>|]/g, "_")}.lnk`;
  const q = nsisString;
  const p = nsisPath;
  const key = q(`Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${o.id}`);
  const context = perMachine ? ["  SetShellVarContext all", "  SetRegView 64"] : ["  SetShellVarContext current"];
  const lines: string[] = [
    "; Liminalia の書き出し（lim build windows）が作るインストーラーのスクリプト",
    "Unicode true",
    "ManifestDPIAware true",
    "SetCompressor /SOLID lzma",
    '!include "MUI2.nsh"',
    "",
    `Name ${q(o.title)}`,
    `OutFile ${q(o.outFile)}`,
    `InstallDir ${p(perMachine ? "$PROGRAMFILES64" : "$LOCALAPPDATA\\Programs", o.folderName)}`,
    `InstallDirRegKey ${root} ${key} "InstallLocation"`,
    `RequestExecutionLevel ${perMachine ? "admin" : "user"}`,
    'BrandingText " "',
    `VIProductVersion ${q(fileVersion(o.version))}`,
    `VIAddVersionKey /LANG=0 "ProductName" ${q(o.title)}`,
    `VIAddVersionKey /LANG=0 "FileDescription" ${q(o.title)}`,
    `VIAddVersionKey /LANG=0 "ProductVersion" ${q(o.version)}`,
    `VIAddVersionKey /LANG=0 "FileVersion" ${q(o.version)}`,
    ...(o.publisher ? [`VIAddVersionKey /LANG=0 "CompanyName" ${q(o.publisher)}`, `VIAddVersionKey /LANG=0 "LegalCopyright" ${q(o.publisher)}`] : []),
    "",
    ...(o.icon ? [`!define MUI_ICON ${q(o.icon)}`, `!define MUI_UNICON ${q(o.icon)}`] : []),
    "!define MUI_ABORTWARNING",
    `!define MUI_FINISHPAGE_RUN ${p("$INSTDIR", exe)}`,
    // MUI 完了画面の SHOWREADME チェックボックス枠を流用してデスクトップショートカット作成オプションを提供する
    '!define MUI_FINISHPAGE_SHOWREADME ""',
    ...(o.config.desktopShortcut === false ? ["!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED"] : []),
    '!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(LiminaliaDesktopShortcut)"',
    "!define MUI_FINISHPAGE_SHOWREADME_FUNCTION LiminaliaDesktopShortcut",
    "!insertmacro MUI_PAGE_DIRECTORY",
    "!insertmacro MUI_PAGE_INSTFILES",
    "!insertmacro MUI_PAGE_FINISH",
    "!insertmacro MUI_UNPAGE_CONFIRM",
    "!insertmacro MUI_UNPAGE_INSTFILES",
    ...languages.map((l) => `!insertmacro MUI_LANGUAGE ${q(LANG[l])}`),
    ...languages.map((l) => `LangString LiminaliaDesktopShortcut \${LANG_${LANG[l].toUpperCase()}} ${q(DESKTOP_SHORTCUT[l])}`),
    "",
    "Function .onInit",
    ...context,
    "FunctionEnd",
    "",
    "Function un.onInit",
    ...context,
    "FunctionEnd",
    "",
    "Function LiminaliaDesktopShortcut",
    `  CreateShortcut ${p("$DESKTOP", shortcut)} ${p("$INSTDIR", exe)}`,
    "FunctionEnd",
    "",
    'Section "Install"',
    // 旧バージョンが存在する場合は先にサイレントアンインストールを実行する（_?= 指定で完了まで待機）
    '  IfFileExists "$INSTDIR\\Uninstall.exe" 0 +2',
    "    ExecWait '\"$INSTDIR\\Uninstall.exe\" /S _?=$INSTDIR'",
  ];
  // 配置先ディレクトリごとに SetOutPath を切り替えてファイルを展開する
  const byDir = new Map<string, string[]>();
  for (const f of list.files) {
    const d = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "";
    (byDir.get(d) ?? byDir.set(d, []).get(d)!).push(f);
  }
  for (const [d, files] of [...byDir].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  SetOutPath ${d ? p("$INSTDIR", win(d)) : '"$INSTDIR"'}`);
    for (const f of files) lines.push(`  File ${q(src(f))}`);
  }
  const sizeKb = Math.ceil(list.files.reduce((n, f) => n + lstatSync(src(f)).size, 0) / 1024);
  lines.push(
    '  SetOutPath "$INSTDIR"',
    '  WriteUninstaller "$INSTDIR\\Uninstall.exe"',
    `  CreateShortcut ${p("$SMPROGRAMS", shortcut)} ${p("$INSTDIR", exe)}`,
    `  WriteRegStr ${root} ${key} "DisplayName" ${q(o.title)}`,
    `  WriteRegStr ${root} ${key} "DisplayVersion" ${q(o.version)}`,
    ...(o.publisher ? [`  WriteRegStr ${root} ${key} "Publisher" ${q(o.publisher)}`] : []),
    `  WriteRegStr ${root} ${key} "DisplayIcon" ${p("$INSTDIR", exe)}`,
    `  WriteRegStr ${root} ${key} "InstallLocation" "$INSTDIR"`,
    `  WriteRegStr ${root} ${key} "UninstallString" '"$INSTDIR\\Uninstall.exe"'`,
    `  WriteRegStr ${root} ${key} "QuietUninstallString" '"$INSTDIR\\Uninstall.exe" /S'`,
    `  WriteRegDWORD ${root} ${key} "NoModify" 1`,
    `  WriteRegDWORD ${root} ${key} "NoRepair" 1`,
    `  WriteRegDWORD ${root} ${key} "EstimatedSize" ${sizeKb}`,
    "SectionEnd",
    "",
    'Section "Uninstall"',
    // インストールしたファイルのみ削除する（プレイヤーが追加したファイルやセーブデータは残す）
    ...list.files.map((f) => `  Delete ${p("$INSTDIR", win(f))}`),
    ...(o.owned?.files ?? []).map((f) => `  Delete ${p("$INSTDIR", win(f))}`),
    ...(o.owned?.dirs ?? []).map((d) => `  RMDir /r ${p("$INSTDIR", win(d))}`),
    ...[...list.dirs].reverse().map((d) => `  RMDir ${p("$INSTDIR", win(d))}`),
    '  Delete "$INSTDIR\\Uninstall.exe"',
    '  RMDir "$INSTDIR"',
    `  Delete ${p("$SMPROGRAMS", shortcut)}`,
    `  Delete ${p("$DESKTOP", shortcut)}`,
    `  DeleteRegKey ${root} ${key}`,
    "SectionEnd",
    "",
  );
  return lines.join("\r\n");
}

/** NSIS スクリプトを UTF-8 BOM 付きで書き出し、makensis を実行してインストーラーをビルドする。出力ファイルパスを返す。 */
export function buildInstaller(makensis: string, o: NsisOptions, scriptPath: string): string {
  writeFileSync(scriptPath, `\uFEFF${nsisScript(o)}`);
  const flag = process.platform === "win32" ? "/" : "-";
  // macOS / Linux 版の makensis は UTF-8 ロケールでないと日本語を含むスクリプトでエラーになる（Bad text encoding）。
  // Finder から起動したデスクトップ版 Studio や CI 環境ではロケールが未設定の場合があるため明示的に UTF-8 ロケールを指定する
  const env = process.platform === "win32" ? process.env : { ...process.env, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" };
  execFileSync(makensis, [`${flag}V2`, `${flag}INPUTCHARSET`, "UTF8", scriptPath], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env });
  if (!existsSync(o.outFile)) throw new Error(`インストーラーが作成されていません: ${o.outFile}`);
  return o.outFile;
}
