import type { StandardScreen } from "@liminalia/lang";

/**
 * 標準コンフィグ画面の HTML テンプレート（docs/design/screen-templates.md）。
 * プロジェクト側で ui/screens/config/config.html にコピーしてカスタマイズできる（liminalia.json の ui.templates.config）。
 * パーツ構造を変更した際は data-version をインクリメントし、クラス名は screen-catalog.ts の config 定義と一致させる。
 *
 * 各設定行は data-setting="設定名"（Settings のキー、プロジェクト独自設定は custom.名前）で紐付け、行の削除や並べ替えで表示項目・順序を変更できる。
 * 現在の環境で利用できない項目（フルスクリーン非対応環境の画面モード、デスクトップ専用設定、プロジェクトで未使用の機能項目）はエンジンが行ごと除去する。
 * 行内のコントロール要素:
 *   <input>                 スライダー（エンジンが type="range" と範囲・刻みを設定。独自設定はテンプレート側に min / max / step を記述）
 *   data-value="値"         選択肢ボタン（クリックでその値に設定し、選択中ボタンに aria-pressed="true" を付与）
 *   data-toggle             ON/OFF スイッチ（role="switch"、aria-checked、data-lm-on を自動更新）
 * タブ切り替え: data-role="page" data-page="名前" のボタンで、data-page 属性にその名前（空白区切りで複数指定可）を含む要素のみ表示する（タブボタンがない場合は全件表示）。
 * データバインディング（data-field / data-if / data-attr-*）:
 *   screen: 各スライダーの現在値表示（textSpeed / autoWait / windowOpacity / textScale / master / bgm / se / voice）、
 *           filter-label（表現フィルタ項目名）、preview（テキスト速度プレビュー領域）、controls（キー・パッド割り当ての表示有無）
 *   option: label、lang（言語選択肢のみ）。言語（languages）・ウィンドウサイズ（sizes）・システムボイス（voices）の選択肢
 *   speaker: label（aria-label 兼用）、volume（音量表示）。キャラクター別ボイス音量行
 *   binding: label、keys（現在のキー／ボタン名）、waiting（入力待機中は "true"、aria-pressed に反映）。キー・ゲームパッド割り当て行
 * アクション（data-role）: close（閉じる）、page（タブ切り替え）、reset（初期設定に戻す）、export / import（セーブデータの書き出し・読み込み）、
 * reset-controls（操作割り当て初期化）、binding 内の change（次の入力キー／ボタンを割り当て、再クリックでキャンセル）。
 */
