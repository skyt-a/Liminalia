import { bi, type SpecChapter } from "./types";

export const RUNTIME_CHAPTERS: SpecChapter[] = [
  {
    id: "player",
    group: "runtime",
    title: bi("プレイヤーと標準システム", "Player and built-in systems"),
    summary: bi(
      "ランタイムの JSON 状態管理、セーブと巻き戻し、システム画面、音声と先読み、探索とチャット、エディションの仕様。",
      "Runtime JSON state model, save storage and rewind, system screens, audio and preloading, investigation and chat, and editions.",
    ),
    lead: bi(
      "Liminalia のランタイム（`@liminalia/runtime`）は、画面や音声 API に依存しない純粋な JSON データとしてゲームの進行状態を保持します。ブラウザとデスクトップ、モバイルで動作するプレイヤー（`@liminalia/web`）がその状態を描画し、標準のシステム画面と入力操作を提供します。",
      "The Liminalia runtime (`@liminalia/runtime`) holds game execution state as pure JSON independent of DOM or audio APIs. The web player (`@liminalia/web`) renders that state across browser, desktop, and mobile builds while providing built-in system screens and input handling.",
    ),
    packages: ["@liminalia/runtime", "@liminalia/web", "@liminalia/std"],
    sections: [
      {
        id: "flow-controls",
        title: bi("起動の流れと入力操作", "Startup flow and input controls"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "ブラウザ版は音声再生の制限を解除する開始画面から、スプラッシュ（設定時）、注意書き画面（設定時）、タイトル画面を経て本編へ進みます。デスクトップ版は開始画面を出さずに起動します。タイトル画面を使わないプロジェクト（`titleScreen: false`）では起動直後に本編が始まります。",
              "Browser builds start with a click-to-start gate to unlock Web Audio, followed by optional splash and content-warning screens, the title screen, and gameplay. Desktop builds skip the audio gate, and projects with `titleScreen: false` enter the starting script directly.",
            ),
          },
          {
            kind: "table",
            columns: [bi("操作", "Action"), bi("マウスとキーボード", "Mouse and keyboard"), bi("タッチとゲームパッド", "Touch and gamepad")],
            rows: [
              [bi("ページ送り、演出の早送り", "Advance page or finish effect"), bi("左クリック、Enter、Space、下矢印", "Left click, Enter, Space, Down"), bi("タップ、A ボタン", "Tap, A button")],
              [bi("1 ページ巻き戻し", "Rewind one page"), bi("ホイール上回転、上矢印、PageUp", "Wheel up, Up, PageUp"), bi("上スワイプ、L1 / LB", "Swipe up, L1 / LB")],
              [bi("バックログを開く", "Open the log"), bi("B キー、クイックメニュー", "B key, quick menu"), bi("2 本指上スワイプ、Y ボタン", "Two-finger swipe up, Y button")],
              [bi("ウィンドウを消す", "Hide message window"), bi("右クリック（初期設定）、H キー", "Right click (configurable), H key"), bi("下スワイプ、X ボタン", "Swipe down, X button")],
              [bi("オート、スキップ", "Auto, skip"), bi("A キー、S キー、Ctrl 長押し", "A key, S key, hold Ctrl"), bi("クイックメニュー、R1 / RB", "Quick menu, R1 / RB")],
              [bi("前の選択肢、次の選択肢、次の未読", "Previous or next choice, next unread"), bi("クイックメニューまたは割り当てキー", "Quick menu or bound keys"), bi("メニュー操作", "Menu controls")],
            ],
          },
          {
            kind: "p",
            text: bi(
              "キー割り当てと右クリック動作（ウィンドウを消す、メニューを開く、バックログを開く）は `liminalia.json` の `ui.keys` と `ui.input` で変更でき、プレイヤー側のコンフィグからも切り替えられます。",
              "Key bindings and right-click actions (hide window, open menu, or open the log) are configured via `ui.keys` and `ui.input` in `liminalia.json` and can be customized by players in Settings.",
            ),
          },
        ],
      },
      {
        id: "state-saves",
        title: bi("JSON 状態管理とセーブデータ", "JSON state and save data"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "セーブデータには、現在のファイルと行アンカー、呼び出しスタック、`game.*` 変数、表示中の背景や立ち絵レイヤー、再生中の BGM、プラグインが記録した状態、サムネイル画像、章タイトル、プレイ時間、プレイヤーのメモが JSON として格納されます。",
              "Each save slot stores the current file and line anchor, call stack, `game.*` variables, active background and sprite layers, playing BGM, plugin state snapshots, a thumbnail, chapter title, play time, and player notes as JSON.",
            ),
          },
          {
            kind: "defs",
            items: [
              {
                term: bi("通常スロット、クイックセーブ、オートセーブ", "Manual slots, quick save, and autosave"),
                meta: bi("ui.saveSlots / autosave / quickSave", "ui.saveSlots / autosave / quickSave"),
                desc: bi("通常スロットの上書き保護、コピー、移動に加え、複数スロットを巡回するクイックセーブと、終了時やバックグラウンド移行時に自動保存する専用オートセーブスロットを備える。", "Supports overwrite protection, copying, and moving across manual slots, rotating quick-save slots, and dedicated autosave slots triggered on exit or backgrounding."),
              },
              {
                term: bi("保存領域と `.bak` 自動復旧", "Storage backends and `.bak` recovery"),
                meta: bi("IndexedDB / ファイルシステム", "IndexedDB / local files"),
                desc: bi("ブラウザ版は IndexedDB に保存する。デスクトップ版はローカルファイルへアトミックに書き込み、電源断などで破損した場合は直前の `.bak` バックアップから自動復旧する。", "Browser builds persist to IndexedDB. Desktop builds write atomically to disk and automatically recover from `.bak` backups if a write is interrupted."),
              },
              {
                term: bi("巻き戻し履歴（ロールバック）", "Rewind history (rollback)"),
                meta: bi("ui.rollback", "ui.rollback"),
                desc: bi("ページごとの状態差分をメモリ上に保持し、1 ページ単位で前の台詞や選択肢の直前まで戻って進め直せる。", "Keeps per-page state snapshots in memory so players can step backward page by page and replay forward."),
              },
            ],
          },
        ],
      },
      {
        id: "screens",
        title: bi("標準のシステム画面", "Built-in system screens"),
        blocks: [
          {
            kind: "table",
            columns: [bi("画面", "Screen"), bi("主な機能", "Capabilities")],
            rows: [
              [bi("タイトル画面", "Title screen"), bi("はじめから、つづきから（最新セーブからの即時再開も選択可）、コンフィグ、おまけ、言語切替、ゲーム終了", "New game, Continue (with optional instant resume), Settings, Extras, language switcher, and Quit")],
              [bi("セーブ、ロード", "Save and load"), bi("ページ切り替え、サムネイルと章タイトル表示、メモ編集、上書き保護ロック、スロットのコピーと移動", "Paged slots with thumbnails, chapter titles, editable notes, overwrite locks, copy, and move")],
              [bi("バックログ", "Log"), bi("既読テキストの振り返り、該当行のボイス再生、任意の過去ページへのジャンプ再開", "Spoken and narrated history with voice replay and jump-back to earlier pages")],
              [bi("コンフィグ", "Settings"), bi("テキスト速度、オートの待ち時間、ウィンドウの不透明度、既読スキップ、画面モード、音量（マスター、BGM、効果音、ボイス、キャラクター別）、表現フィルター、アクセシビリティ（画面の揺れ、光の点滅、色覚サポート、テキスト読み上げ）", "Text speed, auto delay, window opacity, unread skip, window/fullscreen mode, per-channel and per-character volume, content filters, and accessibility toggles")],
              [bi("おまけ", "Extras"), bi("CG ギャラリー（差分送り、章タブ）、回想シーン再生、音楽室、実績一覧（進捗カウント対応）、用語集", "CG gallery with variations and tabs, scene memories, music room, achievements with progress counters, and glossary")],
              [bi("エンディング画面、章タイトル画面", "Ending and chapter cards"), bi("`@title-screen ending=` や `@chapter-card` で表示する演出画面", "Dedicated presentation screens triggered by `@title-screen ending=` and `@chapter-card`")],
            ],
          },
        ],
      },
      {
        id: "audio-loading",
        title: bi("音声制御、先読み、フォント最適化", "Audio, preloading, and font subsetting"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("BGM と効果音", "BGM and sound effects"),
                text: bi("イントロ付きシームレスループ（メタデータまたはループタグ自動認識）、クロスフェード、ローパスなどの音響フィルター、複数チャンネルの効果音再生に対応する。", "Supports seamless intro-loop BGM (reading audio loop tags automatically), crossfades, audio filters, and multi-channel sound effects."),
              },
              {
                key: bi("キャラクターボイスとシステムボイス", "Character and system voices"),
                text: bi("`@voice` と連番自動再生 `@voice-auto`、リアルタイム波形または音量に応じた立ち絵の口パク、タイトルやセーブ操作時のシステムボイス（`ui.systemVoice`）を備える。", "Provides `@voice` and numbered `@voice-auto`, amplitude-driven sprite lip sync, and event-driven system voices (`ui.systemVoice`)."),
              },
              {
                key: bi("素材の先読みと計測", "Preloading and profiling"),
                text: bi("現在の行から数ページ先の画像と音声をバックグラウンドで先読みし、切り替え時の遅延を防ぐ。`lim profile` または Studio のチェック画面でページごとの読み込み時間とメモリ使用量を計測できる。", "Preloads upcoming images and audio ahead of the current line. Measure frame timing and asset load cost with `lim profile` or Studio's Check screen."),
              },
              {
                key: bi("フォントのサブセット化", "Font subsetting"),
                text: bi("`build.subsetFonts` を有効にすると、書き出し時にシナリオと画面文言で実際に使われる文字だけを抜き出してフォント容量を削減する。", "Enabling `build.subsetFonts` strips unused glyphs during export so bundled CJK fonts only include characters used in the project."),
              },
            ],
          },
        ],
      },
      {
        id: "adventure-chat",
        title: bi("持ち物、探索、図鑑、チャット画面", "Items, investigation, archive, and chat"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "アドベンチャーパートやメッセージアプリ風の演出に必要な画面とコマンドは、プラグインの追加なしで標準搭載されています。",
              "Adventure mechanics and messaging-style interfaces are built directly into the core runtime without installing plugins.",
            ),
          },
          {
            kind: "table",
            columns: [bi("機能", "Feature"), bi("対応コマンドと設定", "Commands and configuration")],
            rows: [
              [bi("持ち物（アイテム）", "Inventory items"), bi("`liminalia.json` の `items` で定義し、`@item-add`、`@item-remove`、アイテム選択画面を開く `@item-select` で扱う", "Define items in `items` of `liminalia.json` and manage them with `@item-add`, `@item-remove`, and `@item-select`")],
              [bi("調査とマップ移動", "Investigation and map choice"), bi("背景上のクリック領域を調べる `@investigate` と、行き先ピンを選ぶ `@map-choice` で探索パートを組める", "Build point-and-click inspection scenes with `@investigate` and location selection maps with `@map-choice`")],
              [bi("図鑑（アーカイブ）", "Archive"), bi("`data/archive.json` の人物や資料項目を `@archive-unlock` で解放し、`@archive` で閲覧画面を開く", "Unlock entries defined in `data/archive.json` with `@archive-unlock` and open the viewer with `@archive`")],
              [bi("チャット画面", "Chat screen"), bi("`@chat-open`、`@chat-msg`、`@chat-choice`、`@chat-close` で既読表示やスタンプ付きのチャット画面を表示する（見た目は `ui.chat`）", "Present messaging conversations with typing indicators and choices via `@chat-open`, `@chat-msg`, `@chat-choice`, and `@chat-close` (`ui.chat`)")],
            ],
          },
        ],
      },
      {
        id: "editions-packs",
        title: bi("表現フィルター、エディション、追加パック", "Content filters, editions, and add-on packs"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("注意書きと表現フィルター", "Content warnings and filters"),
                text: bi("起動時の注意書き（`ui.contentWarning`）と、プレイヤーがコンフィグで特定の表現項目を切り替えられる表現フィルター（`ui.contentFilter`、式で参照して演出を分岐可能）を設定できる。", "Configure startup notices (`ui.contentWarning`) and player-togglable content filters (`ui.contentFilter`) readable from script expressions."),
              },
              {
                key: bi("体験版とエディション", "Demos and editions"),
                text: bi("`build.variants` で体験版やストア別エディションを定義し、`saves.carryFrom` で体験版のセーブデータを製品版へ引き継げる。", "Define demo or store-specific editions under `build.variants`, and carry demo save data into the full release with `saves.carryFrom`."),
              },
              {
                key: bi("追加パック（DLC、修正パック）", "Add-on packs (DLC and patches)"),
                text: bi("`lim pack` で追加シナリオや素材を暗号化パックとして書き出し、本体を再配布せずに DLC や修正パッチを読み込ませられる。", "Package extra scripts and assets with `lim pack` to deliver DLC episodes or hotfix packs without rebuilding the base executable."),
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "screens",
    group: "runtime",
    title: bi("ゲーム設定と画面カスタマイズ", "Game settings and screen customization"),
    summary: bi(
      "9 種類のテーマ、ui 設定、プロジェクト CSS と CSS 変数、標準画面の HTML テンプレート（data-part、data-role）の仕様。",
      "Specifications for the 9 built-in themes, ui settings, project CSS variables, and HTML templates (data-part, data-role) for standard screens.",
    ),
    lead: bi(
      "ゲームの画面デザインは、変更の深さに応じて「ゲーム設定（テーマと `ui`）」「プロジェクトの CSS」「HTML テンプレートの編集」「プラグインによる画面差し替え」の 4 段階で調整できます。",
      "Screen appearance scales across four progressive tiers: `ui` settings and themes, project CSS overrides, copied HTML templates with optional screen scripts, and full screen replacement via plugins.",
    ),
    packages: ["@liminalia/screens", "@liminalia/web", "@liminalia/lang"],
    sections: [
      {
        id: "tiers",
        title: bi("見た目を変える 4 つの段階", "Four tiers of customization"),
        blocks: [
          {
            kind: "table",
            columns: [bi("段階", "Tier"), bi("編集対象", "Files"), bi("できること", "Scope")],
            monoCols: [1],
            rows: [
              [bi("1. ゲーム設定とテーマ", "1. Theme and ui settings"), bi("liminalia.json (ui.*)", "liminalia.json (ui.*)"), bi("テーマ選択、配色、フォント、9スライス枠画像、ウィンドウ位置、画面文言の変更", "Pick a theme, colors, fonts, 9-slice frame images, window layout, and UI strings")],
              [bi("2. プロジェクトの CSS", "2. Project CSS"), bi("ui/*.css (ui.css)", "ui/*.css (ui.css)"), bi("CSS 変数（`--lm-*`）やパーツのクラス（`.lm-*`）に対するスタイルの上書き", "Override `--lm-*` CSS variables and `.lm-*` part selectors")],
              [bi("3. HTML テンプレートと画面 JS", "3. HTML templates and screen JS"), bi("ui/screens/<screen>/*", "ui/screens/<screen>/*"), bi("標準画面の DOM 構造の並べ替え、装飾要素の追加、画面開閉時の演出スクリプト追加", "Rearrange standard screen markup and attach custom open/close JavaScript hooks")],
              [bi("4. プラグインによる差し替え", "4. Plugin replacement"), bi("plugins/<id>/ (WebPlugin.screens)", "plugins/<id>/ (WebPlugin.screens)"), bi("独自の DOM や Canvas を使った完全なカスタム画面への置き換え", "Replace any system screen entirely with custom DOM or Canvas rendering")],
            ],
          },
          {
            kind: "p",
            text: bi(
              "同じ画面に対して HTML テンプレートとプラグインの `screens.*` の両方が存在する場合は、プラグインによる差し替えが優先されます。",
              "When both a copied HTML template and a plugin's `screens.*` hook target the same screen, the plugin replacement takes precedence.",
            ),
          },
        ],
      },
      {
        id: "themes",
        title: bi("テーマと ui 設定の構成", "Themes and ui settings"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "テーマ（`default`、`night`、`washi`、`pastel`、`school`、`mansion`、`future`、`terminal`、および縦長画面向けの `chat`）をベースに選び、`liminalia.json` の `ui`（または Studio の「ゲーム設定」画面）で個別の項目を上書きします。",
              "Select a base theme (`default`, `night`, `washi`, `pastel`, `school`, `mansion`, `future`, `terminal`, or portrait-oriented `chat`) and override individual properties under `ui` in `liminalia.json` or Studio's Game settings screen.",
            ),
          },
          {
            kind: "defs",
            items: [
              {
                term: bi("テキストとメッセージウィンドウ", "Text and message window"),
                meta: bi("ui.fonts / text / message / name / glyph / face", "ui.fonts / text / message / name / glyph / face"),
                desc: bi("フォント定義、文字サイズ、行間、禁則処理（`lineBreak`）、メッセージウィンドウの位置と 9スライス画像、名前欄、クリック待ちアイコン、顔窓の配置。", "Font declarations, font size, line height, CJK line-breaking rules, message window geometry and 9-slice frames, name box, click-wait icon, and face portrait window."),
              },
              {
                term: bi("選択肢と立ち絵演出", "Choices and character staging"),
                meta: bi("ui.choice / chara / tones / backgroundGrades", "ui.choice / chara / tones / backgroundGrades"),
                desc: bi("選択肢の位置（立ち絵の顔を避ける `avoid-faces` が既定）とボタン画像、口パクと呼吸揺れ、色調プリセット。", "Choice placement (`avoid-faces` by default) and button graphics, sprite lip sync and idle sway, and color-grading presets."),
              },
              {
                term: bi("タイトルとシステム画面", "Title and system screens"),
                meta: bi("ui.title / system / menuBar / ending / chapter", "ui.title / system / menuBar / ending / chapter"),
                desc: bi("タイトル画面の背景とメニュー配置、システム画面共通の配色とアクセントカラー、クイックメニューに表示する項目。", "Title background and menu alignment, shared system screen colors and accent color, and quick-menu buttons."),
              },
              {
                term: bi("操作、セーブ、音声、言語", "Controls, saves, audio, and languages"),
                meta: bi("ui.keys / input / saveSlots / sound / languages", "ui.keys / input / saveSlots / sound / languages"),
                desc: bi("キー割り当て、セーブスロット数と列数、既定音量、言語別のフォントと文字サイズ上書き。", "Key bindings, save slot grid dimensions, default volume sliders, and per-language typography overrides."),
              },
            ],
          },
        ],
      },
      {
        id: "css-vars",
        title: bi("プロジェクト CSS と CSS 変数", "Project CSS and CSS variables"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`ui.css` に登録したスタイルシート（例: `[\"ui/screens.css\"]`）はエンジンの標準 CSS の後に読み込まれます。Studio の「画面パーツとCSS」画面でプレビュー上の要素をクリックすると、対応するセレクタと CSS 変数を直接編集できます。",
              "Stylesheets listed in `ui.css` (for example `[\"ui/screens.css\"]`) load after built-in styles. Clicking any element on Studio's Screen parts and CSS preview reveals its selector and mapped CSS variables.",
            ),
          },
          {
            kind: "table",
            columns: [bi("変数、属性の接頭辞", "Prefix"), bi("対象", "Target")],
            monoCols: [0],
            rows: [
              [bi("--lm-*", "--lm-*"), bi("タイトルやセーブ、コンフィグなど標準システム画面の背景色、文字色、枠線、角丸、アクセントカラー", "Background, text, border, radius, and accent tokens across standard system screens")],
              [bi("--choice-*", "--choice-*"), bi("選択肢ボタンの背景、枠線、マウスオーバー時の色、余白", "Choice button fills, borders, hover states, and spacing")],
              [bi("--chat-* / --balloon-*", "--chat-* / --balloon-*"), bi("チャット画面（`ui.chat`）と吹き出し表示の色、角丸", "Chat screen (`ui.chat`) and speech-balloon styling tokens")],
              [bi("data-lm-*", "data-lm-*"), bi("エンジンが要素に付与する状態属性（選択中、既読、ロック中、空スロットなど）", "State attributes written by the player (selected, read, locked, empty slot, active tab)")],
            ],
          },
        ],
      },
      {
        id: "templates",
        title: bi("標準画面の HTML テンプレート", "HTML templates for built-in screens"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "標準の 9 画面（`title`、`menu`、`saveload`、`backlog`、`config`、`choice`、`confirm`、`help`、`ending`）は宣言的な HTML テンプレートで構築されています。`lim screens copy <画面>` または Studio の「この画面をカスタマイズ」を実行すると、`ui/screens/<画面>/<画面>.html` にコピーされ、`liminalia.json` の `ui.templates` に登録されます。",
              "Nine built-in screens (`title`, `menu`, `saveload`, `backlog`, `config`, `choice`, `confirm`, `help`, and `ending`) are built from declarative HTML templates. Run `lim screens copy <screen>` or click Customize in Studio to copy a template to `ui/screens/<screen>/<screen>.html` and register it under `ui.templates`.",
            ),
          },
          {
            kind: "table",
            columns: [bi("属性", "Attribute"), bi("役割", "Role")],
            monoCols: [0],
            rows: [
              [bi("data-part", "data-part"), bi("画面内の論理パーツ名。パーツ単位の部分コピー（`--part`）でも使われる", "Identifies a logical part of the screen; also used for partial overrides (`--part`)")],
              [bi("data-role", "data-role"), bi("ボタンの動作やリストの反復スロットをエンジンに結び付ける（例: `start`、`continue`、`close`、`slot`）", "Binds interactive behavior or repeating item slots (such as `start`, `continue`, `close`, `slot`)")],
              [bi("data-text", "data-text"), bi("標準文言テーブル（言語切替対応）のキーを要素のテキストに流し込む（例: `confirm.yes`）", "Populates localized UI strings by key (for example `confirm.yes`)")],
              [bi("data-value / data-show-when", "data-value / data-show-when"), bi("プレイ時間や章名などの動的値の埋め込みと、条件に応じた要素の表示切り替え", "Binds dynamic values (play time, chapter title) and conditional visibility")],
            ],
          },
          {
            kind: "code",
            lang: "html",
            code: `<div class="lm-screen lm-confirm" data-part="dialog">\n  <p class="lm-confirm-message" data-role="message"></p>\n  <div class="lm-panel-buttons" data-part="buttons">\n    <button type="button" data-role="ok" data-text="confirm.yes"></button>\n    <button type="button" data-role="cancel" data-text="confirm.no"></button>\n  </div>\n</div>`,
          },
        ],
      },
      {
        id: "screen-js",
        title: bi("画面用スクリプトと検証ルール", "Screen scripts and template validation"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "テンプレートと同じフォルダに `ui/screens/<画面>/<画面>.js`（`lim screens js <画面>` でひな形を生成）を置くと、画面を開いたときや閉じたときに DOM アニメーションや独自の補助処理をフックできます。標準テンプレートとの差分確認は `lim screens diff <画面>`、標準への復元は `lim screens reset <画面>` で行います。",
              "Placing `ui/screens/<screen>/<screen>.js` next to a copied template (scaffolded with `lim screens js <screen>`) lets you hook custom DOM animations when the screen mounts or closes. Inspect changes against the built-in template with `lim screens diff <screen>` or revert with `lim screens reset <screen>`.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "プロジェクトのテンプレートは読み込み時に安全な HTML サニタイズを通したうえで構築され、`lim check` が必須の `data-role`（確認画面の `ok` と `cancel` など）の欠落や未知の属性値を静的に検出します。",
              "Copied templates are sanitized when loaded, and `lim check` statically verifies that required `data-role` elements (such as `ok` and `cancel` on `confirm`) remain intact and no unknown role or text keys are used.",
            ),
          },
        ],
      },
    ],
  },
];
