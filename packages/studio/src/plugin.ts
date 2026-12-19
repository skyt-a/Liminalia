import type { Cast } from "@liminalia/lang";
import type { AssetIndex, AssetUploadResult, DataText, DataWriteResult, FileInfo } from "./protocol.ts";

/**
 * ペイン境界をドラッグして幅を変更するスプリッター（Studio のサイドバー・右ペインと同じ UI）。プラグイン画面内でも利用できる。
 * API バージョン 5 以降は `splitter(options)` を使用（`Splitter` は API バージョン 4 以前の `new Splitter(options)` 互換クラス）。
 */
export { splitter, Splitter, type SplitterHandle, type SplitterOptions } from "./plugin/api.ts";
/** プロジェクトの JSON データを単一ドキュメントとして編集・自動保存・3-way マージ・Undo/Redo するヘルパー。 */
export { dataDocument, mergeJson, type DataChangeSource, type DataDocument, type DataDocumentOptions } from "./plugin/data.ts";
/** 素材選択フィールド（プロジェクトの素材一覧から候補を提示し、画像ならサムネイルを表示する）。 */
export { assetField, type AssetField, type AssetFieldOptions } from "./plugin/api.ts";
/** 確認ダイアログ（はい・キャンセル）とテキスト入力ダイアログ。Studio 標準ダイアログと同じ外観で UI 言語に応じた文言を表示する。 */
export { askConfirm, askText } from "./plugin/api.ts";

/** Studio プラグイン API バージョン（plugin-version.ts）。 */
export { STUDIO_PLUGIN_API_VERSION } from "./plugin-version.ts";

/**
 * Liminalia Studio（クライアント側）プラグイン定義。プラグインパッケージの exports の "./studio" から default export すると、
 * Studio の「プラグイン」タブ等に画面が追加される。Studio（開発サーバー）専用であり、ビルド後のゲーム本体には含まれない。
 *
 * プラグイン画面は渡された el 配下に自身の DOM を構築する。スタイルは Studio 共通の CSS 変数で統一できる
 * （色: --sheet・--paper・--el・--el-hover・--rule・--rule-strong・--ink・--ink-soft・--cue・--cue-wash・--cue-selected・--cue-solid・--mark・--ok など、
 * フォントサイズ: --fs-s（12px）・--fs-m（14px）・--fs-l（20px、見出し）・--fs-xl（36px）、罫線: --line、角丸: --r-s・--r-m・--r-l、影: --shadow-pop（現在はフラットデザインのため none）。
 * いずれも Radix Colors のステップに対応し、デザイントークン名 --bg0〜--bg3・--ln・--ln2・--ink2・--ac・--ac-soft・--ac-solid も利用可能）。
 * button・input・select 要素には Studio 標準スタイルがそのまま適用される（button.primary・button.ghost も利用可能）。
 */
export interface StudioPlugin {
  name: string;
  views?: StudioView[];
  /** シナリオタブの右ペインに追加する折りたたみセクション（執筆中に併用するツール向け）。 */
  panes?: StudioPane[];
  /** トップバーの「その他」メニューおよびショートカットキーから呼び出すアクション。 */
  commands?: StudioCommand[];
  /**
   * シナリオ補完に執筆中の文脈に合った素材候補を追加する（API バージョン 4 以降）。素材型パラメータ（@bg、@se、@bgm など）の値入力時に呼ばれ、
   * 返された素材は適合順に補完候補の先頭へ最大 5 件表示される（通常の候補一覧はその下にそのまま並ぶ）。
   * 非同期で遅延してもよい（通常候補は即座に表示され、解決次第先頭へ追加される）。追加入力時は signal が abort される。該当なしなら空配列を返す。
   */
  suggestAssets?(request: AssetSuggestRequest, ctx: StudioContext): Promise<AssetSuggestion[]>;
  /**
   * 素材に対するカスタムアクション（API バージョン 7 以降）。素材画面で選択中の素材やキャラクター画面の差分画像にボタンとして表示される。
   * クリック時に run を呼び出し、例外が投げられた場合は通知バーに表示する。
   */
  assetActions?: StudioAssetAction[];
}

