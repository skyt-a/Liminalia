import { createContext, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Cast, CastAppearance, CastEntry, CastModel, CastVariant } from "@liminalia/lang";
import type { CastUsage, FaceCrop } from "../../protocol.ts";
import type { CastState } from "../asset-import.ts";
import type { FilePick } from "../file-pick.ts";
import type { SpritePick } from "../cast-view.ts";
import type { Look } from "../look.tsx";
import type { StudioAssetRef } from "../../plugin.ts";
import type { PluginAssetButton } from "../plugin-asset-actions.ts";
import type { SpeakerLinesSource } from "../speaker-lines.tsx";

/** キャラクター画面内の表示モード一覧（配列順がヘッダー切替ボタンの並び順）。 */
export const MODES = ["manage", "lines", "position"] as const;
export type CharMode = (typeof MODES)[number];

/** キャラクター一覧のソート順（既定は登場回数の多い順、選択値は `localStorage` に保存）。 */
export const SORTS = ["most", "fewest", "nameAsc", "nameDesc"] as const;
export type CharSort = (typeof SORTS)[number];

/** モデルファイル（`"種類 パス"`）ごとの差分パラメータ候補名マップ（解析不能なファイルは `null`）。 */
export type ModelNames = ReadonlyMap<string, Record<string, string[]> | null>;

/**
 * キャラクター画面の描画コンポーネント群が参照するリアクティブ状態。ブリッジ層（`character-view.tsx`）が状態確定ごとに更新する。
 * 開発サーバーから取得する `state` や `usage` は丸ごと差し替えるため、store ではなく Signal で保持する。
 */
export interface CharView {
  state: Accessor<CastState | null>;
  usage: Accessor<CastUsage>;
  /** `image/` フォルダ内の画像一覧（名前欄・メッセージ枠画像の選択用）。 */
  images: Accessor<readonly string[]>;
  /** `characters/` フォルダ内のモデルファイル一覧（Live2D `.model3.json`、Spine `.skel` / `.json`）。 */
  models: Accessor<{ live2d: readonly string[]; spine: readonly string[] }>;
  modelNames: Accessor<ModelNames>;
  who: Accessor<string | null>;
  appearance: Accessor<string | null>;
  variant: Accessor<string | null>;
  /** ヘッダーのモード切替状態（ボタン押下で即座に切り替わる）。 */
  mode: Accessor<CharMode>;
  /** 右ペイン本文の表示モード（データ再読み込み完了後に切り替わる）。 */
  bodyMode: Accessor<CharMode>;
  sort: Accessor<CharSort>;
  /** 「頭のサイズを揃える」の直前状態を取り消し可能なキャラクター ID。 */
  headUndo: Accessor<string | null>;
  /** 左一覧末尾にキャラクター新規追加フォームを表示中か。 */
  adding: Accessor<boolean>;
  /** 顔の切り出し範囲変更時にインクリメントされるリビジョン番号（一覧の顔アイコン再描画トリガー）。 */
  listRev: Accessor<number>;
  /** 位置調整（Caster）の `iframe` をマウント済みか（初回「位置」オープン時にマウントし、以降は破棄しない）。 */
  framed: Accessor<boolean>;
  /** この画面が現在アクティブか（右側の AI サイドパネルはアクティブ中のみマウントする）。 */
  shown: Accessor<boolean>;
}

