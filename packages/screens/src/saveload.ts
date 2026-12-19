import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準セーブ・ロード画面の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/saveload/saveload.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.saveload）。
 * セーブ画面とロード画面で同一テンプレートを共有し、ルート要素にエンジンが lm-save または lm-load クラスを付与する。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の saveload 定義と一致させる。
 * 1スロット分は slot パーツ（部分差し替え可）、ページ切り替えタブは page、コピー・移動先選択中の案内バーは banner、
 * メモ編集欄は memo（ツールボタン位置に展開され、Enter 確定・Esc キャンセル・フォーカスアウト確定が自動バインドされる）。
 * データバインディング（data-field / data-if / data-attr-*）:
 *   screen: heading（画面見出し: セーブ／ロード）
 *   page: label（1, 2, ..., A, Q）、current（現在ページなら "true"）、spoken（読み上げ名、オートセーブタブ用）
 *   banner: message（コピー・移動先の選択案内文）
 *   slot: name（No.01 等）、date、chapter、time（プレイ時間）、sub（章名またはプレイ時間の有無）、text（本文冒頭または「空き」）、
 *         memo、thumb（サムネイル URL）、locked（保護中フラグ）、tools（操作ボタン群の表示有無）、protect（保護／保護解除ラベル）
 *   memo: memo（現在のメモ文字列）、placeholder、label（aria-label）
 * アクション（data-role）: close（閉じる）、page（ページ切り替え）、banner の cancel（コピー・移動の中止）、
 * slot の pick（セーブ・ロード・移動先の決定）、memo、protect、copy、move、delete（オートセーブ・クイックセーブでは memo / protect / copy / move を除去）。
 * 状態属性（data-lm-*）: page に current、slot に empty（空スロット）、protected（保護中）、source（コピー・移動元）。
 */
export const SAVELOAD_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="lm-screen lm-saveload">
  <header class="lm-screen-header">
    <h2 class="lm-screen-title" data-field="heading"></h2>
    <nav class="lm-tabs" data-list="pages" data-item="page"></nav>
    <button class="lm-button lm-close" data-role="close" data-text="close"></button>
  </header>
  <template data-list="banner" data-item="banner"></template>
  <div class="lm-slots" data-list="slots" data-item="slot"></div>
</div>
</template>
<template data-part="page" data-version="1">
<button class="lm-tab" data-role="page" data-field="label" data-attr-aria-pressed="current" data-attr-aria-label="spoken"></button>
</template>
<template data-part="banner" data-version="1">
<div class="lm-slot-banner">
  <span data-field="message"></span>
  <button class="lm-button" data-role="cancel" data-sound="select" data-text="saveload.cancel"></button>
</div>
</template>
<template data-part="slot" data-version="1">
<div class="lm-slot-wrap">
  <button class="lm-slot" data-role="pick">
    <div class="lm-slot-thumb"><img data-if="thumb" data-attr-src="thumb" alt="" draggable="false"></div>
    <div class="lm-slot-meta">
      <div class="lm-slot-head">
        <span class="lm-slot-name"><span data-field="name"></span><span class="lm-slot-lock" data-if="locked" data-text="saveload.locked"></span></span>
        <span class="lm-slot-date" data-field="date"></span>
      </div>
      <div class="lm-slot-sub" data-if="sub"><span class="lm-slot-chapter" data-field="chapter"></span><span class="lm-slot-time" data-field="time"></span></div>
      <div class="lm-slot-text" data-field="text"></div>
      <div class="lm-slot-memo" data-if="memo" data-field="memo"></div>
    </div>
  </button>
  <div class="lm-slot-tools" data-if="tools">
    <button class="lm-slot-tool" data-role="memo" data-text="saveload.memo"></button>
    <button class="lm-slot-tool" data-role="protect" data-field="protect"></button>
    <button class="lm-slot-tool" data-role="copy" data-text="saveload.copy"></button>
    <button class="lm-slot-tool" data-role="move" data-text="saveload.move"></button>
    <button class="lm-slot-tool" data-role="delete" data-text="saveload.delete"></button>
  </div>
</div>
</template>
<template data-part="memo" data-version="1">
<input class="lm-slot-memo-input" type="text" maxlength="100" data-attr-value="memo" data-attr-placeholder="placeholder" data-attr-aria-label="label">
</template>
`;

/** セーブ・ロード画面テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const SAVELOAD_SCREEN: StandardScreen = {
  template: SAVELOAD_TEMPLATE,
  roles: ["close", "page", "cancel", "pick", "memo", "protect", "copy", "move", "delete", "mode-save", "mode-load"],
  fields: ["heading", "label", "current", "spoken", "message", "name", "date", "chapter", "time", "sub", "text", "memo", "thumb", "locked", "tools", "protect", "placeholder"],
  required: [["close"], ["pick"]],
  replacedBy: ["screens.saveload", "system"],
};
