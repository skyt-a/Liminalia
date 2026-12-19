/**
 * プロジェクトを構成するファイル種別（および liminalia.json 内でシナリオ名・ラベル・変数名を保持する箇所）の定義一覧。
 *
 * プロジェクトを書き換える各コマンド（lim rename、Studio のリネーム、lim migrate、lim fmt、lim i18n --stamp-ids、lim new --template など）は、
 * ここに列挙された全種別に対して「参照を更新する」「対象外とする」「処理不能（非 UTF-8 シナリオなど）を通知して無変更で中断する」のいずれかを網羅する。
 * 種別を追加した場合は packages/cli/test/project-files.test.ts の対応表へ各コマンドの扱いを追記すること（未追記だと型チェックとテストが失敗する）。
 * シナリオの読み取り・検証には scenario-files.ts の readScenarioFile / assertScenariosUtf8、テストファイル列挙には listScenarioTestFiles を使用する。
 */
export const PROJECT_FILE_KINDS = {
  /** シナリオファイル（paths.scenario 配下の .lim、サブフォルダを含む）。 */
  script: "scenario/**/*.lim",
  /** UTF-8 で読み取れないシナリオ（Shift_JIS など、TyranoScript からの移行プロジェクトに残りやすい）。書き換えコマンドは無変更で中断する。 */
  "script-not-utf8": "scenario/**/*.lim（Shift_JIS など）",
  /** シナリオテスト（lim test 用。from / expect reach の位置指定、set / expect の式、話者名と比較する expect text）。 */
  test: "tests/**/*.limtest",
  /** 「はじめから」およびロード直後の開始位置。 */
  "config-entry": "liminalia.json の entry、afterLoad",
  /** 章ごとの対象シナリオファイル（ワイルドカード指定は自動リネームできないため警告を出す）。 */
  "config-chapters": "liminalia.json の chapters の files",
  /** おまけ画面の回想・章選択のジャンプ先と、フローチャートのタイトル定義。 */
  "config-extra": "liminalia.json の extra.replay と extra.chapters の target、extra.flowchart.titles のキー",
  /** シーン別メタデータおよび意図的に無音とするシーン指定。 */
  "config-scenes": "liminalia.json の scenes のキー、check.sound.quiet",
  /** 変数の初期値（変数名およびジャンプ先指定に使われる変数値）。 */
  "config-variables": "liminalia.json の variables",
  /** シナリオのフォーマットバージョンとコード整形設定（0.1.17 以前は format 内に整形設定を記述していた）。 */
  "config-format": "liminalia.json の format、fmt",
  /** キャスト（立ち絵定義）と話者一覧。 */
  cast: "cast.json",
  /** 翻訳ファイル（キーはファイル名と原文から生成、話者名の翻訳テーブルも含む）。 */
  translation: "lang/*.json",
  /** プロジェクトデータ（プラグインでスキーマ宣言されたファイルのみリネーム時に内部参照を更新）。 */
  data: "data/**/*.json",
  /** 連番ボイス番号のロックファイル（キーはファイル名・話者・原文から生成）。 */
  "voice-lock": "voice-lock.json",
} as const;

export type ProjectFileKind = keyof typeof PROJECT_FILE_KINDS;
