import { bi, type SpecChapter } from "./types";

export const EXTEND_CHAPTERS: SpecChapter[] = [
  {
    id: "plugins",
    group: "extend",
    title: bi("プラグイン SDK", "Plugin SDK"),
    summary: bi(
      "@liminalia/sdk のエントリポイント、カスタムコマンド、描画レイヤー、システム画面差し替え、Studio 拡張画面、テスト支援の仕様。",
      "Specifications for @liminalia/sdk entry points, custom commands, web renderers, system screen replacements, Studio panels, and testing helpers.",
    ),
    lead: bi(
      "プラグインは `@liminalia/sdk` が公開する型と定義関数を使って記述します。SDK 自体はランタイム依存を持たず、`lim` CLI、プレイヤー、Liminalia Studio の各ホストがプラグインの `package.json` に宣言されたエントリポイントを読み込んで実行します。",
      "Plugins are authored against the zero-dependency `@liminalia/sdk` package. Each host (`lim` CLI, the web player, and Liminalia Studio) loads only the entry points declared in the plugin's `package.json`.",
    ),
    packages: ["@liminalia/sdk", "@liminalia/plugin-host"],
    sections: [
      {
        id: "structure",
        title: bi("プラグイン構成とエントリポイント", "Package layout and entry points"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "プロジェクト固有のプラグインは `plugins/<名前>/` に配置し、`liminalia.json` の `plugins` 配列に ID を追加します。ひな形は `lim plugin new <名前>`（`--template basic|minigame`）で生成できます。",
              "Place project plugins under `plugins/<name>/` and list their IDs in `plugins` inside `liminalia.json`. Scaffold a new plugin with `lim plugin new <name>` (`--template basic|minigame`).",
            ),
          },
          {
            kind: "table",
            columns: [bi("SDK インポート先", "SDK subpath"), bi("package.json の exports", "Plugin export"), bi("役割", "Role")],
            monoCols: [0, 1],
            rows: [
              [bi("@liminalia/sdk", "@liminalia/sdk"), bi("./commands", "./commands"), bi("シナリオで使える `@コマンド` のパラメータ型、構文チェック、ランタイム状態遷移の定義", "Define custom `@commands`, parameter schemas, static checks, and runtime state transitions")],
              [bi("@liminalia/sdk/web", "@liminalia/sdk/web"), bi("./web", "./web"), bi("コマンドの DOM / Canvas 描画、セーブからの画面復元、標準システム画面の差し替え、録画時の自動進行（`ctx.offer`）", "Browser rendering, save restoration, system screen replacement, and automated recording hooks (`ctx.offer`)")],
              [bi("@liminalia/sdk/studio", "@liminalia/sdk/studio"), bi("./studio", "./studio"), bi("Studio の「プラグイン」タブに追加する編集画面やインスペクタ拡張、シーンに合う素材候補（`suggestAssets`）", "Custom visual panels in Studio's Plugins tab and context-aware asset suggestions (`suggestAssets`)")],
              [bi("@liminalia/sdk/studio-server", "@liminalia/sdk/studio-server"), bi("./studio-server", "./studio-server"), bi("Studio の開発サーバー側で動くローカルファイル操作や外部連携ルート", "Node-side routes running inside Studio's development server")],
              [bi("@liminalia/sdk/import", "@liminalia/sdk/import"), bi("./import", "./import"), bi("外部形式や独自マクロを `.lim` へ変換するインポータ拡張", "Custom tag or script importers into `.lim`")],
              [bi("@liminalia/cli/testing", "@liminalia/cli/testing"), bi("-", "-"), bi("プラグインのコマンドと状態復元をヘッドレスで検証するテストハーネス", "Headless test harness for verifying plugin commands and save/load state")],
            ],
          },
        ],
      },
      {
        id: "commands-web",
        title: bi("カスタムコマンドと描画、状態復元", "Custom commands, rendering, and state restoration"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "一時的な演出（出して消えるテロップなど）は描画関数だけで完結します。画面上に残り続ける要素（スタンプ、独自ゲージ、ミニゲーム盤面など）を扱うコマンドでは、ランタイム状態に JSON データを記録し、ロード時や Studio の行ジャンプ時に `./web` 側の復元フックから同じ画面を再構築します。",
              "Transient effects only need a presenter hook. Persistent visual elements record JSON-serializable state in the runtime so `./web` can reconstruct the exact DOM or Canvas state on save load and Studio cursor jumps.",
            ),
          },
          {
            kind: "code",
            lang: "ts",
            code: `import { defineCommands } from "@liminalia/sdk";\n\nexport default defineCommands({\n  commands: {\n    caption: {\n      summary: "画面中央に短い見出しを出す",\n      positional: ["text"],\n      params: {\n        text: { type: "string", required: true },\n        time: { type: "duration", default: "1200ms" },\n      },\n    },\n  },\n});`,
          },
          {
            kind: "p",
            text: bi(
              "プレイヤーの入力を待つ独自画面やミニゲームを作る場合は、選べる操作候補を `ctx.offer` で通知しておくと、`lim shot --video` の自動録画や `lim playtest` が止まらずに進行できます。キーやゲームパッドの標準操作は `bindPlayerInput` で共通化できます。",
              "When a custom screen waits for player interaction, calling `ctx.offer` exposes selectable actions so `lim shot --video` recordings and `lim playtest` runs can advance automatically.",
            ),
          },
        ],
      },
      {
        id: "data-schemas",
        title: bi("作品のデータの形（データスキーマ宣言）", "Project data shapes"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "プラグインが `data/*.json` に置く独自データの構造（フィールドの型、参照する素材フォルダ、ラベル、変数名）を宣言すると、`lim check` が JSON の型と参照切れを自動検査し、Studio の「プラグイン」画面の「データ」欄に編集フォームが自動生成されます。Studio 上で素材やラベルの名前を変更した際も、宣言されたデータ内の参照が自動で書き換わります。",
              "Declaring schemas for `data/*.json` files gives you static validation in `lim check`, auto-generated editing forms under Studio's Plugins > Data view, and automatic reference updates whenever assets, scenes, or variables are renamed.",
            ),
          },
        ],
      },
      {
        id: "official-catalog",
        title: bi("公式プラグイン一覧", "Official plugin catalog"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "演出や探索、制作支援の標準機能はすべてエンジン本体に統合されており、公式プラグインカタログは外部ランタイムや外部トンネルの設定を伴う 3 本で構成されています。`lim plugin install <ID>` または Studio のプラグイン画面から導入できます。",
              "Standard staging, adventure, and authoring features are built into the core engine. The official catalog focuses on three plugins that bridge external runtimes or tunnels, installable via `lim plugin install <id>` or Studio.",
            ),
          },
          {
            kind: "table",
            columns: [bi("プラグイン ID", "Plugin ID"), bi("種別", "Scope"), bi("概要", "Description")],
            monoCols: [0],
            rows: [
              [bi("live2d", "live2d"), bi("作品向け", "Game plugin"), bi("Live2D Cubism モデルを立ち絵として描画する（要 Cubism Core 配置）", "Renders Live2D Cubism models as character sprites (requires Cubism Core)")],
              [bi("spine", "spine"), bi("作品向け", "Game plugin"), bi("Spine 骨格アニメーションを立ち絵として描画する（要 Spine ランタイム配置）", "Renders Spine skeleton animations as character sprites (requires Spine runtime)")],
              [bi("remote-connect", "remote-connect"), bi("制作ツール", "Tool plugin"), bi("Cloudflare Tunnel と Cloudflare Access を通じて外出先から Studio に接続する", "Connects to Studio from outside the LAN through Cloudflare Tunnel and Access")],
            ],
          },
        ],
      },
    ],
  },
  {
    id: "models",
    group: "extend",
    title: bi("Live2D と Spine", "Live2D and Spine"),
    summary: bi(
      "公式プラグイン live2d と spine によるモデル立ち絵のランタイム配置、cast.json 登録、表情とモーション切り替えの仕様。",
      "Configuring Live2D Cubism and Spine runtimes, registering models in cast.json, and switching expressions, motions, and lip sync.",
    ),
    lead: bi(
      "公式プラグインの `live2d` と `spine` を導入すると、静止画やパーツ合成立ち絵と同じ `@chara` コマンドの記法のまま、Live2D Cubism モデルや Spine 骨格アニメーションを立ち絵として表示できます。",
      "With the official `live2d` and `spine` plugins installed, Live2D Cubism models and Spine skeletons work seamlessly through the standard `@chara` command alongside image and layered sprites.",
    ),
    packages: ["@liminalia/web", "@liminalia/sdk"],
    sections: [
      {
        id: "runtimes",
        title: bi("外部ランタイムの配置", "Placing external runtimes"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "ライセンス規約に基づき、各プロプライエタリランタイムはエンジン本体には同梱していません。各提供元のライセンスに同意して入手したファイルをプロジェクト内に配置します。",
              "Proprietary model runtimes are not bundled with the engine. Obtain the runtime under each vendor's license and place it in your project folder:",
            ),
          },
          {
            kind: "table",
            columns: [bi("プラグイン", "Plugin"), bi("配置先パス", "Target path"), bi("モデルファイルの置き場", "Model asset folder")],
            monoCols: [0, 1, 2],
            rows: [
              [bi("live2d", "live2d"), bi("assets/others/live2d/live2dcubismcore.min.js", "assets/others/live2d/live2dcubismcore.min.js"), bi("assets/chara/<モデル>/ (*.model3.json)", "assets/chara/<model>/ (*.model3.json)")],
              [bi("spine", "spine"), bi("assets/others/spine/", "assets/others/spine/"), bi("assets/chara/<モデル>/ (*.skel / *.json, *.atlas)", "assets/chara/<model>/ (*.skel / *.json, *.atlas)")],
            ],
          },
        ],
      },
      {
        id: "cast-variants",
        title: bi("cast.json への登録と差分切り替え", "Registering in cast.json and switching variants"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`cast.json` のキャラクター定義でモデルファイルを指定し、差分名（`variants`）に表情やモーション、スキンの組み合わせを割り当てます。シナリオからは通常の立ち絵と同じく `@chara アカリ smile at=center` のように差分名で呼び出し、ボイスの音量に応じた口パクと自動まばたき、Studio の立ち絵サムネイル生成にも対応します。",
              "Point a character appearance in `cast.json` at the model file and map variant names to expression, motion, or skin combinations. Scripts trigger them with `@chara Akari smile at=center`, with automatic lip sync, blinking, and Studio thumbnail previews.",
            ),
          },
        ],
      },
    ],
  },
  {
    id: "import",
    group: "extend",
    title: bi("シナリオのインポートと書き戻し", "Script import and export"),
    summary: bi(
      "TyranoScript（.ks）のインポートと書き戻し、Ink（.ink）、Yarn Spinner（.yarn）、Ren'Py（.rpy）、Twine（.twee）の変換仕様。",
      "Conversion rules for importing TyranoScript (.ks), Ink (.ink), Yarn Spinner (.yarn), Ren'Py (.rpy), and Twine (.twee), plus writing back to .ks.",
    ),
    lead: bi(
      "Liminalia は他形式のシナリオファイルを `.lim` プロジェクトへ変換するインポータと、TyranoScript（`.ks`）との間で編集内容を書き戻すバックポート機能を備えています。新規作成時の `lim new --from-*`、既存プロジェクトへの `lim import*`、または Studio のテキストインポートから利用できます。",
      "Liminalia includes importers for external script formats into `.lim` projects as well as a backport tool for writing `.lim` edits back to TyranoScript (`.ks`), available via `lim new --from-*`, `lim import*`, and Studio.",
    ),
    packages: ["@liminalia/ks-import", "@liminalia/story-import", "@liminalia/cli"],
    sections: [
      {
        id: "tyrano-import",
        title: bi("TyranoScript（.ks）のインポート", "TyranoScript (.ks) import"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`lim new <出力先> --from-tyrano <元フォルダ>` または `lim import` は、`data/scenario/*.ks` とマクロ定義を解析して `.lim`、`liminalia.json`、`cast.json` を生成します。`--assets` を付けると背景、立ち絵、音声素材も対応フォルダへコピーします。",
              "`lim new <dest> --from-tyrano <source>` and `lim import` parse `data/scenario/*.ks` and macro definitions into `.lim`, `liminalia.json`, and `cast.json`. Passing `--assets` copies background, sprite, and audio files into their corresponding folders.",
            ),
          },
          {
            kind: "list",
            items: [
              {
                key: bi("タグと式の変換", "Tags and expressions"),
                text: bi("背景、立ち絵（登録と差分切り替え）、メッセージとルビ、選択肢とジャンプ、`[if]` / `[elsif]` / `[else]`、`[eval]` による変数代入、マクロ定義を対応する `.lim` コマンドと式へ変換する。", "Converts backgrounds, character sprites, dialogue and ruby, choices and jumps, `[if]` / `[elsif]` / `[else]` branches, `[eval]` assignments, and macros into `.lim` commands and expressions."),
              },
              {
                key: bi("本文一致の検証とレポート", "Text verification and report"),
                text: bi("変換の前後で台詞と地の文の文字が欠落していないかを自動照合し、直接対応しない独自タグやインライン JavaScript（`[iscript]`）はコメント行として残したうえで変換レポートに件数と行番号を出力する。", "Verifies character-for-character dialogue preservation and preserves unmapped custom tags or `[iscript]` blocks as comments listed in the conversion report."),
              },
            ],
          },
        ],
      },
      {
        id: "tyrano-backport",
        title: bi("TyranoScript への書き戻し（lim backport）", "Writing back to TyranoScript (lim backport)"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`lim backport` は、インポート時点の基準データ（`--make-base` で作成）と現在の `.lim` の差分を比較し、変更された台詞やコマンドだけを元の `.ks` ファイルへ反映します。書き戻した `.ks` は再度インポートして現在の `.lim` と突き合わせることで整合性を確認します。`@while` など `.ks` に対応する構文がない箇所はレポートに出力されます。",
              "`lim backport` compares current `.lim` files against a recorded baseline (`--make-base`) and writes modified lines and commands back into the original `.ks` files, re-importing the result to verify equivalence and reporting any `.lim`-only constructs such as `@while`.",
            ),
          },
        ],
      },
      {
        id: "ink-yarn-renpy-twine",
        title: bi("Ink、Yarn Spinner、Ren'Py、Twine のインポート", "Ink, Yarn Spinner, Ren'Py, and Twine import"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`@liminalia/story-import` は 4 つの対話シナリオ形式を共通の中間表現から `.lim` に変換します。物語末尾の動作は `--end title|stop|return`（既定は `title`）で指定できます。",
              "`@liminalia/story-import` converts four interactive story formats into `.lim`. Use `--end title|stop|return` (default `title`) to control what happens at the end of a story.",
            ),
          },
          {
            kind: "table",
            columns: [bi("形式", "Format"), bi("コマンド", "Command"), bi("主な変換対象", "Converted constructs")],
            monoCols: [1],
            rows: [
              [bi("Ink（`.ink`）", "Ink (`.ink`)"), bi("lim import-ink", "lim import-ink"), bi("knot と stitch（ラベル）、選択肢（`*`、`+`）、分岐（`->`）、変数と条件、演出用の `#タグ` 対応表", "Knots and stitches (labels), `*` / `+` choices, `->` diverts, variables and conditions, and `#tag` mappings")],
              [bi("Yarn Spinner 2 / 3（`.yarn`）", "Yarn Spinner 2 / 3 (`.yarn`)"), bi("lim import-yarn", "lim import-yarn"), bi("ノード（ラベル）、話者付き台詞、`->` 選択肢、`<<jump>>`、`<<set>>`、`<<if>>`、演出コマンド対応表", "Nodes, `Speaker:` lines, `->` shortcut options, `<<jump>>`, `<<set>>`, `<<if>>`, and command mappings")],
              [bi("Ren'Py（`.rpy`）", "Ren'Py (`.rpy`)"), bi("lim import-renpy", "lim import-renpy"), bi("`define Character`、`label`、`scene` / `show` / `hide`、`play music` / `sound`、`menu`、`if` / `elif` / `else`、`$` 単純代入、素材のコピー（`--no-assets` で省略可）", "`define Character`, `label`, `scene` / `show` / `hide`, `play music` / `sound`, `menu`, `if` blocks, simple `$` assignments, and asset copying")],
              [bi("Twine / Twee 3（`.twee`、`.tw`）", "Twine / Twee 3 (`.twee`, `.tw`)"), bi("lim import-twine", "lim import-twine"), bi("パッセージ（ラベル）、リンク選択肢、および Harlowe、SugarCube、Chapbook、Snowman の各マクロ書式の変数と条件分岐", "Passages, link choices, and variables/conditionals across Harlowe, SugarCube, Chapbook, and Snowman formats")],
            ],
          },
        ],
      },
    ],
  },
];
