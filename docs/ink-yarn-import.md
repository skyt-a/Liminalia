# Ink、Yarn Spinner、Ren'Py、Twine のインポート

Ink（inkle の `.ink`）、Yarn Spinner 2 と 3（`.yarn`）、Ren'Py（`.rpy`）、Twine の Twee 3（`.twee`、`.tw`。Harlowe と SugarCube の基本）で書いたシナリオを `.lim` に変換してインポートする。変換処理は `packages/story-import` にあり、`lim import-ink` / `lim import-yarn` / `lim import-renpy` / `lim import-twine` と、Studio の「テキストをインポート」（Ink、Yarn Spinner、Ren'Py、Twine）で共通して使う。
扱えない構文があっても処理は止めず、コメントとして残してレポートに出力する。

## 使い方

```bash
lim import-ink  [プロジェクト] story.ink                 # INCLUDE のファイルも読み込む
lim import-yarn [プロジェクト] dialogue/                 # フォルダ内の .yarn をすべて対象（ファイルを並べてもよい）
lim import-yarn [プロジェクト] intro.yarn --name opening # 書き出す .lim の名前（Ink、または Yarn ファイルが 1 つのとき）
lim import-ink  [プロジェクト] story.ink --end stop      # 話の終わりの扱い（下を参照）
lim import-renpy [プロジェクト] game/                    # フォルダ内の .rpy をすべて対象（.rpy ごとに 1 つの .lim。ラベルは共通。使用する画像と音声もコピーし、tl/ の翻訳を lang/ へ出力）
lim import-renpy [プロジェクト] game/ --no-assets        # 素材はコピーしない
lim import-twine [プロジェクト] story.twee               # Twee 3（フォルダや複数ファイルは 1 つの物語として 1 つの .lim にまとめる）
```

- `.lim` はシナリオフォルダ（`paths.scenario`）に、元のファイル名（英数字、`_`、`-` 以外は `_` に置換）で書き出す。Ink は `INCLUDE` を含めて 1 つの `.lim` に、Yarn Spinner は `.yarn` ごとに 1 つの `.lim` に変換する（ノード名はファイルをまたいで共通。別ファイルのノードへの `<<jump>>` は `ファイル#ラベル` になる）
- 同名の `.lim` がすでにある場合は、以前 `lim import-ink` / `lim import-yarn` で生成したもの（先頭行にその目印のコメントがあるもの）のみを上書きする。それ以外は上書きせずレポートに出力する（`--force` で上書き）
- 台詞の話者は `cast.json` の `speakers` に、変数の初期値は `liminalia.json` の `variables` に追加する（既存の変数は変更しない）
- 台詞は `名前「…」` に変換する。元のファイルにひらがなとカタカナが 1 文字も無い英語作品は、ゲーム内で「…」が表示されないよう英語の台詞形式 `名前 "…"`（本文に `"` があれば `名前 “…”`）にし、1 回のインポート内では形式を統一する。元の台詞の外側の引用符（Ink の `名前: "…"`、Ren'Py の `e "…"` の区切り）は外してから囲む。元のゲームのように引用符を表示しない場合は、`liminalia.json` の `ui.text.quotes` を `strip` に設定する
- レポートはプロジェクト直下の `ink-import-report.md` / `yarn-import-report.md` / `renpy-import-report.md` / `twine-import-report.md` に出力する（TyranoScript の `import-report.md` と同じ形式）。分類は `mapped`（変換済み）、`dropped`（書き出さないと決めたもの）、`generic`（対応表に無くコメントにしたタグとコマンド）、`manual`（変換しない構文）の 4 つ。変換した `.lim` を読み込み直した際の構文エラーとチェックエラーも出力する
- 終了コードは、`generic`、`manual`、エラー、未上書きファイルがすべて 0 のとき 0、それ以外は 1
- `--end` は話の終わり（Ink の `END`、`DONE`、Yarn のノード末尾と `<<stop>>`）を何に変換するかを指定する。`title`（既定。`@title-screen` でタイトル画面へ戻る）、`stop`（`@stop`）、`return`（`@return`。`@call` で呼ぶシーンにする場合）から選ぶ

Studio では、「テキストをインポート」の形式で Ink、Yarn Spinner、Ren'Py、Twine を選ぶ（`.ink`、`.yarn`、`.rpy`、`.twee` ファイルをドロップするか、自動判別する）。1 つのファイルとして変換され、変数の初期値は先頭の `@set` 行に書き出される。変換できない箇所の件数と理由は変換結果の横に表示される。