/** 素材カスタムアクション定義（素材画面およびキャラクター画面のボタン）。 */
export interface StudioAssetAction {
  /** アクション ID（英小文字・数字・ハイフン）。 */
  id: string;
  /** ボタンの表示ラベル。 */
  title: string;
  /** 英語 UI 時の表示ラベル（省略時は title）。 */
  titleEn?: string;
  /** 当該素材にボタンを表示するか判定する（省略時は全素材に表示）。再描画のたびに呼ばれるため同期的に即座に返すこと。 */
  accepts?(asset: StudioAssetRef): boolean;
  run(asset: StudioAssetRef, ctx: StudioContext): void | Promise<void>;
}

/** アクション対象の素材参照。 */
export interface StudioAssetRef {
  /** 素材カテゴリフォルダ（"characters"、"backgrounds" など）。 */
  kind: string;
  /** カテゴリフォルダ内の相対パス。 */
  path: string;
  /** キャラクター画面から実行された場合のキャラクター・立ち絵セット・差分名（cast.json 上のキー）。 */
  cast?: { who: string; appearance: string; variant: string };
}

/** 補完位置とその前後のシナリオ本文。行番号は 1 始まり。 */
export interface AssetSuggestRequest {
  file: string;
  line: number;
  /** コマンド名（"se" など）と現在入力中のパラメータ名。 */
  command: string;
  param: string;
  /** 素材カテゴリフォルダ（"sound" など）とその配下の候補パス一覧。返却値はこの候補内から選ぶ。 */
  folder: string;
  candidates: readonly string[];
  /** 対象行より前の台詞・地の文（直近最大 3 行、上から順）と後ろの最大 2 行。インライン装飾記法はそのまま含まれる。 */
  before: readonly string[];
  after: readonly string[];
  signal: AbortSignal;
}

export interface AssetSuggestion {
  /** 素材パス（カテゴリフォルダからの相対パス）。 */
  path: string;
}

/**
 * シナリオタブの右ペインに既存の折りたたみセクションと同じ形式で追加されるペイン。
 * 初期状態は折りたたまれ、初回展開時に 1 度だけ mount される。開閉時に show・hide が呼ばれる。戻り値のインターフェースはプラグイン画面と共通
 * （ただし navState・restoreNav は未使用）。右ペイン全体が縦スクロールするため、縦に長いペインは自身で高さを制限すること。
 */
export interface StudioPane {
  /** ペイン ID（英小文字・数字・ハイフン）。 */
  id: string;
  /** セクション見出し。 */
  title: string;
  /** 英語 UI 時の見出し（省略時は title）。 */
  titleEn?: string;
  mount(el: HTMLElement, ctx: StudioContext): StudioViewInstance | void;
}

/** カスタムアクション定義。key を指定するとシナリオタブ上でショートカット呼び出しできる（CodeMirror 形式: "Mod-Shift-j"）。 */
export interface StudioCommand {
  /** アクション ID（英小文字・数字・ハイフン）。 */
  id: string;
  /** メニュー表示名。 */
  title: string;
  /** 英語 UI 時の表示名（省略時は title）。 */
  titleEn?: string;
  key?: string;
  run(ctx: StudioContext): void | Promise<void>;
}

export interface StudioView {
  /** 画面 ID（英小文字・数字・ハイフン）。 */
  id: string;
  /** 「プラグイン」タブの左リスト、または「その他の画面」メニューに表示する名前。 */
  title: string;
  /** 英語 UI 時の表示名（省略時は title）。 */
  titleEn?: string;
  /** 配置先。"plugins"（デフォルト）はプラグインタブ内、"screens" はトップバーの「その他の画面」メニューへ直接配置する。 */
  placement?: "plugins" | "screens";
  /** 初回表示時に 1 度だけ呼ばれるマウント処理。 */
  mount(el: HTMLElement, ctx: StudioContext): StudioViewInstance | void;
}

