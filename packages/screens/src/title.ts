import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準タイトル画面の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/title/title.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.title）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の title 定義と一致させる。
 * メニュー項目は data-role にアクション名を指定したボタンで、並べ替えや削除により構成を変更できる。
 * 利用不可の項目（おまけ未定義時のおまけ、無効または未読時のフローチャート、ui.help.title 無効時の操作説明、Web 版の終了）はエンジンが自動で除外し、
 * セーブデータ未存在時の「つづきから」は無効化（data-lm-disabled および disabled）される。
 * 背景画像（ui.title.background）、BGM（ui.title.bgm）、レイアウト指定はエンジンがルート要素とステージに適用する。
 * データバインディング: name（現在の言語の作品タイトル）、logo（ui.title.logo の画像 URL）、
 * heading（テキストタイトルの表示有無: ロゴ設定時または ui.title.showName: false の場合は非表示）。
 * アクション（data-role）: start（はじめから）、load（つづきから: ui.title.resume 有効時は最新セーブを直接再開）、
 * resume（ロード画面を開かず最新セーブを再開、セーブなし時は非表示）、extra（おまけ）、flowchart、config、help、exit、
 * および "jump:<ファイル>"（または "<ファイル>#<ラベル>"、指定位置から新規開始する章選択ボタン等）。各操作時に ui.systemVoice.actions の対応ボイスを再生する。
 * また data-if / data-field ではシステム変数を "system.<名前>" で参照でき（真偽値は 1 / 0）、クリア後の章解放（data-if="system.endchap1" 等）に利用できる。
 */
export const TITLE_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="lm-title">
  <h1 class="lm-title-name" data-if="heading" data-field="name"></h1>
  <img class="lm-title-logo" data-if="logo" data-attr-src="logo" data-attr-alt="name">
  <div class="lm-title-menu">
    <button class="lm-title-button" data-role="start" data-text="title.start"></button>
    <button class="lm-title-button" data-role="load" data-text="title.continue"></button>
    <button class="lm-title-button" data-role="extra" data-text="title.extra"></button>
    <button class="lm-title-button" data-role="flowchart" data-text="title.flowchart"></button>
    <button class="lm-title-button" data-role="config" data-text="title.config"></button>
    <button class="lm-title-button" data-role="help" data-text="menu.help"></button>
    <button class="lm-title-button" data-role="exit" data-text="title.exit"></button>
  </div>
</div>
</template>
`;

/** タイトル画面テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const TITLE_SCREEN: StandardScreen = {
  template: TITLE_TEMPLATE,
  roles: ["start", "load", "resume", "extra", "flowchart", "config", "help", "exit"],
  rolePrefixes: ["jump:"],
  fields: ["name", "logo", "heading"],
  required: [["start"]],
  replacedBy: ["title", "system"],
};
