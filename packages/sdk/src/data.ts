import type { DataField } from "@liminalia/lang";

/**
 * プロジェクトデータのスキーマ宣言を簡潔に記述するためのビルダーヘルパー。CommandPlugin.data で使用する。
 * ```ts
 * data: [{ file: "stamps.json", title: "スタンプ帳", root: d.map(d.record({ image: d.asset("images", "画像", { cg: true }), memo: d.text("メモ") })) }]
 * ```
 */
type Label = { label?: string; labelEn?: string; doc?: string; docEn?: string; required?: boolean };
const lab = (label?: string | Label): Label => (typeof label === "string" ? { label } : (label ?? {}));

export const d = {
  /** 単一行文字列。suggest は入力候補、translate: true ならプレイヤー向け表示文として lim i18n の翻訳対象に含める（描画時は dataText で翻訳を取得）。 */
  string: (label?: string | Label, o: { suggest?: readonly string[]; translate?: boolean } = {}): DataField => ({ kind: "string", ...lab(label), ...o }),
  /** 複数行テキスト（本文・説明文など）。translate の扱いは string と同じ。 */
  text: (label?: string | Label, o: { translate?: boolean } = {}): DataField => ({ kind: "string", multiline: true, ...lab(label), ...o }),
  number: (label?: string | Label, o: { min?: number; max?: number } = {}): DataField => ({ kind: "number", ...lab(label), ...o }),
  int: (label?: string | Label, o: { min?: number; max?: number } = {}): DataField => ({ kind: "int", ...lab(label), ...o }),
  bool: (label?: string | Label): DataField => ({ kind: "bool", ...lab(label) }),
  enum: (values: readonly string[], label?: string | Label): DataField => ({ kind: "enum", values, ...lab(label) }),
  /**
   * アセット参照。cg: true ならプラグインがこの画像を CG として解放するものとして扱い、未到達 CG チェックの解放対象に含める。
   * also は folder にファイルが無い場合のフォールバック検索先フォルダ一覧（格納フォルダ移行時の後方互換用で、描画側も同じ順で探索する）。
   */
  asset: (folder: string, label?: string | Label, o: { cg?: boolean; also?: readonly string[] } = {}): DataField => ({ kind: "asset", folder, ...lab(label), ...(o.cg ? { cg: true } : {}), ...(o.also?.length ? { also: o.also } : {}) }),
  /** ゲームフラグ名。use にはこのデータ定義を通じてプラグインがフラグを設定する（set）か参照する（read）かを指定する。 */
  flag: (use: "set" | "read", label?: string | Label): DataField => ({ kind: "flag", use, ...lab(label) }),
  /** 条件式フィールド。 */
  expr: (label?: string | Label): DataField => ({ kind: "expr", ...lab(label) }),
  cast: (label?: string | Label): DataField => ({ kind: "cast", ...lab(label) }),
  /** シーン・ジャンプ先参照。base には `#ラベル` 単体指定時の基準シナリオファイルを保持する外側レコードのフィールド名を指定する。 */
  scene: (label?: string | Label, o: { base?: string; bare?: boolean } = {}): DataField => ({ kind: "scene", ...lab(label), ...o }),
  file: (label?: string | Label): DataField => ({ kind: "file", ...lab(label) }),
  /** 同一データファイル内の他エントリ参照（to は対象コレクションへのパス。例: `/entries`）。 */
  ref: (to: string, label?: string | Label): DataField => ({ kind: "ref", to, ...lab(label) }),
  /** 背景画像上の矩形領域。image には背景アセットを保持するフィールド名を指定する。 */
  rect: (label?: string | Label, o: { image?: string } = {}): DataField => ({ kind: "rect", ...lab(label), ...o }),
  /**
   * 画像上の座標点（`{ x, y }`。既定は左上基準の 0〜100%、unit: "px" ならゲーム画面のピクセル座標）。image は背景アセットのフィールド名（`参照欄>アセット欄` で参照先の画像も指定可）。
   * keys を指定すると同一レコード内の 2 フィールド（例: `["x", "y"]`）へ展開して保存する（Studio では画像プレビュー上のクリック・ドラッグで配置可能）。
   */
  point: (label?: string | Label, o: { image?: string; unit?: "percent" | "px"; keys?: readonly [string, string] } = {}): DataField => ({ kind: "point", ...lab(label), ...o }),
  list: (of: DataField, label?: string | Label, o: { sortable?: boolean; key?: string } = {}): DataField => ({ kind: "list", of, ...lab(label), ...o }),
  record: (fields: Record<string, DataField>, label?: string | Label, o: { title?: string } = {}): DataField => ({ kind: "record", fields, ...lab(label), ...o }),
  map: (of: DataField, label?: string | Label): DataField => ({ kind: "map", of, ...lab(label) }),
  json: (label?: string | Label): DataField => ({ kind: "json", ...lab(label) }),
  /** フィールドを必須項目にするラッパー。 */
  required: (f: DataField): DataField => ({ ...f, required: true }),
};

/** プラグインのデータの宣言（同じファイルは後のプラグインが勝つ）。 */
