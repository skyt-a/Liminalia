import { createContext, type Accessor } from "solid-js";
import type { LayoutLayer } from "../layout-overlay.tsx";
import type { UiConfig, UiThemePreset } from "@liminalia/lang";
import type { LayoutItem, UiReport } from "../../protocol.ts";
import type { Values } from "../model/layout.ts";
import type { Path } from "../game-fields.tsx";
import type { CommandDefaultsModel } from "../command-defaults-view.tsx";

/** 右ペインのライブプレビュー画面種別一覧（タブの表示順）。 */
export const PREVIEWS = ["page", "choice", "title", "menu", "save", "config", "log", "ending", "chapter", "nvl", "splash"] as const;
export type Preview = (typeof PREVIEWS)[number];

/**
 * 左ペインのフォーム描画用スナップショット（リロード・マージ・全リセット・テーマ適用・メニューバーやキー割当更新時に差し替える）。
 * 各入力欄はスナップショットの初期値で非制御描画し、編集中の値はブリッジ側の `ui` に直接書き込んで次回再構築までスナップショットを保つ。
 */
export interface Shown {
  ui: UiConfig;
  themes: readonly UiThemePreset[];
  assets: Record<string, string[]>;
}

/** プレビューランタイムから報告されたステータス情報（プラグインで差し替え済みの画面と、現在無効になっている設定項目）。 */
export interface Marks {
  replaced: UiReport["replaced"];
  ignored: ReadonlyMap<string, boolean>;
}

/** 右ペイン上部ツールバーの状態（プレビュー種別切替とレイアウト編集モード）。 */
export interface Bar {
  /** プレビューを一度でも表示開始したか（初回ロード前は切替タブを非表示にする）。 */
  tabs: boolean;
  preview: Preview;
  layoutOn: boolean;
}

/** レイアウト編集で選択中の要素と座標数値欄の表示データ。 */
export interface LayoutSelection {
  on: boolean;
  item: LayoutItem | null;
  /** 数値欄に表示する座標・サイズ値（ドラッグ中はリアルタイムの暫定値）。 */
  values: Values;
  /** 要素がゲーム画面の領域外へはみ出しているか。 */
  outside: boolean;
}

/** ゲーム設定画面の子コンポーネント群へ Context 経由で渡すコントローラ。 */
export interface GameController {
  shown: Accessor<Shown | null>;
  loading: Accessor<boolean>;
  marks: Accessor<Marks>;
  /** レイアウト編集で現在選択中の要素に連動する設定フィールドパス集合（`data-field` 属性値）。 */
  linked: Accessor<ReadonlySet<string>>;
  bar: Accessor<Bar>;
  layout: Accessor<LayoutSelection>;
  /** 未描画の最新編集分を含む現在の `ui` 設定オブジェクトを返す。 */
  liveUi(): UiConfig | null;
  put(path: Path, value: unknown): void;
  /** 現在の最新 `ui` で左ペインのフォーム全体を再構築する。 */
  render(): void;
  /** セクション見出しに表示する差し替え通知バッジ文字列（該当画面を差し替えているプラグイン名、なければ `null`）。 */
  flagOf(section: string): string | null;
  sectionFocused(p: Preview, target: EventTarget | null): void;
  showPreview(p: Preview): void;
  toggleLayout(): void;
  /** レイアウト編集の数値入力欄から座標・サイズ変更を確定する（`key` はプロパティ名）。 */
  layoutInput(item: LayoutItem, key: string, value: string, input: HTMLInputElement): void;
  layoutLabel(item: LayoutItem): string;
  /** 選択中立ち絵で切り替え可能な立ち位置候補一覧を返す（取得不能時は `null`）。 */
  spritePositions(item: LayoutItem): string[] | null;
  pickPosition(item: LayoutItem, at: string): void;
  openThemes(): void;
  resetAll(): void;
  history: (() => void) | null;
  openScreens: (() => void) | null;
  commandDefaults: CommandDefaultsModel;
  /** プレビュー用 `iframe` 要素をブリッジへ登録する（プレビュー遷移およびレイアウト編集オーバーレイの配置に使用）。 */
  frame(el: HTMLIFrameElement): void;
  /** レイアウト編集オーバーレイ層（編集モード開始時に生成し、終了時は `null`。プレビュー `iframe` の直後に配置）。 */
  layer: Accessor<LayoutLayer | null>;
  form(el: HTMLElement): void;
}

export const GameContext = createContext<GameController>();
