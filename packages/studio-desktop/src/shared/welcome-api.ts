import type { Problem } from "./messages.ts";
import type { ProjectIdSource } from "./names.ts";
import type { ReportDraft } from "./report.ts";
import type { StudioTheme } from "./theme.ts";
import type { StoryLine } from "@liminalia/studio/project-look";

/**
 * スタート画面（dist/pages/welcome.html）とメインプロセス間の IPC インターフェース定義（preload が `window.liminaliaStudio` に公開）。
 * スタート画面に必要な操作のみを公開し、汎用的なファイル I/O や Node.js API は公開しない。
 */

export interface RecentItem {
  root: string;
  title: string;
  /** 最終オープン日時の表示文字列（例: `今日 14:05`）。 */
  opened: string;
  /** 表示用のフォルダパス（macOS / Linux でホームディレクトリ配下なら `~` 省略表記）。 */
  place: string;
  /** プロジェクトフォルダが現存しているか（false の場合は一覧上で薄く表示する）。 */
  exists: boolean;
}

/** プロジェクトのビジュアルプレビュー情報（ディスク読み取りを伴うため `state()` 取得後に 1 件ずつ遅延取得する）。 */
export interface RecentLook {
  /** カバー画像の data URL。 */
  cover: string | null;
  story: StoryLine | null;
}

export interface WelcomeState {
  recent: RecentItem[];
  /** 新規プロジェクトのデフォルト保存先親ディレクトリ（前回の保存先が現存すればそのパス、なければ `書類/Liminalia`）。 */
  defaultParent: string;
  /** 新規プロジェクト作成時の「AI を使う」スイッチの初期値（前回の選択値、未記録時は true。shared/new-project-ai.ts）。 */
  ai: boolean;
  platform: "mac" | "windows" | "other";
  version: string;
  /** Apple 公証済み（Windows はコード署名済み）の配布ビルドかどうか（true なら未署名アプリの初回起動案内を非表示にする）。 */
  trusted: boolean;
  /** 現行バージョンの利用規約が未同意かどうか（true の間は他パネルより優先して利用規約パネルを表示する）。 */
  termsPending: boolean;
  /** 「プロジェクトを開く」から引き継がれた他エンジンのインポート候補（新規作成パネルへ初期反映するため一度だけ渡される）。 */
  importPick?: ImportPick;
}

/** インポート新規作成に対応する外部制作ツール種別（`lim new` の `--from-tyrano` / `--from-renpy` / `--from-ink` / `--from-yarn` / `--from-twine` に対応）。 */
export type ImportKind = "tyrano" | "renpy" | "ink" | "yarn" | "twine";

export const IMPORT_KINDS: readonly ImportKind[] = ["tyrano", "renpy", "ink", "yarn", "twine"];

/** 選択されたインポート元プロジェクトの情報。 */
export interface ImportPick {
  kind: ImportKind;
  root: string;
  /** 表示用のパス文字列（ホームディレクトリ配下は `~` 省略表記）。 */
  place: string;
  /** インポート元の設定から抽出したタイトル（未設定時はファイル／フォルダ名）と画面サイズ（TyranoScript は Config.tjs、Ren'Py は options.rpy / gui.rpy、他は 1280×720）。 */
  title: string;
  screen: { width: number; height: number };
  /** 推定された原文言語コード（TyranoScript は既定で日本語、他形式はシナリオに日本語仮名がなければ英語）。 */
  language: "ja" | "en";
}

