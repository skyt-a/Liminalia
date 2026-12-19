import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { AgentCatalogView, AgentTaskView, AiCommentAsk, AiRecipe, AiThingAsk, AiThreadMeta, AssetIndex, ReviewThread } from "../protocol.ts";
import type { SettingsSection } from "./agent-settings-shared.ts";
import type { Api } from "./api.ts";
import type { AiPrefs } from "./model/ai-prefs.ts";
import type { ApplyHow, ProposalTarget } from "./model/consult.ts";
import type { ReportProposalOption } from "./model/report-proposals.ts";
import type { LineEdit } from "./model/line-edits.ts";
import type { ThingAskItem } from "./model/thing-ask.ts";
import { recordLabel } from "./record-text.ts";
import { S } from "./strings.ts";

/**
 * AI 機能の各ビュー（一覧: agents-list.tsx、会話: agents-thread.tsx、入力欄: agents-composer.tsx、右サイドパネル: agents-side.tsx）で
 * 共通利用する型定義とユーティリティ関数。
 */

/** AI リクエストの対象箇所（シーン、単一行、または選択行範囲）。excerpt は入力欄のタグ表示用抜粋テキスト（サーバー送信時は除外）。 */
export type AgentTarget = NonNullable<AgentTaskView["target"]> & { excerpt?: string };

/** 「キャラクターに聞く」機能の対話相手キャラクター情報（ID、表示名、シナリオ上の話者名）。 */
export interface CharacterRef {
  id: string;
  name: string;
  speakers: readonly string[];
}

/** シナリオ内の 1 シーンの範囲情報（対象選択リストおよび右ペインの目次に使用。from / to は 1 始まりの閉区間）。 */
export interface SceneRef {
  file: string;
  label: string;
  from: number;
  to: number;
}

