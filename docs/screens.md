# 標準の画面の見た目を変える

組み込み画面（タイトル、メッセージウィンドウ、選択肢、セーブ、エンディング画面など）の見た目は、次の 4 段階でカスタマイズできる。上の段階で足りるなら、下の段階は不要。

1. **文言**: 固定テキストをプロジェクトの文言テーブルで差し替える。キーは `packages/screens/src/strings.ts` の `TEXT` 構造（`"ending.mark"` など）に従い、プラグインの `texts` または翻訳ファイル（`lang/<言語>.json`）の `ui` に記述する（[plugins.md](plugins.md) の「標準の画面の文言を替える」、[format.md](design/format.md) 10 章の多言語）
2. **テーマ値**: `liminalia.json` やテーマファイル（`themes/<id>/theme.json`）の `ui` で指定する（型は `@liminalia/lang` の `UiConfig`。[player.md](player.md) の「ゲームの設定」と「テーマ」）。テーマを切り替えると、これらの値がまとめて反映される
3. **CSS**: 各パーツのクラス名や `--lm-*` などの CSS 変数をプロジェクト CSS で上書きする。エンジンの CSS はカスケードレイヤー `liminalia` に収まっているため、詳細度を競わずに上書きできる。ファイルは `liminalia.json` の `ui.css` に並べ、テーマやプラグインの CSS のあとに読み込まれる（[player.md](player.md) の「プロジェクトの CSS」）。Liminalia Studio の「画面パーツとCSS」では、パーツをクリックして 1 行ずつ編集できる
4. **自作の画面**: プラグインの `screens.*` などに DOM 要素を返す関数を渡し、画面を丸ごと実装する（[plugins.md](plugins.md) の「標準の画面の見た目だけを差し替える」）。開閉、入力ブロック、録画通知はエンジン側が担当し、関数内では渡された `api` を呼び出して操作する

以下の表は、画面ごとに 4 段階で変更できる項目の一覧。「—」はその段階に対応していないことを示し、理由を表の下にまとめている。

- **自動生成と検証**: 表は `packages/web/src/system/screen-catalog.ts` から生成し（`npx tsx packages/web/scripts/screen-catalog.ts`）、テストでソースコードと照合する。新しい画面、文言グループ、テーマ値、差し替えフックを追加して一覧に書き忘れるとテストが失敗する
- **パーツ対応表**: 後ろのパーツ表は、画面ごとのセレクタ、テーマ値、CSS 変数の対応表。Studio の「画面パーツとCSS」でプレビュー上のパーツをクリックしたときに表示される編集項目の元になる（[studio.md](studio.md)）。テストでは、値が `liminalia.json` の `ui` に存在すること、`ui-style.ts` が対象変数に割り当てること、CSS がその変数を参照すること、プレビュー画面にパーツが表示されることを検証している
- **CLI と MCP からの取得**: 同じ一覧とパーツ表は `lim shot --screens --json` や MCP の `list_screens` でも取得できる。`lim shot --screen <画面>`（MCP の `screen_shot`）を使うと、サンプルデータ入りの状態で画面を開いて撮影できる（[mcp.md](mcp.md) の「標準の画面を直して確かめる」）