/** キャラクター画面の編集・操作アクション群。書き込みはすべてブリッジ層の直列キューと ⌘Z 記録を経由する。 */
export interface CharActions {
  /** 指定立ち絵画像に対して表示するプロジェクトプラグインのアクション一覧を返す。 */
  pluginActions(asset: StudioAssetRef): PluginAssetButton[];
  modelThumbnail(name: string): string | undefined;
  setMode(mode: CharMode): void;
  openHistory(): void;
  pickWho(key: string): void;
  setSort(sort: CharSort): void;
  startAdd(): void;
  cancelAdd(): void;
  /** 表示名からキャラクター ID の初期候補を生成する（ID 入力欄のプレースホルダー用）。 */
  suggestId(display: string): string;
  /** キャラクターを追加する。バリデーションエラー時は修正対象フィールド（`"name"` または `"id"`）を返す。 */
  add(display: string, id: string): Promise<"name" | "id" | null>;
  /** `cast.json` を編集して保存する（`mutate` が `false` を返した場合は保存しない）。 */
  save(mutate: (file: { speakers: string[]; cast: Cast }) => boolean | void): Promise<boolean>;
  notify(text: string): void;
  fail(e: unknown): void;
  /** キャラクター ID または話者名を変更し、シナリオ内の参照も一括更新する（`to` は前後空白除去済み）。 */
  rename(kind: "cast" | "speaker", from: string, to: string): Promise<void>;
  note(key: string): string;
  setNote(key: string, text: string): void;
  adjust(pick: Partial<SpritePick>): void;
  lipBlink(variant: string | null): void;
  pickAppearance(name: string): void;
  addAppearance(key: string, entry: CastEntry, raw: string): Promise<void>;
  removeAppearance(key: string, name: string, count: number): Promise<void>;
  pickVariant(name: string): void;
  renameVariant(key: string, app: string, from: string, raw: string): Promise<void>;
  removeVariant(key: string, app: string, name: string): Promise<void>;
  removeCast(key: string, speaker: string | null, lines: number): Promise<void>;
  reveal(key: string): void;
  folderFor(key: string): string;
  /** ファイル選択を開く（デスクトップ版はプロジェクトフォルダ起点のネイティブダイアログ、Web 版は `<input type="file">`）。 */
  chooseFiles(input: HTMLInputElement, pick: FilePick, take: (files: File[]) => Promise<void>): Promise<void>;
  addVariants(key: string, app: string, files: File[]): Promise<void>;
  /** 立ち絵画像を AI へ渡し、命名・配置・位置合わせ・`cast.json` 設定を一括依頼する下書きを開く。 */
  aiImportVariants(key: string, app: string, files: File[]): void;
  /** 既存の立ち絵差分を AI 経由で差し替える依頼の下書きを開く。 */
  aiReplaceVariant(key: string, app: string, name: string, files: File[]): void;
  addFromAssets(key: string, app: string): Promise<void>;
  replaceImage(key: string, app: string, name: string, v: CastVariant, file: File): Promise<void>;
  addFrames(key: string, app: string, name: string, part: "lip" | "blink", files: File[]): Promise<void>;
  openParts(key: string, app: string, variant: string | null): void;
  openHead(key: string, entry: CastEntry): void;
  undoHead(): void;
  /** 立ち絵モデル種別を変更する。前提条件不足で変更しなかった場合は `false` を返す（セレクト表示を元に戻す用）。 */
  setModel(key: string, next: string): boolean;
  setModelFile(key: string, model: CastModel, path: string): void;
  /** 顔の切り出し範囲を保存する（`null` で既定値にリセット）。保存後に一覧アイコンと差分グリッドを再描画する。 */
  storeFace(key: string, crop: FaceCrop | null): Promise<void>;
  /** 差分の画像 URL 配列を返す（パーツ合成の場合は手前のレイヤーから順）。 */
  pictureUrls(a: CastAppearance | undefined, v: CastVariant): string[];
  /** 顔切り出し用の CSS `background` 文字列を生成する（`studio.json` の設定値、なければ既定範囲）。 */
  faceCss(key: string, images: readonly string[], crop?: FaceCrop): string;
  url(path: string, v?: CastVariant): string;
  /** シナリオの指定ファイル・行をエディタで開く（差分の参照箇所ジャンプ用）。 */
  open(file: string, line: number): void;
}

/** 画面ライフサイクル中で不変の依存コンテキスト（props バケツリレーによる不要なリアクティブ購読を避けるため Context で配布）。 */
export interface CharDeps {
  view: CharView;
  act: CharActions;
  look: Look;
  /** 「台詞」モードの検索・一覧状態（キャラクターを切り替えても検索クエリを維持するため画面単位で1つ保持）。 */
  says: SpeakerLinesSource;
  /** 右側の AI サイドパネルおよび「○○に聞く」連携（AI 無効時は `null`）。 */
  ai: { open(): boolean; side(): JSX.Element; /** 選択中キャラクターとの対話入力を右 AI パネルで開く。 */ ask(): void } | null;
  /** 位置調整（Caster）画面の埋め込み URL を返す。 */
  casterSrc(): string;
  /** スクロール位置復元や Caster 連携のため、左一覧と右本文の DOM 要素をブリッジ層へ登録する。 */
  list(el: HTMLElement): void;
  body(el: HTMLElement): void;
  frame(el: HTMLIFrameElement): void;
}

export const CharCtx = createContext<CharDeps>();

/** 指定キャストに対応する台詞の話者名を返す（未登録時は `null`）。 */
export function speakerOf(speakers: readonly string[], key: string, entry: CastEntry): string | null {
  return entry.speaker ?? (speakers.includes(key) ? key : null);
}

/**
 * キャストの発話台詞数を集計する。キャスト自身の話者名に加え、部分一致で紐づく話者名（「高瀬」→「高瀬陽一」など、エディタの顔アイコン解決と同じ規則）の台詞も合算する。
 */
export function saysOf(usage: CastUsage, look: Look, speakers: readonly string[], key: string, entry: CastEntry): number {
  let n = 0;
  for (const [speaker, says] of Object.entries(usage.speakers)) if (speakerOf(speakers, key, entry) === speaker || look.castOf(speaker) === key) n += says;
  return n;
}