## 作品から新しいプロジェクトを作る

制作アプリの起動画面の「新規プロジェクト」で「ほかの制作ツールのプロジェクトから」を選んで形式を指定するか、`lim new <フォルダ> --from-renpy <Ren'Py の作品>`（Ink は `--from-ink`、Yarn Spinner は `--from-yarn`、Twine は `--from-twine`）を実行すると、1 度のインポートで新規プロジェクトを作成できる（`packages/cli/src/commands/import-story.ts` の `createFromStory`）。
制作アプリの「プロジェクトを開く」で Ren'Py の作品（`game` に `.rpy` があるフォルダ。`game` 自体を選んでもよい）を開いたときも、インポートして新規プロジェクトを作成するか確認する（`packages/studio-desktop/src/shared/folder.ts` の `renpy`）。

- 白紙のプロジェクトを作成し、タイトルは `config.name`（`define config.name = _("…")` と `init python:` 内の `config.name = "…"` の両方に対応）、画面サイズは `gui.init(幅, 高さ)`（無ければ `config.screen_width` と `config.screen_height`）から読み取る。読み取れない場合はフォルダ名と 1280×720 を使う
- 原文の言語は、シナリオ（`tl/` を除く `.rpy`）にひらがなとカタカナが 1 文字も無ければ英語、あれば日本語にする（`--lang` または制作アプリの「原文の言語」で変更可能）
- `game` 内の `.rpy` を `lim import-renpy` と同様にインポートし、使用する画像と音声をコピーし、`tl/` の翻訳を `lang/<言語>.json` へ変換する。白紙の `start.lim` は残さない
- `liminalia.json` の `entry`（「はじめから」）は `label start` の位置に設定される。ファイルの最初のラベルならファイル名、そうでなければ `ファイル#start`。`label start` が無ければ `script.lim`（無ければ最初のシナリオ）を使う
- レポート（`renpy-import-report.md`）の末尾に、インポート元と「はじめから」の情報を追記する
- 制作アプリは作成したプロジェクトを開いた後に要約（変換できた文の割合、手作業が必要な箇所、素材、翻訳をインポートした言語、「はじめから」）を表示し、そこからレポートを開ける

Ink、Yarn Spinner、Twine はファイルまたはフォルダを選ぶ（制作アプリの Mac 版はどちらも選択可能、Windows 版はファイルのみ）。フォルダ指定時は中の該当形式のファイルをすべて使用する（`.` で始まるディレクトリや、`node_modules`、`Library`、`Temp`、`Logs`、`obj`、`Build`、`Builds` 内は探索しない）。

- **Ink**: 開始ファイル（フォルダなら他ファイルから `INCLUDE` されていないもの。複数あれば `main` か `story`、無ければ名前順の先頭）から作成する。タイトルは先頭の `# title:` タグ、「はじめから」はそのファイル
- **Yarn Spinner**: `.yarn` ごとに 1 つの `.lim` を生成する。「はじめから」は `Start` ノードのあるファイル（無ければ最初のファイル）
- **Twine**: 1 つの物語として 1 つの `.lim` を生成する。タイトルは `StoryTitle`、「はじめから」はそのファイル（開始パッセージが先頭）
- タイトルが無ければファイル名またはフォルダ名、画面サイズは 1280×720、原文の言語はシナリオにかなが無ければ英語にする。素材はコピーしない

## 変換するもの

### Ink

