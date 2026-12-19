import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準確認ダイアログの HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/confirm/confirm.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.confirm）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の confirm 定義と一致させる。
 * データバインディング（data-field）: message（確認メッセージ）、yes / no（ボタン文言）、kind（確認種別識別子）。
 * 非表示見出し（confirm.heading）を aria-labelledby、確認メッセージを aria-describedby に紐付ける（v2 で非表示見出しを追加）。
 * アクション（data-role）: ok（肯定）、cancel / close（キャンセル、Esc・右クリックと同等）。
 */
export const CONFIRM_TEMPLATE = `<template data-part="screen" data-version="2">
<div class="lm-dialog-backdrop">
  <div class="lm-dialog" role="alertdialog">
    <h2 class="lm-sr-only" data-text="confirm.heading"></h2>
    <p class="lm-dialog-message" data-field="message"></p>
    <div class="lm-dialog-buttons">
      <button class="lm-button" data-role="cancel" data-field="no"></button>
      <button class="lm-button lm-primary" data-role="ok" data-field="yes" data-autofocus></button>
    </div>
  </div>
</div>
</template>
`;

/**
 * 確認ダイアログテンプレートの検証ルール（lim check や Studio のチェック機能がカスタムテンプレート検証時に参照、rules.ts で集約）。
 * バインド項目やロールを追加する場合は描画実装（system/confirm.ts）とここを同時に更新する。
 */
export const CONFIRM_SCREEN: StandardScreen = {
  template: CONFIRM_TEMPLATE,
  roles: ["ok", "cancel", "close"],
  fields: ["message", "yes", "no", "kind"],
  // 肯定ボタン（ok）と、ダイアログを閉じる手段のいずれかが必須
  required: [["ok"], ["close", "cancel", "ok"]],
  // WebPlugin の screens.confirm またはシステム画面一式（system）で差し替え可能（ui-probe.ts の replacedScreens と共通仕様）
  replacedBy: ["screens.confirm", "system"],
};