export const CONFIG_TEMPLATE = `<template data-part="screen" data-version="2">
<div class="lm-screen lm-config">
  <header class="lm-screen-header">
    <h2 class="lm-screen-title" data-text="config.heading"></h2>
    <nav class="lm-tabs">
      <button class="lm-tab" data-role="page" data-page="text" data-text="config.tabs.text"></button>
      <button class="lm-tab" data-role="page" data-page="screen" data-text="config.tabs.screen"></button>
      <button class="lm-tab" data-role="page" data-page="sound" data-text="config.tabs.sound"></button>
      <button class="lm-tab" data-role="page" data-page="controls" data-if="controls" data-text="config.tabs.controls"></button>
    </nav>
    <button class="lm-button lm-close" data-role="close" data-text="close"></button>
  </header>
  <div class="lm-config-rows" data-page="text">
    <div class="lm-config-row" data-setting="textSpeed">
      <span class="lm-config-label" data-text="config.textSpeed"></span>
      <div class="lm-config-control"><span class="lm-config-end" data-text="config.slow"></span><input class="lm-range"><span class="lm-config-end" data-text="config.fast"></span></div>
      <output class="lm-config-value" data-field="textSpeed"></output>
    </div>
    <div class="lm-config-row" data-setting="autoWait">
      <span class="lm-config-label" data-text="config.autoWait"></span>
      <div class="lm-config-control"><span class="lm-config-end" data-text="config.short"></span><input class="lm-range"><span class="lm-config-end" data-text="config.long"></span></div>
      <output class="lm-config-value" data-field="autoWait"></output>
    </div>
    <div class="lm-config-row" data-setting="skipUnread">
      <span class="lm-config-label" data-text="config.skip"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.skipRead"></button>
        <button class="lm-toggle" data-value="true" data-text="config.skipAll"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="skipSpeed">
      <span class="lm-config-label" data-text="config.skipSpeed"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="fast" data-text="config.skipSpeeds.fast"></button>
        <button class="lm-toggle" data-value="fastest" data-text="config.skipSpeeds.fastest"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="autoAfterChoice">
      <span class="lm-config-label" data-text="config.autoAfterChoice"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.afterChoiceStop"></button>
        <button class="lm-toggle" data-value="true" data-text="config.afterChoiceKeep"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="skipAfterChoice">
      <span class="lm-config-label" data-text="config.skipAfterChoice"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.afterChoiceStop"></button>
        <button class="lm-toggle" data-value="true" data-text="config.afterChoiceKeep"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="choiceTimer">
      <span class="lm-config-label" data-text="config.choiceTimer"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="language">
      <span class="lm-config-label" data-text="config.language"></span>
      <div class="lm-config-control lm-segmented" data-list="languages" data-item="option"></div>
      <span class="lm-config-value"></span>
    </div>
  </div>
  <div class="lm-config-rows" data-page="screen">
    <div class="lm-config-row" data-setting="windowOpacity">
      <span class="lm-config-label" data-text="config.windowOpacity"></span>
      <div class="lm-config-control"><span class="lm-config-end" data-text="config.thin"></span><input class="lm-range"><span class="lm-config-end" data-text="config.thick"></span></div>
      <output class="lm-config-value" data-field="windowOpacity"></output>
    </div>
    <div class="lm-config-row" data-setting="textScale">
      <span class="lm-config-label" data-text="config.textScale"></span>
      <div class="lm-config-control"><span class="lm-config-end" data-text="config.small"></span><input class="lm-range"><span class="lm-config-end" data-text="config.large"></span></div>
      <output class="lm-config-value" data-field="textScale"></output>
    </div>
    <div class="lm-config-row" data-setting="font">
      <span class="lm-config-label" data-text="config.font"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="" data-text="config.fonts.work"></button>
        <button class="lm-toggle" data-value="mincho" data-text="config.fonts.mincho"></button>
        <button class="lm-toggle" data-value="gothic" data-text="config.fonts.gothic"></button>
        <button class="lm-toggle" data-value="maru" data-text="config.fonts.maru"></button>
        <button class="lm-toggle" data-value="ud" data-text="config.fonts.ud"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="reduceShake">
      <span class="lm-config-label" data-text="config.shake"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.motionFull"></button>
        <button class="lm-toggle" data-value="true" data-text="config.motionReduced"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="reduceFlash">
      <span class="lm-config-label" data-text="config.flash"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.motionFull"></button>
        <button class="lm-toggle" data-value="true" data-text="config.motionReduced"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="readColor">
      <span class="lm-config-label" data-text="config.readColor"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="off" data-text="config.off"></button>
        <button class="lm-toggle" data-value="on" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="lineSpacing">
      <span class="lm-config-label" data-text="config.lineSpacing"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="100" data-text="config.lineSpacings.100"></button>
        <button class="lm-toggle" data-value="125" data-text="config.lineSpacings.125"></button>
        <button class="lm-toggle" data-value="150" data-text="config.lineSpacings.150"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="textEdge">
      <span class="lm-config-label" data-text="config.textEdge"></span>
      <div class="lm-config-control lm-segmented lm-wrap">
        <button class="lm-toggle" data-value="" data-text="config.textEdges."></button>
        <button class="lm-toggle" data-value="none" data-text="config.textEdges.none"></button>
        <button class="lm-toggle" data-value="shadow" data-text="config.textEdges.shadow"></button>
        <button class="lm-toggle" data-value="edge" data-text="config.textEdges.edge"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="selfVoicing">
      <span class="lm-config-label" data-text="config.selfVoicing"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="highContrast">
      <span class="lm-config-label" data-text="config.highContrast"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="contentFilter">
      <span class="lm-config-label" data-field="filter-label"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="fullscreen">
      <span class="lm-config-label" data-text="config.screen"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.windowed"></button>
        <button class="lm-toggle" data-value="true" data-text="config.fullscreen"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="colorVision">
      <span class="lm-config-label" data-text="config.colorVision"></span>
      <div class="lm-config-control lm-segmented lm-wrap">
        <button class="lm-toggle" data-value="" data-text="config.colorVisions."></button>
        <button class="lm-toggle" data-value="protan" data-text="config.colorVisions.protan"></button>
        <button class="lm-toggle" data-value="deutan" data-text="config.colorVisions.deutan"></button>
        <button class="lm-toggle" data-value="tritan" data-text="config.colorVisions.tritan"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="captions">
      <span class="lm-config-label" data-text="config.captions"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="confirm">
      <span class="lm-config-label" data-text="config.confirm"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="hideCursor">
      <span class="lm-config-label" data-text="config.hideCursor"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="5000" data-text="config.hideCursor5"></button>
        <button class="lm-toggle" data-value="10000" data-text="config.hideCursor10"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="analytics">
      <span class="lm-config-label" data-text="analytics.setting"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="windowScale">
      <span class="lm-config-label" data-text="config.windowSize"></span>
      <div class="lm-config-control lm-segmented lm-wrap" data-list="sizes" data-item="option"></div>
      <span class="lm-config-value"></span>
    </div>
  </div>
  <div class="lm-config-rows" data-page="sound">
    <div class="lm-config-row" data-setting="master">
      <span class="lm-config-label" data-text="config.master"></span>
      <div class="lm-config-control"><span class="lm-config-end">0</span><input class="lm-range"><span class="lm-config-end">100</span></div>
      <output class="lm-config-value" data-field="master"></output>
    </div>
    <div class="lm-config-row" data-setting="mute">
      <span class="lm-config-label" data-text="config.mute"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="false" data-text="config.off"></button>
        <button class="lm-toggle" data-value="true" data-text="config.on"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="bgm">
      <span class="lm-config-label" data-text="config.bgm"></span>
      <div class="lm-config-control"><span class="lm-config-end">0</span><input class="lm-range"><span class="lm-config-end">100</span></div>
      <output class="lm-config-value" data-field="bgm"></output>
    </div>
    <div class="lm-config-row" data-setting="se">
      <span class="lm-config-label" data-text="config.se"></span>
      <div class="lm-config-control"><span class="lm-config-end">0</span><input class="lm-range"><span class="lm-config-end">100</span></div>
      <output class="lm-config-value" data-field="se"></output>
    </div>
    <div class="lm-config-row" data-setting="ambience">
      <span class="lm-config-label" data-text="config.ambience"></span>
      <div class="lm-config-control"><span class="lm-config-end">0</span><input class="lm-range"><span class="lm-config-end">100</span></div>
      <output class="lm-config-value" data-field="ambience"></output>
    </div>
    <div class="lm-config-row" data-setting="voice">
      <span class="lm-config-label" data-text="config.voice"></span>
      <div class="lm-config-control"><span class="lm-config-end">0</span><input class="lm-range"><span class="lm-config-end">100</span></div>
      <output class="lm-config-value" data-field="voice"></output>
    </div>
    <template data-list="speakers" data-item="speaker"></template>
    <div class="lm-config-row" data-setting="voiceStopOnPage">
      <span class="lm-config-label" data-text="config.voiceStop"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="true" data-text="config.voiceStopOn"></button>
        <button class="lm-toggle" data-value="false" data-text="config.voiceStopOff"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="duckBgm">
      <span class="lm-config-label" data-text="config.duck"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="true" data-text="config.duckOn"></button>
        <button class="lm-toggle" data-value="false" data-text="config.duckOff"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="systemVoice">
      <span class="lm-config-label" data-text="config.systemVoice"></span>
      <div class="lm-config-control lm-segmented" data-list="voices" data-item="option"></div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="whenHidden">
      <span class="lm-config-label" data-text="config.whenHidden"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="pause" data-text="config.inactiveActions.pause"></button>
        <button class="lm-toggle" data-value="mute" data-text="config.inactiveActions.mute"></button>
        <button class="lm-toggle" data-value="play" data-text="config.inactiveActions.play"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <div class="lm-config-row" data-setting="whenUnfocused">
      <span class="lm-config-label" data-text="config.whenUnfocused"></span>
      <div class="lm-config-control lm-segmented">
        <button class="lm-toggle" data-value="pause" data-text="config.inactiveActions.pause"></button>
        <button class="lm-toggle" data-value="mute" data-text="config.inactiveActions.mute"></button>
        <button class="lm-toggle" data-value="play" data-text="config.inactiveActions.play"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
  </div>
  <div class="lm-config-rows lm-controls" data-page="controls" data-if="controls">
    <h3 class="lm-config-group" data-text="config.keyboard"></h3>
    <template data-list="keys" data-item="binding"></template>
    <h3 class="lm-config-group" data-text="config.gamepad"></h3>
    <div class="lm-config-row" data-setting="padStyle">
      <span class="lm-config-label" data-text="config.padStyle"></span>
      <div class="lm-config-control lm-segmented lm-wrap">
        <button class="lm-toggle" data-value="" data-text="config.padStyles."></button>
        <button class="lm-toggle" data-value="xbox" data-text="config.padStyles.xbox"></button>
        <button class="lm-toggle" data-value="playstation" data-text="config.padStyles.playstation"></button>
        <button class="lm-toggle" data-value="nintendo" data-text="config.padStyles.nintendo"></button>
      </div>
      <span class="lm-config-value"></span>
    </div>
    <template data-list="buttons" data-item="binding"></template>
    <div class="lm-config-row"><button class="lm-button" data-role="reset-controls" data-text="config.resetControls"></button></div>
  </div>
  <div class="lm-preview" data-page="text screen"><span class="lm-preview-label" data-text="config.preview"></span><div class="lm-preview-text" data-field="preview"></div></div>
  <div class="lm-config-footer">
    <button class="lm-button" data-role="export" data-text="saves.export"></button>
    <button class="lm-button" data-role="import" data-text="saves.import"></button>
    <button class="lm-button" data-role="reset" data-text="config.reset"></button>
  </div>
</div>
</template>
<template data-part="option" data-version="1">
<button class="lm-toggle" data-field="label" data-attr-lang="lang"></button>
</template>
<template data-part="speaker" data-version="1">
<div class="lm-config-row">
  <span class="lm-config-label" data-field="label"></span>
  <div class="lm-config-control"><span class="lm-config-end">0</span><input class="lm-range"><span class="lm-config-end">100</span></div>
  <output class="lm-config-value" data-field="volume"></output>
</div>
</template>
<template data-part="binding" data-version="1">
<div class="lm-config-row">
  <span class="lm-config-label" data-field="label"></span>
  <div class="lm-config-control"><span class="lm-config-keys" data-field="keys"></span></div>
  <button class="lm-toggle" data-role="change" data-text="config.change" data-attr-aria-pressed="waiting"></button>
</div>
</template>
`;

