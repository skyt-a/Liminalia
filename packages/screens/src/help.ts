import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準操作説明（ヘルプ）画面の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/help/help.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.help）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の help 定義と一致させる。
 * タブバー（tabs / tab）はプロジェクト独自のヘルプページ（ui.help.pages）がある場合のみ表示され（data-if="tabs"）、
 * 先頭タブで操作一覧表（controls / row）、2つ目以降のタブでカスタムページ（page）を body に描画する。
 * データバインディング: tab は label と current（選択中タブなら "true"、aria-pressed に反映）、
 * row は label / keyboard / touch / pad（非対応操作は "—"）、page は title / image（画像 URL）/ text。
 * アクション（data-role）: close（閉じる）、tab 内の page（対象タブへ切り替え）。選択中タブには data-lm-current が付与される。
 */
export const HELP_TEMPLATE = `<template data-part="screen" data-version="1">
<div class="lm-screen lm-help">
  <header class="lm-screen-header">
    <h2 class="lm-screen-title" data-text="help.heading"></h2>
    <nav class="lm-tabs" data-if="tabs" data-list="tabs" data-item="tab"></nav>
    <button class="lm-button lm-close" data-role="close" data-text="close"></button>
  </header>
  <div class="lm-help-body" data-list="body" data-item="controls"></div>
</div>
</template>
<template data-part="tab" data-version="1">
<button class="lm-tab" data-role="page" data-field="label" data-attr-aria-pressed="current"></button>
</template>
<template data-part="controls" data-version="1">
<table class="lm-help-table">
  <thead>
    <tr><th></th><th data-text="help.keyboard"></th><th data-text="help.touch"></th><th data-text="help.pad"></th></tr>
  </thead>
  <tbody data-list="rows" data-item="row"></tbody>
</table>
</template>
<template data-part="row" data-version="1">
<tr><th data-field="label"></th><td data-field="keyboard"></td><td data-field="touch"></td><td data-field="pad"></td></tr>
</template>
<template data-part="page" data-version="1">
<div class="lm-help-page">
  <img data-if="image" data-attr-src="image" alt="" draggable="false">
  <p class="lm-help-text" data-if="text" data-field="text"></p>
</div>
</template>
`;

/** 操作説明画面テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const HELP_SCREEN: StandardScreen = {
  template: HELP_TEMPLATE,
  roles: ["close", "page"],
  fields: ["tabs", "label", "current", "keyboard", "touch", "pad", "title", "image", "text"],
  required: [["close"]],
  replacedBy: ["screens.help", "system"],
};