/** Studio 本体から AI モジュールへ注入するホスト機能インターフェース。 */
export interface AgentsSource {
  api: Api;
  /** トースト通知を表示する（action は第 1 ボタン、more は第 2 ボタン。反映完了時の「元に戻す」と「変更履歴」などに使用）。 */
  notify(text: string, action?: { label: string; run(): void; more?: { label: string; run(): void } }): void;
  /** AI 会話画面を前面に表示する。 */
  show(): void;
  /** Studio 設定ダイアログを開く（section 指定時は該当の AI 設定セクションを初期表示）。 */
  openSettings(section?: SettingsSection): void;
  /** ユーザーが現在見ている箇所でインライン進行中のタスクかを判定する（true の場合は画面内トーストとタブバッジ加算を抑止する）。 */
  quiet?(task: AgentTaskView): boolean;
  /** 「AI」タブのバッジ文字列を更新する（承認待ち件数＋非表示中の未読完了件数。空文字で非表示）。 */
  badge(text: string): void;
  /** 現在のエディタカーソル位置または選択行範囲（ファイル名、行範囲、所属シーンラベル）を返す。 */
  cursor(): AgentTarget | null;
  /** 指定ファイルの指定行をエディタで開く。only が true の場合は範囲選択を解除して単一行選択にする（キャラクター提案の表示時用）。 */
  open(file: string, line?: number, only?: boolean): void;
  /** シナリオ原文の言語コード（新規挿入する台詞の引用符・括弧種別の決定に使用）。 */
  scriptLanguage?(): string;
  /** 現在エディタで開いているシナリオファイル名（未オープン時は null、未実装時は cursor() から取得）。カーソル移動では変化しない軽量な参照用。 */
  openFile?(): string | null;
  /** プロジェクトのアセット一覧インデックス（AI 応答内のアセット名をサムネイル付きでクリック可能にするために使用）。 */
  assets(): AssetIndex;
  assetUrl(kind: string, path: string): string;
  /** OS のファイラ（Finder / Explorer）で対象アセットの保存先を開いて選択状態にする（デスクトップ版専用）。 */
  revealAsset?(kind: string, path: string): void;
  /** 提案の作業コピーでテストプレイ画面を開く（プレイヤーの `?play=1&...` クエリを受け取る。省略時は新規ブラウザタブで開く）。 */
  openPlay?(query: URLSearchParams): void;
  /** 未保存のシナリオ編集をディスクへ書き込む（サーバー側がディスク上のファイルを読む相談・反映リクエストの前に実行）。 */
  flush(): Promise<void>;
  /**
   * 相談モードの提案テキストをシナリオの対象行へ適用する。提案生成時の元テキスト（expect）から変更されていなければ書き込み（変更履歴に記録され Undo 可能）、
   * 競合等で書き込めない場合は理由を通知して false を返す。成功時は Undo 関数を含むオブジェクトを返し、トーストから Undo された際は `undone` を呼ぶ。
   */
  applyConsult(edit: LineEdit & { file: string }, how: ApplyHow, undone?: () => void): Promise<false | { undo?: () => Promise<boolean> }>;
  /** 指定したシーン（ラベル行から次のラベル直前行まで）の行範囲を返す。 */
  sceneRange(file: string, label: string): { from: number; to: number } | null;
  /** 全シナリオのシーン一覧を返す（ファイル順、同一ファイル内は出現行順）。 */
  scenes(): SceneRef[];
  /** 指定シナリオファイルの総行数を返す（プレビュー選択要素の行番号の実在確認用。未知のファイルは null）。 */
  lineCount?(file: string): number | null;
  /** 指定シナリオファイルの行配列を返す（エディタで開いているファイルは未保存の編集バッファ内容、取得失敗時は null）。 */
  scriptLines(file: string): Promise<string[] | null>;
  /** 登録済みの話者名一覧（台詞行の判定用）。 */
  speakers(): string[];
  /** 話者名ごとのテーマカラーマップ（`cast.json` の color 設定値）。 */
  speakerColors(): Record<string, string>;
  /** 相談コンテキストに添付する参照資料ファイルパス一覧（共有設定のうち送信有効になっているもの、取得失敗時は空配列）。 */
  references(): Promise<string[]>;
  /** 新しい参照資料ファイルパスを共有設定に追加する（保存失敗時は reject）。 */
  addReference(path: string): Promise<void>;
  /** 入力欄の `@` メンションで参照可能な候補一覧を取得する（取得失敗時は空配列）。 */
  mentions(): Promise<MentionItem[]>;
  /** プロジェクトの現在状態に基づく依頼提案（チェック問題、未解決コメント、TODO、表記ゆれ等。0 件の種別は除外）を取得する。 */
  suggestions(): Promise<ProjectSuggestion[]>;
  /** 直近の相談で使用されたエージェントとオプション設定を取得する（未記録時は null）。 */
  lastConsult(): Promise<{ agent: string; options?: Record<string, string> } | null>;
  rememberConsult(pick: { agent: string; options?: Record<string, string> }): void;
  /** 保存済みの依頼レシピ一覧を共有設定から取得する（取得失敗時は空配列）。 */
  recipes(): Promise<AiRecipe[]>;
  /** 保存済みの依頼レシピ一覧を最新状態から読み直して更新・保存する（他項目の変更を消さず、失敗時は reject）。 */
  saveRecipes(change: (all: AiRecipe[]) => AiRecipe[]): Promise<void>;
  /** AI 設定の初期値（デフォルト選択エージェント、デフォルト承認レベル、通知無効化設定）をローカル設定から取得する。 */
  prefs(): Promise<AiPrefs>;
  /** レビューコメント（`reviews/`）のスレッド一覧（リアクティブ参照用、未読み込み時は空配列）。 */
  reviews(): readonly ReviewThread[];
  /** 指定 ID のレビューコメントを解決済みにする（依頼の全変更反映後に呼び出し、既に解決済みのものは変更しない）。 */
  resolveReviews(ids: readonly string[]): Promise<void>;
  /** 指定 ID のレビューコメントを未解決状態へ戻す（反映を Undo した際に、その反映で自動解決したコメントを戻す用途）。 */
  reopenReviews?(ids: readonly string[]): Promise<void>;
  /** 指定シナリオ（省略時は現在開いているシナリオ）の変更履歴ダイアログを開く（反映完了トーストの「変更履歴」ボタン用）。 */
  openHistory?(file?: string): void;
  /** レビューコメント添付スクリーンショットの表示用 URL を返す（path は `reviews/` からの相対パス）。 */
  reviewShotUrl(path: string): string;
  /** シナリオ画面を前面に切り替える（他画面の右サイドバー AI からインライン差分を確認する際、右サイドバーを開いたまま遷移させる）。 */
  showScript?(): void;
  /** ストーリーマップ画面を開き、右サイドバーに AI ペインを並べて表示する（分割実行プランの担当範囲確認用）。 */
  openMap?(): void;
  /** 素材画面を開く（タスクによるアセット変更の確認・反映用）。 */
  openAssets?(): void;
  /** キャラクター設定画面を開く（提案が `cast.json` を変更した場合の確認用）。 */
  openCast?(): void;
  /**
   * 「画面パーツと CSS」画面を開き、現在選択中の提案のカスタム CSS をプレビューに仮適用して表示する（レビューカードの「CSS で表示」用）。
   */
  showCss?(): void;
  /**
   * 現在前面にある専門画面で選択中の項目（素材画面のアセット、キャラクター画面のキャラクター、画面パーツ画面のパーツ。未選択時は null、リアクティブ）。
   * AI 入力欄の動的追従ターゲットとして使用される。
   */
  thing?(): ThingAskItem | null;
  /** キャラクターの顔アイコン要素を描画する（ターゲットタグ表示用、未提供時は標準アイコンにフォールバック）。 */
  face?(who: string): JSX.Element;
  /** キャラクター ID または話者名に対応するテーマカラーを返す（`cast.json` の color、未設定時は null）。 */
  color?(who: string): string | null;
  /**
   * キャラクター ID または話者名から対話対象の `CharacterRef` を解決する（`cast.json` 未登録または機能無効時は null）。
   */
  character?(who: { id: string } | { speaker: string }): CharacterRef | null;
  /** プロジェクト内の全キャラクター一覧（`cast.json` の定義順。「キャラクターに聞く」の相手選択用）。 */
  characters?(): readonly CharacterRef[];
  /** 指定したシナリオ行範囲のシーンに登場しているキャラクター ID 一覧（話者および表示中の立ち絵から抽出）。 */
  sceneCharacters?(file: string, from: number, to: number): readonly string[];
  /**
   * シナリオエディタの最新カーソル・選択行範囲（別画面を前面に表示している間も直近の位置を保持し、未オープン時は null）。
   * 「キャラクターに聞く」の会話文脈範囲や別箇所への提案適用で使用する。
   */
  caret?(): { file: string; cursor: number; from: number; to?: number } | null;
  /** 現在の画面を維持したまま右サイドバーの AI ペインを開く（「AI」タブ表示中はそのまま）。 */
  showHere?(): void;
  commentAsks(): Promise<Record<string, AiCommentAsk>>;
  /** スレッドとコメントの紐付けデータを最新状態から読み直して更新・保存する（保存失敗時は reject）。 */
  saveCommentAsks(change: (all: Record<string, AiCommentAsk>) => Record<string, AiCommentAsk>): Promise<void>;
  /** アセット・キャラクター・画面パーツ依頼の旧対象名メタデータの取得および更新。 */
  thingAsks(): Promise<Record<string, AiThingAsk>>;
  saveThingAsks(change: (all: Record<string, AiThingAsk>) => Record<string, AiThingAsk>): Promise<void>;
  /** AI スレッド一覧の整理状態（ピン留め・スヌーズ・解決済み・未読・アーカイブ・カスタムタイトル）の取得および更新。 */
  threadMeta?(): Promise<Record<string, AiThreadMeta>>;
  saveThreadMeta?(change: (all: Record<string, AiThreadMeta>) => Record<string, AiThreadMeta>): Promise<void>;
}

