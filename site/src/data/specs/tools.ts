import { bi, type SpecChapter } from "./types";

export const TOOLS_CHAPTERS: SpecChapter[] = [
  {
    id: "start",
    group: "tools",
    title: bi("コマンドライン（lim）", "Command line (lim)"),
    summary: bi(
      "lim CLI のインストール、プロジェクト作成、開発サーバー、構文チェック、専門と配信サブコマンドの一覧。",
      "Installing the lim CLI, creating projects, running the dev server, and using core, specialized, and publishing subcommands.",
    ),
    lead: bi(
      "`@liminalia/cli` が提供する `lim` コマンドは、プロジェクトの作成、開発サーバーの起動、構文チェック、自動テスト、スクリーンショットと動画撮影、マルチプラットフォーム書き出し、ストア提出を端末や CI から実行します。Studio で作成したプロジェクトと完全に同じファイルを扱うため、いつでも行き来できます。",
      "The `lim` CLI (`@liminalia/cli`) handles project scaffolding, dev servers, syntax checks, headless tests, screenshots and video capture, multi-platform builds, and store uploads from the terminal or CI. It operates on the exact same project files as Liminalia Studio.",
    ),
    packages: ["@liminalia/cli"],
    sections: [
      {
        id: "setup",
        title: bi("インストールとプロジェクト作成", "Installation and project creation"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "Node.js（22.23.4 以上の 22 系、24.22.1 以上の 24 系、または 26.12.1 以上）がインストールされた環境で動作します。",
              "Requires Node.js 22 (22.23.4+), 24 (24.22.1+), or 26 (26.12.1+).",
            ),
          },
          {
            kind: "code",
            lang: "bash",
            code: `npm install -g @liminalia/cli\nlim new my-story --title "星見の丘"\ncd my-story\nlim dev`,
          },
          {
            kind: "p",
            text: bi(
              "`lim dev` が表示する URL をブラウザで開くとゲームが起動します。エディタで `.lim` を保存すると画面上に更新通知が表示され、現在のページから即座に読み直して確認できます。`lim new` には空構成の `--blank`、英語ひな形の `--lang en`、GitHub Actions を追加する `--ci`、AI ガイドを添える `--ai`、既存エンジンから変換して始める `--from-tyrano` / `--from-renpy` / `--from-ink` / `--from-yarn` / `--from-twine` を指定できます。",
              "Open the URL printed by `lim dev` in a browser to test play; saving a `.lim` file prompts an instant in-place reload from the current page. `lim new` accepts `--blank`, `--lang en`, `--ci`, `--ai`, or `--from-tyrano` / `--from-renpy` / `--from-ink` / `--from-yarn` / `--from-twine`.",
            ),
          },
        ],
      },
      {
        id: "core-commands",
        title: bi("基本コマンド", "Core commands"),
        blocks: [
          {
            kind: "table",
            columns: [bi("コマンド", "Command"), bi("役割", "Purpose")],
            monoCols: [0],
            rows: [
              [bi("lim new <dir>", "lim new <dir>"), bi("テンプレートまたは他エンジンのプロジェクトから新規プロジェクトを作成する", "Create a new project from a template or imported project")],
              [bi("lim dev / lim studio", "lim dev / lim studio"), bi("テストプレイ用の開発サーバー（`dev`）、または Studio 用開発サーバーを起動する", "Start the player dev server (`dev`) or Studio backend server")],
              [bi("lim check / lim explain", "lim check / lim explain"), bi("プロジェクト全体の構文チェックを実行する。`explain` は診断コードの詳細と修正例を表示する", "Run full project syntax validation; `explain` prints examples for a diagnostic code")],
              [bi("lim fmt / lim rename", "lim fmt / lim rename"), bi("`.lim` の書式整形と、ラベル、ファイル、変数、キャラクター、話者、素材、マクロの一括改名", "Format `.lim` files or rename labels, files, variables, characters, assets, and macros across the project")],
              [bi("lim query / lim trace", "lim query / lim trace"), bi("ラベルや変数、素材の参照箇所検索（`query`）と、画面なしのヘッドレス実行（`trace`）", "Inspect label, variable, and asset references (`query`) or execute headlessly (`trace`)")],
              [bi("lim coverage / lim overflow", "lim coverage / lim overflow"), bi("全ルートテストによる未到達行とエンディング確認、多言語の枠あふれとルビ重なり検査", "Run the all-routes test (`coverage`) or multi-language text overflow and ruby collision check (`overflow`)")],
              [bi("lim shot / lim profile", "lim shot / lim profile"), bi("指定箇所やシステム画面のスクリーンショットと動画録画（`--video`）、ページ別の負荷計測", "Capture screenshots or `--video` recordings (`shot`) and measure runtime performance (`profile`)")],
              [bi("lim stats / lim unused / lim size", "lim stats / lim unused / lim size"), bi("文字数集計、未使用素材の検出、書き出しサイズの内訳確認", "Report character counts (`stats`), unreferenced assets (`unused`), and bundle sizes (`size`)")],
              [bi("lim build / lim doctor / lim clean", "lim build / lim doctor / lim clean"), bi("各プラットフォーム向け書き出し、署名鍵や SDK の事前確認、中間成果物の整理", "Export builds (`build`), verify toolchains and signing keys (`doctor`), or clean build caches (`clean`)")],
              [bi("lim mcp / lim ai-guide", "lim mcp / lim ai-guide"), bi("MCP サーバーの起動と、プロジェクト向け `AGENTS.md` / `CLAUDE.md` の生成と同期", "Start the MCP server (`mcp`) or sync `AGENTS.md` and `CLAUDE.md` (`ai-guide`)")],
              [bi("lim plugin / lim migrate", "lim plugin / lim migrate"), bi("プラグインの検索と導入、ひな形作成、およびプロジェクト書式のマイグレーション", "Manage plugins (`plugin`) or upgrade project format versions (`migrate`)")],
            ],
          },
        ],
      },
      {
        id: "specialized-commands",
        title: bi("専門と配信のコマンド", "Specialized and publishing commands"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "制作工程やストア配信に特化したサブコマンドも、プラグインの導入なしで本体に標準搭載されています。",
              "Production workflow and store-publishing commands are built directly into the CLI without installing plugins.",
            ),
          },
          {
            kind: "table",
            columns: [bi("コマンド", "Command"), bi("役割", "Purpose")],
            monoCols: [0],
            rows: [
              [bi("lim test / lim reach / lim regress", "lim test / lim reach / lim regress"), bi("`.limtest` とセーブ互換テストの実行、任意行への到達ルート探索、画面描画の視覚回帰テスト", "Run `.limtest` and save regression suites, solve routes to a line (`reach`), or compare visual snapshots (`regress`)")],
              [bi("lim psd / lim screens", "lim psd / lim screens"), bi("PSD / PSB からのパーツ合成立ち絵の切り出し登録、標準システム画面テンプレートのコピーと差分確認", "Import layered sprites from PSD/PSB (`psd`) and copy or diff standard screen templates (`screens`)")],
              [bi("lim i18n / lim voice-script / lim voice-lock", "lim i18n / lim voice-script / lim voice-lock"), bi("CSV / XLIFF 翻訳入出力、ボイス収録用の台本出力（HTML / テキスト）、収録後の台詞変更ロック検査", "Export/import CSV or XLIFF translations, generate voice recording scripts, and lock recorded lines")],
              [bi("lim prose / lim script-export", "lim prose / lim script-export"), bi("地の文と台詞の外部校正用テキスト抽出と書き戻し、閲覧用テキストや HTML への出力", "Extract and re-apply prose for proofreading (`prose`) or export readable scripts (`script-export`)")],
              [bi("lim import* / lim backport", "lim import* / lim backport"), bi("TyranoScript、Ink、Yarn Spinner、Ren'Py、Twine からの変換と、編集内容の `.ks` への書き戻し", "Import from TyranoScript, Ink, Yarn Spinner, Ren'Py, or Twine, and write edits back to `.ks` (`backport`)")],
              [bi("lim context / lim gate", "lim context / lim gate"), bi("AI 編集用のシーン前提と到達変数の抽出、作業コピー変更に対する一括検証ゲート", "Extract scene context and reaching variables for AI (`context`) or validate working-copy edits (`gate`)")],
              [bi("lim pack / lim patch / lim update-*", "lim pack / lim patch / lim update-*"), bi("DLC 追加パック作成、前回ビルドとの差分パッチ生成、アップデート用署名鍵とマニフェスト生成", "Build DLC packs (`pack`), differential patches (`patch`), and signed update manifests (`update-manifest`)")],
              [bi("lim playtest / lim publish / lim crash", "lim playtest / lim publish / lim crash"), bi("書き出し済みブラウザ版の通し自動プレイ、Steam / itch.io へのアップロード、クラッシュレポートのソースマップ復元", "Auto-play exported builds (`playtest`), upload to Steam or itch.io (`publish`), and symbolicate crash reports (`crash`)")],
            ],
          },
        ],
      },
      {
        id: "flags-exit",
        title: bi("共通オプションと終了コード", "Common flags and exit codes"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("`--restricted`", "`--restricted`"),
                text: bi("すべてのコマンドに指定可能。プロジェクト内のプラグインコードや画面用スクリプトを一切実行せずに検査や読み込みを行う（信頼できない外部プロジェクトの確認用）。", "Accepted by every command; disables executing project plugin code and custom screen scripts when inspecting untrusted projects."),
              },
              {
                key: bi("`--lang en` / `LIMINALIA_LANG`", "`--lang en` / `LIMINALIA_LANG`"),
                text: bi("ヘルプ、診断メッセージ、進行表示を英語に切り替える。", "Switches CLI usage, diagnostic messages, and progress output to English."),
              },
              {
                key: bi("`--json` / `--github`", "`--json` / `--github`"),
                text: bi("機械可読な JSON 出力、または GitHub Actions の行アノテーション形式で結果を出力する。エラー検出時は非ゼロの終了コードを返す。", "Formats output as machine-readable JSON or GitHub Actions workflow annotations, exiting with a non-zero code on failure."),
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "studio",
    group: "tools",
    title: bi("Liminalia Studio", "Liminalia Studio"),
    summary: bi(
      "Studio の .lim 正本原則、画面構成、オーバーレイ編集、立ち絵位置調整、動画収録、ブラウザ版とスマートフォン接続の仕様。",
      "Architecture of Liminalia Studio: single-source .lim editing, workspaces, stage overlays, sprite positioning, video capture, and browser or phone access.",
    ),
    lead: bi(
      "Liminalia Studio は、シナリオのテキスト編集とリアルタイムのビジュアル調整を統合した制作環境です。独自の中間バイナリを持たず、どの画面で操作しても常にプレーンテキストの `.lim` と JSON 設定ファイルを正本として読み書きします。",
      "Liminalia Studio combines direct `.lim` script authoring with live visual staging. It never locks projects into opaque binary files: every visual panel reads from and writes directly back to plain `.lim` scripts and JSON configuration files.",
    ),
    packages: ["@liminalia/studio", "@liminalia/studio-desktop", "@liminalia/studio-mobile", "@liminalia/editor"],
    sections: [
      {
        id: "architecture",
        title: bi("設計原則と編集モデル", "Core principles and editing model"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("`.lim` と JSON の正本原則", "Single source of truth"),
                meta: bi("双方向同期", "round-trip text"),
                desc: bi("フォーム編集、ドラッグによる位置調整、フローチャートでのシーン追加はすべて `.lim` や `liminalia.json`、`cast.json` の該当箇所を直接更新する。外部エディタや Git での変更も即座に反映される。", "Inspector forms, drag handles, and flowchart edits rewrite the underlying `.lim`, `liminalia.json`, or `cast.json` lines directly, staying in sync with Git and external editors."),
              },
              {
                term: bi("オリジン分離プレビュー", "Origin-isolated preview"),
                meta: bi("セキュリティ境界", "origin split"),
                desc: bi("制作画面とゲームを実行するプレビューは異なるオリジンで分離して動作し、構造化された `postMessage` で現在行の状態や要素選択をやり取りする。", "The authoring UI and the live game preview run on separate origins and communicate strictly through structured `postMessage` channels."),
              },
              {
                term: bi("変更履歴と自動復旧", "Change history and crash recovery"),
                meta: bi(".liminalia/", ".liminalia/"),
                desc: bi("保存のたびに変更履歴を記録し、過去の時点との比較や復元を行える。デスクトップ版（Electron）は描画プロセスが異常終了してもウィンドウを自動で開き直す。", "Every save records a local snapshot for diffing and restoration, and the Electron desktop app automatically reloads unresponsive renderer windows."),
              },
            ],
          },
        ],
      },
      {
        id: "workspaces",
        title: bi("制作画面の構成とプレビュー同期", "Workspaces and preview synchronization"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "左のボタンで画面を切り替えます。シナリオを編集しながら、右側のプレビューと AI パネルを使えます。カーソル連動を有効にすると、シナリオ上の選択行における背景、立ち絵、BGM、変数の状態（この行の状態）を瞬時に再構築してプレビューへ描画します。",
              "Switch workspaces from the left sidebar while keeping the live preview and AI pane alongside your work. With cursor sync enabled, moving to any line in a script immediately reconstructs and renders the exact stage state at that point.",
            ),
          },
          {
            kind: "table",
            columns: [bi("画面", "Workspace"), bi("主な役割", "Primary role")],
            rows: [
              [bi("シナリオ", "Script"), bi("補完とリアルタイム構文チェック付きのテキスト編集、コマンドの編集フォーム、パーツ挿入（応用コマンドは「詳しい命令」に整理）、持続バー表示", "Text editing with autocomplete and live diagnostics, command inspector forms, part palette, and asset duration bars")],
              [bi("フローチャート", "Flowchart"), bi("シーンをカード、選択肢とジャンプを線として可視化する分岐図。カードの追加やジャンプ先の接続、AI 案の追加シーン比較に対応する", "Visual branch graph of scene cards and choice/jump edges, including draft overlays for AI proposals")],
              [bi("キャラクター、素材", "Characters and Assets"), bi("立ち絵と差分の管理、使用しているシナリオ行の一覧とジャンプ、音声の双方向連動試聴、未使用素材の整理、画像圧縮", "Sprite and variant management, usage lookup with jump-to-line, synced audio preview, unused asset cleanup, and compression")],
              [bi("ゲーム設定、画面パーツとCSS", "Game settings and Screen parts & CSS"), bi("`ui` 設定のグループ別フォーム編集、プレビュー上のクリックによる CSS セレクタ選択、標準画面テンプレートの複製と編集", "Grouped `ui` configuration forms, click-to-inspect CSS part styling, and built-in HTML template customization")],
              [bi("チェック、コメント", "Check and Comments"), bi("構文チェック、全ルートテストの未到達行、TODO、パフォーマンス計測、AI でテストプレイ、定期実行、およびテスト版フィードバック（`.liminalia-feedback.json`）の取り込み", "Diagnostics, unreached lines, TODOs, profiling, AI test play, scheduled routines, and importing `.liminalia-feedback.json` notes")],
            ],
          },
        ],
      },
      {
        id: "stage-overlay",
        title: bi("オーバーレイ編集とタイムライン", "Stage overlay editing and timeline"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`@camera` コマンドの編集中は、プレビュー上にカメラ範囲のガイド枠が重なります。ドラッグや矢印キーで中心位置、四隅のハンドルとホイールで倍率、上部ハンドルで回転角を直接操作でき、開始位置（`from-*`）の破線表示、倍率プリセット（標準、やや寄り、バストアップ、アップ）、表示中キャラクターの顔位置への自動合わせ、ガイド表示と仕上がり表示の切り替え、動きのその場再生に対応します。",
              "While editing a `@camera` line, an interactive framing guide overlays the preview: drag or use arrow keys to pan, drag corner handles or scroll to zoom, rotate with the top handle, snap to zoom presets or visible character faces, preview dashed `from-*` start frames, and replay the camera motion in place.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "複数コマンドが重なる演出シーンでは、タイムライン表示に切り替えることで背景、立ち絵、カメラ、音声の開始タイミングと時間幅を横軸で調整できます。",
              "For multi-layered transitions, the timeline view displays overlapping background, sprite, camera, and audio durations on a horizontal time axis.",
            ),
          },
        ],
      },
      {
        id: "cast-editor",
        title: bi("立ち絵の位置調整とパーツ管理", "Sprite positioning and cast editor"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "キャラクター画面（および `lim dev` の立ち絵調整ページ）では、複数キャラクターを画面上に並べた状態で立ち位置（`left`、`center`、`right`）、表示倍率（`scale`）、足元などの基準点（`anchorX`、`anchorY`）、顔枠の位置を見比べながら調整し、`cast.json` の `frame` に保存できます。複数キャラクターの頭頂と顎の位置から頭身のバランスを揃える補助ガイドも備えています。",
              "The Characters workspace (and the sprite alignment tool in `lim dev`) lets you place multiple characters side by side to tune standing slots, `scale`, `anchorX`/`anchorY`, and head-size proportions visually, writing coordinates straight to `frame` in `cast.json`.",
            ),
          },
        ],
      },
      {
        id: "video-recording",
        title: bi("ゲーム画面の動画収録", "Recording gameplay video"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "Studio の録画機能および `lim shot --video` は、BGM、効果音、ボイスを含めたゲーム画面を指定シーンから自動進行させて収録します。ブラウザの収録では WebM（環境に `ffmpeg` があれば MP4 変換にも対応）、CLI ではフレーム単位の決定論的な描画による MP4 出力を行い、`--split file|chapter` で章ごとの動画ファイルに分割して書き出せます。",
              "Studio's recorder and `lim shot --video` capture gameplay with synchronized BGM, sound effects, and voice tracks. Studio records WebM (and converts to MP4 when `ffmpeg` is available), while the CLI renders deterministic MP4 video with optional per-file or per-chapter splitting (`--split file|chapter`).",
            ),
          },
        ],
      },
      {
        id: "browser-mobile",
        title: bi("ブラウザ版 Studio とスマートフォン接続", "Studio in PC browsers and phone connection"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("PC のブラウザでフォルダを開く", "Open a folder in a PC browser"),
                text: bi("File System Access API に対応する Chromium 系ブラウザ（Chrome、Edge など）では、デスクトップアプリをインストールせずにローカルのプロジェクトフォルダを直接開いて編集とプレビューを行える（`@liminalia/studio-mobile`、Service Worker 駆動）。", "On Chromium-based desktop browsers supporting the File System Access API, you can open and edit a local project folder directly in the browser without installing the desktop app (`@liminalia/studio-mobile`)."),
              },
              {
                key: bi("同じ Wi-Fi のスマートフォンから接続", "Connect from a phone on the same Wi-Fi"),
                text: bi("デスクトップ版 Studio の上部メニューから QR コードを表示し、同じ LAN 上のスマートフォンやタブレットから接続できます。", "Scan the QR code in desktop Studio to connect a phone or tablet on the same Wi-Fi."),
                items: [
                  {
                    key: bi("できること", "What you can do"),
                    text: bi("実機画面でのプレビュー確認、シナリオの閲覧と編集、AI の承認やテストプレイ操作を行える。", "On-device previewing, script viewing and editing, AI approvals, and test play."),
                  },
                  {
                    key: bi("外出先からの接続", "Remote access"),
                    text: bi("公式プラグイン `remote-connect`（Cloudflare Access 経由）を利用できる。AI の承認と反映には LAN 接続と同じ制限が適用される。", "Available via the official `remote-connect` plugin over Cloudflare Access, with the same AI approval and adoption limits as LAN sessions."),
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "vscode",
    group: "tools",
    title: bi("VS Code 拡張機能", "VS Code extension"),
    summary: bi(
      "VS Code 拡張機能（.lim、.limtest の言語サーバー、JSON スキーマ検証、Quick Fix、ここからテストプレイ）の仕様。",
      "Specifications for the VS Code extension: .lim and .limtest language server, JSON Schema validation, Quick Fixes, and Play from here.",
    ),
    lead: bi(
      "公式の VS Code 拡張機能（Open VSX および Visual Studio Marketplace で配布）は、Studio と同じ解析エンジン（`@liminalia/lang`、`@liminalia/editor`）を Language Server として動かし、コードエディタ上での執筆とテストプレイ連携を提供します。",
      "The official VS Code extension (published on Open VSX and Visual Studio Marketplace) embeds the same `@liminalia/lang` and `@liminalia/editor` engine in a Language Server for fast script authoring and one-key test play.",
    ),
    packages: ["@liminalia/vscode", "@liminalia/editor", "@liminalia/lang"],
    sections: [
      {
        id: "features",
        title: bi("言語機能とスキーマ検証", "Language features and schema validation"),
        blocks: [
          {
            kind: "table",
            columns: [bi("機能", "Feature"), bi("動作仕様", "Specification")],
            rows: [
              [bi("シンタックスハイライト", "Syntax highlighting"), bi("シナリオ（`.lim`）とシナリオテスト（`.limtest`）のコマンド、話者名、インライン記法、式を色分けする", "TextMate grammars for `.lim` scripts and `.limtest` route tests")],
              [bi("入力補完とホバー説明", "Completion and hover docs"), bi("コマンド名、パラメータ名、ラベル、キャラクターと差分、`assets/` 内の素材パス、`@define` マクロの要約コメントを補完する", "Completes commands, parameters, labels, characters and variants, asset paths, and `@define` macro docstrings")],
              [bi("リアルタイム構文チェックと Quick Fix", "Diagnostics and Quick Fixes"), bi("ファイル編集のたびにプロジェクト全体の整合性を検査し、修正案（`hint`）がある診断には電球アイコンからワンクリック修正を提供する", "Runs project-wide diagnostics on edit and offers one-click Quick Fixes whenever a diagnostic carries a fix hint")],
              [bi("定義へ移動、参照検索、一括名前変更", "Go to definition, references, and rename"), bi("ジャンプ先ラベルやマクロ定義への移動（F12）、参照一覧、ラベルや変数やキャラクターのプロジェクト横断リネーム（F2）に対応する", "Supports F12 jump to labels/macros, Find References, and project-wide F2 symbol renaming")],
              [bi("書式整形と JSON 検証", "Formatting and JSON validation"), bi("標準フォーマッタとして `.lim` のインデントを整え、`liminalia.json`、`cast.json`、`lang/*.json` に同梱 JSON Schema を自動適用する", "Formats `.lim` files and automatically attaches bundled JSON Schemas to `liminalia.json`, `cast.json`, and `lang/*.json`")],
            ],
          },
        ],
      },
      {
        id: "studio-sync",
        title: bi("テストプレイと Studio 連携", "Play from here and Studio integration"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`.lim` ファイル上で「ここからテストプレイ」（macOS は `Cmd+Alt+P`、Windows と Linux は `Ctrl+Alt+P`、または右クリックメニュー）を実行すると、カーソル行までの進行状態を再現した状態で即座にゲーム画面を開きます。すでに該当プロジェクトを Liminalia Studio または `lim dev` で開いている場合はその実行中インスタンスを自動検出し、開いていない場合はバックグラウンドでサーバーを起動します。",
              "Running Play from here (`Cmd+Alt+P` on macOS, `Ctrl+Alt+P` on Windows/Linux, or from the editor context menu) reconstructs state up to the cursor line and opens the player immediately, reusing an already-open Liminalia Studio or `lim dev` session when available.",
            ),
          },
        ],
      },
      {
        id: "configuration",
        title: bi("設定項目と制限付きワークスペース", "Settings and restricted workspaces"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("`liminalia.node` / `liminalia.lim` / `liminalia.studioApp`", "`liminalia.node` / `liminalia.lim` / `liminalia.studioApp`"),
                meta: bi("VS Code 設定", "extension settings"),
                desc: bi("外部の Node.js 実行ファイル、`lim` CLI、または Liminalia Studio アプリ本体のパスを明示指定する場合に使う（空欄なら環境から自動検出）。", "Optional explicit paths for Node.js, the `lim` CLI, and the Liminalia Studio app bundle (auto-detected when left blank)."),
              },
              {
                term: bi("信頼されていないワークスペース", "Untrusted workspaces"),
                meta: bi("Workspace Trust", "Workspace Trust"),
                desc: bi("VS Code の制限付きモード（Untrusted Workspaces）では、プロジェクト内のプラグインコードおよび外部コマンドパスの設定を読み込まず、組み込みの静的構文チェックと補完のみを安全に動作させる。", "In VS Code Restricted Mode, custom binary paths and project plugin code are disabled so static syntax checks and completions run safely without code execution."),
              },
            ],
          },
        ],
      },
    ],
  },
];
