import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準バックログ（履歴）画面の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/backlog/backlog.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.backlog）。
 * パーツ構造を変更した際は該当パーツの data-version をインクリメントし、クラス名は screen-catalog.ts の backlog 定義（classes / parts）と一致させる。
 * 1ページ分の行は entry パーツ（行単位の部分差し替えも可）で、未読状態では empty パーツを1件表示する。
 * 一覧コンテナ（entries）はオープン時に最下部（最新ページ）へスクロールし、最下部でさらに下へホイール操作すると画面を閉じる（data-autofocus で初期フォーカス）。
 * 検索欄（data-input="search" の <input>）への入力時は話者名または本文に一致する行のみで再描画する（入力中の Esc は検索語クリアのみ）。
 * データバインディング（data-field / data-if / data-attr-*）:
 *   screen: search-label（検索欄の aria-label および placeholder）、count（ヒット件数文字列、未検索時は空）
 *   entry: name（話者名。地の文は空、選択済み選択肢は「選択肢」）、text（ルビ・文字色・改行・インライン画像を含む本文 DOM）、
 *          voice-label（ボイス再生ボタンの aria-label）、jump-title（ジャンプボタンのツールチップ）
 * アクション（data-role）: close（閉じる、Esc・右クリックと同等）、voice（該当行のボイス再生、ボイスなし行では要素ごと除去）、
 * jump（確認後に該当ページへ巻き戻す、ジャンプ不可行では要素ごと除去）。
 * 状態属性（data-lm-*）: entry に choice（選択履歴）、narration（地の文）、hit（検索ヒット行）。
 * 話者名（data-field="name"）には話者カラー、本文にはキャラクター別テキストスタイル（cast.json の text）が自動適用される。
 */
export const BACKLOG_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="lm-screen lm-backlog">
  <header class="lm-screen-header">
    <h2 class="lm-screen-title" data-text="backlog.heading"></h2>
    <span class="lm-log-find">
      <input class="lm-log-search" type="search" data-input="search" data-attr-placeholder="search-label" data-attr-aria-label="search-label">
      <span class="lm-log-count" data-field="count"></span>
    </span>
    <button class="lm-button lm-close" data-role="close" data-text="close"></button>
  </header>
  <div class="lm-log" tabindex="-1" data-list="entries" data-item="entry" data-autofocus></div>
</div>
</template>
<template data-part="entry" data-version="1">
<div class="lm-log-entry">
  <div class="lm-log-speaker">
    <button class="lm-log-voice" data-role="voice" data-attr-title="voice-label" data-attr-aria-label="voice-label">▶</button>
    <span class="lm-log-name" data-field="name"></span>
  </div>
  <div class="lm-log-text" data-field="text"></div>
  <button class="lm-log-jump" data-role="jump" data-attr-title="jump-title" data-text="backlog.jump"></button>
</div>
</template>
<template data-part="empty" data-version="1">
<p class="lm-log-empty" data-text="backlog.empty"></p>
</template>
`;

/** バックログ画面テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const BACKLOG_SCREEN: StandardScreen = {
  template: BACKLOG_TEMPLATE,
  roles: ["close", "voice", "jump"],
  fields: ["search-label", "count", "name", "text", "voice-label", "jump-title"],
  required: [["close"]],
  replacedBy: ["screens.backlog", "system"],
};
