/** タグの属性マップ。`.ks` 上の値はすべて文字列として渡され、型変換や解釈は各タグハンドラ側で行う。 */
export type Params = Record<string, string>;

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  /** 機械可読な診断コード（例: `"unclosed-tag"`）。 */
  code: string;
  message: string;
  file: string;
  /** 1 始まりの行番号。 */
  line: number;
}

/**
 * `.ks` の字句解析で得られる1件分のタグ／テキスト要素。
 * TyranoScript 本体のパーサ出力（`name` / `pm` / `val` / `line`）と1対1に対応させ、差分テストで直接比較できる構造にしている。
 */
export interface RawCommand {
  /** タグ名。地の文は "text"、ラベルは "label"、`#名前` 行は "chara_ptext"。 */
  name: string;
  pm: Params;
  /** 地の文のテキスト、またはラベルの表示名。通常のタグでは空文字。 */
  val: string;
  /** 1 始まりの行番号。 */
  line: number;
  /** 地の文など、実行時にエンティティ（`&` 式や `%` マクロ引数）を展開しない要素であることを示すフラグ。 */
  entityDisabled?: true;
}

/** ブロック対応やジャンプ先インデックスを解決済みの `.ks` ノード。 */
export interface Command extends RawCommand {
  /**
   * `if` / `elsif` / `else`: 条件が false のときにジャンプする次の分岐（`elsif`、`else`、`endif`）のインデックス。
   * `macro` / `ignore` / `iscript`: 対応する終端タグのインデックス。
   */
  next?: number;
  /** `if` / `elsif` / `else`: 対応する `endif` のインデックス。 */
  end?: number;
  /** `iscript`: `[iscript]`〜`[endscript]` 間のスクリプト本文（改行連結）。 */
  body?: string;
}

export interface ScenarioIR {
  file: string;
  commands: Command[];
  /** ラベル名から `commands` 配列インデックスへのマップ。同名ラベル重複時は先出優先（TyranoScript と同仕様）。 */
  labels: Record<string, number>;
  diagnostics: Diagnostic[];
}

export interface LexOptions {
  /**
   * `Config.tjs` の `KeepSpaceInParameterValue` 設定。
   * `"1"`: クォート内の空白も除去 / `"2"`: 前後の空白をトリム（デフォルト） / `"3"`: 空白をそのまま保持。
   */
  keepSpaceInParameterValue?: "1" | "2" | "3";
}