/** コンフィグ画面テンプレートの検証ルール（lim check がプロジェクト側のカスタムテンプレートを検証する際に参照）。 */
export const CONFIG_SCREEN: StandardScreen = {
  template: CONFIG_TEMPLATE,
  roles: ["close", "page", "reset", "export", "import", "reset-controls", "change"],
  fields: ["textSpeed", "autoWait", "windowOpacity", "textScale", "master", "bgm", "se", "ambience", "voice", "filter-label", "preview", "controls", "label", "lang", "volume", "keys", "waiting"],
  required: [["close"]],
  replacedBy: ["screens.config", "system"],
  settings: [
    "textSpeed",
    "autoWait",
    "skipUnread",
    "skipSpeed",
    "autoAfterChoice",
    "skipAfterChoice",
    "choiceTimer",
    "language",
    "windowOpacity",
    "textScale",
    "font",
    "reduceShake",
    "reduceFlash",
    "readColor",
    "lineSpacing",
    "textEdge",
    "selfVoicing",
    "highContrast",
    "contentFilter",
    "fullscreen",
    "colorVision",
    "captions",
    "confirm",
    "hideCursor",
    "analytics",
    "windowScale",
    "master",
    "mute",
    "bgm",
    "se",
    "ambience",
    "voice",
    "voiceStopOnPage",
    "duckBgm",
    "systemVoice",
    "whenHidden",
    "whenUnfocused",
    "padStyle",
  ],
};
