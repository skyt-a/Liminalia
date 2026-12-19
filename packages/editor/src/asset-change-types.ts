import type { AssetUse } from "./protocol.ts";

/**
 * 作業コピー内で追加・変更されたアセットの差分・反映 API 型定義（docs/design/ai-mode.md 第 10 章 3「素材の変更」）。
 * アセットはマージできないため、上書き反映時は元のファイルを Studio のごみ箱（.liminalia/trash）へ退避する。
 * ここには型のみを定義し、差分検出は packages/agents/src/assets.ts、反映処理は packages/studio/src/server/agent-assets.ts が担う。
 * 拒否・スキップ理由は定型コードで返し、表示文言は Studio 画面側で生成する。
 */

/** アセットのメディア種別（Studio 画面でのサムネイル・プレビュー表示方式の決定に使用）。 */
export type AssetMedia = "image" | "audio" | "other";

/** アセットとして反映できない理由コード（name: ファイル名不正、type: 非対応拡張子、folder: カテゴリフォルダとファイル形式の不一致、empty: 空ファイル、large: サイズ超過）。 */
export type AssetRefusal = "name" | "type" | "folder" | "empty" | "large";

/** 追加・変更されたアセット 1 件の情報。path はアセットルートからの相対パス（例: "backgrounds/night/cape_dawn.png"）。 */
export interface AssetChange {
  path: string;
  /** アセット種別ディレクトリ名（"backgrounds", "sound" など）。 */
  kind: string;
  name: string;
  /** added: 作業コピー作成後に新規追加、modified: 作業コピー作成時点のアセットを変更。 */
  status: "added" | "modified";
  media: AssetMedia;
  size: number;
  /** 作業コピー内ファイルの更新日時（ミリ秒タイムスタンプ、サムネイルのキャッシュ更新判定用）。 */
  stamp: number;
  /** 画像の幅・高さ（ピクセル単位、取得できた場合のみ）。 */
  width?: number;
  height?: number;
  /** 現在のプロジェクト側に同一パスのアセットが存在する場合のファイル情報（反映時に別名追加か上書きかを選択する）。 */
  existing: { size: number } | null;
  /** 作業コピー作成後にユーザー側でも同一アセットが変更されているか。 */
  authorChanged: boolean;
  /** 作業コピー作成時のスナップショット情報がなく、ファイルサイズのみで比較した不確実な差分判定か。 */
  unsure?: true;
  /** 参照箇所の先頭 1 件と残り件数。プロジェクト側に同名アセットが既存なら現在のプロジェクトでの参照箇所、新規アセットなら提案シナリオ内での参照箇所。 */
  uses: { first: AssetUse; more: number } | null;
  /** 提案シナリオ内での参照箇所（先頭 1 件と残り件数。未使用なら null、未集計なら省略）。 */
  draft?: { first: AssetUse; more: number } | null;
  /** 同一ディレクトリへ別名で追加する場合の未使用ファイル名候補（例: "cape_dusk_2.png"）。 */
  alt: string;
  /** 保存先として選択可能なディレクトリ一覧（同一アセット種別配下のサブディレクトリを含む。例: "backgrounds", "backgrounds/night"）。 */
  folders: string[];
  /** 反映不可の理由コード（存在する場合は反映対象として選択不可）。 */
  refused?: AssetRefusal;
  /** 反映済みの情報。to は反映先の相対パス、overwrote.trash は上書き退避した元ファイルのごみ箱 ID（退避しなかった場合は null）。 */
  adopted?: { to: string; overwrote?: { trash: string | null } };
}

export interface AssetChangeList {
  /** 一覧を受け取った時点のタスク更新日時。 */
  stamp?: string;
  /** 作業コピーのアセットがプロジェクト本体へのシンボリックリンク共有になっていたか（true の場合、変更はすでに本体へ反映済みで個別反映は選択不可）。 */
  linked: boolean;
  /** linked が true の場合にタスク実行後に変更が検知されたアセット一覧（プロジェクトルートからの相対パス）。 */
  touched: string[];
  /** 作業コピー内で削除されていたアセットの件数（反映処理ではプロジェクト側のアセットを削除しない）。 */
  removed: number;
  items: AssetChange[];
  /**
   * 提案シナリオ内でのアセットごとの参照行数（"種別/パス" → 件数）。
   * Studio の素材一覧で現在の参照数と異なるアセットに「案では N か所」と補足表示するために使う（未集計時は省略）。
   */
  draftUses?: Record<string, number>;
}

/** 反映対象アセット 1 件の指定。dest は保存先ディレクトリ（同一種別配下、例: "backgrounds/night"、省略時は元のディレクトリ）、conflict は同名ファイル存在時の扱い（省略時は別名追加）。 */
export interface AssetAdoptItem {
  path: string;
  dest?: string;
  /** "replace-original" は元の保存先で、かつタスク開始後にユーザー側で変更されていない場合のみ上書きする。 */
  conflict?: "rename" | "overwrite" | "replace-original";
}

export interface AssetAdoptRequest {
  /** 選択画面で確認した一覧と同じタスク更新日時。 */
  stamp?: string;
  /** 対象タスク（提案）の ID。 */
  id: string;
  items: AssetAdoptItem[];
  /** アセット反映に続けて提案シナリオ等の変更も一括反映するか（true の場合、別名または別ディレクトリへ保存したアセット参照は提案で変更された行のみ新パスへ書き換える）。 */
  scenario?: boolean;
  /** 上書きされる元アセットをごみ箱へ退避するか（省略時は true、false の場合は退避せず上書き）。 */
  keepOriginals?: boolean;
}

/** 反映をスキップした理由コード（changed: ユーザー側で変更済み、unchanged: 変更一覧に存在しない、adopted: 反映済み、dest: 保存先ディレクトリ不正、read: 作業コピー側の読み込み失敗、write: 書き込み失敗、または AssetRefusal）。 */
export type AssetSkipReason = "changed" | "unchanged" | "adopted" | "dest" | "read" | "write" | AssetRefusal;

export interface AssetAdoptResult {
  /** プロジェクトへ書き込まれたアセット一覧（アセットルートからの相対パス）。 */
  written: string[];
  /** 別名または別ディレクトリに変更して追加されたアセットの対応一覧。 */
  renamed: { from: string; to: string }[];
  /** 上書きされたアセットと退避先のごみ箱 ID（退避しなかった場合は null）。 */
  overwritten: { path: string; trash: string | null }[];
  /** 反映をスキップしたアセットとその理由コードの一覧。 */
  skipped: { path: string; reason: AssetSkipReason }[];
  /** scenario: true を指定した場合のシナリオ等テキスト変更の反映結果。 */
  scenario?: { written: string[]; conflicts: string[]; merged: string[] };
}