<!-- screen-catalog:start -->
| 画面 | 1 文言キー | 2 テーマ値（ui） | 3 CSS クラスと変数 | 4 差し替えフック |
|---|---|---|---|---|
| クリックで開始 | `gate`、`gateTouch` | — | `.lm-gate` | — |
| 起動ロゴと注意書き | — | `splash` | `.lm-splash`、`.lm-splash-screen`、`.lm-splash-logo-image`、`.lm-splash-block`、`.lm-splash-label`、`.lm-splash-text`、`.lm-splash-rule` | `splash`、`endSplash` |
| 注意書き | `warning.*` | `contentWarning`、`system` | `.lm-warning`、`.lm-warning-panel`、`.lm-warning-text`、`.lm-warning-buttons`、共通変数 | — |
| タイトル | `title.*` | `title.menu`、`title.background`、`title.logo`、`title.showName`、`system.titleBg`、`system.titleButtonBg`、`system.titleShadow` | `.lm-title`、`.lm-title-name`、`.lm-title-logo`、`.lm-title-menu`、`.lm-title-button`、`--lm-title-bg`、`--lm-title-button-bg`、`--lm-title-shadow`、`--lm-title-align`、`--lm-title-direction`、`--lm-title-gap`、`--lm-title-button-width`、共通変数 | `title`、`system` |
| メッセージウィンドウと本文 | — | `message`、`text`、`fonts`、`face` | `.message`、`.text`、`.ch`、`.message-frame`、`--message-bg`、`--message-fg`、`--message-border`、`--message-radius`、`--message-image`、`--message-padding`、`--font`、`--text-size`、`--text-line`、`--text-shadow`、`--read-fg`、`--lm-reveal-animation`、`--lm-reveal-time`、`--lm-reveal-easing` | `extensions.text`、`extensions.dialogue` |
| 名前欄 | — | `name` | `.name`、`.lm-name-custom`、`--name-fg`、`--name-bg`、`--name-size`、`--name-border`、`--name-image`、`--name-font`、`--name-padding`、`--name-rule` | `screens.name` |
| クリック待ちアイコン | — | `glyph` | `.glyph`、`.glyph-shape`、`--glyph-fg`、`--glyph-size`、`--glyph-gap` | `extensions.text.glyph` |
| 選択肢 | `choice.*` | `choice` | `.choices`、`.choice-image`、`.choice-area`、`.choice-timer`、`.is-locked`、`.is-read`、`.lm-choices-custom`、`--choice-width`、`--choice-size`、`--choice-gap`、`--choice-fg`、`--choice-bg`、`--choice-hover-bg`、`--choice-border`、`--choice-image`、`--choice-radius`、`--choice-font` | `screens.choice` |
| クイックメニュー | `menu.*` | `menuBar` | `.lm-menubar`、`--lm-bar-fg`、`--lm-bar-shadow`、`--lm-bar-image`、`--lm-bar-active-image` | `screens.menuBar` |
| オート、スキップ表示 | `menu.auto`、`menu.skip` | `indicator`、`menuBar.color`、`menuBar.shadow` | `.lm-indicator`、`.lm-indicator-mark`、`.lm-indicator-at-top-left`、共通変数 | `screens.indicator` |
| メニュー | `menu.*` | `system` | `.lm-menu`、`.lm-menu-panel`、`.lm-menu-list`、共通変数 | `screens.menu` |
| セーブとロード | `saveload.*`、`saves.*` | `system`、`saveSlots`、`chapterNames` | `.lm-saveload`、`.lm-slots`、`.lm-slot-thumb`、`.lm-slot-name`、`.lm-slot-text`、`.lm-slot-date`、`.lm-slot-tools`、`--lm-thumb-bg`、共通変数 | `screens.saveload` |
| コンフィグ | `config.*`、`saves.*` | `system`、`system.images.sliderThumb`、`defaults`、`settings`、`message.background` | `.lm-config`、`.lm-config-row`、`.lm-config-label`、`.lm-config-control`、`.lm-config-value`、`.lm-preview`、`--lm-slider-thumb`、共通変数 | `screens.config` |
| バックログ | `backlog.*` | `system`、`backlog`、`backlogChoices` | `.lm-backlog`、`.lm-log`、`.lm-log-name`、`.lm-log-text`、`.lm-log-search`、`--lm-speaker-fg`、`--lm-speaker-font`、共通変数 | `screens.backlog` |
| 確認 | `confirm.*`、`analytics.*`、`crash.*`、`update.*`、`quitUnavailable` | `system`、`system.images.frame` | `.lm-dialog-backdrop`、`.lm-dialog`、`.lm-dialog-message`、`.lm-dialog-buttons`、`--lm-frame-bg`、`--lm-frame-border`、`--lm-backdrop`、共通変数 | `screens.confirm` |
| エンディング画面 | `ending.*` | `ending`、`system.titleBg`、`system.fg`、`system.accent` | `.lm-ending`、`.lm-ending-go`、`.lm-ending-kind`、`.lm-ending-name`、`.lm-ending-rule`、`.lm-ending-mark`、`.lm-ending-mark-above`、`.lm-ending-mark-none`、`--lm-ending-bg`、`--lm-ending-image`、`--lm-ending-font`、`--lm-ending-fg`、`--lm-ending-size`、`--lm-ending-letter-spacing`、`--lm-ending-kind-fg`、`--lm-ending-rule`、`--lm-ending-mark-fg`、`--lm-ending-mark-size` | `screens.ending` |
| おまけ | `extra.*` | `system` | `.lm-extra`、`.lm-extra-grid`、`.lm-extra-thumb`、`.lm-extra-viewer`、`.lm-extra-list`、`.lm-music`、共通変数 | `screens.extra` |
| フローチャート | `flowchart.*` | `system` | `.lm-flow`、`.lm-flow-canvas`、`.lm-flow-summary`、`.lm-flow-ending`、共通変数 | `screens.flowchart` |
| 操作説明 | `help.*` | `system`、`help` | `.lm-help`、`.lm-help-body`、`.lm-help-table`、`.lm-help-page`、共通変数 | `screens.help` |
| 持ち物 | `items.*` | `system` | `.lm-items`、`.lm-items-grid`、`.lm-items-detail`、共通変数 | `screens.items` |
| ダイアログと文字入力（@dialog、@text-input） | `dialog.*` | `system.border`、`system.controlBg`、`system.fg`、`message.background`、`text.color`、`text.font` | `.lm-panel`、`.lm-panel-box`、`.lm-panel-buttons`、`.lm-panel-custom`、`.lm-keyboard`、`--lm-dialog-border`、`--lm-dialog-button-bg`、`--lm-dialog-button-fg` | `screens.dialog` |
| 通知（@notify） | — | `system.screenBg`、`system.fg`、`system.accent`、`text.font` | `.lm-notices`、`.lm-notice`、`.lm-notice-title`、`--lm-notice-bg`、`--lm-notice-fg`、`--lm-notice-accent`、`--lm-notice-top`、`--lm-notice-right`、`--lm-notice-gap`、`--lm-notice-width` | `screens.toast` |
| トースト通知（セーブ完了など） | `toast.*`、`store.*` | `system.screenBg`、`system.fg`、`system.border`、`system.radius` | `.lm-toast`、`--lm-toast-bg` | — |
| 用語ポップアップ | `extra.termAdded` | `system` | `.lm-term-pop`、`.lm-term-name`、`.lm-term-desc`、`.lm-term`、共通変数 | — |
| 効果音の字幕 | `captions.*` | `captions` | `.lm-caption` | — |
| 端末回転の案内 | `rotate`、`rotateKeep` | — | `.lm-rotate` | — |
| テスト版フィードバック | `feedback.*` | — | `.lm-feedback` | — |
| 図鑑（@archive） | `archive.*` | `system` | `.lm-archive`、`.lm-archive-list`、`.lm-archive-item`、`.lm-archive-detail`、`.lm-archive-fresh`、`.lm-archive-related`、共通変数 | `screens.archive` |
| 調べる画面（@investigate） | `investigate.*` | `system` | `.lm-investigate`、`.lm-investigate-spot`、`.lm-investigate-tip`、`.lm-investigate-finish`、`.lm-investigate-reveal`、`.lm-investigate-progress`、`.lm-investigate-opening`、共通変数 | `extensions.renderers.investigate` |
| 地図選択（@map-choice） | `mapChoice.*` | `system` | `.lm-map-choice`、`.lm-map-choice-spot`、`.lm-map-choice-panel`、`.lm-map-choice-locked`、`.lm-map-choice-go`、共通変数 | `extensions.renderers.map-choice` |
| 章タイトル画面（@chapter-card、@chapter-end） | `chapter.*` | `chapter`、`system.titleBg`、`system.fg`、`system.accent` | `.lim-chapter`、`.lim-chapter-number`、`.lim-chapter-title`、`.lim-chapter-rule`、`.lim-chapter-subtitle`、`.lim-chapter-end`、`.lm-chapter-no-rule`、`--lim-chapter-bg`、`--lim-chapter-image`、`--lim-chapter-font`、`--lim-chapter-fg`、`--lim-chapter-size`、`--lim-chapter-letter-spacing`、`--lim-chapter-accent`、`--lim-chapter-number-size`、`--lim-chapter-subtitle-fg`、`--lim-chapter-subtitle-size`、`--lim-chapter-rule`、`--lim-chapter-end-fg`、`--lim-chapter-end-size` | `extensions.renderers.chapter-card`、`extensions.renderers.chapter-end` |
| カットイン（@cutin） | — | — | `.lim-cutin-frame`、`.lim-cutin-image` | `extensions.renderers.cutin` |
| HUD（@hud） | — | `message.background`、`message.borderColor`、`text.color`、`text.shadow`、`text.size`、`text.font` | `.lim-hud`、`.lim-hud-button`、`.lim-hud-text`、`--message-bg`、`--message-fg`、`--message-border`、`--text-shadow` | `extensions.renderers.hud` |
| チャット画面（@chat-open、ui.chat.dialogue） | — | `chat` | `.lim-chat`、`.lim-chat-head`、`.lim-chat-list`、`.lim-chat-row`、`.lim-chat-bubble`、`.lim-chat-name`、`.lim-chat-note`、`--chat-bg`、`--chat-fg`、`--chat-other-bg`、`--chat-me-bg`、`--chat-radius`、`--chat-font` | `extensions.dialogue` |

