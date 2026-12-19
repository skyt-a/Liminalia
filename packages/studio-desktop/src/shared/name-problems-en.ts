/**
 * 出力ファイル名のバリデーションメッセージ（@liminalia/project の file-names.ts、日本語メッセージのみ保持）を
 * エクスポート画面の英語 UI 表示用に変換する（未定義の文言はそのまま返す）。
 */

const WHAT: Record<string, string> = {
  "Windows 版の実行ファイルとフォルダ": "The Windows executable and folder",
  "Mac 版のアプリ": "The Mac app",
  "Linux 版のフォルダ": "The Linux folder",
  "Linux 版の実行ファイル": "The Linux executable",
  "Android 版の APK": "The Android APK",
  "iOS 版のフォルダ": "The iOS folder",
  "書き出し先のフォルダ": "The output folder",
};

/** 日本語鉤括弧「...」で列挙された記号群を英語の引用符・カンマ区切り（`":", "/"`）に変換する。 */
const quoted = (s: string) =>
  [...s.matchAll(/「([^」]*)」/g)]
    .map((m) => `"${m[1]}"`)
    .join(", ");

const MESSAGES: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^名前が空です$/, () => "The name is empty"],
  [/^名前が長すぎます（UTF-8 で (\d+) バイトまで）$/, (m) => `The name is too long (${m[1]} UTF-8 bytes at most)`],
  [/^制御文字はファイル名に使えません$/, () => "Control characters can't be used in file names"],
  [/^((?:「[^」]*」)+)は (\S+) のファイル名に使えません$/, (m) => `${quoted(m[1]!)} can't be used in ${m[2]} file names`],
  [/^「([^」]*)」はファイル名に使えません$/, (m) => `"${m[1]}" can't be used as a file name`],
  [/^「([^」]*)」は (\S+) で予約されている名前のため使えません$/, (m) => `"${m[1]}" is a reserved name on ${m[2]}`],
  [/^末尾の空白とピリオドは (\S+) のファイル名に使えません$/, (m) => `${m[1]} file names can't end with a space or a period`],
  [/^先頭の「-」は、端末から起動するときにオプションと取り違えられます$/, () => 'A leading "-" is taken for an option when started from a terminal'],
];

/** 対象物ラベル（「Mac 版のアプリ」など）を英語表記に変換する。 */
export function nameWhatEn(what: string): string {
  return WHAT[what] ?? what;
}

/** ファイル名バリデーションのエラーメッセージを英語表記に変換する。 */
export function nameProblemEn(message: string): string {
  for (const [re, en] of MESSAGES) {
    const m = re.exec(message);
    if (m) return en(m);
  }
  return message;
}