| Ink | .lim |
|---|---|
| `=== ノット ===`、`= ステッチ` | `# ノット`、`# ノット-ステッチ`（ステッチがあって中身の無いノットは最初のステッチへ） |
| 本文、`名前: 台詞`、`#speaker: 名前` のタグ | 地の文、`名前「台詞」`（英語の作品は `名前 "台詞"`。上の「使い方」） |
| `<>`（グルー） | 前後の行を 1 行に結合 |
| `-> 先`、`-> END`、`-> DONE` | `@jump #先`、終わり |
| `-> 先 ->`、`->->`（トンネル） | `@call #先`、`@return` |
| `*` `+` の選択肢、`[ ]`、`{条件}`、`(ラベル)`、入れ子、ギャザー `-`（ラベル付きも） | `@choice` と、選んだ後の中身と続きのラベル |
| `*`（一度だけ） | 同じ選択肢に戻ってくる構造のときだけ、選択済みフラグ変数（`game.once_…`）で隠す |
| 文の無い選択肢 `* -> 先` | ほかの選択肢がすべて出ないときに `先` へ遷移 |
| `VAR`、`CONST`、`~ temp` | `game.` の変数（初期値は `liminalia.json`）、値そのもの、`@let` |
| `~ x = …`、`+=`、`-=`、`++`、`--` | `@set` / `@let` |
| `{x}`、`{条件: A\|B}` | `{= …}` の式 |
| `{A\|B}`、`{&A\|B}`、`{!A\|B}`、`{~A\|B}` | 本文の出し分け `{seq A\|B}`、`{cycle …}`、`{once …}`、`{shuffle …}`（通った回数はセーブに保存。条件枝内の順番は `{= …}` の式と `game.ink_seq…` で管理） |
| `{条件: -> a \| -> b}` | 行ごとの `@if` |
| 複数行の `{条件: … - else: …}`、`{ - 条件: … }`、`{ x: - 1: … }` | `@if` / `@elif` / `@else`（選択肢やラベルを含む場合は枝ごとのラベルへのジャンプ） |
| 複数行の `{stopping: …}`、`{cycle: …}`、`{once: …}`、`{shuffle: …}` | 回数変数または乱数による `@if` |
| ノットやステッチの名前を式で使う（訪れた回数）、`READ_COUNT(-> x)` | そのラベルで加算する `game.seen_…` |
| `RANDOM`、`INT`、`FLOOR`、`CEILING`、`MIN`、`MAX`、`FLOAT` | `random`、`floor`、`ceil`、`min`、`max`、`(x * 1.0)` |
| 整数どうしの割り算（`7 / 2` は 3） | `floor(a / b)`（下の「整数の割り算」） |
| `and` `or` `not` `mod` | `&&` `\|\|` `!` `%` |
| `#タグ`（行末、行だけ） | 対応表のコマンド（その行の前に配置） |
| `=== function 名前(引数) ===` と `~ return` | 戻り値のあるマクロ `@define ink-名前(引数: 型, ink-result: variable)` と `@return (式)`（下の「関数」） |
| `LIST` | 項目名の配列を保持する `game.` 変数（下の「LIST」） |
| スレッド `<- ノット` | そのノットの本文をここに展開し、選択肢を現在の選択肢と合わせて表示（下の「スレッド」） |
| `INCLUDE` | 開始ファイルと同じフォルダ内のファイルのみを後ろに連結して読み込む |
| `TODO:` | コメント |

以下の構文は変換せず、コメントとして残してレポートに出力する。ノットとステッチの引数、引数のあるスレッド、`EXTERNAL`、関数の `ref` 引数（値渡しとして処理）、ジャンプ先を値にする式と変数へのダイバート、`TURNS` などの関数、リストの大小比較と `LIST_MIN` などの関数、選択肢の文言内の順番切り替え（常に同じ回の文言を出す）。なお、`shuffle once` などは `shuffle` として変換する。

#### 関数

`=== function 名前(引数) ===` は、エンジンのマクロの戻り値（[format.md](design/format.md) の「戻り値（`@return (式)`）」）を使って `@define ink-名前(引数: 型, ink-result: variable)` に変換する。名前は小文字の英数字と `-` に変換する（`add_gold` は `ink-add-gold`、`maxHP` は `max-hp`。中の式では `max_hp`）。`~ return 式` は `@return (式)` になる。

```
@define ink-double(x: number, ink-result: variable)
  @return (x * 2)
@end
```

- 式の中の呼び出し（`{double(gold)}`、`~ x = double(gold) + 1`）は、その文の前でマクロを呼び出し、戻り値を局所変数に入れてから使う（`@ink-double x=(game.gold) ink-result=temp.ink_ret` と `@let ink_r1 = temp.ink_ret`）。値を使わない `~ add_gold(2)` はマクロの呼び出しのみ。選択肢の条件と文言内の呼び出しは `@choice` の前で実行されるため、`a && f()` の `f` は `a` が偽でも呼ばれる
- 再帰（`fact(n - 1)`）も動作する。引数へ代入する関数（`~ n = n - 1`）は、引数をコピーした局所変数（`v_n`）を使う（`@let` はパラメータと同名にできないため）
- パラメータの型は呼び出し側の引数から推論する（文字列のみなら `string`。値は常に `(式)` で渡されるため、可読性のために型を付ける）
- 本文（台詞、地の文）を出力する関数は、呼び出し行の前に別のページとして出力する（Ink では呼び出し行内に出力される）。レポートの「情報」に `ink-function-text` として記録する
- 関数内の選択肢とダイバート（Ink でも記述不可）はコメントとして残し、レポートに出力する

