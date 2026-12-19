import { createSignal, type Accessor } from "solid-js";
import type { S } from "../strings.ts";

/** 開閉可能なパネル識別子。 */
export type Panel = "toc" | "right" | "parts" | "stage" | "flow" | "facts" | "filmstrip";
/** パネルヘッダーおよび折りたたみレールを持つパネル名。 */
export type PanelName = keyof typeof S.panelNames;

/** 到達ルート表示の 1 要素（ラベル文字列、中略記号、ルートなし表示、または選択肢行へのジャンプボタン）。 */
export type RoutePart = { kind: "text"; text: string } | { kind: "gap" } | { kind: "none" } | { kind: "link"; file: string; line: number; text: string; title: string; played: boolean };
/** 到達ルート欄の表示モデル（非表示、探索中、または経路表示。count は選択肢ステップ数、note は補足説明）。 */
export type RouteView = { kind: "empty" } | { kind: "loading" } | { kind: "route"; label: string; parts: RoutePart[]; count: number; note: string | null };

/**
 * 編集画面以外で画面右側に AI サイドペインを併設できるサーフェス集合。
 * これらの画面表示中に上部バーの AI ボタンが押された場合は、画面遷移せずその場で右側 AI ペインを開閉する。
 */
export const AI_SIDE_SURFACES: ReadonlySet<string> = new Set(["reviews", "check", "map", "assets", "cast", "screens"]);

/**
 * 現在 AI 対話ペインが画面上に表示されているかを判定する。
 * 編集画面では AI ワイドモードまたは AI ペイン展開時、AI_SIDE_SURFACES の画面では右側 AI タブ展開時に true となる。
 */
export const aiShowing = (s: Pick<ShellState, "surface" | "aiWide" | "rightTab" | "mobile" | "mobilePane">): boolean =>
  s.surface === "desk" ? s.aiWide || (s.mobile ? s.mobilePane === "ai" : s.rightTab === "ai") : AI_SIDE_SURFACES.has(s.surface) && s.rightTab === "ai";

/** UI テーマ設定（自動・ライト・ダーク）。 */
export type Theme = "auto" | "light" | "dark";

/**
 * アプリ外枠シェル（上部バー、編集デスク枠、パネルヘッダー、下部バー、バナー）の状態オブジェクト。
 * 外枠コンポーネント（app/*.tsx）は読み取り専用で購読し、更新は usecase と境界ツールが store.shell.write で行う（手続き型コードからは peek で即時参照する）。
 */
export interface ShellState {
  /** アプリの起動フェーズ（読み込み中、再接続中、ペアリング解除、起動失敗、準備完了）。 */
  phase: "loading" | "reconnecting" | "unpaired" | "failed" | "ready";

  // ---- 上部バー ----
  /** プロジェクトタイトル（上部バー左端のプロジェクトボタンに表示）。 */
  title: string;
  /** プロジェクト表紙画像の URL（未設定時は ""）と、エクスポート用アプリアイコンかどうか（アイコン時は余白なしで収める）。 */
  cover: { image: string; icon: boolean };
  /** ナビゲーション履歴の戻る・進むボタンの有効状態。 */
  canBack: boolean;
  canForward: boolean;
  /** 現在前面に表示しているサーフェス ID（"desk"、"check"、または追加画面タブの ID）。 */
  surface: string;
  /**
   * AI 対話を広く表示するワイドレイアウトか（surface === "desk" 内のレイアウト配分切り替えであり独立サーフェスではない。
   * 他画面へ遷移すると解除され、編集画面に戻った際は通常配分になる）。
   */
  aiWide: boolean;
  /** 「その他の画面」ボタンに表示する未解決レビューコメント件数バッジ（未集計時は title が null）。 */
  reviews: { text: string; hidden: boolean; title: string | null };
  /** 「その他の画面」メニューの手前に配置可能なタブ ID 一覧と、横幅に応じて実際に表示している件数。 */
  moreIds: string[];
  moreShown: number;
  /** 各画面タブのツールチップ文字列（ショートカット表記付き）。 */
  tabTips: Record<string, string>;
  /** 各画面タブの通知バッジ（AI 承認待ち件数や未読完了タスク数など。該当なしは未設定）。 */
  tabBadges: Record<string, string>;
  zoom: number;
  theme: Theme;