### 共通変数

`ui.system` の値が入り、すべてのシステム画面が参照する。

`--lm-fg`、`--lm-fg-muted`、`--lm-accent`、`--lm-ui-font`、`--lm-text-font`、`--lm-screen-bg`、`--lm-control-bg`、`--lm-control-hover`、`--lm-control-active`、`--lm-border`、`--lm-border-faint`、`--lm-radius`、`--lm-screen-image`、`--lm-button-image`、`--lm-frame-image`

### 全画面共通の文言キー

- `close`: 閉じるボタン（全画面共通）
- `a11y`: スクリーンリーダー、テキスト読み上げ用の文言

### 対応しない段階と理由

- クリックで開始（テーマ値）: 音声再生の許可を得る初回クリック用の画面で、プロジェクト設定の読み込み前に表示する
- クリックで開始（差し替え）: 同じ理由で差し替え不可。起動ロゴと注意書きは splash で差し替える
- 起動ロゴと注意書き（文言）: テキストはすべてプロジェクト側で ui.splash に記述する
- 注意書き（差し替え）: 同意確認用のため差し替え不可。本文は ui.contentWarning で変更する
- メッセージウィンドウと本文（文言）: 本文はシナリオから表示するため、固定文言なし
- 名前欄（文言）: 話者名はシナリオと cast.json から取得する
- クリック待ちアイコン（文言）: テキスト形式のアイコンは ui.glyph.text で変更する
- 通知（@notify）（文言）: 本文は @notify やプロジェクト側から指定する
- トースト通知（セーブ完了など）（差し替え）: 1 行通知のため、文言テーブルと CSS で対応する。プロジェクト独自の通知は @notify と screens.toast を使う
- 用語ポップアップ（差し替え）: 本文中の語句に表示する小さなポップアップのため、CSS で対応する。用語集一覧はおまけ画面（screens.extra）に含まれる
- 効果音の字幕（差し替え）: アクセシビリティ用の表示のため差し替え不可。白文字と暗色背景を既定とする（CSS での上書きは可能）
- 端末回転の案内（テーマ値）: 端末操作の案内であり、作品テーマの対象外
- 端末回転の案内（差し替え）: 同じ理由で差し替え不可
- テスト版フィードバック（テーマ値）: lim build --feedback で出力したテスト版のみに表示する開発用ツール
- テスト版フィードバック（差し替え）: 同じ理由で差し替え不可
- カットイン（@cutin）（文言）: 画像のみの演出のため、固定文言なし
- カットイン（@cutin）（テーマ値）: 画像とコマンドのパラメータで指定する
- HUD（@hud）（文言）: テキストや画像はプロジェクト側で @hud に記述する
- チャット画面（@chat-open、ui.chat.dialogue）（文言）: テキストはシナリオと ui.chat.title から取得する