export interface StudioViewInstance {
  /** タブがアクティブになった・非アクティブになったときのフック。 */
  show?(): void;
  hide?(): void;
  /** 未保存の変更を即時保存する（ウィンドウクローズ前・「更新」実行前）。保存失敗時は理由文字列で reject する。 */
  flush?(): Promise<void>;
  /** プロジェクトが外部で変更された（「更新」押下時など）際にデータを再読み込みする。 */
  refresh?(): void | Promise<void>;
  /**
   * 戻る・進むナビゲーションで復元可能な画面内の現在位置（開いているフォルダや選択項目など、JSON シリアライズ可能な値）。
   * 画面内遷移の前に ctx.remember() を呼ぶと、Studio がこの戻り値をナビゲーション履歴に記録する。
   */
  navState?(): unknown;
  /** 戻る・進む操作時に navState が返した状態へ画面を復元する（対象画面が表示された状態で呼ばれる）。 */
  restoreNav?(state: unknown): void;
}

/** プラグイン画面へ渡される Studio クライアントコンテキスト。 */
export interface StudioContext {
  /** プロジェクト情報（「更新」実行後は最新の内容に差し替わる）。 */
  readonly project: StudioProject;
  /** プロジェクトデータ（paths.data 配下の .json）を読み取る。存在しなければ null。 */
  readData(name: string): Promise<DataText | null>;
  /** プロジェクトデータを書き込む。baseHash は読み取り時のハッシュ（新規作成時は null）。外部変更と競合した場合は書き込まず現在の内容を返す。 */
  writeData(name: string, text: string, baseHash: string | null): Promise<DataWriteResult>;
  /** 素材の配信 URL を返す（画像・音声のプレビュー用）。 */
  assetUrl(kind: string, path: string): string;
  /** 素材をアップロードする（kind は素材フォルダ種別、path はフォルダ内相対パス）。同名ファイルがある場合は overwrite 指定時のみ上書きする。 */
  uploadAsset(kind: string, path: string, file: Blob, overwrite?: boolean): Promise<AssetUploadResult>;
  /** 指定シナリオファイルの指定行をエディタで開く（シナリオタブへ遷移する）。 */
  openScript(file: string, line?: number): void;
  /** 下部の通知バーにメッセージを表示する。 */
  notify(text: string): void;
  /** 画面内で遷移する前に呼び出し、現在位置（navState）を戻る履歴に記録する（戻る・進むによる復元中は無視される）。 */
  remember(): void;
  /** プロジェクトデータが外部（別エディタ・AI・Git など）で変更されたときに通知を受ける。戻り値の関数で購読解除する。 */
  onDataChanged(listener: (name: string) => void): () => void;
  /** プロジェクト構成（ファイル一覧・キャスト・素材一覧）が変更されたときに通知を受ける。戻り値の関数で購読解除する。 */
  onProjectChanged(listener: () => void): () => void;
  /**
   * 同一プラグインの開発サーバー側エンドポイント（"./studio-server"、../server-plugin.ts）を呼び出し、JSON レスポンスを返す（204 の場合は undefined）。
   * path は "/status" のようにプラグイン名以降のパス。body 指定時のデフォルトメソッドは POST（JSON 送信）、未指定時は GET。
   * エラー応答時は status プロパティを持つ Error を投げる。
   */
  server<T = unknown>(path: string, init?: StudioServerInit): Promise<T>;
  /**
   * 開発サーバー側のストリーミングエンドポイント（非同期イテレータを返すルート）を呼び出し、チャンクを順次受け取る。
   * ループを break するか signal を abort するとサーバー側の req.signal も中断される。途中で失敗した場合は status プロパティ付きの Error を投げる。
   * ```ts
   * for await (const ev of ctx.stream<AiEvent>("/run", { body: { prompt } })) show(ev);
   * ```
   */
  stream<T = unknown>(path: string, init?: StudioServerInit): AsyncIterable<T>;
  /** シナリオタブの編集状態（開いているシナリオ・カーソル位置・選択範囲）および本文の読み書きインターフェース。 */
  readonly script: StudioScript;
  /** Studio プラグイン API バージョン（STUDIO_PLUGIN_API_VERSION。未対応の古い Studio では undefined）。 */
  readonly apiVersion?: number;
  /** Studio の UI 表示言語（API バージョン 3 以降。それより古い Studio では undefined）。 */
  readonly language?: "ja" | "en";
  /**
   * プロジェクト内のプラグイン画面（views。トップバー配置・プラグインタブ配置のいずれも可）を開く（API バージョン 7 以降。古い Studio では undefined）。
   * state を渡すと遷移後に対象画面の restoreNav へ引き渡される。遷移前の位置は戻る履歴に記録される。該当画面がなければ false（組み込み画面は対象外）。
   */
  openView?(id: string, state?: unknown): boolean;
}