#### LIST

`LIST 名前 = a, (b), c = 5` は、含まれる項目名の配列を持つ `game.名前`（初期値は `( )` で囲まれた項目、`["b"]`）に変換する。項目名（`a`、`名前.a`）は式の中では文字列 `"a"` として扱う。

| Ink | .lim |
|---|---|
| `{L}`（本文） | `{= join(game.L, ", ")}` |
| `L ? a`、`L has (a, b)`、`L !? a`、`L hasnt a` | `includes(game.L, "a")`（2 つ以上は `&&`）、その否定 |
| `L == a`、`L == (a, b)`、`L != a`、`L == M` | 同じ項目のみを含むか（順序は不問） |
| 条件の中の `L` | `len(game.L) > 0`（空でないか） |
| `~ L = a`、`~ L = (a, b)`、`~ L = ()`、`~ L = M` | `@set game.L = ["a"]` など |
| `~ L += a`、`~ L -= (a, b)`、`~ L = L + a` | `unique(push(…))`、`remove(…)` |
| `~ L += M`、`~ L -= M`（別のリスト） | `@while` で 1 つずつ追加または削除 |
| `LIST_COUNT(L)`、`LIST_RANDOM(L)`、`LIST_VALUE(a)` | `len(game.L)`、1 つ選んだ配列、項目の数値 |

- 本文の `{L}` の並びは追加順になる（Ink は LIST の定義順）
- 同名の項目が 2 つの LIST に存在すると、どちらも同じ文字列になる（警告）
- リストの大小比較（`<` `>`）、`+` `-` の式（代入形式は除く）、`LIST_MIN`、`LIST_MAX`、`LIST_ALL`、`LIST_INVERT`、`LIST_RANGE` は変換しない（`ink-list`）

#### スレッド

`<- ノット` は、そのノットの選択肢より前の本文をここに展開し、選択肢を現在の流れの選択肢と合わせて表示する（次の選択肢、ギャザー、ジャンプのみの行の前。無ければ流れの末尾）。取り込んだ選択肢内のジャンプ先は、取り込んだノットの名前空間で解決する。中身の無いノットは最初のステッチを取り込む。引数のあるスレッド、自身を取り込むスレッド、ラベル付き選択肢を含むノットを 2 回以上取り込むものは変換しない。

#### 整数の割り算

Ink は整数どうしの割り算を切り捨てる（`7 / 2` は 3）が、`.lim` の `/` は常に小数除算のため、変換した式のうち両辺が整数と判別できる割り算を `floor(a / b)` に変換する。整数かどうかは次の条件で判定する。

- 数値リテラルの書き方（`2` は整数、`2.0` は小数）と、`FLOAT(x)`（`(x * 1.0)` にして小数と判別できる形にする）
- `VAR` の初期値の型（`VAR gold = 0` は整数。途中で小数を代入する変数は、初期値を `0.0` と書けば小数扱いになる）
- `~ temp` へ代入した式の型（ステッチはノットの temp の型を引き継ぐ）
- 整数を返す関数（`INT`、`FLOOR`、`CEILING`、`RANDOM`、整数どうしの `MIN`、`MAX`）

片方が小数と分かれば小数除算のままにする。整数どうしか判別できない割り算（関数の引数など）も小数除算のまま残し、レポートの「情報」に `ink-division` として該当箇所を出力する。なお、負の数の割り算は Ink が 0 方向へ切り捨てる（`-7 / 2` は -3）のに対し、`floor` は負の無限大方向へ切り捨てる（-4）ため挙動が異なる。

### Yarn Spinner