### 画面パーツとテーマ値の対応

括弧内は対応する CSS 変数。「—」はテーマ値がないパーツで、プロジェクト CSS でセレクタを直接上書きする。

| 画面 | パーツ | セレクタ | テーマ値（ui） |
|---|---|---|---|
| クリックで開始 | 開始画面 | `.lm-gate` | — |
| 起動ロゴと注意書き | ロゴ | `.lm-splash-logo-image` | `splash.logos` |
|  | スプラッシュ画面 | `.lm-splash-screen` | `splash.notice.background`、`splash.notice.color` |
| 注意書き | 注意書き本文 | `.lm-warning-text` | `contentWarning.text`、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| タイトル | 作品タイトル | `.lm-title-name` | `system.titleShadow`（`--lm-title-shadow`）、`system.fg`（`--lm-fg`） |
|  | ロゴ | `.lm-title-logo` | `title.logo` |
|  | タイトルボタン | `.lm-title-button` | `system.titleButtonBg`（`--lm-title-button-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | ボタン配置 | `.lm-title-menu` | `title.menu` |
|  | タイトル背景 | `.lm-title` | `title.background`、`system.titleBg`（`--lm-title-bg`） |
| メッセージウィンドウと本文 | 本文 | `.text` | `text.font`（`--font`）、`text.size`（`--text-size`）、`text.color`（`--message-fg`）、`text.lineHeight`（`--text-line`）、`text.letterSpacing`（`--text-letter-spacing`）、`text.shadow`（`--text-shadow`）、`text.readColor`（`--read-fg`） |
|  | メッセージウィンドウ | `.message` | `message.background`（`--message-bg`）、`message.borderColor`（`--message-border`）、`message.radius`（`--message-radius`）、`message.padding`（`--message-padding`）、`message.image`（`--message-image`） |
| 名前欄 | 名前欄 | `.name` | `name.color`（`--name-fg`）、`name.size`（`--name-size`）、`name.font`（`--name-font`）、`name.background`（`--name-bg`）、`name.borderColor`（`--name-border`）、`name.letterSpacing`（`--name-letter-spacing`）、`name.shadow`（`--name-shadow`）、`name.image`（`--name-image`）、`name.rule`（`--name-rule`） |
| クリック待ちアイコン | クリック待ちアイコン | `.glyph` | `glyph.color`（`--glyph-fg`）、`glyph.size`（`--glyph-size`）、`glyph.gap`（`--glyph-gap`）、`glyph.shape`、`glyph.text`、`glyph.image`、`glyph.motion` |
| 選択肢 | 選択肢ボタン | `.choices > button` | `choice.font`（`--choice-font`）、`choice.size`（`--choice-size`）、`choice.color`（`--choice-fg`）、`choice.background`（`--choice-bg`）、`choice.borderColor`（`--choice-border`）、`choice.radius`（`--choice-radius`）、`choice.letterSpacing`（`--choice-letter-spacing`）、`choice.shadow`（`--choice-shadow`）、`choice.image`（`--choice-image`） |
|  | 選択肢リスト | `.choices` | `choice.width`（`--choice-width`）、`choice.gap`（`--choice-gap`）、`choice.y`（`--choice-y`） |
| クイックメニュー | クイックメニュー | `.lm-menubar` | `menuBar.color`（`--lm-bar-fg`）、`menuBar.shadow`（`--lm-bar-shadow`） |
| オート、スキップ表示 | オート、スキップ表示 | `.lm-indicator` | `menuBar.color`（`--lm-bar-fg`）、`menuBar.shadow`（`--lm-bar-shadow`） |
| メニュー | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | メニューパネル | `.lm-menu-panel` | `system.screenBg`（`--lm-screen-bg`）、`system.images.frame`（`--lm-frame-image`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
|  | 背景オーバーレイ | `.lm-menu` | — |
| セーブとロード | スロット番号 | `.lm-slot-name` | `system.accent`（`--lm-accent`） |
|  | 日時 | `.lm-slot-date` | `system.fg`（`--lm-fg-muted`） |
|  | 章タイトル | `.lm-slot-chapter` | `chapterNames`、`system.fg`（`--lm-fg-muted`） |
|  | 本文の先頭 | `.lm-slot-text` | `system.fg`（`--lm-fg-muted`） |
|  | メモ | `.lm-slot-memo` | `system.accent`（`--lm-accent`） |
|  | メモ、保護ボタン | `.lm-slot-tool` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border-faint`）、`system.radius`（`--lm-radius`）、`system.fg`（`--lm-fg-muted`） |
|  | サムネイル | `.lm-slot-thumb` | `system.border`（`--lm-border-faint`） |
|  | セーブスロット | `.lm-slot` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border-faint`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`） |
|  | スロット一覧 | `.lm-slots` | `saveSlots` |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | タブ | `.lm-tab` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| コンフィグ | 項目名 | `.lm-config-label` | `system.fg`（`--lm-fg`） |
|  | 値 | `.lm-config-value` | `system.fg`（`--lm-fg-muted`） |
|  | スライダー | `.lm-range` | `system.images.sliderThumb`（`--lm-slider-thumb`）、`system.accent`（`--lm-accent`） |
|  | テキストプレビュー | `.lm-preview` | `message.background`（`--message-bg`）、`system.border`（`--lm-border`） |
|  | 切り替えボタン | `.lm-toggle` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`） |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | タブ | `.lm-tab` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| バックログ | 話者名 | `.lm-log-name` | `system.accent`（`--lm-accent`） |
|  | 本文 | `.lm-log-text` | `system.fg`（`--lm-fg`） |
|  | 検索ボックス | `.lm-log-search` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| 確認 | 確認メッセージ | `.lm-dialog-message` | `system.fg`（`--lm-fg`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | ダイアログ本体 | `.lm-dialog` | `system.screenBg`（`--lm-screen-bg`）、`system.images.frame`（`--lm-frame-image`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.font`（`--lm-ui-font`） |
|  | 背景オーバーレイ | `.lm-dialog-backdrop` | — |
| エンディング画面 | 種類 | `.lm-ending-kind` | `ending.kindColor`（`--lm-ending-kind-fg`）、`system.accent`（`--lm-accent`） |
|  | エンディング名 | `.lm-ending-name` | `ending.font`（`--lm-ending-font`）、`ending.color`（`--lm-ending-fg`）、`ending.size`（`--lm-ending-size`）、`ending.letterSpacing`（`--lm-ending-letter-spacing`） |
|  | 区切り線 | `.lm-ending-rule` | `ending.rule`（`--lm-ending-rule`）、`system.accent`（`--lm-accent`） |
|  | 終了表記 | `.lm-ending-mark` | `ending.mark`、`ending.markColor`（`--lm-ending-mark-fg`）、`ending.markSize`（`--lm-ending-mark-size`） |
|  | 背景 | `.lm-ending` | `ending.background`（`--lm-ending-bg`）、`ending.image`（`--lm-ending-image`）、`system.titleBg`（`--lm-title-bg`） |
| おまけ | CG サムネイル | `.lm-extra-thumb` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`） |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | タブ | `.lm-tab` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| フローチャート | 到達数 | `.lm-flow-summary` | `system.fg`（`--lm-fg-muted`）、`system.font`（`--lm-ui-font`） |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | タブ | `.lm-tab` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| 操作説明 | 操作一覧 | `.lm-help-table` | `system.border`（`--lm-border-faint`）、`system.fg`（`--lm-fg-muted`） |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | タブ | `.lm-tab` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| 持ち物 | 持ち物 | `.lm-items-tile` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`） |
|  | 名前 | `.lm-items-name` | `system.fg`（`--lm-fg`） |
|  | 説明 | `.lm-items-desc` | `system.fg`（`--lm-fg`） |
|  | 画像 | `.lm-items-picture` | — |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-screen` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| ダイアログと文字入力（@dialog、@text-input） | ボタン | `.lm-panel-buttons` | `system.controlBg`（`--lm-dialog-button-bg`）、`system.fg`（`--lm-dialog-button-fg`）、`system.border`（`--lm-dialog-border`） |
|  | ダイアログ | `.lm-panel-box` | `message.background`（`--message-bg`）、`system.border`（`--lm-dialog-border`）、`text.font`（`--font`）、`text.color`（`--message-fg`） |
| 通知（@notify） | 通知 | `.lm-notice` | `system.screenBg`（`--lm-notice-bg`）、`system.fg`（`--lm-notice-fg`）、`system.accent`（`--lm-notice-theme-accent`）、`text.font`（`--font`） |
| トースト通知（セーブ完了など） | トースト通知 | `.lm-toast` | `system.screenBg`（`--lm-toast-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.fg`（`--lm-fg`） |
| 用語ポップアップ | 用語 | `.lm-term-name` | `system.accent`（`--lm-accent`） |
|  | 用語ポップアップ | `.lm-term-pop` | `system.screenBg`（`--lm-screen-bg`）、`system.fg`（`--lm-fg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.font`（`--lm-ui-font`） |
|  | 本文中の用語 | `.lm-term` | — |
| 効果音の字幕 | 字幕 | `.lm-caption` | — |
| 端末回転の案内 | 端末回転の案内 | `.lm-rotate` | — |
| テスト版フィードバック | フィードバックフォーム | `.lm-feedback` | — |
| 図鑑（@archive） | 新着バッジ | `.lm-archive-fresh` | `system.accent`（`--lm-accent`）、`system.radius`（`--lm-radius`）、`system.screenBg`（`--lm-screen-bg`） |
|  | 関係図ノード | `.lm-archive-node` | `system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.border`（`--lm-border`）、`system.screenBg`（`--lm-screen-bg`） |
|  | 一覧 | `.lm-archive-list` | `system.border`（`--lm-border`） |
|  | 見出し | `.lm-screen-title` | `system.fg`（`--lm-fg`） |
|  | ボタン | `.lm-button` | `system.controlBg`（`--lm-control-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`）、`system.accent`（`--lm-accent`）、`system.images.button`（`--lm-button-image`）、`system.font`（`--lm-ui-font`） |
|  | 画面背景 | `.lm-archive` | `system.screenBg`（`--lm-screen-bg`）、`system.images.screen`（`--lm-screen-image`）、`system.fg`（`--lm-fg`） |
| 調べる画面（@investigate） | スポット名 | `.lm-investigate-tip` | `system.screenBg`（`--lm-screen-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`） |
|  | 調査スポット | `.lm-investigate-spot` | `system.radius`（`--lm-radius`）、`system.fg`（`--lm-fg-muted`） |
|  | 調べる画面 | `.lm-investigate` | `system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| 地図選択（@map-choice） | 詳細パネル | `.lm-map-choice-panel` | `system.screenBg`（`--lm-screen-bg`）、`system.border`（`--lm-border`）、`system.radius`（`--lm-radius`） |
|  | スポット | `.lm-map-choice-spot` | `system.radius`（`--lm-radius`）、`system.fg`（`--lm-fg`） |
|  | 地図 | `.lm-map-choice` | `system.fg`（`--lm-fg`）、`system.font`（`--lm-ui-font`） |
| 章タイトル画面（@chapter-card、@chapter-end） | 章番号 | `.lim-chapter-number` | `chapter.accent`（`--lim-chapter-accent`）、`chapter.numberSize`（`--lim-chapter-number-size`） |
|  | 章タイトル | `.lim-chapter-title` | `chapter.size`（`--lim-chapter-size`）、`chapter.letterSpacing`（`--lim-chapter-letter-spacing`）、`chapter.color`（`--lim-chapter-fg`）、`chapter.font`（`--lim-chapter-font`） |
|  | 区切り線 | `.lim-chapter-rule` | `chapter.rule`（`--lim-chapter-rule`）、`chapter.accent`（`--lim-chapter-accent`） |
|  | 副題 | `.lim-chapter-subtitle` | `chapter.subtitleColor`（`--lim-chapter-subtitle-fg`）、`chapter.subtitleSize`（`--lim-chapter-subtitle-size`） |
|  | 背景 | `.lim-chapter` | `chapter.background`（`--lim-chapter-bg`）、`chapter.image`（`--lim-chapter-image`）、`system.titleBg`（`--lm-title-bg`） |
| カットイン（@cutin） | カットイン | `.lim-cutin-frame` | — |
| HUD（@hud） | ボタン | `.lim-hud-button` | `message.background`（`--message-bg`）、`message.borderColor`（`--message-border`）、`text.color`（`--message-fg`）、`text.size`（`--text-size`） |
|  | テキスト | `.lim-hud-text` | `text.color`（`--message-fg`）、`text.font`（`--font`）、`text.size`（`--text-size`）、`text.shadow`（`--text-shadow`） |
| チャット画面（@chat-open、ui.chat.dialogue） | 名前 | `.lim-chat-name` | `chat.nameColor`（`--chat-name`） |
|  | 地の文 | `.lim-chat-note` | `chat.noteColor`（`--chat-note`） |
|  | 自分の吹き出し | `.lim-chat-row.is-me .lim-chat-bubble` | `chat.meBackground`（`--chat-me-bg`）、`chat.meColor`（`--chat-me-fg`）、`chat.radius`（`--chat-radius`）、`chat.tailRadius`（`--chat-tail-radius`） |
|  | 相手の吹き出し | `.lim-chat-bubble` | `chat.otherBackground`（`--chat-other-bg`）、`chat.otherColor`（`--chat-other-fg`）、`chat.radius`（`--chat-radius`）、`chat.tailRadius`（`--chat-tail-radius`） |
|  | ヘッダー | `.lim-chat-head` | `chat.headBackground`（`--chat-head-bg`）、`chat.headColor`（`--chat-head-fg`） |
|  | チャット画面 | `.lim-chat` | `chat.background`（`--chat-bg`）、`chat.image`（`--chat-image`）、`chat.font`（`--chat-font`）、`chat.size`（`--chat-size`）、`chat.color`（`--chat-fg`） |
<!-- screen-catalog:end -->