/** `@` メンション候補の 1 項目（キャラクター、アセット、シーン、変数）。`insert` はテキスト挿入モード時にプロンプトへ挿入する文字列。 */
export interface MentionItem {
  group: "character" | "asset" | "scene" | "variable";
  label: string;
  insert: string;
  /** 候補右端に表示する補足情報（アセット種別やシーンの行数など）。 */
  note: string;
  /** 画像アセットのサムネイル URL（画像のみ）。 */
  thumb?: string;
  /** シーンの位置情報（タグ行の「@ 対象を追加」から選択した際に固定ターゲットとしてピン留めする）。 */
  scene?: { file: string; label: string };
  /** キャラクターまたはアセットの対象情報（タグ行の「@ 対象を追加」から選択した際に固定ターゲットとしてピン留めする）。 */
  thing?: ThingAskItem;
}

/** プロジェクト状態から自動抽出された依頼提案（件数とプロンプトに添える先頭数件の抜粋リスト）。 */
export interface ProjectSuggestion {
  kind: "import" | "problems" | "unreached" | "comments" | "todos" | "variants";
  count: number;
  items: string[];
  /** インポートレポートのファイル名（`kind` が `"import"` の場合のみ）。 */
  file?: string;
}

/** 開発サーバーから取得した AI 機能の全体状態（有効状態、エージェントカタログ、タスク一覧）。 */
export interface AgentsState {
  enabled: boolean;
  /** シナリオディレクトリのプロジェクト相対パス。 */
  scenario?: string;
  /** プロジェクトの開始位置（並列比較テストプレイ等で対象未指定時のデフォルト開始位置）。 */
  entry?: string;
  reason?: string;
  agents: AgentCatalogView;
  tasks: AgentTaskView[];
}

