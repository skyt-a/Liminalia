import type { Diagnostic, ParamType } from "@liminalia/lang";
import { SKIP_PARAM } from "./lang.ts";
import type { Args, CommandContext, InteractionDefinition, Value } from "@liminalia/runtime";

/**
 * プラグインのシナリオコマンド定義。この単一の定義から
 * - コマンド仕様（構文チェック、入力補完、リファレンス生成）
 * - ランタイム処理（ステージ状態の更新と描画レイヤーへの通知）
 * の両方を構成する。画面上の描画処理はプラグインの "./web" エントリ（WebPlugin.renderers）が担当する。
 * TyranoScript（.ks）タグからのインポート変換定義はランタイムに含めないよう、ここではなく "./import"（@liminalia/ks-import の TyranoImportProfile.mappings）に記述する。
 */

export interface ParamDefinition {
  type: ParamType;
  /**
   * パラメータの既定値（.lim での記述形式）。対応する TyranoScript（.ks）のタグがある場合は、そのタグでの省略時既定値と揃えておく
   * （インポート時は「.ks 側の指定値が既定値と異なるパラメータ」のみを書き出すため）。
   */
  default?: string;
  required?: boolean;
  /** 指定した別パラメータが同一行に記述されている場合、既定値と同じ値でも省略せず意味を持つものとして扱う（@liminalia/lang の ParamSpec.significantIf）。 */
  significantIf?: string;
  doc: string;
  /** 英語の説明（任意。未指定時は英語 UI でも doc を表示する）。 */
  docEn?: string;
}

export interface CommandDefinition {
  /** .lim 上のコマンド名（@ を除く）。 */
  name: string;
  summary: string;
  /** 英語の要約（任意。未指定時は英語 UI でも summary を表示し、Studio・VS Code の英語 UI や lim reference --lang en で参照される）。 */
  summaryEn?: string;
  positional?: string[];
  /** positional を埋めた後に残った名前なしパラメータ 1 つを受け取るパラメータ名（名前付きでも指定可能。対象なしコマンドの待機時間など）。 */
  bare?: string;
  params: Record<string, ParamDefinition>;
  example: string;
  /**
   * 英語の使用例（任意。未指定時は英語 UI でも example を表示）。使用例に日本語のキャラクター名や表示テキストが含まれる場合に英語版を記述する。
   * Studio・VS Code の英語 UI および lim reference --lang en で参照される。
   */
  exampleEn?: string;
  /**
   * wait パラメータを持たないコマンドで演出完了を待機するか（wait パラメータを持つコマンドはパラメータ側の既定値に従う）。
   * run で実行処理を独自実装するコマンドでも ctx.present の待機有無と一致させる（Studio の演出フロー表示とリファレンスで参照）。
   */
  waits?: boolean;
  /**
   * このコマンドでプレイが終了するか（タイトル画面への帰還やエンディング終了など、後続行へ進まないコマンド）。
   * Studio のフローマップではこのコマンドで終わるシーンを終端ノードとして扱い、次シーンへの矢印を引かない。
   */
  ends?: boolean;
  /**
   * 組み込みコマンドまたは先に読み込まれたプラグイン（標準コマンド @liminalia/std など）の同名コマンドを意図的に上書きする場合に true を指定する。
   * 未指定のまま同名コマンドを定義すると、標準コマンド追加時の名前衝突に気づけるよう lim check と Studio が plugin-replaces-command 警告を出す。
   */
  replaces?: boolean;
  /** Studio のパーツ挿入パネルでのカテゴリ（screen、sprite、sound、motion、flow、system。省略時は「カスタムコマンド」）。 */
  category?: string;
  /** 検索用キーワード（「揺らす」「暗転」など。Studio のパーツ挿入パネル検索や AI のコマンド選択で使用）。 */
  keywords?: string[];
  /** 英語の検索用キーワード（任意。Studio の英語 UI でのパーツ検索用）。 */
  keywordsEn?: string[];
  /**
   * セーブデータに永続化するステージ拡張状態（stage.extra）の更新定義。
   * セーブデータのロード時、描画側は stage.extra から画面状態を復元する。
   */
  interaction?: InteractionDefinition;
  apply?(args: Args, extra: Record<string, Value>): void;
  /** コマンドの実行処理を丸ごと置き換えるフック（結果の変数代入やジャンプ制御など）。 */
  run?(args: Args, ctx: CommandContext): Promise<void>;
  /**
   * 自動テストプレイ（lim playtest、lim shot、全ルートテスト）時の代替実行フック。ヘッドレス実行時、ctx.present は描画側（renderers）の代わりに
   * このフックを呼び、戻り値を描画側の応答として扱う（args は ctx.present に渡された値）。プレイヤー操作を待つ画面（マップ移動、調査、ミニゲーム）や長時間演出のスキップ用に定義する。
   * 戻り値不要なら undefined を返す。ctx.pick / ctx.choose で分岐するコマンドは通常の選択肢と同様に自動選択されるため `autoplay: () => undefined` のみでよく、ミニゲーム結果などの戻り値が必要な場合はその値を返す。
   */
  autoplay?(args: Args, ctx: CommandContext): Value | void | Promise<Value | void>;
  /**
   * このコマンドから遷移し得るジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）を返す静的解析フック。シナリオ単体では分からない遷移先（外部データ参照の分岐など）を
   * Studio のフローマップや到達解析に反映するために使う（ランタイム実行には不使用）。args はシナリオ上の生文字列（位置パラメータも名前で参照可）、data は paths.data の JSON リーダー。
   * leaves を true にすると後続行へフォールスルーせず、いずれかのターゲットへ必ず遷移するものとして扱う。
   */
  targets?(args: Readonly<Record<string, string>>, data: (name: string) => unknown): { targets: string[]; leaves?: boolean };
  /**
   * コマンド行ごとのカスタム検証フック（lim check、lim build、Studio のチェックで各コマンド行に対して呼ばれる）。パラメータの型・必須・アセット存在チェックなど
   * params 仕様で決まる検証はエンジンが行うため、ここではパラメータ間の組み合わせ制約やプロジェクトデータとの整合性チェックを実装する。
   * args はシナリオ上の生文字列（式で記述されたパラメータは含まれない）。診断の file / line 省略時は当該コマンド行が設定される。同期関数で実装し、例外送出時もチェック全体は止まらずプラグイン診断として報告される。
   */
  validate?(args: Readonly<Record<string, string>>, ctx: CommandValidateContext): readonly CommandDiagnostic[] | void;
}