| Yarn Spinner | .lim |
|---|---|
| ノード（`title:` 〜 `---` 〜 `===`） | `# タイトル`（`Start` という名前のノードをファイル先頭に配置） |
| 本文、`名前: 台詞` | 地の文、`名前「台詞」`（英語の作品は `名前 "台詞"`） |
| `-> 選択肢`（字下げした中身）、`-> 選択肢 <<if 条件>>` | `@choice` と、選んだ後の中身と続きのラベル |
| `<<jump ノード>>`、`<<detour ノード>>`、`<<return>>`、`<<stop>>` | `@jump`、`@call`、`@return`、終わり |
| `<<declare $x = 値>>`、`<<set $x to …>>`（`=` `+=` `-=` `*=` `/=`） | `game.x` の初期値（`liminalia.json`）、`@set` |
| 宣言の無い変数 | `game.x`（初期値は `<<set>>` の値の型から `0`、`""`、`false` を設定し、レポートの「情報」に出力） |
| `<<if>> <<elseif>> <<else>> <<endif>>` | `@if` / `@elif` / `@else` / `@end` |
| `{$x}`、`{式}` | `{= …}` |
| `visited("ノード")`、`visited_count("ノード")` | そのノードで加算する `game.seen_…` |
| `random()`、`random_range(a, b)`、`dice(n)`、`round`、`floor`、`ceil`、`int` | 同等の関数式 |
| `and` `or` `not` `xor` `is` `eq` `neq` `gt` `lt` `gte` `lte` | `&&` `\|\|` `!` `!=` `==` `==` `!=` `>` `<` `>=` `<=` |
| `[b]` `[i]` `[wave]` `[shake]`、`[pause=500 /]`、`[nomarkup]` | `{b …}` `{i …}` `{fx wave …}` `{fx shake …}`、`{@wait 500ms}`、そのままの文字 |
| `#line:…`（行の ID） | 書き出さない |
| ほかの `<<コマンド>>` と `#タグ` | 対応表のコマンド |

以下の構文は変換せず、コメントとして残してレポートに出力する。式のジャンプ `<<jump {$x}>>`、`[select]` などの置換マークアップ（中のテキストのみ残す）、未対応の関数、対応する `<<once>>` の無い `<<endonce>>`。

#### `<<once>>`

一度表示したかを `game.once_ノード`（同一ノード内で 2 つ目以降は `_2`、`_3`…）の変数で記録する。

| Yarn Spinner | .lim |
|---|---|
| `<<once>>` 〜 `<<endonce>>`（`<<once if 条件>>`、`<<else>>`） | `@if !game.once_X && (条件)` で囲み、先頭で `@set game.once_X = true`。`<<else>>` は `@else` |
| 行の `<<once>>`、`<<once if 条件>>` | その行を同じ形の `@if` で囲む |
| 選択肢の `-> 文 <<once>>` | 選択肢の `if=(!game.once_X)` と、選んだ後の中身の先頭に `@set` |

選択肢は `chosen()` でも表現できるが、同じ文言の選択肢がほかにあると区別できないため変数を使用している。

#### 行のグループ

`=>` の並び（行の `<<if>>` と `<<once>>`、字下げした続きを含む）は、表示可能な行を `temp.yarn_pick` に集めて `pick()` で 1 つ選び、`@if temp.yarn_pick == 番号` の分岐で出力する。条件の無いグループは `random(行の数)` を使う。表示可能な行が無ければ何も出力しない。
Yarn Spinner 3 の既定の選択方式（条件の多い行を優先し、最近出していない行を選ぶ）ではなく、表示可能な行から乱数で選択する。

### Ren'Py