/** 進行中とみなすタスクステータスの集合（準備中・実行中・承認待ち・品質チェック中）。 */
export const ACTIVE = new Set(["preparing", "running", "waiting", "checking"]);

/** エージェント ID 文字列から識別用の色相（0〜359）を決定論的に算出する。 */
export function hue(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** 匿名比較（マスク）中に使用する中立色相（特定のエージェント色と結びつかない固定値）。 */
export const BLIND_HUE = 260;

/** タスクの実行エージェント表示名を返す（オプション構成ラベルがある場合はエージェント名に併記して区別する）。 */
export function nameOf(t: AgentTaskView): string {
  return t.agent.label ? `${t.agent.name} ${recordLabel(t.agent.label)}` : t.agent.name;
}

/** タスクが匿名比較（マスク）状態のまま（まだ名前表示に切り替えられていない）かを判定する。 */
export const isHidden = (t: Pick<AgentTaskView, "blind" | "group">, revealed: ReadonlySet<string>): boolean => !!t.blind && !revealed.has(t.group);

/**
 * 提案カードの識別表示情報（ラベル記号・一覧タイトル・名前・色相）を返す。
 * エージェント名の表示はすべてこの関数を経由させ、匿名比較（マスク）中は解除されるまでエージェント名と固有色相を伏せる
 * （`letter` はマスク中が「案 1」、解除後は「案 A」形式）。
 */
export function whoOf(t: AgentTaskView, hidden: boolean, index = 0): { letter: string; title: string; name: string; hue: number } {
  const slot = t.slot ?? index;
  if (hidden) {
    const letter = S.agents.pane.blindCase(slot);
    return { letter, title: letter, name: letter, hue: BLIND_HUE };
  }
  const letter = S.agents.hidden(slot);
  return { letter, title: `${letter}　${nameOf(t)}`, name: nameOf(t), hue: hue(t.agent.id) };
}

/** ミリ秒数を人間向けの経過時間テキスト（例: 「12秒」「1分05秒」）に整形する。 */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? S.agents.seconds(s) : S.agents.minutes(Math.floor(s / 60), s % 60);
}

