/** Studio 共通の 16px 線画 SVG アイコン定義（`currentColor` でテキスト色に追従）。 */
import type { JSX } from "@solidjs/web";

/** 各アイコン名の SVG パス生成関数（DOM ノードは1箇所にしか配置できないため呼び出しごとに新規生成する）。 */
const GLYPHS = {
  folder: () => <path d="M2 4.5V3h4l1.5 1.5H14v8H2z" />,
  /** 左ペイン（シーン一覧）の開閉。 */
  sidebarLeft: () => <><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M6.5 3v10"/></>,
  /** 右ペイン（プレビュー等）の開閉。 */
  sidebarRight: () => <><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M9.5 3v10"/></>,
  /** パーツ挿入パネルの開閉。 */
  parts: () => <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></>,
  /** 閉じる・削除。 */
  close: () => <path d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5"/>,
  /** セクションの折りたたみ・展開シェブロン（展開時は下向き）。 */
  chevron: () => <path d="M4.5 6.5 8 10l3.5-3.5"/>,
  /** テストプレイ・再生。 */
  play: () => <path d="M4.5 3v10l8.5-5z" fill="currentColor" stroke="none"/>,
  video: () => <><rect x="2" y="4" width="8.5" height="8" rx="1.5"/><path d="m10.5 6.5 3.5-2v7l-3.5-2z"/></>,
  pause: () => <path d="M5.5 3.5v9M10.5 3.5v9" stroke-width="2"/>,
  sound: () => <path d="M2.5 6h2.7L8.5 3v10l-3.3-3H2.5zM10.5 5.5a3.5 3.5 0 0 1 0 5M12 3.5a6 6 0 0 1 0 9"/>,
  soundOff: () => <path d="M2.5 6h2.7L8.5 3v10l-3.3-3H2.5zM10.5 6l3 4M13.5 6l-3 4"/>,
  cursorSync: () => <path d="M3 2.5l2.2 9 2.1-3.2 3.3-1.4zM10 9.5h3.5M11.75 7.75v3.5M9.5 13h4.5"/>,
  pick: () => <path d="M3.5 2.5l9 4.2-3.9 1.3-1.4 3.9z"/>,
  fullscreen: () => <path d="M6 2.5H2.5V6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>,
  fullscreenExit: () => <path d="M2.5 6H6V2.5M13.5 6H10V2.5M13.5 10H10v3.5M2.5 10H6v3.5"/>,
  /** その他メニュー（三点リーダー）。 */
  more: () => <><circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/></>,
  /** 履歴の戻る・進む。 */
  back: () => <path d="M13 8H3.5M7.5 4 3.5 8l4 4"/>,
  forward: () => <path d="M3 8h9.5M8.5 4l4 4-4 4"/>,
  /** 編集（ペン）。 */
  edit: () => <path d="M3 13l.6-2.9 7-7a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7l-7 7z"/>,
  search: () => <><circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/></>,
  plus: () => <path d="M8 3v10M3 8h10"/>,
  /** ロック・権限保護（南京錠）。 */
  lock: () => <path d="M4.5 7.5h7V13h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2"/>,
  /** ターミナル（コマンド実行）。 */
  terminal: () => <path d="M3 3.5h10v9H3zM5.5 7l2 1.5-2 1.5M9 10h2"/>,
  /** 警告アイコン。 */
  warning: () => <path d="M8 2.5l6 10.5H2zM8 6.5v3M8 11.2v.01"/>,
  /** 時計（待機中・履歴・定期実行）。 */
  clock: () => <><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/></>,
  /** テキスト行リスト（メモ）。 */
  lines: () => <path d="M3 4h10M3 8h10M3 12h6"/>,
  /** レビューコメント（吹き出し）。 */
  comment: () => <path d="M3 3h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5L4.5 13.5V11H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/>,
  /** AI 相談・アシスタント（スパークル）。 */
  spark: () => <path d="M7 2.5c.4 2.6 1.4 3.6 4 4-2.6.4-3.6 1.4-4 4-.4-2.6-1.4-3.6-4-4 2.6-.4 3.6-1.4 4-4zM12 10c.2 1.2.8 1.8 2 2-1.2.2-1.8.8-2 2-.2-1.2-.8-1.8-2-2 1.2-.2 1.8-.8 2-2z"/>,
  /** ルビ挿入。 */
  ruby: () => <><path d="M5.5 4.5h5M3 8.5h10M4 12.5h8"/></>,
  /** 傍点挿入。 */
  emphasis: () => <><circle cx="4.5" cy="4.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="8" cy="4.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="11.5" cy="4.5" r="0.9" fill="currentColor" stroke="none"/><path d="M3 8.5h10M4.5 12h7"/></>,
  /** プレビューを別ウィンドウへポップアウトする。 */
  /** プレビューを別ウィンドウへポップアウトする。 */
  popout: () => <><path d="M7 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M9.5 2.5h4v4M13.5 2.5 8 8"/></>,
  /** ポップアウトしたプレビューを右ペインへ戻す。 */
  popin: () => <><path d="M7 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M8 4v4h4M8 8l5.5-5.5"/></>,
  /** テーマ配色（ライト / ダーク / OS 自動連動）。 */
  sun: () => <><circle cx="8" cy="8" r="2.75"/><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05"/></>,
  moon: () => <path d="M13.25 9.75A5.5 5.5 0 0 1 6.25 2.75a5.5 5.5 0 1 0 7 7z"/>,
  themeAuto: () => <><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" stroke="none"/></>,
  note: () => <><path d="M6 12.5V4l7-1.5v8.5"/><circle cx="4.25" cy="12.5" r="1.75"/><circle cx="11.25" cy="11" r="1.75"/></>,
  // 完了・チェックマーク
  check: () => <path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>,
  // ブックマーク（行マーカー）
  bookmark: () => <path d="M4.5 2.5h7v11L8 10.5l-3.5 3z"/>,
  // エディタ分割表示
  split: () => <><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M8 3v10"/></>,
  // スクリーンショット撮影
  camera: () => <><path d="M2.5 5.5a1 1 0 0 1 1-1h2l1-1.5h3l1 1.5h2a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><circle cx="8" cy="8.5" r="2.25"/></>,
  // コピー
  copy: () => <><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></>,
  // 通知ベル（承認待ち等）
  bell: () => <path d="M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3zM6.5 14h3"/>,
  // 設定スライダー
  sliders: () => <><path d="M2.5 5h7M12 5h1.5M2.5 11h2.5M7.5 11h6"/><circle cx="10.75" cy="5" r="1.5"/><circle cx="6.25" cy="11" r="1.5"/></>,
  // ファイル添付（クリップ）
  paperclip: () => <path d="M11.5 5.5 6.3 10.7a1.5 1.5 0 0 0 2.1 2.1l5.2-5.2a3 3 0 0 0-4.2-4.2L4.2 8.6a4.5 4.5 0 0 0 6.4 6.4l4.4-4.4"/>,
  // ファイル・ドキュメント
  file: () => <><path d="M4 2.5h5.5L13 6v7.5H4z"/><path d="M9.5 2.5V6H13"/></>,
  // 対象位置へフォーカス（ターゲット）
  target: () => <><circle cx="8" cy="8" r="5"/><circle cx="8" cy="8" r="1.5"/></>,
  // 再読み込み・再実行
  refresh: () => <path d="M13 8a5 5 0 1 1-1.5-3.5M13 3v3h-3"/>,
  // プレビュー・視覚確認（目）
  eye: () => <><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></>,
  // フローチャート
  flow: () => <><rect x="2.5" y="2.5" width="4" height="3.5" rx="1"/><rect x="9.5" y="2.5" width="4" height="3.5" rx="1"/><rect x="6" y="10" width="4" height="3.5" rx="1"/><path d="M4.5 6v2h7V6M8 8v2"/></>,
  // チェック・品質検証（シールド）
  shield: () => <><path d="M8 2.2 13 4.2v3.6c0 3-2.1 5.1-5 6-2.9-.9-5-3-5-6V4.2z"/><path d="m5.8 8.2 1.6 1.6 3-3.2"/></>,
  // キャラクター一覧
  users: () => <><circle cx="6.5" cy="5.5" r="2.2"/><path d="M2.5 13c.4-2.3 2-3.5 4-3.5s3.6 1.2 4 3.5"/><circle cx="11.5" cy="6.2" r="1.5"/><path d="M11.5 9.8c1.3.2 2.2 1.1 2.5 2.7"/></>,
  // 素材（画像・メディア）
  image: () => <><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1.1"/><path d="m3 11.5 3.2-3 2.2 2 1.8-1.6 2.8 2.6"/></>,
  // 変数・コード
  code: () => <path d="M5.5 4.5 2.5 8l3 3.5M10.5 4.5 13.5 8l-3 3.5M9 3.5 7 12.5"/>,
  // プラグイン
  plug: () => <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2"/>,
  // ピン留め
  pin: () => <path d="M9.5 2.5 13.5 6.5 10.5 9.5 10.5 11.5 4.5 5.5 6.5 5.5zM7.5 8.5 3 13"/>,
  // 削除（ゴミ箱）
  trash: () => <><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v3.8M9.2 7v3.8"/></>,
} satisfies Record<string, () => JSX.Element>;