  // ---- 上部警告バナー ----
  /** 保存失敗（Studio 開発サーバーへの接続断）の警告バナーを表示するか。 */
  saveBanner: boolean;

  // ---- 編集画面（Desk） ----
  /** 現在折りたたまれているパネル一覧。 */
  closed: Panel[];
  /** 右ペイン下部またはサイドペインの選択タブ（AI 無効時は常に "detail"）。 */
  rightTab: "detail" | "ai" | "stage";
  /** プレビュー拡大中フラグ、分割エディタ表示中フラグ、およびシーン一覧での横断検索結果表示中フラグ。 */
  stageLarge: boolean;
  split: boolean;
  tocSearching: boolean;
  /** エディタヘッダーに表示する現在シーン名（無名区間はファイル名）と現在位置テキスト。 */
  scene: { name: string; title: string | null };
  where: { text: string; title: string | null };
  fold: boolean;
  /** 再インポートの実行中フラグ、結果バナーの非表示フラグ、および検出された問題またはエラー内容。 */
  reimport: { running: boolean; hidden: boolean; problems: { count: number; shown: string[]; report: string } | null; failed: string | null };

  // ---- モバイルタッチ版 ----
  /** モバイルタッチ版レイアウトが有効か（専用上部ヘッダー・下部バー・キーボード補助バーを使用）。 */
  mobile: boolean;
  /** モバイル編集画面で前面表示しているペイン名（非モバイル時は null）と、エディタ上部のミニプレビュー表示フラグ。 */
  mobilePane: string | null;
  miniStage: boolean;
  /** ファイルドラッグ中に画面全体を覆うドロップ受け入れオーバーレイの表示フラグ。 */
  dropCover: boolean;
}

export const initialShell = (): ShellState => ({
  phase: "loading",
  title: "",
  cover: { image: "", icon: false },
  canBack: false,
  canForward: false,
  surface: "desk",
  aiWide: false,
  reviews: { text: "", hidden: true, title: null },
  moreIds: [],
  moreShown: Number.POSITIVE_INFINITY,
  tabTips: {},
  tabBadges: {},
  zoom: 1,
  theme: "auto",
  saveBanner: false,
  closed: [],
  rightTab: "detail",
  stageLarge: false,
  split: false,
  tocSearching: false,
  scene: { name: "", title: null },
  where: { text: "", title: null },
  fold: false,
  reimport: { running: false, hidden: true, problems: null, failed: null },
  mobile: false,
  mobilePane: null,
  miniStage: false,
  dropCover: false,
});

/** 1 階層目のプロパティ等価比較（配列は要素ごと、プレーンオブジェクトは各キーを Object.is で浅く比較する）。 */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * ShellState 用の Signal・浅いイミュータブル更新関数 write・即時参照 peek の組を生成する。
 * write はトップレベルのプロパティが 1 つも変化しなければ Signal を更新せず false を返し、カーソル移動ごとの不要な外枠再描画を防ぐ。
 */
export function createShellState(initial: Partial<ShellState> = {}): [Accessor<ShellState>, (fn: (draft: ShellState) => void) => boolean, () => ShellState] {
  const [get, set] = createSignal<ShellState>({ ...initialShell(), ...initial }, { ownedWrite: true });
  let current = get();
  const write = (fn: (draft: ShellState) => void): boolean => {
    const next = { ...current };
    fn(next);
    if ((Object.keys(next) as (keyof ShellState)[]).every((k) => same(next[k], current[k]))) return false;
    current = next;
    set(next);
    return true;
  };
  return [get, write, () => current];
}