/** 新規プロジェクト作成オプション（`lim new` の `--size` / `--novel` / `--no-title-screen` / `--blank` 等に対応）。 */
export interface NewProjectOptions {
  screen: { width: number; height: number };
  /** サウンドノベル形式（画面全体にテキストを積み重ねる NVL 形式）で作成するか。 */
  novel: boolean;
  titleScreen: boolean;
  /** サンプルシナリオを含めず空のプロジェクトとして作成するか。 */
  blank: boolean;
  /**
   * プロジェクトの原文言語コード（`lim new --lang` に対応）。空プロジェクト作成時は初期シナリオの文言・コメントおよび原文言語設定に反映される。
   * 未指定時はメインプロセス側で現在のアプリ表示言語を適用する。
   */
  language?: string;
  /** プロジェクト ID（`lim new --id`、英数字・`_`・`-`）。省略または無効値の場合はタイトルから自動生成する（names.ts の projectId）。 */
  id?: string;
  /** 他エンジンからのインポート元指定（`lim new --from-*` に対応。指定時はシナリオ・アセット等を変換して作成し、`blank` / `novel` は無視される）。 */
  importFrom?: { kind: ImportKind; root: string };
  /** 「AI を使う」の選択値（省略時は true）。false の場合のみ作成されたプロジェクトの `.liminalia/studio.json` に `ai.enabled: false` を書き込む（shared/new-project-ai.ts）。 */
  ai?: boolean;
}

/** 新規プロジェクト作成の実行結果（失敗時はフォーム内に problem の内容を表示する）。 */
export type CreateResult = { ok: true } | { ok: false; problem: Problem };

/** スタート画面内の表示パネル種別（メニューの「新規プロジェクト…」「ヘルプ」「問題を報告…」等に対応。利用規約未同意時は `"terms"` が優先される）。 */
export type WelcomePanel = "start" | "new" | "help" | "terms" | "report";

export interface WelcomeApi {
  state(): Promise<WelcomeState>;
  /** 保存先親フォルダをダイアログで選択する（キャンセル時は null）。 */
  chooseParent(current: string): Promise<string | null>;
  /** インポート元プロジェクトをダイアログで選択する（キャンセル時は null、対象形式として無効な場合は `{ problem }`）。 */
  chooseImport(kind: ImportKind): Promise<ImportPick | { problem: Problem } | null>;
  /** タイトルと親フォルダから実際に作成されるフォルダ名と自動生成プロジェクト ID（および生成元種別 `idFrom`）をプレビュー計算する。 */
  previewNew(title: string, parent: string): Promise<{ folder: string; place: string; id: string; idFrom: ProjectIdSource }>;
  create(title: string, parent: string, options: NewProjectOptions): Promise<CreateResult>;
  /** フォルダ選択ダイアログを表示して既存プロジェクトを開く（開けなかった場合の説明ダイアログはメインプロセス側で表示）。 */
  open(): Promise<boolean>;
  openRecent(root: string): Promise<boolean>;
  forget(root: string): Promise<void>;
  look(root: string): Promise<RecentLook>;
  openLog(): Promise<void>;
  /** 利用規約に同意して記録する（保留されていたプロジェクトがあれば順次開く）。 */
  acceptTerms(): Promise<void>;
  /** 利用規約に同意せずアプリケーションを終了する。 */
  quit(): Promise<void>;
  /** 問題報告パネル用の初期データ（アプリ・OS 情報、直前プロジェクトの設定抜粋、ログ末尾、送信先 URL）を取得する。 */
  reportDraft(): Promise<ReportDraft>;
  /** 問題報告テキストをクリップボードにコピーする。 */
  reportCopy(text: string): Promise<void>;
  /** 問題報告テキストをファイルに保存する（保存完了時は true）。 */
  reportSave(text: string): Promise<boolean>;
  /** 問題報告送信ページを外部ブラウザで開く（本文が URL 長制限を超える場合はクリップボードへコピーして `copied: true` を返す）。 */
  reportSend(text: string, title: string): Promise<{ ok: boolean; copied: boolean }>;
  onChange(listener: (e: { panel?: WelcomePanel; refresh?: boolean; theme?: StudioTheme }) => void): void;
}

export const WELCOME_CHANNELS = ["state", "chooseParent", "chooseImport", "previewNew", "create", "open", "openRecent", "forget", "look", "openLog", "acceptTerms", "quit", "reportDraft", "reportCopy", "reportSave", "reportSend"] as const;
export const WELCOME_EVENT = "welcome:change";