## テンプレートで画面の形を直す

下の表にある画面は HTML テンプレートと属性で構成されている。`liminalia.json` の `ui.templates` に画面名とテンプレートファイルを指定すると、CSS だけでは変えられない構造（並び順、入れ子、追加テキスト）を HTML で編集できる。

```json
{ "ui": { "templates": { "menu": "ui/screens/menu/menu.html", "choice": "ui/screens/choice/choice.html" } } }
```

- **基本構造**: `<template data-part="部品名" data-version="バージョン">` を並べたファイル。標準テンプレート（`packages/screens/src/<画面>.ts`）をコピーして編集する。記述した部品のみ差し替わるため、選択肢の 1 項目や操作一覧の 1 行だけ差し替えることも可能
- **属性とバインディング**: `data-role` を付けた要素には、クリック動作、キー操作、ゲームパッド、フォーカス、効果音をエンジンが紐づける。`data-field` と `data-attr-<属性>` には画面の値、`data-text` には標準文言が入る。`data-if` の値が空ならその要素を表示しない
- **状態属性**: エンジンが `data-lm-*`（`data-lm-focus`、`data-lm-disabled`、`data-lm-read`、`data-lm-current` など）を付与するため、CSS から状態スタイルを当てられる
- **メニュー**: 記述した項目と並び順で表示する。現在の環境で使えない項目（ブラウザ版の終了など）はエンジンが自動で除外する
- **選択肢**: コンテナ（`screen`）と各選択肢（`option`、画像の `option-image`、クリック領域の `option-area`）を個別に差し替えられる。`screen` の最外要素は選択肢レイヤー（`.choices`）そのもので、クラスと属性は選択肢の表示中のみ付与される
- **セーブとロード**: スロット 1 行（`slot`）だけを差し替えられる。空き、保護、コピー元のスロットには `data-lm-empty`、`data-lm-protected`、`data-lm-source`、現在のページタブには `data-lm-current` が付く
- **バックログ**: 1 ページ分（`entry`）だけを差し替えられる。`data-field="text"` にはルビや色付きの本文が入る。検索ボックスには `data-input="search"` を付け、入力すると該当ページのみ表示する
- **タイトル**: 記述した項目と並び順で表示する。セーブデータがないときの「つづきから」は無効化され、環境非対応の項目は除外される。背景、BGM、ロゴは `ui.title` の値を使う
- **コンフィグ**: 項目の 1 行に `data-setting="設定名"`（`bgm`、`skipUnread` など。独自設定は `custom.名前`）を書く。行内の `<input>` はスライダー、`data-value` は選択、`data-toggle` はトグルとして設定値と連動する。行の削除や並べ替えで項目構成を変えられ、環境非対応の項目は除外される。タブは `data-role="page"` と `data-page="名前"` のボタンで切り替え、該当する `data-page` を持つ要素のみ表示する
- **優先順位と詳細仕様**: 同じ画面をプラグインの `screens.*` で差し替えている場合はそちらが優先される。属性仕様と部品ごとの値は [design/screen-templates.md](design/screen-templates.md) を参照

