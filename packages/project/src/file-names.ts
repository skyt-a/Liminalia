/**
 * ビルド成果物のファイル名・ディレクトリ名（実行ファイル、macOS の `.app` バンドル、出力ディレクトリ、`.zip` / `.dmg` / `.tar.gz` / `.apk`）の OS 互換性検証。
 * ベース名は `build.executableName`（未指定時は `title`、Linux 実行ファイルのみプロジェクト `id`）から決まる。
 * ターゲット OS（およびビルドを実行しているホスト OS）で使用できない文字・予約名が含まれる場合、暗黙に置換せず問題箇所を通知してユーザーに名称指定を促す。
 * ブラウザ環境（デスクトップ版 Studio の書き出しダイアログ UI）からも直接インポートされるため Node.js 固有モジュールには依存しない。
 */

export type FilePlatform = "windows" | "mac" | "linux";

export interface NameProblem {
  /** `"error"` は該当 OS でファイル作成不可（ビルド中断）、`"warning"` は作成可能だが非推奨。 */
  level: "error" | "warning";
  message: string;
}

/** ベース名の最大長（UTF-8 バイト数）。ファイルシステムの上限（255 バイト）に対し、日時・バージョン・拡張子を付加しても収まるよう余裕を持たせた値。 */
export const MAX_FILE_NAME = 200;

const utf8 = new TextEncoder();

const WINDOWS_FORBIDDEN = /[\\/:*?"<>|]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
// 制御文字（U+0000〜U+001F と U+007F）
const CONTROL = /[\u0000-\u001f\u007f]/;

const PLATFORM_NAME: Record<FilePlatform, string> = { windows: "Windows", mac: "Mac", linux: "Linux" };

/** 指定プラットフォームのファイル名規則に照らして問題を検出し、問題一覧を返す（問題なければ空配列）。 */
export function fileNameProblems(name: string, platform: FilePlatform): NameProblem[] {
  const out: NameProblem[] = [];
  const os = PLATFORM_NAME[platform];
  if (name.trim() === "") return [{ level: "error", message: "名前が空です" }];
  if (utf8.encode(name).length > MAX_FILE_NAME) out.push({ level: "error", message: `名前が長すぎます（UTF-8 で ${MAX_FILE_NAME} バイトまで）` });
  if (CONTROL.test(name)) out.push({ level: "error", message: "制御文字はファイル名に使えません" });
  if (name === "." || name === "..") out.push({ level: "error", message: `「${name}」はファイル名に使えません` });
  if (platform === "windows") {
    const chars = [...new Set(name.match(WINDOWS_FORBIDDEN) ?? [])];
    if (chars.length > 0) out.push({ level: "error", message: `${chars.map((c) => `「${c}」`).join("")}は ${os} のファイル名に使えません` });
    if (WINDOWS_RESERVED.test(name)) out.push({ level: "error", message: `「${name.split(".")[0]}」は ${os} で予約されている名前のため使えません` });
    if (/[ .]$/.test(name)) out.push({ level: "error", message: `末尾の空白とピリオドは ${os} のファイル名に使えません` });
  } else if (platform === "mac") {
    const chars = [...new Set(name.match(/[/:]/g) ?? [])];
    if (chars.length > 0) out.push({ level: "error", message: `${chars.map((c) => `「${c}」`).join("")}は ${os} のファイル名に使えません` });
  } else {
    if (name.includes("/")) out.push({ level: "error", message: `「/」は ${os} のファイル名に使えません` });
    if (name.startsWith("-")) out.push({ level: "warning", message: "先頭の「-」は、端末から起動するときにオプションと取り違えられます" });
  }
  return out;
}

/** ファイル名に使用できない ASCII 記号から、全 OS で使用でき見た目も近い全角記号への置換マップ。 */
const FULL_WIDTH: Record<string, string> = { "\\": "＼", "/": "／", ":": "：", "*": "＊", "?": "？", '"': "＂", "<": "＜", ">": "＞", "|": "｜" };

/**
 * 全 OS で安全に使用できるファイル名の修正候補を生成する（名前入力ダイアログの初期値用）。
 * 禁止記号の全角化、制御文字の除去、末尾空白・ピリオドのトリム、Windows 予約デバイス名への `"_"` 付加を行い、空や超過になる場合は `fallback` を返す。
 */
export function suggestFileName(name: string, fallback: string): string {
  let s = [...name]
    .map((c) => (CONTROL.test(c) ? "" : (FULL_WIDTH[c] ?? c)))
    .join("")
    .replace(/[ .]+$/, "")
    .trim();
  if (WINDOWS_RESERVED.test(s)) s = s.replace(/^[^.]*/, "$&_");
  let bytes = 0;
  let prefix = "";
  for (const c of s) {
    bytes += utf8.encode(c).length;
    if (bytes > MAX_FILE_NAME) break;
    prefix += c;
  }
  s = prefix.replace(/[ .]+$/, "");
  if (s === "" || s === "." || s === "..") return fallback;
  return s.startsWith("-") ? `_${s.slice(1)}` : s;
}

/** ビルドの出力ターゲット種別。 */
export type NameTarget = "browser" | "mac" | "windows" | "linux" | "android" | "ios";

export interface NamedFile {
  /** 検査対象の成果物種別の説明（例: 「Windows 版の実行ファイルとフォルダ」）。 */
  what: string;
  name: string;
  /** どの OS のファイル名規則で検証したか。 */
  platform: FilePlatform;
  problems: NameProblem[];
}

/** Node.js の `process.platform` 文字列を `FilePlatform` に変換する。 */
export function hostPlatform(platform: string): FilePlatform {
  return platform === "win32" ? "windows" : platform === "darwin" ? "mac" : "linux";
}

/**
 * 指定されたビルドターゲット群で生成される成果物名とそれぞれのファイル名検証結果を列挙する。
 * タイトル由来のファイル名を生成しないターゲット（`browser`、出力フォルダ名がプロジェクト ID 固定）は含めない。出力フォルダはビルド実行マシン（`host`）上に作成されるためホスト OS の規則でも検証する。
 */
export function exportFileNames(cfg: { id: string; title: string; build?: { executableName?: string } }, targets: readonly NameTarget[], host: FilePlatform): NamedFile[] {
  const base = cfg.build?.executableName ?? cfg.title;
  const out: NamedFile[] = [];
  const add = (what: string, name: string, platform: FilePlatform) => {
    if (out.some((f) => f.name === name && f.platform === platform)) return;
    out.push({ what, name, platform, problems: fileNameProblems(name, platform) });
  };
  for (const t of targets) {
    if (t === "windows") add("Windows 版の実行ファイルとフォルダ", base, "windows");
    else if (t === "mac") add("Mac 版のアプリ", base, "mac");
    else if (t === "linux") {
      add("Linux 版のフォルダ", base, "linux");
      add("Linux 版の実行ファイル", cfg.build?.executableName ?? cfg.id, "linux");
    } else if (t === "android" || t === "ios") add(t === "android" ? "Android 版の APK" : "iOS 版のフォルダ", base, host);
    if (t !== "browser") add("書き出し先のフォルダ", base, host);
  }
  return out;
}
