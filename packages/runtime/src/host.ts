import type { Diagnostic } from "@liminalia/lang";
import type { RuntimeSnapshot, StageState, VoiceCue } from "./state.ts";
import type { PrefetchItem } from "./prefetch.ts";
import type { Value } from "./value.ts";

export interface TextStyle {
  bold: boolean;
  italic: boolean;
  color: string | null;
  /** 1 文字あたりの文字送り時間（ミリ秒）。null の場合は現在の既定速度を使う。 */
  perChar: number | null;
  /** フォントサイズ（px）。null の場合は既定サイズを使う。 */
  size: number | null;
  /** テキスト背景のハイライト色（マーカー表示）。 */
  mark: string | null;
  /** 文字アニメーション種別（`{fx ...}`: shake / wave / pop / fade / glow）。 */
  fx?: string | null;
  /** 文字アニメーションの強度・速度倍率（`{fx ... strength= speed=}`、未指定時は省略）。 */
  fxStrength?: number;
  fxSpeed?: number;
  /** 傍点の有無（`{dot ...}`）。 */
  emphasis?: boolean;
  /** インライン画像パス（`{img ...}`、images フォルダ基準）。指定時の text は `"\uFFFC"` になり、imageHeight に高さ（px）が入る。 */
  image?: string;
  imageHeight?: number;
}

/** 選択肢の視覚属性（`@choice` 内の各選択肢行に指定された `image=` や `x=` など。未指定項目は省略）。 */
export interface ChoiceLook {
  /** 選択不可（ロック）状態で表示するか（`locked=` が真のとき true）。 */
  locked?: boolean;
  image?: string;
  hover?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** ホバー時のカスタムカーソル画像パスとツールチップ文字列（クリッカブル調査ポイント等で使用）。 */
  cursor?: string;
  tip?: string;
}

/** 同一ページで同時発話する追加話者（PresentEvent `"page"` の `with`）。 */
export interface CoSpeaker {
  speaker: string;
  /** 名前欄に表示する文字列（`@name` や翻訳適用後。speaker と同一なら省略）。 */
  label?: string;
}

/** Host（描画側）へ送出される表示イベント。演出完了時（または wait=false 指定時は即時）に Promise を解決する。 */
export type PresentEvent =
  /**
   * 新規ページの開始。メッセージ枠をクリアして話者名を表示する（地の文は speaker: null）。voice はこのページで再生するボイス（`@voice` / `@voice-auto`）。
   * label は多言語翻訳や表示名上書き後の話者名（表示には label を使い、話者別音量や口パク制御には speaker を使う）。
   * key は行挿入に対して安定したページ識別キー（@liminalia/lang の pageKeys、既読管理用）。
   * with は同時発話する追加話者リスト（複数ボイスの who のうち主話者と異なる話者）。
   */
  | { type: "page"; speaker: string | null; label?: string; at: { file: string; line: number }; key?: string; voice?: VoiceCue; with?: CoSpeaker[]; revealed?: boolean }
  | { type: "text"; text: string; ruby: string | null; style: TextStyle }
  | { type: "br" }
  /**
   * コマンドの実行イベント。stage は状態更新後の StageState で、wait が true なら演出完了まで待機する。
   * - skip: 演出系コマンドに付与される。true ならクリックで演出をスキップ可能、false ならスキップ不可（コマンドの `skip=false`）。非演出系コマンドでは省略。
   * - autoplay: 自動実行時（Host.automated）にコマンドの autoplay ハンドラで即時進行する場合に true。描画側は UI を出さず即座に返す。
   * - interactive: autoplay 対応コマンド（プレイヤー操作待ち UI や動画など）を通常モードで実際に表示させる場合に true（`lim shot` の待機判定等で使用）。
   * - afterPage: ページのクリック送り直後に送出される最初のコマンドに true が付く（描画側はこのタイミングで前ページの名前と本文を消去し枠だけ残す。
   *   ただし ui.message.keepText または `@bg` の `keep-text=true` 指定時は消去しない）。
   */
  | { type: "command"; name: string; args: Record<string, Value>; wait: boolean; stage: StageState; skip?: boolean; autoplay?: boolean; interactive?: boolean; afterPage?: boolean };