export type IconName = keyof typeof GLYPHS;

/** 指定アイコンの内部 SVG 要素を返す（`ui/icon.tsx` の Solid `Icon` コンポーネントが使用）。 */
export function iconGlyph(name: IconName): JSX.Element {
  return GLYPHS[name]();
}

/** 非リアクティブ DOM 用の `<svg>` 原型キャッシュ（アイコン名ごとに初回のみ生成し、以降は `cloneNode` で複製）。 */
const made = new Map<IconName, SVGSVGElement>();

/** 非リアクティブな DOM 操作箇所向けの `<svg>` 要素を返す（Owner スコープ不要）。 */
export function icon(name: IconName): SVGSVGElement {
  let svg = made.get(name);
  if (!svg) {
    svg = makeIcon(name);
    made.set(name, svg);
  }
  return svg.cloneNode(true) as SVGSVGElement;
}

function makeIcon(name: IconName): SVGSVGElement {
  // `{GLYPHS[name]()}` を JSX 内に直接書くとリアクティブ effect が生成されて Owner が必要になるため、先に変数へ評価してから渡す
  const glyph = GLYPHS[name]();
  // 動的 class 式も effect 化と属性順序変化を招くため、静的な class で生成したあとに classList でアイコン名クラスを追加する
  const svg = (
    <svg class="icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {glyph}
    </svg>
  ) as SVGSVGElement;
  svg.setAttribute("class", `icon icon-${name}`);
  return svg;
}