下の表は `packages/screens/src/` から生成している（`npx tsx packages/web/scripts/screen-catalog.ts`）。

<!-- screen-templates:start -->
| 画面 | ui.templates のキー | 部品（バージョン） | 押すと起きること（data-role） | 値（data-field、data-if、data-attr-*） |
|---|---|---|---|---|
| 確認 | `confirm` | `screen` 2 | `ok`、`cancel`、`close` | `message`、`yes`、`no`、`kind` |
| メニュー | `menu` | `screen` 1、`screen-button` 1 | システムの操作の名前（`SYSTEM_ACTIONS`）、`close`、`open` | `auto`、`skip`、`label` |
| 操作説明 | `help` | `screen` 1、`tab` 1、`controls` 1、`row` 1、`page` 1 | `close`、`page` | `tabs`、`label`、`current`、`keyboard`、`touch`、`pad`、`title`、`image`、`text` |
| エンディング画面 | `ending` | `screen` 1 | `proceed`、`close` | `name`、`kind`、`kind-label`、`mark`、`proceed`、`spoken` |
| 選択肢 | `choice` | `screen` 1、`option` 1、`option-image` 1、`option-area` 1 | `choose` | `timer`、`text`、`image`、`index` |
| セーブとロード | `saveload` | `screen` 1、`page` 1、`banner` 1、`slot` 1、`memo` 1 | `close`、`page`、`cancel`、`pick`、`memo`、`protect`、`copy`、`move`、`delete`、`mode-save`、`mode-load` | `heading`、`label`、`current`、`spoken`、`message`、`name`、`date`、`chapter`、`time`、`sub`、`text`、`memo`、`thumb`、`locked`、`tools`、`protect`、`placeholder` |
| バックログ | `backlog` | `screen` 1、`entry` 1、`empty` 1 | `close`、`voice`、`jump` | `search-label`、`count`、`name`、`text`、`voice-label`、`jump-title` |
| タイトル | `title` | `screen` 1 | `start`、`load`、`resume`、`extra`、`flowchart`、`config`、`help`、`exit` | `name`、`logo`、`heading` |
| コンフィグ | `config` | `screen` 2、`option` 1、`speaker` 1、`binding` 1 | `close`、`page`、`reset`、`export`、`import`、`reset-controls`、`change` | `textSpeed`、`autoWait`、`windowOpacity`、`textScale`、`master`、`bgm`、`se`、`ambience`、`voice`、`filter-label`、`preview`、`controls`、`label`、`lang`、`volume`、`keys`、`waiting` |
<!-- screen-templates:end -->