export interface Host {
  /** 実時刻を使用するプレイヤー環境で現在時刻とタイムゾーンオフセットを供給する。 */
  clock?(): { ms: number; offsetMinutes: number };
  /** シナリオファイル名（拡張子なし）から `.lim` のソース文字列を読み込んで返す。 */
  loadSource(file: string): Promise<string>;
  /**
   * プロジェクトデータ（paths.data 配下の JSON。name は `.json` 省略可の相対パス）を読み込んで返す（未存在時は undefined）。
   * コマンド実装からは `ctx.data()` 経由で参照される（図鑑や調査マップなどのデータ駆動コマンドが使用）。
   */
  loadData?(name: string): Promise<unknown>;
  /** 表示イベントを処理し、対話コマンドの場合は選択結果（遷移先ラベル等）を返す。 */
  present(event: PresentEvent, signal: AbortSignal): Promise<Value | void>;
  /** スナップショットを現在の画面として適用する。 */
  reconcile?(snapshot: Pick<RuntimeSnapshot, "stage" | "dialogue">, signal: AbortSignal): Promise<void>;
  /** クリック（本文のページ送り）を待機する。 */
  waitClick(signal: AbortSignal): Promise<void>;
  /**
   * 選択肢を提示して選ばれたインデックスを返す（実行中断時は null）。
   * looks は各選択肢の視覚属性（通常テキストボタンは null、画像ボタンや領域指定がある場合のみ配列が渡される）。
   * targets は各選択肢の静的ジャンプ先（`"file"` または `"file#label"`、式指定等で静的に決まらない場合は null）。
   * targets は描画側では使用せず、ヘッドレス経路探索が目標地点に近い選択肢を優先選択するために参照する。
   */
  choose(options: string[], signal: AbortSignal, looks?: (ChoiceLook | null)[], targets?: (string | null)[]): Promise<number | null>;
  /**
   * `@choice` で選択肢が確定した際に呼ばれる通知フック（タイムアウトによる default 選択時も含む。`call=true` の選択肢は対象外）。
   * text は確定した選択肢の表示テキスト（画像専用ボタン等で文言が無い場合は空文字列）、index は選択肢インデックス（バックログ記録用）。
   */
  chosen?(option: { text: string; index: number }): void;
  /**
   * 時間制限付き選択肢（`@choice timeout=`）のカウントダウンを行い、ms ミリ秒経過後に解決する。
   * 描画側はシステムメニュー表示中などにタイマーを一時停止できる。signal abort 時は未解決のまま終了してよい（未実装時は実時間タイマーを使用）。
   */
  countdown?(ms: number, signal: AbortSignal): Promise<void>;
  /**
   * 後続コマンドで使用されるアセットの先読みを要求する（ページ表示ごとに非同期で呼ばれ、完了を待たない）。
   * 同一アセットが繰り返し渡されるため、重複排除は Host 側で行う。
   */
  prefetch?(items: PrefetchItem[]): void;
  onDiagnostic?(diagnostic: Diagnostic): void;
  /** ヘッドレス経路探索で、式評価中に参照されたラベル訪問回数を状態比較キーに含めるための通知フック。 */
  onVisitCountRead?(key: string): void;
  /** Studio の経路探索で、評価した chosen() の引数を記録するための通知。 */
  onChosenRead?(text: string): void;
  /**
   * 自動実行モード（`lim playtest`、`lim shot`、全ルートテスト等の非対話実行）かどうか。
   * true の場合、autoplay を持つ対話コマンドや動画は UI を描画せず autoplay の返値で即座に進行する（HeadlessHost は既定で true）。
   * コマンド実行ごとに参照されるため途中で切り替え可能（`lim shot` は撮影対象位置に到達した時点で false に切り替えて画面を描画させる）。
   */
  readonly automated?: boolean;
}
