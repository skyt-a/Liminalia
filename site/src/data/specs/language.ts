import { bi, type SpecChapter } from "./types";

export const LANGUAGE_CHAPTERS: SpecChapter[] = [
  {
    id: "script",
    group: "language",
    title: bi("シナリオ言語（.lim）", "Script language (.lim)"),
    summary: bi(
      ".lim 形式の行種別、インライン記法、縦書きと NVL、コマンド、変数、条件分岐、マクロの文法仕様。",
      "Syntax specification for .lim scripts: line types, inline tags, vertical and NVL modes, commands, variables, control flow, and macros.",
    ),
    lead: bi(
      "Liminalia のシナリオは UTF-8 のテキストファイル（拡張子 `.lim`）で記述します。1 行が 1 クリック（1 ページ）または 1 つの制御に対応し、行頭の記号と `cast.json` の話者名だけで行の意味が一意に決まります。",
      "Liminalia scripts are plain UTF-8 text files (`.lim`). Each physical line corresponds to one click (page) or one control statement, and its meaning is determined unambiguously by the start of the line and the registered speakers in `cast.json`.",
    ),
    packages: ["@liminalia/lang", "@liminalia/runtime"],
    sections: [
      {
        id: "line-types",
        title: bi("行の種類と台詞", "Line types and dialogue"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "行頭の半角スペースとタブは字下げとして無視されます。本文の字下げとして表示したい空白には全角スペースを使います。行頭の制御記号をそのまま本文として出す場合は先頭に `\\` を付けます。",
              "Leading ASCII spaces and tabs are treated as indentation and ignored. Full-width spaces remain part of the displayed text. Prefix a leading control character with `\\` to display it literally.",
            ),
          },
          {
            kind: "table",
            columns: [bi("行頭の形", "Line start"), bi("種類", "Kind"), bi("記述例", "Example")],
            monoCols: [2],
            rows: [
              [bi("話者名 ＋ `「` `『` `（` `(`", "Speaker + `「` `『` `（` `(`"), bi("台詞（日本語）", "Dialogue (Japanese)"), bi("アカリ「着いた……っ」", "アカリ「着いた……っ」")],
              [bi("話者名 ＋ `\"` `“`（半角空白 1 つ可）", "Speaker + `\"` `“` (optional single space)"), bi("台詞（英語）", "Dialogue (English)"), bi('Akari "We made it."', 'Akari "We made it."')],
              [bi("`@` ＋ コマンド名", "`@` + command name"), bi("コマンド", "Command"), bi("@chara アカリ smile at=left", "@chara Akari smile at=left")],
              [bi("`# ` ＋ ラベル名", "`# ` + label name"), bi("ラベル（シーンの区切り）", "Label (scene boundary)"), bi("# observatory_gate", "# observatory_gate")],
              [bi("`//`", "`//`"), bi("コメント", "Comment"), bi("// ここから回想シーン", "// Flashback starts here")],
              [bi("上記以外（空行を除く）", "Anything else (non-empty)"), bi("地の文", "Narration"), bi("　坂の先に小さな天文台がある。", "A small observatory stood ahead.")],
            ],
          },
          {
            kind: "p",
            text: bi(
              "台詞として認識されるのは、`cast.json` の `speakers` に登録された話者名で始まる行のみです。日本語の括弧の前に空白を入れた行は地の文として扱われ、構文チェックが `unknown-speaker` で通知します。括弧や引用符はそのまま表示され、`liminalia.json` の `ui.text.quotes: \"strip\"` で非表示に切り替えられます。",
              "Only lines starting with a speaker registered in `speakers` of `cast.json` become dialogue. An unexpected space before Japanese brackets turns the line into narration and triggers an `unknown-speaker` warning. Surrounding quotes remain visible unless `ui.text.quotes` is set to `\"strip\"` in `liminalia.json`.",
            ),
          },
        ],
        subsections: [
          {
            id: "display-name",
            title: bi("名前欄の表示名", "Name shown in the name box"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "立ち絵の口パクやボイス音量の紐付けは元の話者のまま、名前欄の表示名だけを一時的に変更できます。1 行だけ変える場合は話者名の直後に `{name 表示名}` を添え、複数行にわたって維持する場合は `@name` と `@name-off` で囲みます。",
                  "You can override the text shown in the name box while keeping lip sync and voice volume tied to the underlying speaker. Attach `{name Shown}` right after the speaker for a single line, or use `@name` and `@name-off` across a span of lines.",
                ),
              },
              {
                kind: "code",
                lang: "lim",
                code: bi(
                  `アカリ{name ？？？}「誰かいるの？」\n@name アカリ as="館の案内人"\nアカリ「ようこそ天文台へ」\n@name-off アカリ`,
                  `Akari{name ???} "Is someone there?"\n@name Akari as="Observatory guide"\nAkari "Welcome to the observatory."\n@name-off Akari`,
                ),
              },
            ],
          },
        ],
      },
      {
        id: "inline",
        title: bi("インライン記法", "Inline notation"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "台詞と地の文の中では `{ … }` を使って装飾や進行制御を埋め込みます。本文中でエスケープが必要な文字は `{`、`}`、`\\` の 3 文字のみで、当てはまらない `{` は黙って表示せず構文エラーになります。",
              "Inside dialogue and narration, `{ … }` embeds text styling and flow control. Only `{`, `}`, and `\\` are special in body text; an unmatched or unknown `{` is reported as a syntax error rather than printed silently.",
            ),
          },
        ],
        subsections: [
          {
            id: "ruby",
            title: bi("ルビと傍点、文字装飾", "Ruby, emphasis dots, and text styling"),
            blocks: [
              {
                kind: "table",
                columns: [bi("記法", "Syntax"), bi("動作", "Behavior")],
                monoCols: [0],
                rows: [
                  [bi("{r 漢字|かんじ}", "{r 漢字|かんじ}"), bi("親文字にルビを振る。縦書きと横書きの両方に対応する", "Adds ruby reading aids above or beside characters in horizontal and vertical layouts")],
                  [bi("{dot 強調}", "{dot 強調}"), bi("文字に傍点を付ける", "Adds emphasis dots alongside each character")],
                  [bi("{b 太字} / {i 斜体}", "{b bold} / {i italic}"), bi("太字、斜体にする（ルビの外側を含め入れ子可能）", "Applies bold or italic weight (nestable around ruby and other tags)")],
                  [bi("{c #cc3333 文字}", "{c #cc3333 text}"), bi("指定範囲の文字色を変える", "Sets text color for the span")],
                  [bi("{size 28 文字}", "{size 28 text}"), bi("指定範囲の文字サイズ（px）を変える", "Overrides font size in pixels for the span")],
                  [bi("{mark #ffff6640 文字}", "{mark #ffff6640 text}"), bi("指定範囲にマーカー背景色を敷く", "Highlights the span with a background color")],
                  [bi("{fx wave strength=1.5 文字}", "{fx wave strength=1.5 text}"), bi("文字アニメーション（`shake`、`wave`、`pop`、`fade`、`glow`）を適用する", "Animates characters (`shake`, `wave`, `pop`, `fade`, `glow`)")],
                  [bi("{img icons/key.png 28}", "{img icons/key.png 28}"), bi("`assets/images/` の画像をインライン表示する（数値は高さ px）", "Embeds an image from `assets/images/` inline at the given pixel height")],
                ],
              },
            ],
          },
          {
            id: "noclick",
            title: bi("クリック待ち制御と動的テキスト", "Click flow and dynamic text"),
            blocks: [
              {
                kind: "table",
                columns: [bi("記法", "Syntax"), bi("動作", "Behavior")],
                monoCols: [0],
                rows: [
                  [bi("{= 式}", "{= expr}"), bi("変数や式の評価結果を文字列として埋め込む（例: `{= game.player_name}`）", "Interpolates the result of an expression (for example `{= game.player_name}`)")],
                  [bi("{click}", "{click}"), bi("同じページのまま、その位置でクリックを待つ", "Waits for a click mid-line without clearing the message window")],
                  [bi("{noclick}", "{noclick}"), bi("行末に置くとクリックを待たずに次の行へ進む（問いかけを残したまま `@choice` を出す場面など）", "Placed at the end of a line, advances immediately without waiting for a click")],
                  [bi("{br}", "{br}"), bi("メッセージウィンドウ内で改行する", "Inserts a line break within the current page")],
                  [bi("{speed 500ms …}", "{speed 500ms …}"), bi("囲んだ範囲だけ文字送りの間隔を変更する", "Changes character reveal interval for the enclosed span")],
                  [bi("{@chara アカリ smile}", "{@chara Akari smile}"), bi("文字がその位置まで表示された時点でコマンドを実行する", "Triggers a command when text reveal reaches that point")],
                  [bi("{seq A|B} / {cycle A|B}", "{seq A|B} / {cycle A|B}"), bi("同じ行を通るたびに出す文面を切り替える（他に `once`、`shuffle`。回数はセーブ対象）", "Varies text on repeated visits (`seq`, `cycle`, `once`, `shuffle`; visit counts persist in saves)")],
                ],
              },
            ],
          },
        ],
      },
      {
        id: "vertical-nvl",
        title: bi("縦書きと NVL", "Vertical writing and NVL"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`@vertical` でメッセージウィンドウを縦書きに、`@vertical-off` で横書きに戻します。`@nvl` を使うと画面全体を覆うノベル形式（NVL）に切り替わり、`@nvl-clear` で改ページ、`@nvl-off` で通常ウィンドウに戻ります。",
              "`@vertical` switches text layout to vertical writing and `@vertical-off` restores horizontal writing. `@nvl` switches to full-screen novel mode (NVL), where lines accumulate until `@nvl-clear` or `@nvl-off`.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "`liminalia.json` の `ui.nvlStyles` に名前付きのスタイル（背景色、余白、縦書きの有無、位置）を定義しておくと、`@nvl style=letter` のようにシーン単位で手紙や回想用の見た目を切り替えられます。",
              "Named presets defined under `ui.nvlStyles` in `liminalia.json` (background, padding, vertical orientation, bounds) let you switch NVL layouts per scene with `@nvl style=letter`.",
            ),
          },
        ],
      },
      {
        id: "commands",
        title: bi("コマンドの呼び出し規則", "Command syntax and parameters"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "コマンド行は `@コマンド名 名前なしのパラメータ… 名前=値 …` の順で記述します。名前なしのパラメータに名前を付けて書くと `positional-by-name` エラーになり、既定値と同じ値の記述も警告対象になります。全コマンドの一覧は[コマンドリファレンス](/reference/)にあります。",
              "Command lines follow `@name positional-args… key=value …`. Passing a positional parameter by name triggers `positional-by-name`, and redundant default values are flagged. Every built-in command is listed in the [command reference](/reference/).",
            ),
          },
          {
            kind: "table",
            columns: [bi("型", "Type"), bi("記述例", "Examples"), bi("規則", "Rule")],
            monoCols: [0, 1],
            rows: [
              [bi("duration", "duration"), bi("300ms, 1.5s", "300ms, 1.5s"), bi("単位（`ms` または `s`）が必須。数値のみはエラー", "Unit (`ms` or `s`) is required; bare numbers are rejected")],
              [bi("number / int", "number / int"), bi("3, -0.5, 100", "3, -0.5, 100"), bi("整数または小数", "Integer or floating-point literal")],
              [bi("bool", "bool"), bi("true, false", "true, false"), bi("小文字の `true` または `false`", "Lowercase `true` or `false`")],
              [bi("color", "color"), bi("#1e163b, #ffffffcc", "#1e163b, #ffffffcc"), bi("16 進カラーコード（透過度付き可）", "Hex color literal with optional alpha")],
              [bi("string", "string"), bi('hill.webp, "夜の丘"', 'hill.webp, "Night hill"'), bi("空白や `=` を含む場合は二重引用符で囲む", "Quote with double quotes when containing spaces or `=`")],
              [bi("expr", "expr"), bi("(game.speed * 2)", "(game.speed * 2)"), bi("丸括弧で囲むと実行時に式として評価する", "Wrap in parentheses to evaluate at runtime")],
              [bi("target", "target"), bi("#gate, ch2#start", "#gate, ch2#start"), bi("同一ファイル内の `#ラベル` または `ファイル#ラベル`", "`#label` in the same file or `file#label`")],
              [bi("variable", "variable"), bi("game.name, temp.pick", "game.name, temp.pick"), bi("結果を格納する変数パス（`@text-input` など）", "Destination variable path (such as `@text-input`)")],
            ],
          },
        ],
        subsections: [
          {
            id: "command-defaults",
            title: bi("コマンドの既定値と行単位の条件", "Project command defaults and per-line conditions"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "`liminalia.json` の `commandDefaults` にコマンドごとの省略時パラメータ（例: `\"bg\": { \"time\": \"600ms\" }`）を設定できます。組み込みコマンドだけでなく `@define` で定義したマクロにも適用されます。また、すべてのコマンド行には `if=(式)` を付与でき、偽のときはその行をスキップします。",
                  "`commandDefaults` in `liminalia.json` sets project-wide fallback values for omitted parameters (for example `\"bg\": { \"time\": \"600ms\" }`), applying to both built-in commands and `@define` macros. Any command line also accepts `if=(expr)` to run conditionally.",
                ),
              },
            ],
          },
          {
            id: "staging-effects",
            title: bi("色調、カメラ、画面転換、常駐表示", "Color tone, camera, transitions, and HUD"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "標準コマンドには背景や立ち絵の色調と被写界深度（`@tone`、`@bg` の `tone`）、2D カメラワーク（`@camera`、`@camera-reset`）、漫符や集中線（`@emote`、`@speedlines`、`@burst`）、暗転維持や切り替えタイミングを指定できる場面転換（`@scene-change`）、画面上に常駐するボタンや数値表示（`@hud-button`、`@hud-text`）、章扉（`@chapter-card`、`@chapter-end`）がすべて本体に統合されています。",
                  "Standard commands include color grading and depth of field (`@tone` and `tone` on `@bg`), 2D camera framing (`@camera`, `@camera-reset`), manga effects (`@emote`, `@speedlines`, `@burst`), staged transitions with timing hooks (`@scene-change`), persistent overlays (`@hud-button`, `@hud-text`), and chapter cards (`@chapter-card`, `@chapter-end`) out of the box.",
                ),
              },
            ],
          },
        ],
      },
      {
        id: "variables",
        title: bi("変数と式", "Variables and expressions"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "変数は寿命と共有範囲によって 4 つのスコープに分かれます。初期値は `liminalia.json` の `variables` に定義し、`@set` と `@let` では `=`、`+=`、`-=`、`*=`、`/=` が使えます。",
              "Variables fall into four scopes based on lifetime and persistence. Initial values live in `variables` in `liminalia.json`, and both `@set` and `@let` support `=`, `+=`, `-=`, `*=`, and `/=`.",
            ),
          },
          {
            kind: "table",
            columns: [bi("スコープ", "Scope"), bi("書き方", "Syntax"), bi("保存と有効範囲", "Persistence and visibility")],
            monoCols: [1],
            rows: [
              [bi("セーブ変数", "Save variable"), bi("game.trust", "game.trust"), bi("各セーブデータに保存される。巻き戻しで値も戻る", "Stored per save slot; rewinds along with page history")],
              [bi("システム変数", "System variable"), bi("system.cleared", "system.cleared"), bi("すべてのセーブデータで共有される（クリア記録や周回解放用）", "Shared across all save slots for clears and unlock flags")],
              [bi("一時変数", "Temporary variable"), bi("temp.retry", "temp.retry"), bi("現在のプレイ中のみ保持され、セーブには入らない", "Held only for the current session; excluded from save files")],
              [bi("ローカル変数", "Local variable"), bi("@let count = 0", "@let count = 0"), bi("宣言したファイルまたはマクロの内部でのみ参照できる", "Visible only inside the declaring file or macro")],
            ],
          },
          {
            kind: "p",
            text: bi(
              "式は JavaScript とは独立した決定論的な専用式言語です。四則演算、比較（`==` は型も比較）、論理演算（`&&`、`||`、`!`）、三項演算子、配列 `[1, 2]`、辞書 `{\"a\": 1}`、添字アクセス、および `visits(\"#ラベル\")` や `chapter()` などの組み込み関数（[式の関数](/reference/functions/)）をサポートします。",
              "Expressions use a deterministic, sandboxed expression language rather than arbitrary JavaScript: arithmetic, strict equality (`==`), boolean logic (`&&`, `||`, `!`), ternary `? :`, arrays `[1, 2]`, maps `{\"a\": 1}`, indexing, and built-in functions such as `visits(\"#label\")` and `chapter()` (see [expression functions](/reference/functions/)).",
            ),
          },
        ],
      },
      {
        id: "control-flow",
        title: bi("ラベル、選択肢、条件分岐", "Labels, choices, and control flow"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "ラベル（`# 名前`）はファイルのトップレベルにのみ配置でき、`@if` ブロックの内部には置けません（`label-in-if`）。ファイル間の移動は `@jump ファイル#ラベル`、サブルーチン呼び出しは `@call ファイル#ラベル` と `@return` を使います。",
              "Labels (`# name`) must sit at the top level of a file and cannot be placed inside `@if` blocks (`label-in-if`). Use `@jump file#label` to transfer flow, or `@call file#label` paired with `@return` for reusable scenes.",
            ),
          },
          {
            kind: "code",
            lang: "lim",
            code: bi(
              `@choice timeout=10s default=2\n- 天文台の扉を開ける -> #enter if=(game.has_key)\n- 窓から中を覗く -> #peek\n@end\n\n# peek\n@if visits("#peek") == 1\n　ガラス越しに古い望遠鏡が見えた。\n@else\n　中では誰も動いていない。\n@end`,
              `@choice timeout=10s default=2\n- Unlock the observatory door -> #enter if=(game.has_key)\n- Peer through the window -> #peek\n@end\n\n# peek\n@if visits("#peek") == 1\nAn old telescope was visible through the glass.\n@else\nNothing stirred inside.\n@end`,
            ),
          },
          {
            kind: "list",
            items: [
              {
                key: bi("選択肢の制御", "Choice options"),
                text: bi("各選択肢の末尾には `if=(式)`（表示条件）、`locked=(式)`（選択不可のまま表示）、`call=true`（ジャンプではなく呼び出し）、画像や座標パラメータを指定できます。", "Each option line accepts `if=(expr)` to hide, `locked=(expr)` to show disabled, `call=true` to return after the target, and per-option image or coordinates."),
              },
              {
                key: bi("繰り返し", "Loops"),
                text: bi("条件ループの `@while 条件` 〜 `@end` と、配列や辞書のキーを巡回する `@for 変数 in 式` 〜 `@end` を記述できます。", "Write `@while condition` ... `@end` for conditional loops and `@for item in expr` ... `@end` to iterate over arrays or dictionary keys."),
              },
            ],
          },
        ],
      },
      {
        id: "macros",
        title: bi("マクロと関数定義", "Macros and functions"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "複数のコマンドや台詞のまとまりには `@define` で名前と型付きパラメータを付けて再利用できます。他のファイルで定義したマクロや関数を呼び出す場合は、ファイル先頭に `@use ファイル名` を宣言します。",
              "`@define` packages a sequence of lines into a typed command. To call macros or functions defined in another file, declare `@use filename` at the top of the calling file.",
            ),
          },
          {
            kind: "code",
            lang: "lim",
            code: bi(
              `// 暗転付きの場所移動（直前のコメントが Studio と補完の説明文になる）\n@define move-place(bg: asset(backgrounds), time: duration = 600ms)\n@mask time=(time)\n@bg (bg)\n@content\n@mask-off time=(time)\n@end\n\n@function rank(score) = score >= 80 ? "A" : "B"\n\n@with move-place bg=observatory.webp\n@bgm starlight.ogg\n@end`,
              `// Fade transition with body slot (leading comment becomes editor hover doc)\n@define move-place(bg: asset(backgrounds), time: duration = 600ms)\n@mask time=(time)\n@bg (bg)\n@content\n@mask-off time=(time)\n@end\n\n@function rank(score) = score >= 80 ? "A" : "B"\n\n@with move-place bg=observatory.webp\n@bgm starlight.ogg\n@end`,
            ),
          },
          {
            kind: "list",
            items: [
              {
                key: bi("パラメータの型検証", "Parameter types"),
                text: bi("`string`、`number`、`int`、`bool`、`duration`、`color`、`variable` に加え、素材や定義を検証する `asset(backgrounds)`、`cast`、`appearance`、`variant`、`position`、`target`、`enum(a|b)` を指定できます。", "Parameters support `string`, `number`, `int`, `bool`, `duration`, `color`, `variable`, plus project-checked types `asset(backgrounds)`, `cast`, `appearance`, `variant`, `position`, `target`, and `enum(a|b)`."),
              },
              {
                key: bi("ブロック渡しと戻り値", "Block slots and return values"),
                text: bi("`@with マクロ名` 〜 `@end` で渡した行はマクロ内の `@content` の位置で展開されます。`variable` 型のパラメータを受け取り `@return (式)` で値を返すマクロも定義できます。", "Lines passed inside `@with macro` ... `@end` run at `@content`. A macro with a `variable` parameter can also write a result back with `@return (expr)`."),
              },
              {
                key: bi("純粋関数（`@function`）", "Pure functions (`@function`)"),
                text: bi("ファイルのトップレベルに `@function 名前(引数) = 式` を書くと、条件式や `{= …}` の中から呼び出せる式関数を定義できます。", "Top-level `@function name(args) = expr` declarations define reusable pure helpers callable inside conditions and `{= …}`."),
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "project",
    group: "language",
    title: bi("プロジェクト構成と設定ファイル", "Project structure and configuration"),
    summary: bi(
      "プロジェクトのフォルダ構成と、liminalia.json、cast.json、翻訳ファイル（lang/*.json）のスキーマ仕様。",
      "Directory layout and JSON Schema specifications for liminalia.json, cast.json, and translation files (lang/*.json).",
    ),
    lead: bi(
      "Liminalia のプロジェクトは、設定ファイル（`liminalia.json`、`cast.json`）、シナリオ（`scenario/*.lim`）、素材（`assets/`）で構成されるプレーンなフォルダです。各 JSON ファイルには公開 JSON Schema が用意されており、Studio とエディタ双方で自動検証されます。",
      "A Liminalia project is a plain folder containing configuration files (`liminalia.json`, `cast.json`), scripts (`scenario/*.lim`), and assets (`assets/`). Public JSON Schemas validate every configuration file in both Studio and external editors.",
    ),
    packages: ["@liminalia/project", "@liminalia/lang"],
    sections: [
      {
        id: "layout",
        title: bi("フォルダとファイルの構成", "Directory and file layout"),
        blocks: [
          {
            kind: "table",
            columns: [bi("パス", "Path"), bi("役割", "Role")],
            monoCols: [0],
            rows: [
              [bi("liminalia.json", "liminalia.json"), bi("プロジェクト設定（タイトル、解像度、変数初期値、ゲーム設定 `ui`、書き出し設定 `build`）", "Project manifest: title, screen size, initial variables, `ui` settings, and `build` options")],
              [bi("cast.json", "cast.json"), bi("話者名の一覧（`speakers`）とキャラクター立ち絵定義（`cast`）", "Registered dialogue `speakers` and character sprite definitions (`cast`)")],
              [bi("scenario/*.lim", "scenario/*.lim"), bi("シナリオファイル（サブフォルダ分割可。既定の開始ファイルは `start.lim`）", "Script files (subfolders allowed; `start.lim` is the default entry)")],
              [bi("assets/", "assets/"), bi("素材フォルダ（`backgrounds`、`chara`、`images`、`bgm`、`se`、`voice`、`movies`、`fonts`、`others`）", "Media folders (`backgrounds`, `chara`, `images`, `bgm`, `se`, `voice`, `movies`, `fonts`, `others`)")],
              [bi("ui/", "ui/"), bi("プロジェクト独自の CSS（`ui.css`）とカスタマイズした画面テンプレート（`ui/screens/`）", "Custom project stylesheets (`ui.css`) and copied screen templates (`ui/screens/`)")],
              [bi("data/", "data/"), bi("図鑑（`archive.json`）、調査スポット、プラグイン固有の JSON データ", "Archive entries (`archive.json`), investigation data, and plugin-declared JSON files")],
              [bi("lang/*.json", "lang/*.json"), bi("多言語翻訳ファイル（言語コードごと）", "Per-language translation files")],
              [bi("tests/", "tests/"), bi("シナリオテスト（`*.limtest`）と回帰確認用の記録済みセーブデータ（`tests/saves/`）", "Automated script tests (`*.limtest`) and recorded regression saves (`tests/saves/`)")],
              [bi("plugins/", "plugins/"), bi("プロジェクトに導入したプラグイン", "Installed or project-local plugins")],
              [bi(".liminalia/", ".liminalia/"), bi("制作画面のデータ（共有設定 `shared.json` とローカル状態 `studio.json`）", "Authoring workspace data (`shared.json` for team settings and `studio.json` for local state)")],
            ],
          },
        ],
      },
      {
        id: "config",
        title: bi("プロジェクト設定（liminalia.json）", "Project settings (liminalia.json)"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`liminalia.json` のスキーマは `/schemas/liminalia.schema.json` で公開されています。主要なトップレベル項目は次のとおりです。",
              "The full schema for `liminalia.json` is published at `/schemas/liminalia.schema.json`. Key top-level properties include:",
            ),
          },
          {
            kind: "defs",
            items: [
              {
                term: bi("`id` / `title` / `version`", "`id` / `title` / `version`"),
                meta: bi("必須（version は任意）", "required (version optional)"),
                desc: bi("セーブデータの保存領域を識別するプロジェクト ID、作品タイトル、プロジェクトのバージョン文字列。", "Project identifier used to namespace save storage, display title, and release version string."),
              },
              {
                term: bi("`format`", "`format`"),
                meta: bi("現在の版: 4", "current: 4"),
                desc: bi("シナリオと既定動作の書式バージョン。`lim migrate` が互換設定を維持したまま更新する。", "Script and default-behavior format version, upgraded safely via `lim migrate`."),
              },
              {
                term: bi("`screen` / `entry`", "`screen` / `entry`"),
                meta: bi("既定: 1920×1080, \"start\"", "default: 1920×1080, \"start\""),
                desc: bi("論理画面サイズ（`width`、`height`）と、「はじめから」で最初に実行するシナリオファイル。", "Logical viewport resolution (`width`, `height`) and the starting script file for New Game."),
              },
              {
                term: bi("`variables` / `commandDefaults`", "`variables` / `commandDefaults`"),
                meta: bi("record", "record"),
                desc: bi("`game.*` や `system.*` の初期値マップと、各コマンドの省略時パラメータ値。", "Initial values for `game.*` and `system.*` variables, plus per-command default arguments."),
              },
              {
                term: bi("`extra` / `items` / `endingKinds`", "`extra` / `items` / `endingKinds`"),
                meta: bi("ゲームデータ", "game data"),
                desc: bi("おまけ画面の登録項目（`cg`、`memories`、`bgm`、`achievements`、`glossary`）、持ち物定義、エンディング種別。", "Extras gallery definitions (`cg`, `memories`, `bgm`, `achievements`, `glossary`), inventory items, and ending categories."),
              },
              {
                term: bi("`ui` / `check` / `build`", "`ui` / `check` / `build`"),
                meta: bi("サブ設定", "sub-configs"),
                desc: bi("システム画面と見た目（[ゲーム設定](/docs/screens/)）、構文チェック設定（[構文チェック](/docs/check/)）、配布設定（[ビルドと配布](/docs/distribution/)）。", "Screen appearance ([game settings](/docs/screens/)), validation rules ([syntax checks](/docs/check/)), and packaging ([distribution](/docs/distribution/))."),
              },
            ],
          },
        ],
        subsections: [
          {
            id: "chapters",
            title: bi("章とエディション", "Chapters and editions"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "`chapters` に章の `id`、`number`、`title`、対象ファイルの並びを定義すると、セーブスロットの章名表示、おまけのタブ分け、式関数の `chapter()`、章単位の動画書き出しで共通利用されます。体験版や全年齢版などの差分ビルドは `build.variants` にエディションとして定義し、式の `edition()` や `lim build --variant` で切り替えます。",
                  "Declaring `chapters` (`id`, `number`, `title`, and files) powers chapter labels on save slots, extras tabs, the `chapter()` expression function, and per-chapter video exports. Editions such as demos or all-ages builds are configured under `build.variants` and queried via `edition()`.",
                ),
              },
            ],
          },
          {
            id: "saves-config",
            title: bi("セーブ設定と互換移行", "Save settings and migrations"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "`saves` には保存先の切り替え（`location`）、上書き保護（`protect`）、体験版から製品版へのセーブ引き継ぎ元 ID（`carryFrom`）、およびアップデート時にラベル名や変数名を旧セーブデータから読み替える `migrations` を設定します。",
                  "`saves` configures storage `location`, slot overwrite `protect`, demo-to-full-game import (`carryFrom`), and `migrations` rules that remap renamed files, labels, or variables when loading older save data.",
                ),
              },
            ],
          },
        ],
      },
      {
        id: "cast",
        title: bi("キャラクター定義（cast.json）", "Character definitions (cast.json)"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`cast.json`（スキーマ `/schemas/cast.schema.json`）は、名前欄に出す `speakers` と、立ち絵や顔グラフィックを持つ `cast` の 2 階層で管理します。立ち絵のない登場人物は `speakers` に名前を並べるだけで台詞を書けます。",
              "`cast.json` (schema `/schemas/cast.schema.json`) separates `speakers` (names allowed on dialogue lines) from `cast` (characters with sprites or face portraits). Minor speakers without sprites only need an entry in `speakers`.",
            ),
          },
          {
            kind: "code",
            lang: "json",
            code: `{\n  "speakers": ["アカリ", "ユイカ"],\n  "cast": {\n    "アカリ": {\n      "defaultAppearance": "uniform",\n      "side": "left",\n      "appearances": {\n        "uniform": {\n          "default": "normal",\n          "frame": { "scale": 0.85, "anchorY": 1.0 },\n          "variants": {\n            "normal": "akari/uniform_normal.webp",\n            "smile": "akari/uniform_smile.webp"\n          }\n        }\n      }\n    }\n  }\n}`,
          },
        ],
        subsections: [
          {
            id: "layered-sprites",
            title: bi("パーツ合成と PSD インポート", "Layered sprites and PSD import"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "立ち絵セット（`appearances`）には単一画像のほか、素体と目、眉、口、頬などのレイヤーを重ねて描画するパーツ合成（`layers` と差分ごとのパーツ組み合わせ、口パクとまばたき用のフレーム指定）を記述できます。`lim psd ファイル.psd キャラクター名` または Studio のキャラクター画面から PSD / PSB ファイルを直接読み込み、レイヤー切り出しと `cast.json` への登録を一括で行えます。",
                  "Alongside single-image variants, an appearance can composite stacked layers (base body, eyebrows, eyes, mouth, blush, and blink/lip-sync frames). Run `lim psd file.psd Character` or drop a PSD/PSB file into Studio's Characters screen to slice layers and populate `cast.json` automatically.",
                ),
              },
            ],
          },
          {
            id: "auto-layout",
            title: bi("立ち位置と自動配置", "Standing positions and auto-layout"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "各立ち絵セットの `frame` は表示倍率、基準点、顔の位置を保持し、顔窓（`ui.face`）の切り抜きや選択肢の顔避け配置、カメラプリセットに使われます。`commandDefaults.chara` で `\"auto-layout\": true` を有効にすると、`@chara` で `at=` を省略した際に `liminalia.json` の `autoLayout` とキャラクターごとの `side` に従って登場人数に応じた立ち位置へ自動整列します。",
                  "Each appearance's `frame` stores scale, anchor, and face coordinates used for face windows, face-avoiding choices, and camera presets. Enabling `\"auto-layout\": true` in `commandDefaults.chara` arranges characters automatically by party size according to `autoLayout` in `liminalia.json` and each character's preferred `side`.",
                ),
              },
            ],
          },
        ],
      },
      {
        id: "i18n",
        title: bi("多言語と翻訳ファイル（lang/*.json）", "Multiple languages and translation files"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`liminalia.json` の `languages` に `[\"ja\", \"en\", \"zh-Hans\"]` のように対応言語を列挙すると、`lang/<言語>.json`（スキーマ `/schemas/lang.schema.json`）から台詞、選択肢、話者名、画面文言を切り替えます。各行の対応付けには原文ハッシュまたは固定行 ID（`lim i18n --stamp-ids`）を使えるため、同じ原文でもシーンごとに訳し分けられます。",
              "Listing languages in `languages` in `liminalia.json` (for example `[\"ja\", \"en\", \"zh-Hans\"]`) loads translated dialogue, choices, speaker names, and UI labels from `lang/<lang>.json` (`/schemas/lang.schema.json`). Lines match by source hash or stamped line IDs (`lim i18n --stamp-ids`), allowing context-specific translations of identical source lines.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "`lim i18n <言語> --export csv|xliff` で未翻訳行や変更行だけを書き出し、`--import` で翻訳ファイルへ取り込めます。言語ごとのフォントや文字サイズは `ui.languages` で個別に上書きできます。",
              "Use `lim i18n <lang> --export csv|xliff` to export untranslated or modified lines for translators and `--import` to merge them back. Per-language fonts and text sizes can be overridden in `ui.languages`.",
            ),
          },
        ],
      },
    ],
  },
  {
    id: "check",
    group: "language",
    title: bi("構文チェックと自動テスト", "Syntax checks and automated tests"),
    summary: bi(
      "構文チェックの診断コード、約物と演出ルール、文字数と表記ゆれ、シナリオテスト（.limtest）、全ルートテスト、はみ出し検査の仕様。",
      "Specifications for syntax diagnostics, punctuation and staging rules, text statistics, .limtest script tests, all-routes coverage, and overflow checks.",
    ),
    lead: bi(
      "Liminalia は実行前にプロジェクト全体の整合性を静的に検証し、分岐の到達性、セーブデータの後方互換、多言語組版の枠あふれまでをヘッドレスで自動検査します。すべての検査は Studio、VS Code、`lim` CLI、MCP で同じエンジン実装を共有します。",
      "Liminalia statically validates the entire project before runtime and runs headless checks for branch reachability, save backward compatibility, and multi-language text overflow. Studio, VS Code, the `lim` CLI, and MCP all share the exact same verification engine.",
    ),
    packages: ["@liminalia/lang", "@liminalia/cli"],
    sections: [
      {
        id: "diagnostics",
        title: bi("構文チェックの診断体系", "Syntax check diagnostics"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`lim check` はすべての `.lim`、`liminalia.json`、`cast.json`、`ui/screens/`、`data/*.json`、`tests/*.limtest` を横断して検査し、問題ごとに重要度（`error`、`warning`、`info`）、診断コード、ファイルと行番号、修正案（`hint`）を返します。",
              "`lim check` validates every `.lim` file alongside `liminalia.json`, `cast.json`, `ui/screens/`, `data/*.json`, and `tests/*.limtest`, returning severity (`error`, `warning`, `info`), diagnostic code, file and line number, and a suggested fix (`hint`).",
            ),
          },
          {
            kind: "table",
            columns: [bi("検査領域", "Category"), bi("主な検出内容", "What is checked")],
            rows: [
              [bi("構文とインライン記法", "Syntax and inline tags"), bi("閉じられていない `@if` や `@choice`、空のルビ、未知の `{…}` 記法、制御文字の混入（`invisible-space`）", "Unclosed `@if` or `@choice` blocks, empty ruby, invalid `{…}` tags, and stray invisible spaces (`invisible-space`)")],
              [bi("コマンドとパラメータ", "Commands and parameters"), bi("未知のコマンド、必須パラメータ不足、型不一致、名前なしパラメータの名前指定（`positional-by-name`）、既定値の重複記述", "Unknown commands, missing required arguments, type mismatches, named positional arguments (`positional-by-name`), and redundant defaults")],
              [bi("ジャンプ先と到達性", "Targets and flow"), bi("存在しないファイルやラベルへの `@jump` / `@call`、重複ラベル、常に偽になる選択肢、到達不能な行", "Missing `@jump` or `@call` targets, duplicate labels, choices that can never appear, and unreachable lines")],
              [bi("キャラクターと素材", "Characters and assets"), bi("未登録の話者や立ち絵差分、存在しない画像や音声ファイル、Git LFS ポインタのまま未取得の素材", "Unregistered speakers or sprite variants, missing media files, and unfetched Git LFS pointer files")],
              [bi("変数と設定", "Variables and schemas"), bi("未定義変数への代入や参照（`check.variables`）、画面テンプレートの必須 `data-role` 欠落、プラグインデータの型違反", "Undeclared variable reads/writes (`check.variables`), missing required `data-role` attributes in templates, and plugin data schema errors")],
            ],
          },
          {
            kind: "p",
            text: bi(
              "`lim explain <コード>` で各診断コードの詳細と修正例を確認でき、`lim check --fix <コード,…>` で自動修正可能な項目を一括適用できます。意図的な記述に対する警告は `liminalia.json` の `check.severity` または行前の抑制コメントで制御します。",
              "Run `lim explain <code>` to view examples for any diagnostic code, and `lim check --fix <code,…>` to apply automatic fixes. Project-wide severities can be tuned via `check.severity` in `liminalia.json`.",
            ),
          },
        ],
      },
      {
        id: "rules",
        title: bi("約物、演出ルール、音の抜け検査", "Punctuation, staging rules, and sound checks"),
        subsections: [
          {
            id: "punctuation",
            title: bi("約物のチェック", "Punctuation check"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "`check.punctuation` は日本語シナリオの組版ルール（括弧の閉じ忘れ、句読点の連続、感嘆符や疑問符の直後の全角空白、三点リーダー `……` やダッシュ `――` の偶数連続）を検査します。不要なルールは `{ \"off\": [\"single-ellipsis\"] }` のように個別に無効化できます。",
                  "`check.punctuation` verifies Japanese typography conventions: unclosed brackets, doubled periods or commas, full-width spaces after `！` and `？`, and paired ellipses (`……`) or dashes (`――`). Individual rules can be disabled via `{ \"off\": [\"single-ellipsis\"] }`.",
                ),
              },
            ],
          },
          {
            id: "staging-rules",
            title: bi("演出ルールと音の抜け検査", "Staging rules and sound gap checks"),
            blocks: [
              {
                kind: "p",
                text: bi(
                  "`check.rules` と `scenes` を使うと、シーンの時間帯や場所に応じた作品固有の演出制約（夜のシーンで昼の背景を出さない、特定の立ち絵セットを混在させないなど）を構文チェックで自動検証できます。また、`check.sound` を設定すると、BGM が鳴っていない無音区間が指定行数（既定 30 行）を超えた箇所や、ファイルをまたいで切り忘れたループ効果音を検出します。",
                  "`check.rules` paired with `scenes` metadata enforces project-specific staging constraints (such as preventing daytime backgrounds in night scenes). Enabling `check.sound` flags unintended silent stretches exceeding a line threshold (default 30) and loop sound effects left running across file boundaries.",
                ),
              },
            ],
          },
        ],
      },
      {
        id: "text-stats",
        title: bi("文字数集計と表記ゆれ検出", "Character counts and spelling variants"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`lim stats` と Studio の統計画面は、コマンドとコメントを除いた実本文の文字数をファイル別、シーン別、話者別に集計します。`liminalia.json` の `stats` に目標文字数や読了速度を設定すると、進捗率、日次執筆量の推移、想定プレイ時間を算出します。",
              "`lim stats` and Studio's statistics view count actual spoken and narrated characters per file, scene, and speaker, excluding commands and comments. Setting target counts and reading speed in `stats` of `liminalia.json` tracks daily progress and estimated play time.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "あわせてシナリオ内の送り仮名や漢字の表記ゆれを検出し、Studio 上から出現回数の多い表記へ一括統一できます。",
              "The analyzer also detects inconsistent kanji or okurigana spellings across scripts so you can normalize them to the dominant form in Studio.",
            ),
          },
        ],
      },
      {
        id: "script-tests",
        title: bi("シナリオテストとセーブ回帰テスト", "Script tests and save regression tests"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`tests/*.limtest` に選択肢の順と期待する変数や到達先を記述し、`lim test` で画面を開かずに高速検証できます。特定行へ到達する選択肢の組み合わせは `lim reach ファイル:行` で自動探索し、そのままテストコードとして出力できます。",
              "Write deterministic route assertions in `tests/*.limtest` and run `lim test` headlessly without a browser. `lim reach file:line` automatically finds a sequence of choices that reaches any line and prints ready-to-use test steps.",
            ),
          },
          {
            kind: "code",
            lang: "text",
            code: bi(
              `# 天文台ルートのグッドエンド\nfrom start\nchoose 天文台の扉を開ける\nchoose 望遠鏡を覗く\nexpect game.trust >= 2\nexpect reach ending#good\nexpect ending good\nexpect end\nexpect no-errors`,
              `# Observatory good ending\nfrom start\nchoose Unlock the observatory door\nchoose Look through the telescope\nexpect game.trust >= 2\nexpect reach ending#good\nexpect ending good\nexpect end\nexpect no-errors`,
            ),
          },
          {
            kind: "p",
            text: bi(
              "`lim test --record-saves` でリリース時点のセーブデータを `tests/saves/` に記録しておくと、シナリオ加筆やバージョン更新のあとに `lim test --check-saves`（通常の `lim test` でも自動実行）で旧セーブデータが破損せず再開できるかを回帰テストします。",
              "Recording snapshot saves with `lim test --record-saves` into `tests/saves/` lets `lim test` automatically verify that saves from earlier releases continue to load and resume cleanly after script edits.",
            ),
          },
        ],
      },
      {
        id: "coverage-overflow",
        title: bi("全ルートテストとはみ出し検査", "All-routes test and overflow check"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("全ルートテスト（`lim coverage`）", "All-routes test (`lim coverage`)"),
                meta: bi("ヘッドレス実行", "headless"),
                desc: bi("「はじめから」分岐を網羅的に探索して実行時エラー、無限ループ、未到達の行、到達したエンディング一覧を集計する。`--min-lines` で到達率の閾値を強制できる。", "Explores branching paths from New Game to report runtime errors, loops, unreached lines, and reached endings. `--min-lines` enforces a minimum line coverage threshold."),
              },
              {
                term: bi("はみ出しとルビ検査（`lim overflow`）", "Overflow and ruby check (`lim overflow`)"),
                meta: bi("Chromium 描画検査", "Chromium layout"),
                desc: bi("`languages` の各言語で実際のゲーム画面を描画し、メッセージウィンドウ、名前欄、選択肢の枠あふれと、ルビ同士の重なりを一括検出する。", "Renders pages across every configured language in Chromium to detect text overflowing message windows, name boxes, or choice buttons, as well as colliding ruby annotations."),
              },
              {
                term: bi("通し自動プレイ（`lim playtest`）", "Exported playthrough (`lim playtest`)"),
                meta: bi("書き出し後の検証", "exported build"),
                desc: bi("書き出したブラウザ版を実際のブラウザ上で最後まで自動進行させ、進行不能箇所や素材読み込み失敗がないかを確認する。", "Plays an exported browser build end-to-end in Chromium to verify that assets load and no route gets stuck."),
              },
            ],
          },
        ],
      },
      {
        id: "ci",
        title: bi("GitHub Actions での自動実行", "Automated checks in CI"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`lim new --ci` で作成されるワークフロー（または手動設定）では、`lim check --github --strict`、`lim test --github`、`lim coverage --github`、`lim overflow --github` を組み合わせることで、Pull Request の該当行に直接アノテーションを表示できます。",
              "Workflows scaffolded by `lim new --ci` combine `lim check --github --strict`, `lim test --github`, `lim coverage --github`, and `lim overflow --github` to post inline annotations directly on pull request diffs.",
            ),
          },
          {
            kind: "code",
            lang: "yaml",
            code: `name: Check\non: [push, pull_request]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: npm install -g @liminalia/cli\n      - run: lim check --github --strict\n      - run: lim test --github\n      - run: lim coverage --github`,
          },
        ],
      },
    ],
  },
];