/** シナリオタブ上のエディタ操作インターフェース。行番号（line）は 1 始まり、行内オフセット（ch）は 0 始まり。 */
export interface StudioScript {
  /** 現在開いているシナリオファイルとカーソル行・選択範囲を返す（未オープン時は null）。 */
  current(): ScriptPosition | null;
  /** 現在開いているシナリオの編集中テキスト（未保存の変更を含む）を返す（未オープン時は null）。 */
  text(): string | null;
  /** 指定シナリオ（拡張子なし）を読み取る。現在開いているファイルなら編集中の本文、存在しなければ null。 */
  read(file: string): Promise<{ file: string; text: string } | null>;
  /**
   * 現在開いているシナリオの行を一括置換する（1 回の Undo 単位にまとまり、その後自動保存される）。
   * いずれかの行が expect と一致しない場合（ユーザーが途中で編集した場合）は何も変更せず changed を返す。
   * 開いていないシナリオを書き換える場合は開発サーバー側の ctx.writeScript を使用する。
   */
  apply(edits: ScriptEdit[]): ScriptApplyResult;
  /** 開いているシナリオの切り替え・カーソル移動・選択範囲変更時に呼ばれる（タイピング入力中は発火しない）。戻り値の関数で購読解除する。 */
  onChange(listener: () => void): () => void;
}

export interface ScriptPosition {
  file: string;
  line: number;
  /** 選択範囲（未選択時は null）。 */
  selection: { from: { line: number; ch: number }; to: { line: number; ch: number }; text: string } | null;
  /** 読み取り専用かどうか（インポート直後で編集ロック中のシナリオなど）。 */
  readOnly: boolean;
}

/**
 * シナリオ行の編集指示。from〜to 行（両端を含む）を text に置き換える。text は改行を含められ、null なら対象行を削除する。
 * to に from - 1 を指定すると from 行の直前に text を挿入する（from が行数 + 1 なら末尾追記）。
 * expect には置換前の from〜to 行の文字列（改行結合、挿入時は ""）を指定する。
 */
export interface ScriptEdit {
  file: string;
  from: number;
  to: number;
  expect: string;
  text: string | null;
}

export type ScriptApplyResult =
  | { ok: true }
  /** not-open: 対象シナリオが開かれていない／readonly: 読み取り専用／changed: 行内容が expect と不一致／invalid: 行範囲が不正または重複。index は失敗した編集の添字。 */
  | { ok: false; reason: "not-open" | "readonly" | "changed" | "invalid"; index?: number };

export interface StudioServerInit {
  /** HTTP メソッド（省略時は body があれば POST、なければ GET）。 */
  method?: string;
  /** JSON シリアライズして送信するリクエストボディ。 */
  body?: unknown;
  signal?: AbortSignal;
}

export interface StudioProject {
  id: string;
  title: string;
  screen: { width: number; height: number };
  files: FileInfo[];
  cast: Cast;
  assets: AssetIndex;
}

/** 型推論用のヘルパー（引数をそのまま返す）。 */
export function defineStudioPlugin(plugin: StudioPlugin): StudioPlugin {
  return plugin;
}

// プラグイン SDK（@liminalia/sdk/studio）から呼ばれる UI コンポーネント実装をホストへ登録する
import { provide as provideToSdk } from "@liminalia/sdk/host";
import { askConfirm as askConfirmForSdk, askText as askTextForSdk, assetField as assetFieldForSdk, splitter as splitterForSdk, Splitter as SplitterForSdk } from "./plugin/api.ts";
import { dataDocument as dataDocumentForSdk, mergeJson as mergeJsonForSdk } from "./plugin/data.ts";
provideToSdk("studio", { splitter: splitterForSdk, Splitter: SplitterForSdk, dataDocument: dataDocumentForSdk, mergeJson: mergeJsonForSdk, assetField: assetFieldForSdk, askConfirm: askConfirmForSdk, askText: askTextForSdk });
