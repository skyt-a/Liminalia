import type { Cast, DataDeclaration, Diagnostic, Registry, Script } from "@liminalia/lang";
import type { Value } from "@liminalia/runtime";
import type { CommandDefinition } from "./command.ts";

/**
 * プラグインが追加するカスタム式関数（CommandPlugin.functions）。シナリオの式（@if、@set、{...}、条件式）から `関数名(引数...)` として呼び出せる。
 * 引数は評価済み値のディープコピーで渡され（書き換えてもシナリオ変数は変化しない）、戻り値にはプリミティブ・配列・プレーンオブジェクトを返せる。
 * 乱数には env.random() を使用する（ゲームの乱数シードに従うためロード後も結果が再現される）。副作用を持たない純粋な同期関数として実装する。
 */
export interface PluginFunction {
  /** 受け取る引数の個数（単一数値なら固定個数、[最小, 最大] なら範囲指定で最大値には Infinity も指定可）。lim check とランタイムの両方で検証する。 */
  args: number | readonly [min: number, max: number];
  /** 関数の説明（lim reference の式関数一覧に出力される）。 */
  doc: string;
  docEn?: string;
  /** 呼び出し書式の例（例: `rank(game.score)`。省略時は `関数名()`）。 */
  usage?: readonly string[];
  run(args: Value[], env: { random(): number }): Value;
}

/**
 * プラグインのコマンド・静的検証エントリ（Node.js 環境でも読み込み可能な "./commands" の default export）。
 * 構文チェック、ヘッドレス実行、ビルド処理、およびプレイヤーランタイムから読み込まれる。
 * 画面描画やシステム画面の拡張は同一パッケージの "./web"（@liminalia/web の WebPlugin）に実装し、
 * TyranoScript（.ks）からのインポート定義は "./import"（@liminalia/ks-import の TyranoImportProfile、ビルド成果物には非同梱）に分離する。
 */
export interface CommandPlugin {
  name: string;
  commands: readonly CommandDefinition[];
  /**
   * プロジェクト全体を検証して診断を返すフック（lim check、lim build、Studio のチェックから呼ばれる。保存時にも実行されるため軽量な同期関数にする）。
   * Studio では「プラグイン」カテゴリに表示され、例外が発生してもチェック全体は中断せずプラグイン診断として報告される。
   */
  check?(project: PluginCheckProject): readonly PluginDiagnostic[];
  /**
   * プロジェクトデータ（paths.data 配下の .json）のスキーマ宣言（@liminalia/sdk の d で記述）。この宣言に基づき、lim check と Studio が型・アセット・
   * キャスト・ジャンプ先・式を検証し、データ内フラグとシナリオの @set を照合し、Studio が自動編集フォームを生成し、リネーム時にデータ内参照も更新する。
   * また、d.asset(..., { cg: true }) が付いた画像は未到達 CG チェックの解放対象に含まれる。
   */
  data?: readonly DataDeclaration[];
  /**
   * このプラグインのコマンドが値を代入する変数名一覧（例: "game.x"、末尾を ".*" にすると配下の全変数 "game.archive.*" など）。
   * 未代入のまま参照される変数を誤記候補（unset-variable）として警告するため、ctx.runtime.setVariable 等で動的に書き込む変数をここに宣言する。
   */
  variables?: readonly string[];
  /**
   * シナリオの式から呼び出せるカスタム関数マップ（関数名 → 定義。登録すると lim check で unknown-function にならない）。
   * 組み込み関数と同名は使用できない（plugin-function-clash 警告が出て組み込み関数が優先される）。
   */
  functions?: Readonly<Record<string, PluginFunction>>;
  /**
   * このプラグインが対象とするプラグイン API バージョン（PLUGIN_API_VERSION）。実行中エンジンのバージョンより新しい場合は、
   * lim check と Studio が plugin-api-version 診断を返す。未指定時はチェックしない。
   */
  apiVersion?: number;
}

/** CommandPlugin.check に渡されるプロジェクト参照インターフェース。 */
export interface PluginCheckProject {
  /** プロジェクトルートのパス。 */
  root: string;
  /** liminalia.json の設定内容。 */
  config: Readonly<Record<string, unknown>>;
  /** シナリオ名（拡張子なし）→ パース済み AST のマップ。 */
  scripts: ReadonlyMap<string, Script>;
  /** 指定シナリオ（拡張子なし）のソース文字列を取得する。 */
  text(file: string): string;
  cast: Readonly<Cast>;
  speakers: readonly string[];
  /** コマンド仕様レジストリ（組み込み・標準・プラグインの全コマンドを含む）。 */
  registry: Registry;
  /** プロジェクトデータ（paths.data 配下の .json、未存在なら undefined）を読み取る。 */
  data(name: string): unknown;
  /** 指定アセットフォルダ（images、backgrounds など）内に対象ファイルが存在するか判定する。 */
  assetExists(folder: string, path: string): boolean;
  /** プロジェクトデータの生 JSON テキストを取得する（診断の行番号特定用。未提供時は 1 行目として扱う）。 */
  dataText?(name: string): string | undefined;
  /** 診断の file パスに付与するデータフォルダのプロジェクト相対パス（既定 "data"）。 */
  dataFolder?: string;
}

/**
 * CommandPlugin.check が返す診断（file 省略時は "liminalia.json"、line 省略時は 1。英語メッセージは messageEn / hintEn に記述）。
 * fix / fixes に自動修正（行置換、行削除、話者追加、シーン作成）を設定すると、Studio のチェック画面やエディタからワンクリック修正できる。
 */
export type PluginDiagnostic = Pick<Diagnostic, "severity" | "code" | "message"> & Partial<Pick<Diagnostic, "messageEn" | "file" | "line" | "column" | "hint" | "hintEn" | "fix" | "fixes">>;

export function defineCommandPlugin(plugin: CommandPlugin): CommandPlugin {
  return plugin;
}