| Ren'Py | .lim |
|---|---|
| `label 名前:`、ローカルラベル `label .名前:` | `# 名前`、`# 親-名前`。ラベルの末尾から次のラベルへ続く（Ren'Py と同じ） |
| `define e = Character("名前")` | 話者（`cast.json` の `speakers`）。`e "…"` は `名前「…」`（英語の作品は `名前 "…"`） |
| `"…"`、`"名前" "…"`、`centered "…"`、`extend "…"` | 地の文、台詞、地の文、別行の地の文（`extend` は前の台詞に連結しない） |
| `default x = 値`、`define x = 値`、`persistent.x` | `game.x` の初期値、`system.x` |
| `$ x = 式`（`+=` など含む）、`$ renpy.pause(1.0)` | `@set`、`@wait 1s` |
| `jump`、`call`、`return` | `@jump`、`@call`、`call` されるラベルでは `@return`、ほかは話の終わり（`--end`） |
| `menu:`（問いかけの台詞、`"文" if 条件:`）、`menu 名前:` | 問いかけの行（`{noclick}`）と `@choice`（`if=`）、ラベル |
| `if`、`elif`、`else`、`while`（中身に選択肢やジャンプの無いもの） | `@if`、`@elif`、`@else`、`@while` |
| `scene 背景`、`scene black`、`scene` | `@chara-hide-all` と `@bg`、`@mask`、`@chara-hide-all` |
| `show タグ 属性 at left`、`hide タグ` | `@chara タグ 属性 at=auto`、`@chara-hide タグ` |
| `with dissolve`、`with Dissolve(1.0)`、`with fade` | 直前のコマンドの `time=`（500ms、1s、1s）。ほかの転換は時間のみ |
| `play music "…" fadein 1.0`、`play sound`、`play voice`、`voice "…"`、`stop music fadeout 2.0` | `@bgm … time=1s`、`@se`、`@voice`、`@voice`、`@stop-bgm time=2s` |
| `pause 1.0`、`pause`、`window show` と `hide` | `@wait 1s`、`@wait-click`、`@window` |
| 本文の `{b}` `{i}` `{color=#…}` `{size=30}`、`{w}` `{p}` `{nw}`、`[変数]`、`\n` | `{b …}` `{i …}` `{c #… …}` `{size 30 …}`、`{click}` `{click}{br}` `{noclick}`、`{= 式}`、`{br}` |
| 式の `and` `or` `not` `is` `True` `None`、`len` `int` `renpy.random.randint` `renpy.random.choice` | `&&` `\|\|` `!` `==` `true` `null`、`len` `floor` `randint` `pick` |

- `show` のタグと属性は `cast.json` のキャラクターと差分に変換する（`show eileen happy` はキャラクター `eileen` の差分 `happy`）。画像は `image eileen happy = "…"` があればそのファイル、無ければ Ren'Py の命名規則による `game/images` 内の画像（フォルダと拡張子を除いた小文字ファイル名。`images/chars/eileen happy.webp` なら `eileen happy.webp`）、それも無ければ `eileen happy.png` を使う。立ち位置（`frame` の positions）を設定すれば `at=left` に変更でき、それまでは `at left`、`at right` を `at=auto`（表示中の立ち絵を自動配置）にする
- `play music main_theme` のように引用符無しで書いた音声は、`game/audio` 内のファイル（Ren'Py の `audio.` の名前）に解決する
- **素材**: シナリオが使用する画像と音声を `game/` からプロジェクトの素材フォルダへコピーする（背景は `backgrounds`、立ち絵は `characters`、`play music` は `bgm`、`play sound` は `sound`、`voice` は `voice`）。コピー先にあるファイルは上書きせず、未使用の画像と音声はコピーしない。レポートの「素材」に Ren'Py の名前とコピー先の対応表を出力する（`--no-assets` 指定時はコピーせず使用名のみ出力）。`game/` は渡したフォルダ（またはファイルの親フォルダ）から親階層へたどり、`game` という名前、または `images` か `audio` を含むディレクトリを探す
- **翻訳**: `tl/<言語>/` の `translate` ブロック（翻訳のみのファイルはシナリオにしない）を `lang/<言語>.json` へ変換する。`lim i18n` と同じ翻訳項目を作成し、原文の台詞と地の文（ブロック内の `# e "…"` コメント）と `translate … strings:` の `old` が一致する項目へ訳を入れる（選択肢と話者名の訳も含む）。言語名は言語コードへ変換し（`english` → `en`、`japanese` → `ja`、`schinese` → `zh-Hans` など）、`liminalia.json` の `languages` に追加する。原文と同じ言語や言語コードへ変換できない名前はインポートせずレポートに出力する
- `define config.…` などの設定、`image` の ATL、`screen`、`transform`、`style`、`init python` は書き出さず、レポートの「情報」に出力する
- 以下の構文は変換せず、コメントとして残してレポートに出力する。`python:` ブロックと代入以外の `$`、`jump expression`、`call screen`、`show screen`、ラベルの引数、`queue`、`menu` の `set`、式の `in`、`//`、`**`、条件式、ブロック内のラベル
- Ren'Py の開始位置（`label start`）がどのファイルのどのラベルかをレポートの「情報」に出力する。`liminalia.json` の `entry` をそのファイルに設定する

### Twine（Twee 3）

物語の書式は `StoryData` の `format` で判別する（無ければ記述形式から判定する）。

