import type { StudioContext } from "../plugin.ts";

/**
 * プラグイン向けに公開する Studio UI コンポーネント API（`@liminalia/studio/plugin` の splitter・Splitter・assetField・askConfirm・askText）。
 * 実体は Studio クライアントの Solid コンポーネント（src/client/*.tsx）にあり、起動時に registerPluginUi で注入される（main.ts）。
 * 型と窓口を純粋な .ts ファイルに分離することで、プラグイン側の型チェック（tsc）で JSX 設定を不要にしている。
 */

export interface SplitterOptions {
  /** スプリッターを配置する親コンテナ要素（position: relative）。 */
  host: HTMLElement;
  /** 可変幅ペインがコンテナの左端か右端か（スプリッターはその内側境界に配置される）。 */
  side: "left" | "right";
  /** ペイン幅を格納する CSS 変数名を返す関数（「拡大」モード等で対象変数が切り替わるペインに対応）。 */
  variable: () => string;
  min: number;
  /** コンテナ幅に対するペインの最大許容幅を計算する。 */
  max: (hostWidth: number) => number;
  /** CSS 変数ごとの幅保存用 localStorage キーを返す。 */
  storageKey: (variable: string) => string;
  /** 幅変更時のコールバック（エディタのレイアウト再計測など）。 */
  onChange?: () => void;
}

/** splitter の戻り値ハンドル（DOM 要素と保存幅の再適用メソッド）。 */
export interface SplitterHandle {
  /** スプリッターの DOM 要素（.splitter。host の末尾に追加される）。 */
  readonly el: HTMLElement;
  /** 保存済みの幅を CSS 変数へ再適用する（「拡大」切替等で対象変数が変わった際にも呼ぶ）。 */
  restore(): void;
}

/**
 * 素材選択フィールドの設定（プラグイン画面用）。プロジェクトの素材一覧（ctx.project.assets）から入力候補を提示し、
 * 画像素材にはサムネイルを添える。一覧に存在しないパスが入力された場合は data-missing 属性で警告しつつ入力値は保持する。
 * 外観は Studio 標準の入力欄と共通で、.plugin-asset-field・.plugin-asset-field-preview でカスタマイズできる。
 */
export interface AssetFieldOptions {
  /** 素材カテゴリフォルダ（backgrounds・characters・image・bgm・sound・video・others など）。 */
  kind: string;
  value?: string;
  /** 値確定時のコールバック（候補選択時・入力確定時）。 */
  onChange?(value: string): void;
  placeholder?: string;
  /** 空値を許可するか（デフォルト true）。 */
  allowEmpty?: boolean;
  /** サムネイルを表示するか（デフォルトは画像カテゴリなら表示）。 */
  preview?: boolean;
  /** アクセシビリティ用のラベル名。 */
  label?: string;
}

export interface AssetField {
  readonly el: HTMLElement;
  readonly value: string;
  set(value: string): void;
  /** 素材候補リストを再読み込みする（プロジェクト更新時に onProjectChanged 経由で自動実行される）。 */
  refresh(): void;
  dispose(): void;
}

/** Studio クライアントから注入される UI 実装インターフェース。 */
export interface PluginUi {
  splitter(options: SplitterOptions, ctx?: StudioContext): SplitterHandle;
  assetField(ctx: Pick<StudioContext, "project" | "assetUrl" | "onProjectChanged">, o: AssetFieldOptions): AssetField;
  askConfirm(message: string, o?: { ok?: string }): Promise<boolean>;
  askText(title: string, o: { ok: string; placeholder?: string; value?: string }): Promise<string | null>;
}

let ui: PluginUi | null = null;

/** Studio クライアントの初期化時に 1 度だけ呼ばれる実装登録関数。 */
export function registerPluginUi(impl: PluginUi): void {
  ui = impl;
}

function use(): PluginUi {
  if (!ui) throw new Error("制作画面のパーツはまだ使えません（プラグインの画面や欄の mount の中で使ってください）");
  return ui;
}

/**
 * ペイン境界をドラッグして幅を変更するスプリッターを生成する（API バージョン 5 以降）。幅は親コンテナの CSS 変数（px）に設定し localStorage へ保存する。ダブルクリックでデフォルト幅に戻る。
 * mount 実行中であれば ctx は省略可能。mount 完了後（await 後やイベントハンドラ内）に生成する場合は ctx を渡す。
 */
export function splitter(options: SplitterOptions, ctx?: StudioContext): SplitterHandle {
  return use().splitter(options, ctx);
}

/** 後方互換用: 旧プラグインは mount 外でもこのクラスを直接インスタンス化できる。 */
export { Splitter } from "./splitter.ts";

/** 素材選択フィールドを生成する（ctx に対応する画面・ペインのオーナー配下で管理される）。 */
export function assetField(ctx: Pick<StudioContext, "project" | "assetUrl" | "onProjectChanged">, o: AssetFieldOptions): AssetField {
  return use().assetField(ctx, o);
}

/** 確認ダイアログ（はい・キャンセル）を表示する。Studio 標準ダイアログと同じ外観・表示言語を使用する。 */
export function askConfirm(message: string, o: { ok?: string } = {}): Promise<boolean> {
  return use().askConfirm(message, o);
}

/** 1 行テキスト入力ダイアログを表示する。 */
export function askText(title: string, o: { ok: string; placeholder?: string; value?: string }): Promise<string | null> {
  return use().askText(title, o);
}
