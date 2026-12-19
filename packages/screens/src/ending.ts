import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準エンディング表示画面の HTML テンプレート（@title-screen ending= 用、docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/ending/ending.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.ending）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の ending 定義と一致させる
 * （終幕マーク位置の lm-ending-mark-above / lm-ending-mark-none はステージ側に付与される）。
 * 画面全体を覆うボタンをクリック（または Enter / Space / パッド A）するとタイトル画面へ遷移する。
 * データバインディング: name（title= または種別ラベル）、kind（bad 等の種別 ID、data-kind に出力）、
 * kind-label（title= 指定時のみ表示する BAD END 等の種別ラベル）、mark（終幕表記）、proceed（遷移案内文言）、spoken（読み上げ用の結合ラベル）。
 * アクション（data-role）: proceed / close（タイトル画面へ進む、Esc・右クリック・パッド B も同等）。
 */
export const ENDING_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="lm-screen lm-ending" data-attr-data-kind="kind">
  <button class="lm-ending-go" data-role="proceed" data-sound="none" data-attr-aria-label="spoken" data-autofocus>
    <span class="lm-ending-kind" data-if="kind-label" data-field="kind-label"></span>
    <span class="lm-ending-name" data-field="name"></span>
    <span class="lm-ending-rule"></span>
    <span class="lm-ending-mark" data-field="mark"></span>
  </button>
</div>
</template>
`;

/** エンディング画面テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const ENDING_SCREEN: StandardScreen = {
  template: ENDING_TEMPLATE,
  roles: ["proceed", "close"],
  fields: ["name", "kind", "kind-label", "mark", "proceed", "spoken"],
  required: [["proceed", "close"]],
  replacedBy: ["screens.ending", "system"],
};