| Twine | .lim |
|---|---|
| パッセージ `:: 名前 [タグ]` | `# 名前`（`StoryData` の `start` か `Start` を先頭に配置） |
| 本文の行、`''太字''`、`//斜体//`、`<br>` | 地の文、`{b …}`、`{i …}`、`{br}` |
| リンク `[[文]]`、`[[文->先]]`、`[[先<-文]]`、`[[文\|先]]` | パッセージ末尾の `@choice`。条件分岐の枝内のリンクは、その枝を通ったときだけ表示（`temp.twine_l…`） |
| `$x`、`_x`（本文内の変数も含む） | `game.x`、`temp.x`（`{= …}`） |
| Harlowe の `(set: $x to it + 1)`、`(put: 1 into $x)` | `@set game.x = game.x + 1` |
| Harlowe の `(if:)[…]`、`(else-if:)[…]`、`(else:)[…]`、`(unless:)[…]` | `@if`、`@elif`、`@else` |
| Harlowe の `(print:)`、`(goto:)`、`(link-goto:)`、`(either:)`、`(random:)` | `{= …}`、`@jump`、選択肢、`pick([…])`、`randint` |
| SugarCube の `<<set $x to 1, $y += 2>>`、`<<if>>`、`<<elseif>>`、`<<else>>`、`<</if>>` | `@set`、`@if`、`@elif`、`@else` |
| SugarCube の `<<print>>`、`<<=>>`、`<<goto>>`、`<<link "文" "先">>` | `{= …}`、`@jump`、選択肢 |
| 式の `is` `is not` `eq` `neq` `gt` `gte` `lt` `lte` `and` `or` `not`、`===` | `==` `!=` `==` `!=` `>` `>=` `<` `<=` `&&` `\|\|` `!`、`==` |

- `StoryInit`（SugarCube）と `startup` タグ（Harlowe）のパッセージは開始パッセージの前で実行し、`set` の値を変数の初期値にする
- `StoryData`、`StoryTitle` などの特別なパッセージ、`script`、`stylesheet`、`widget` タグのパッセージは書き出さず、レポートの「情報」に出力する
- Twine はパッセージを一度に表示するが、`.lim` では本文の行ごとにクリック待ちになる。条件分岐のフック内の文も別の行になる
- 以下の構文は変換せず、コメントとして残してレポートに出力する。ほかのマクロ（`(display:)`、`<<include>>`、`<<widget>>` など）、式の `contains`、`in`、存在しないパッセージへのリンク。HTML タグは外して中のテキストのみ残す。公開済みの `.html` は読み込まない（Twine で Twee 3 形式へ書き出してからインポートする）

## タグとコマンドの対応表

Ink のタグ（`# bg: forest.png` と `# bg forest.png` は同じ扱い）と Yarn Spinner のコマンド（`<<bg forest.png>>`）は、名前で対応表を引く。組み込みの対応表は次のとおり。

| 名前 | .lim |
|---|---|
| `bg`、`background` | `@bg {1}` |
| `bgm`、`music` | `@bgm {1}` |
| `stop-bgm`、`stop_bgm`、`stopmusic`、`stop_music` | `@stop-bgm` |
| `se`、`sfx`、`sound` | `@se {1}` |
| `voice` | `@voice {1}` |
| `wait` | `@wait {1:s}`（秒） |
| `chara`、`show` | `@chara {1} {2?}` |
| `hide` | `@chara-hide {1}` |
| `hide-all`、`hide_all` | `@chara-hide-all` |
| `quake`、`shake` | `@quake` |

プロジェクトで追加または上書きする場合は、`liminalia.json` に記述する（名前の大文字小文字は区別しない）。

```json
"import": {
  "ink": { "commands": { "flash": "@quake time=200ms", "mood": null } },
  "yarn": { "commands": { "fade_out": "@mask time={1:s}", "camera": "@camera zoom={1}" } }
}
```

- テンプレート内の `{1}` `{2}` は何番目の値かを表す（無ければ変換せずコメントにする）。`{2?}` は無ければ空、`{1:s}` は秒数を時間表記へ変換（`2` → `2s`）、`{1:ms}` はミリ秒、`{*}` はすべての値を展開する。空白を含む値は `"…"` で囲み、`\n` で区切ると複数行に展開できる
- `null` を指定すると、そのタグやコマンドを書き出さない（`dropped` として計上する）
- 対応表に無いものは `// #タグ` または `// <<コマンド>>` のコメントとして残し、レポートの「対応表に無いタグとコマンド（コメントにしたもの）」に件数を出力する
