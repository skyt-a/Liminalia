import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準選択肢 UI の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/choice/choice.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.choice）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の choice 定義と一致させる。
 *
 * 外枠（screen）と各選択肢アイテム（option / option-image / option-area）が分離されており、片方のみの差し替えも可能。
 * screen のルート要素はステージ上の選択肢レイヤー（.choices）自体に対応し、表示中はそのクラスと属性をレイヤーへ転写して内部要素を展開する。
 * <template data-list="options"> はラッパー要素を作らず展開されるため、各選択肢ボタンは .choices の直接の子要素になる。
 * 選択肢パーツの使い分け: テキスト選択肢は option、画像選択肢（image=）は option-image（hover= 画像の差し替えはエンジンが内部 img に対して行う）、
 * 透明クリッカブル領域（width= / height= のみ）は option-area。座標・サイズ・cursor・tip はエンジンが要素に付与する。
 * データバインディング: timer（時間制限付き選択肢のミリ秒数、プログレスバーはレイヤーの --choice-time で駆動）、
 * 各選択肢の text（ラベル）、image（画像 URL）、index（1始まりの番号）。
 * アクション（data-role）: choose（該当選択肢を決定、数字キーは選択可能な項目を上から数えて対応）。
 * 状態属性: 既読ルートに data-lm-read（互換クラス is-read）、選択不可項目（locked= または巻き戻し時の非選択枝）に data-lm-disabled（互換クラス is-locked）。
 */
export const CHOICE_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="choices">
  <div class="choice-timer" role="progressbar" data-if="timer"></div>
  <template data-list="options" data-item="option"></template>
</div>
</template>
<template data-part="option" data-version="1">
<button data-role="choose" data-field="text"></button>
</template>
<template data-part="option-image" data-version="1">
<button class="choice-image" data-role="choose"><img data-attr-src="image" data-attr-alt="text" draggable="false"></button>
</template>
<template data-part="option-area" data-version="1">
<button class="choice-area" data-role="choose" data-attr-aria-label="text"></button>
</template>
`;

/** 選択肢テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const CHOICE_SCREEN: StandardScreen = {
  template: CHOICE_TEMPLATE,
  roles: ["choose"],
  fields: ["timer", "text", "image", "index"],
  required: [["choose"]],
  // システム画面一式（system）を丸ごと差し替えても選択肢は標準実装が使われるため replacedBy は screens.choice のみ（ui-probe.ts の SYSTEM_SCREENS）
  replacedBy: ["screens.choice"],
};