/** コマンド行ごとのカスタム検証フック（CommandDefinition.validate）に渡されるコンテキスト。 */
export interface CommandValidateContext {
  /** シナリオファイル名（拡張子なし）と行番号。 */
  file: string;
  line: number;
  /** プロジェクトデータ（paths.data 配下の .json、未存在なら undefined）を読み取る。 */
  data(name: string): unknown;
  /** 指定アセットフォルダ（images、backgrounds など）内に対象ファイルが存在するか判定する。 */
  assetExists(folder: string, path: string): boolean;
  /** cast.json に定義されたキャスト名か判定する。 */
  isCast(name: string): boolean;
  /** ジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）が存在するか判定する（`#ラベル` は現在のファイル内を検索）。 */
  targetExists(target: string): boolean;
}

/** コマンド検証フック（validate）が返す診断（file / line 省略時は当該行になり、severity・code・message は必須）。 */
export type CommandDiagnostic = Pick<Diagnostic, "severity" | "code" | "message"> & Partial<Pick<Diagnostic, "messageEn" | "file" | "line" | "column" | "hint" | "hintEn" | "fix" | "fixes">>;

const withDefault = (p: ParamDefinition, def: string | undefined): ParamDefinition => (def === undefined ? p : { ...p, default: def });

// パラメータ定義を簡潔に記述するためのビルダーヘルパー
export const t = {
  /** 文字列パラメータ。suggest を指定すると Studio で候補リストから選択できる（自由入力も可）。 */
  string: (doc: string, def?: string, suggest?: readonly string[]): ParamDefinition => {
    const type = suggest ? { kind: "string" as const, suggest } : { kind: "string" as const };
    return def === undefined ? { type, doc } : { type, default: def, doc };
  },
  /**
   * プレイヤーに表示するテキスト（章タイトル、テロップ、ダイアログ文面など）。多言語プロジェクトではシナリオ上のリテラル値が翻訳ファイル（lim i18n）に
   * コマンドテキストとして抽出され、実行時に現在の表示言語の翻訳へ置換される（未翻訳時は原文のまま）。
   */
  text: (doc: string, def?: string): ParamDefinition => {
    const type = { kind: "string" as const, translate: "text" as const };
    return def === undefined ? { type, doc } : { type, default: def, doc };
  },
  /** 人物名（話者名や相手名）。多言語プロジェクトでは翻訳ファイルの speakers に抽出される（実行時の翻訳適用は ctx.runtime.translator?.speaker で行う）。 */
  name: (doc: string, def?: string): ParamDefinition => {
    const type = { kind: "string" as const, translate: "name" as const };
    return def === undefined ? { type, doc } : { type, default: def, doc };
  },
  /** 数値パラメータ。range の min / max を指定すると範囲外の値を lim check が診断し、Studio の入力欄にも範囲制約を設定する。 */
  number: (doc: string, def?: string, range: { min?: number; max?: number } = {}): ParamDefinition => withDefault({ type: { kind: "number", ...range }, doc }, def),
  /** 整数パラメータ。range の扱いは number と同じ。 */
  int: (doc: string, def?: string, range: { min?: number; max?: number } = {}): ParamDefinition => withDefault({ type: { kind: "int", ...range }, doc }, def),
  bool: (doc: string, def: boolean): ParamDefinition => ({ type: { kind: "bool" }, default: String(def), doc }),
  duration: (doc: string, def?: string): ParamDefinition => (def === undefined ? { type: { kind: "duration" }, doc } : { type: { kind: "duration" }, default: def, doc }),
  color: (doc: string, def?: string): ParamDefinition => (def === undefined ? { type: { kind: "color" }, doc } : { type: { kind: "color" }, default: def, doc }),
  enum: (values: string[], doc: string, def?: string): ParamDefinition =>
    def === undefined ? { type: { kind: "enum", values }, doc } : { type: { kind: "enum", values }, default: def, doc },
  /**
   * アセットパスパラメータ。cg: true を指定すると、extra.cg または extra.cgAuto 対象フォルダ内の画像を表示した時点で CG として自動解放する
   * （@bg と同様にシナリオで @cg-unlock を書く必要がなくなり、章末スチル等のカスタム表示コマンドで利用できる）。
   */
  asset: (folder: string, doc: string, o: { cg?: boolean } = {}): ParamDefinition => ({ type: o.cg ? { kind: "asset", folder, cg: true } : { kind: "asset", folder }, doc }),
  required: (p: ParamDefinition): ParamDefinition => ({ ...p, required: true }),
  /** 代入先の変数名（`game.x`、`system.x`、`temp.x`）。コマンド結果を受け取るパラメータ用で、lim check が変数構文の検証と代入済み変数としての記録を行う。 */
  variable: (doc: string, def?: string): ParamDefinition => withDefault({ type: { kind: "variable" }, doc }, def),
  /** ジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）。lim check が実在確認を行い、Studio の入力補完とフローマップの矢印描画に使用する。 */
  target: (doc: string, def?: string): ParamDefinition => withDefault({ type: { kind: "target" }, doc }, def),
  /**
   * キャスト名。lim check が cast.json 上の実在を検証し、Studio が候補一覧を提示する。shown: true を指定すると、既に表示中の立ち絵に対する操作パラメータ
   * （退場、移動、揺れ、漫符表示など）として扱い、Studio の補完でその行時点の表示中キャラを優先表示する（他キャラも候補に残り、構文チェックや実行挙動は変わらない）。
   */
  cast: (doc: string, def?: string, o: { shown?: boolean } = {}): ParamDefinition => withDefault({ type: o.shown ? { kind: "cast", shown: true } : { kind: "cast" }, doc }, def),
  /** 条件式パラメータ。必ず式（`(...)`）で記述し、実行時に評価された真偽値が渡される（@if と同形式）。 */
  condition: (doc: string, def?: string): ParamDefinition => withDefault({ type: { kind: "condition" }, doc }, def),
  /**
   * プロジェクトデータ内のキー参照（file は paths.data の .json 名、path は対象マップまたは配列への `/` 区切りパス。例: `places`、`maps/town/spots`）。
   * オブジェクトならプロパティキー、配列なら各要素の id を有効な名前として lim check が実在確認を行い、Studio が補完候補を提示する。
   */
  dataKey: (file: string, path: string, doc: string, def?: string): ParamDefinition => withDefault({ type: { kind: "string", data: { file, path } }, doc }, def),
  /**
   * 時間のかかる演出をクリック等で末尾までスキップ可能にするパラメータ（skip、既定 true）。
   * Element.animate や ctx.delay は自動で早送り完了するため通常の描画側実装は追加対応不要（独自ループ演出のみ ctx.onFastForward で対応する）。
   */
  skip: (): ParamDefinition => ({ ...SKIP_PARAM }),
};