## 例

### エンディング画面をテーマ値で変更する

`theme.json` または `liminalia.json` の `ui` で指定する。省略した項目はシステム画面の色（`system.titleBg`、`fg`、`accent`）と本文フォントを継承する。

```json
"ending": { "background": "#0d0a08", "color": "#e9dcc0", "size": 56, "rule": "none", "mark": "above", "markColor": "#b08a4a" }
```

| 項目 | 内容 |
|---|---|
| `background`、`image` | 背景（CSS の `background`）と背景画像（`backgrounds` から画面いっぱいに切り抜き） |
| `font`、`color`、`size`、`letterSpacing` | 名前のフォント、色、サイズ（px、既定 48）、字間（既定 0.16em） |
| `kindColor` | `title=` 指定時に名前の上へ添える種類文言（BAD END など）の色 |
| `rule` | 名前と終了表記の間の区切り線の色。`none` で非表示 |
| `mark`、`markColor`、`markSize` | 終了表記の配置（`below`: 名前の下、既定。`above`: 名前の上。`none`: 非表示）、色、サイズ（px、既定 26） |

終了表記の文字（「終」）は文言の `ending.mark`、種類の文言は `ending.kinds.<種類>` と `liminalia.json` の `endingKinds` で変更できる。CSS では `.lm-ending`、`.lm-ending-name`、`.lm-ending-rule`、`.lm-ending-mark` などを上書きできる（プロジェクト CSS が `ui.ending` より優先）。