/** ミリ秒数を一覧表示用のストップウォッチ表記（例: 「0:48」「12:40」）に整形する。 */
export function stopwatch(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 進行中のタスクが存在する間のみ 1 秒間隔で更新される現在時刻 Signal（経過時間のライブ表示用）。 */
export const [clock, setClock] = createSignal(Date.now());
let ticking: ReturnType<typeof setInterval> | null = null;
export function keepTicking(on: boolean): void {
  if (on && !ticking) ticking = setInterval(() => setClock(Date.now()), 1000);
  if (!on && ticking) {
    clearInterval(ticking);
    ticking = null;
  }
}

/** ターゲット箇所の短縮テキスト表記（例: `start.lim:12〜30 #rain`）を返す。 */
export function targetText(t: Pick<AgentTarget, "file" | "line" | "to" | "label">): string {
  const lines = t.line ? (t.to && t.to > t.line ? `:${t.line}〜${t.to}` : `:${t.line}`) : "";
  return `${t.file}.lim${lines}${t.label ? ` #${t.label}` : ""}`;
}

/** 「AI」タブ右ペインの表示タブ種別。 */
export type SideTab = "scenario" | "preview" | "plan" | "detail";

/**
 * AI 画面の各ペイン（一覧・会話・入力欄・右ペイン）間で共有する状態参照と操作インターフェース。
 */
export interface AgentsPane {
  src: AgentsSource;
  state(): AgentsState | null;
  /** 匿名比較（マスク）を解除済みのターングループ ID 集合。 */
  revealed(): ReadonlySet<string>;
  reveal(group: string): void;
  /** 現在選択中の提案タスク（未選択時は null）。 */
  current(): AgentTaskView | null;
  selectCase(id: string): void;
  /** タスク一覧とエージェント状態をサーバーから再取得する。 */
  reload(): Promise<void>;
  /** 右ペインを指定タブに切り替えて表示する（狭い画面幅ではドロワーを開く）。 */
  showSide(tab: SideTab): void;
  /** 指定タスクの変更差分をシナリオエディタ上にインライン表示する（`file` 指定時はそのファイルを開く）。 */
  showInline(task: AgentTaskView, file?: string): void;
  /** 指定タスクのエディタ上のインライン差分表示を閉じる。 */
  closeInline(id: string): void;
  /** 指定タスクの変更差分・提案が現在開いているシナリオエディタ上にインライン表示されているかを返す。 */
  inlineShowing(task: AgentTaskView): boolean;
  /** レポート・自由相談の回答から抽出された複数案提案（存在しない場合は null）。 */
  reportProposals(task: AgentTaskView): { target: ProposalTarget; options: ReportProposalOption[] } | null;
  /** レポート複数案提案で現在選択されている案のインデックス（0 始まり）。 */
  reportPick(id: string): number;
  /** レポート複数案提案の選択インデックスを切り替え、シナリオエディタ上のインライン表示を更新する。 */
  pickReportOption(task: AgentTaskView, index: number): void;
  /** 「AI」タブのワイド 3 ペインレイアウトで表示中かどうか。 */
  wide(): boolean;
  /** 現在エディタで開いているシナリオファイル名（未オープン時は null）。 */
  openFile(): string | null;
  /** 指定タスクのアセット変更を素材画面のレビュービューで開く（分割実行プランでは統合結果を持つ親タスクを渡す）。 */
  reviewAssets(task: AgentTaskView): void;
  /** レビューコメント起点の依頼スレッドであれば紐づくコメント情報を返す（一覧 2 行目の件数表示用、該当なしは null）。 */
  commentAsk(thread: string): AiCommentAsk | null;
  /** アセット・キャラクター・画面パーツ起点の依頼スレッドであれば対象情報を返す（見出し・一覧のターゲット表示用、該当なしは null）。 */
  thingAsk(thread: string): AiThingAsk | null;
  /** スレッドの整理メタデータ（ピン留め・スヌーズ・解決済み・未読・アーカイブ・カスタムタイトル）を返す。 */
  threadMeta(thread: string): AiThreadMeta | null;
}

/** ISO 日時文字列を時刻表記（例: `14:02`）に整形する。 */
export function clockText(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** ターゲット箇所の人間向け表示文字列（例: `start.lim 91〜107 行`）を返す。 */
export function rangeText(t: NonNullable<AgentTaskView["target"]>): string {
  if (!t.line) return t.label ? `${t.file}.lim #${t.label}` : `${t.file}.lim`;
  return S.agents.pane.range(t.file, t.line, t.to && t.to > t.line ? t.to : t.line);
}

/** タスクステータスの表示ラベルを返す（ファイル変更のない `ready` タスクは「回答済み」として表示）。 */
export function statusText(t: AgentTaskView): string {
  return t.status === "ready" && t.changes.length === 0 ? S.agents.answered : S.agents.status[t.status]!;
}
