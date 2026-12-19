import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準ポーズメニュー画面の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/menu/menu.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.menu）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の menu 定義と一致させる。
 * 各項目は data-role にシステムアクション名を指定したボタンで、並べ替えや削除によりメニュー構成を変更できる。
 * ボタン内が空なら標準ラベル（menu.save 等、WebPlugin.texts で上書き可）が入り、テキストを記述すればその文言がそのまま使われる。
 * 現在の状態で利用できない操作（Web 版のアプリ終了、ボイスなし行でのボイス再生、回想中のセーブ・ロード等）はエンジンが自動で非表示にする。
 * データバインディング: auto / skip（"true" または "false"、aria-pressed 用）、カスタム画面ボタン（screen-button）の label。
 * アクション（data-role）: SYSTEM_ACTIONS の各操作名、close（閉じる）、screen-button の open（カスタム画面を開く）。パネル外背景のクリックでも閉じる。
 */
export const MENU_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="lm-screen lm-menu">
  <div class="lm-menu-panel">
    <h2 class="lm-screen-title" data-text="menu.heading"></h2>
    <div class="lm-menu-list">
      <button class="lm-button lm-menu-button" data-role="quick-save"></button>
      <button class="lm-button lm-menu-button" data-role="quick-load"></button>
      <button class="lm-button lm-menu-button" data-role="save"></button>
      <button class="lm-button lm-menu-button" data-role="load"></button>
      <button class="lm-button lm-menu-button" data-role="auto" data-attr-aria-pressed="auto"></button>
      <button class="lm-button lm-menu-button" data-role="skip" data-attr-aria-pressed="skip"></button>
      <button class="lm-button lm-menu-button" data-role="prev-choice"></button>
      <button class="lm-button lm-menu-button" data-role="next-choice"></button>
      <button class="lm-button lm-menu-button" data-role="next-unread"></button>
      <button class="lm-button lm-menu-button" data-role="backlog"></button>
      <button class="lm-button lm-menu-button" data-role="replay-voice"></button>
      <button class="lm-button lm-menu-button" data-role="items"></button>
      <button class="lm-button lm-menu-button" data-role="help"></button>
      <button class="lm-button lm-menu-button" data-role="config"></button>
      <button class="lm-button lm-menu-button" data-role="flowchart"></button>
      <button class="lm-button lm-menu-button" data-role="screenshot"></button>
      <button class="lm-button lm-menu-button" data-role="hide"></button>
      <template data-list="screens" data-item="screen-button"></template>
      <button class="lm-button lm-menu-button" data-role="title"></button>
      <button class="lm-button lm-menu-button" data-role="check-update"></button>
      <button class="lm-button lm-menu-button" data-role="exit"></button>
    </div>
    <button class="lm-button lm-primary lm-menu-resume" data-role="close" data-sound="select" data-text="menu.resume" data-autofocus></button>
  </div>
</div>
</template>
<template data-part="screen-button" data-version="1">
<button class="lm-button lm-menu-button" data-role="open" data-field="label"></button>
</template>
`;

/** ポーズメニューテンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const MENU_SCREEN: StandardScreen = {
  template: MENU_TEMPLATE,
  roles: ["quick-save", "quick-load", "save", "load", "auto", "skip", "rollback", "rollforward", "prev-choice", "next-choice", "next-unread", "backlog", "replay-voice", "items", "config", "help", "flowchart", "screenshot", "hide", "title", "exit", "check-update", "fullscreen", "close", "open"],
  fields: ["auto", "skip", "label"],
  // 背景クリックでも閉じられるが、キーボード・ゲームパッド操作用に明示的な close ロール要素を必須とする
  required: [["close"]],
  replacedBy: ["screens.menu", "system"],
};