### 章タイトル画面をテーマ値で変更する

章タイトル画面（`@chapter-card`、`@chapter-end`）も `ui.chapter` で同様に設定する。省略した項目はシステム画面の色と本文フォントを継承する。

```json
"chapter": { "background": "#0d0a08", "color": "#e9dcc0", "size": 60, "accent": "#b08a4a", "rule": "none", "endSize": 40 }
```

| 項目 | 内容 |
|---|---|
| `background`、`image` | 背景（CSS の `background`）と背景画像（`backgrounds` から画面いっぱいに切り抜き。コマンドの `image=` があればそちらを優先） |
| `font`、`color` | フォントと文字色 |
| `size`、`letterSpacing` | タイトルのサイズ（px、既定 52。章末タイトルはその 8/13、縦長プロジェクトの章タイトルは 10/13）と字間（既定 0.12em） |
| `accent`、`numberSize` | 章番号と区切り線の色、番号のサイズ（px、既定 22） |
| `subtitleColor`、`subtitleSize` | 副題の色とサイズ（px、既定 18） |
| `rule` | タイトルと副題の間の区切り線の色。`none` で非表示 |
| `endColor`、`endSize` | 章末の終了表記の色とサイズ（px、既定 44） |

章末の終了表記の文字（「完」）は文言の `chapter.end` または `@chapter-end` の `text=` で変更できる。CSS では `.lim-chapter`、`.lim-chapter-title`、`.lim-chapter-rule` などを上書きできる。

### 選択肢を自作の画面にする

プラグインの `./web` で選択肢を差し替える例。

```ts
export default defineWebPlugin({
  name: "cards",
  screens: {
    choice: (api) => {
      const row = document.createElement("div");
      row.className = "my-choices";
      for (const o of api.options) {
        const b = document.createElement("button");
        b.textContent = o.text;
        b.disabled = o.locked;
        b.onclick = () => api.choose(o.index);
        row.append(b);
      }
      return row;
    },
  },
});
```
