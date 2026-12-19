# TyranoScript のインポート

`lim import`（`packages/ks-import`）が、立ち絵や視覚演出以外の一般的なタグをどう変換するかの一覧。
TyranoScript 側の実装上の挙動については [tyrano-semantics.md](tyrano-semantics.md) を参照。

インポート時には、出力した `.lim` の各行が `.ks` のどこに由来するかを対応表（`import-sourcemap.json`）に記録する。`.lim` に加えた変更を `.ks` へ反映する書き戻しの仕様は [tyrano-backport.md](tyrano-backport.md) を参照。

## 作品から新しいプロジェクトを作る

制作アプリの起動画面の「新規プロジェクト」で「ほかの制作ツールのプロジェクトから」を選んで形式を「TyranoScript／TyranoBuilder」にするか、`lim new <フォルダ> --from-tyrano <TyranoScript の作品>` を実行すると、1 度のインポートで新規プロジェクトを作成できる（`packages/cli/src/commands/import.ts` の `createFromTyrano`）。
制作アプリの「プロジェクトを開く」で TyranoScript の作品（`data/scenario` に `.ks` があるフォルダ。`data` や `data/scenario` を選んでもよい）を開いたときも、インポートして新規プロジェクトを作成するか確認する（`packages/studio-desktop/src/shared/folder.ts` の `tyrano`）。

- 白紙のプロジェクトを作成し、タイトルと画面サイズは `data/system/Config.tjs`（`System.title`、`scWidth`、`scHeight`）から読み取る
- `first.ks` と `title_screen.ks` はインポート対象外（起動処理とタイトル画面は Liminalia の構成を使う）。この 2 つへの無条件の `[jump]` は `@title-screen` に変換する
- `liminalia.json` の `entry`（「はじめから」）は、`title_screen.ks` の `*start` の直後にある最初の `[jump storage=…]`（`*start` が無ければ最初の jump）、`title_screen.ks` が無ければ `first.ks` の最初の jump のジャンプ先に設定する。判別できない場合は最初のシナリオを使う
- 素材は `data` 内の `backgrounds`、`characters`、`image`、`bgm`、`sound`、`voice`、`video`、`others` から、プロジェクトの同名フォルダへコピーする（`others/plugin` は除外。素材表の対象拡張子のみコピーし、既存ファイルは上書きしない。APFS などではクローンコピーを使う）
- `import.tyrano` は書き込まず、以降は `.lim` 側を編集する構成にする。レポート（`import-report.md`）の末尾に、インポート元、「はじめから」、素材コピーの結果を追記する
- `lim new` に `--ci` を付けると、白紙のプロジェクトと同じく GitHub Actions のチェック用テンプレート（`.github/workflows/liminalia-check.yml`。[ci.md](ci.md)）と、はじめから終わりまで流れるテスト（`tests/start.limtest`）を配置する
- デスクトップ版 Studio は作成したプロジェクトを開いた後に要約を表示し、そこからレポートをブラウザで開ける

`import.tyrano` を設定したプロジェクト（TyranoScript 側で編集を続けて再インポートする構成）では、`lim import --assets` で上記と同じルールで素材もコピーできる。

## 取り込むファイル

`data/scenario` 以下の `.ks` を本文としてインポートする。サブフォルダ内の `.ks` はフォルダパスを含めた名前の `.lim` に変換する（例: `data/scenario/part1/chapter2.ks` → `part1/chapter2.lim`、ジャンプは `@jump part1/chapter2#ラベル`）。次のファイルはインポート対象外となり、レポートの「変換しないファイル」に出力される。

- `system/` 配下（エンジン設定とマクロ。マクロは `@define` に集約する）および名前が `_` で始まる生成物
- インポート設定の `skipFiles` に指定したファイル（`data/scenario` からの拡張子なしパス。直下はファイル名のみ、サブフォルダは `"part1/menu"` のように指定）
- サブフォルダの `.ks` のうち、`skipFiles` のファイルからしか `[call]` や `[jump]` されないもの（タイトル画面や手帳画面が読み込むデータなど、システム側のファイル）

書き戻し（`lim backport`）でも、サブフォルダの `.lim` は同じパスの `.ks` に書き戻される。新しく追加したサブフォルダの `.lim` も、同じパスの新しい `.ks` として出力される。

タグを単純に 1 対 1 で置き換えるのではなく、`.lim` の既存記法で表現できるものはそちらへ変換する。変換方針は次の 3 分類に分かれる。

- **(a) 既存の書き方に変換する**
- **(b) 対応するコマンドや記法を追加して変換する**（仕様は [commands.md](commands.md) と [format.md](design/format.md)）
- **(c) 変換対象外とする**。書き出さずに理由付きの診断を出力する。意味が欠落するものは手作業対象（`unsupported-tag` のエラー、レポートの「手作業が必要な箇所」）、見た目の設定など進行に影響しないものは警告とし、レポートの「このエンジンでは扱わないタグ」に件数と理由を出力する

## 本文

話者（`#名前`）の本文が `「` `『` `（` `(` で始まる場合は `名前「…」`、英語の引用符 `"` `“` で始まる場合は英語台詞の `名前 "…"` に変換する（書き戻すと `#名前` と引用符始まりの本文に戻る）。いずれでも始まらない本文は地の文として扱い、`speaker-without-bracket` を警告する。

| タグ | 分類 | .lim |
|---|---|---|
| `[emb exp=…]` | a | `{= 式}` |
| `[ruby text=…]` | a | 次の 1 文字の `{r 字\|よみ}` |
| `[er]` `[ct]` | a | `@clear`（`[font]` の装飾もリセットする） |
| `[font]` `[resetfont]` | a、b | 太字、斜体、色は `{b …}` `{i …}` `{c 色 …}`、サイズは `{size px …}`。行をまたぐ装飾は 1 行で意味が閉じるよう行ごとに開き直す。`face`、`edge`、`shadow`、`gradient`、`effect` は対象外（警告） |
| `[mark]` `[endmark]` | b | `{mark 色 …}` |
| `[nowait]` `[endnowait]` | a | 同一行で閉じれば `{speed 0ms …}`、行をまたげば `@text-speed 0ms` と元の速度（`@text-speed …` / `@text-speed-reset`） |
| `[lr]`（TyranoBuilder） | a | `{click}{br}` |
| `[hidemessage]` | b | `@peek` |
| `[deffont]` | c | 既定の文字スタイルは `TextTheme` または CSS で指定する（警告） |
| `[position]` `[message_config]` | c | `[position vertical=true/false]` は `@vertical on/off`。メッセージウィンドウの位置と見た目は `liminalia.json` の `ui.message`（警告） |
| `[glyph]` `[glyph_auto]` `[glyph_skip]` | c | クリック待ちアイコンは `TextTheme.glyph`、オート中とスキップ中の記号はシステム画面で設定する（警告） |
| `[graph]` | c | 本文中への画像配置は非対応（手作業） |

## 待ち

| タグ | 分類 | .lim |
|---|---|---|
| `[wbgm]` `[wse]` | b | `@wait-bgm` `@wait-se` |
| `[wt]` `[wa]` | - | 視覚演出として標準コマンド変換表（`packages/ks-import/src/std-tags`）が `@liminalia/std` のコマンドへ変換する（`[trans]` と組で `@transition`、`[wa]` はアニメーション終了待ち）。標準変換表を使わない場合（インポート設定に `STD_IMPORT` を重ねない場合）は、対象コマンドの `wait=true` を使うよう理由付きで警告する |
| `[wb]` `[wait_cancel]` | c | イベント待機やシナリオから `@wait` を中断する仕組みは無いため対象外（警告）。`@wait` と演出はプレイヤーのクリックで終了まで飛ぶ（TyranoScript の `[wait]` と同じく飛ばさないようにするには、`liminalia.json` の `ui.input.skipEffects: false`、個別コマンドでは `skip=false` を指定する） |

## マクロ・条件

| タグ | 分類 | .lim |
|---|---|---|
| `[macro]` 〜 `[endmacro]` | a | `@define`（下の「マクロ」） |
| `[erasemacro]` | c | `@define` は実行時に削除できない（手作業） |
| `[ignore exp=…]` 〜 `[endignore]` | a | `@if !(式)` 〜 `@end` |
| `[plugin name=…]` | a | 書き出さない。`init.ks` のマクロは `@define` に集約する。プラグインの JS は手作業として報告する（`plugin-js`） |
| `[html]`〜`[endhtml]`（HTML のみ） | b | `@html 名前 x=left y=top` 〜 `@end`。中身の行はそのままコピーする（使用不可のタグや属性は `lim check` が検出する） |
| `[html]`〜`[endhtml]`（JS や他タグを含む） | c | `<script>`、`on…` 属性、`javascript:`、内部のタグ（`[emb]` など）が含まれる場合は変換しない（手作業）。JS を除いて `@html` で書き直すか、プラグインで実装する |
| `[loadjs]` `[loadcss]` | c | JS と CSS は直接読み込まない。プラグイン（`@liminalia/sdk` のコマンドと `@liminalia/sdk/web` の描画）で実装する（手作業） |
| `[trace]` | c | 開発用のログ出力。進行確認は `lim trace` を使う（警告） |

## 選択肢と入力

| タグ | 分類 | .lim |
|---|---|---|
| `[link]` 〜 `[endlink]` と `[s]` | a | `@choice`。直前の本文（問いかけ）は末尾に `{noclick}` を付けた 1 行にし、クリックを待たず選択肢を出す。問いかけ末尾の `[r]` は `{br}` のまま残す（書き戻しで `[r]` に戻る。選択肢はメッセージウィンドウの外に出るため見た目は変わらない）。選択肢間の `[r]` は除去する |
| `[button]`（`fix=false`、`role` なし）と `[s]` | b | `@choice` の画像選択肢（`- -> ジャンプ先 image=… hover=… x=… y=…`） |
| `[button fix=true]` | b | `@hud-button 名前 image=… hover=… x=… y=… call=ジャンプ先`（プレイ中常時表示し、クリックでシーンを呼び、戻ったらページを再表示する）。名前は `name`、無ければ画像名。`cond=` は配置時に一度だけ評価するため `@if` で囲む。`exp` などは変換しない（`lossy-param`） |
| `[clearfix]` | a | `@hud-button-off`（`name=` があればその名前） |
| `[button role=…]` | c | システム機能のボタンはシステム画面（`ui.menuBar` かプラグインの `system`）で実装する（手作業） |
| `[clickable]` と `[s]` | b | `@choice` のクリック領域（`- -> ジャンプ先 x=… y=… width=… height=…`） |
| `[locate]` | a | 次の `[button]`、`[clickable]` の座標として消費する（書き出さない） |
| `[glink]` `[link]` `[button]` `[clickable]` の `cond=` | b | 対象選択肢の `if=(式)`（偽なら非表示。`@if` では囲まない）。式は `[if]` と同様に変換し、変換できない場合は条件なしで出力して手作業とする（`manual-cond`） |
| `[glink_config]` | c | 選択肢ボタンの配置と表示方法は CSS で指定する（警告） |
| `[edit]` `[commit]` | b | `@text-input 変数`（決定まで待機）。入力欄と決定ボタン 1 組の構成は `@text-input` と `@jump` になり、`[commit]` は不要 |
| `[dialog]` | b | `@dialog "文" type=alert\|confirm\|input target=… cancel-target=… variable=…` |
| `[cursor]` | c | マウスカーソルの見た目は CSS で指定する（警告） |

## システム画面への要求

シナリオからシステム画面へ処理を要求するコマンド。ランタイムは描画側へ通知するのみで、システム画面（`SystemController.request`）が実際の処理を行う。未処理の場合は描画側の最小限の既定動作になる（[packages/web/src/play.ts](../packages/web/src/play.ts)）。

| タグ | 分類 | .lim |
|---|---|---|
| `[autostart]` `[autostop]` | b | `@auto start` / `@auto stop` |
| `[skipstart]` `[skipstop]` `[cancelskip]` | b | `@skip start` / `@skip stop` |
| `[showsave]` `[showload]` `[showlog]` `[showmenu]` | b | `@open-screen save\|load\|log\|menu`（閉じるまで待機） |
| `[showmenubutton]` `[hidemenubutton]` | b | `@menu-button show\|hide` |
| `[start_keyconfig]` `[stop_keyconfig]` `[tb_keyconfig]` | b | `@shortcuts on\|off` |
| `[autosave]` `[autoload]` | b | `@autosave` `@autoload` |
| `[nolog]` `[endnolog]` `[pushlog]` | b | `@backlog off\|on` `@backlog-add "文" join=…` |
| `[configdelay]` `[autoconfig]` | b | `@config text-speed=… auto-wait=… auto-click-stop=…` |
| `[screen_full]` `[close]` `[title]` `[web]` | b | `@fullscreen` `@quit ask=…` `@window-title "…"` `@open-url "…"` |
| `[speak_on]` `[speak_off]` | c | テキスト読み上げはプレイヤーがコンフィグで切り替える仕様のため、シナリオからは制御しない（警告） |

## 音

| タグ | 分類 | .lim |
|---|---|---|
| `[fadeoutbgm]` | a | `@stop-bgm time=…`（100ms 未満の値は 100ms に切り上げ） |
| `[fadeinse]` | a | `@se … time=…` |
| `[xchgbgm]` | a | `@bgm … time=…`（`@bgm` の `time` は前の BGM のフェードアウトにも適用される） |
| `[pausebgm]` `[resumebgm]` `[pausese]` `[resumese]` | b | `@pause-bgm` `@resume-bgm` `@pause-se channel=…` `@resume-se channel=…` |
| `[changevol]` | b | `@bgm-volume 音量 time=…` / `@se-volume 音量 channel=… time=…`（音量は 0〜100） |
| `[bgmopt]` `[seopt]` | b | `volume` はコンフィグ音量 `@config bgm-volume=…`、`tag_volume` は再生中音声の音量 `@bgm-volume …` |
| `[voconfig]` `[vostart]` `[vostop]` | b | `@voice-auto 名前欄の名前 pattern=… next=… folder=sound start=false` / `@voice-auto` / `@voice-auto-off`（`{number}` は `{n}`。`sebuf` は変換しない） |

## 変数と実行の状態

| タグ | 分類 | .lim |
|---|---|---|
| `[clearvar]` | b | `@clear-vars all` |
| `[clearvar exp=f.x]` | a | `@set game.x = null` |
| `[clearsysvar]` | b | `@clear-vars system` |
| `[clearstack]` | b | `@clear-stack`（`stack=if` と `anim` は不要なため書き出さない） |
| `[sleepgame]` `[awakegame]` `[breakgame]` | b | `@sleep-game 行き先` `@awake-game keep-variables=… keep-bgm=…` `@break-game` |
| `[checkpoint]` `[rollback]` `[clear_checkpoint]` | b | `@checkpoint 名前` `@rollback 名前 keep-variables=… keep-bgm=…` `@clear-checkpoint` |

`[sleepgame]` はランタイムの状態として表現する。`@sleep-game` は現在の状態（実行位置、局所変数、`@call` の戻り先、`game.`、画面）をセーブデータの `sleep` に保存してジャンプ先へ遷移し、`@awake-game` はその状態と画面を復元する。呼び出しスタックとは別に保存することで、TyranoScript と同じく遷移先で `@call` を重ねた後も保存時点へ丸ごと戻れる。
`@checkpoint` も同様に名前ごとの `checkpoints` へ保存する。どちらもセーブデータに含まれるため、遷移先でセーブやロードを行っても復帰できる。

## TyranoBuilder のマクロ

| タグ | 分類 | .lim |
|---|---|---|
| `[tb_ptext_show]` `[tb_ptext_hide]` | - | 視覚演出として標準コマンド変換表（`packages/ks-import/src/std-tags`）が `@liminalia/std` のコマンドへ変換する。標準変換表を使わない場合は `layer=2` の `[ptext]`（`anim=true` なら `[mtext]`）と `[freeimage]` に展開する |
| `[tb_keyconfig]` | b | `@shortcuts on\|off` |
| `[tb_replay id=…]` | b | `@replay-unlock id` と `@awake-game`（回想として遷移している場合のみ復帰） |
| `[tb_replay_start]` | c | 回想開始時の初期化はシステム画面側で行う（警告） |
| `[tb_replay_image_button]` `[tb_cg_image_button]` | c | 鑑賞画面のボタンはシステム画面で実装する（手作業） |
| `[tb_cg storage=…]` | a | `@cg-unlock 画像`。`liminalia.json` の `extra.cg`（または `extra.cgAuto` のフォルダ）に含まれる画像を、`[bg]` と同じ並び（間にタグしか無い位置）で指定する `[tb_cg]` は書き出さない（`@bg` 表示時に自動解放されるため。レポートに件数を出力し、書き戻し時は元の `[tb_cg]` を保持する） |
| `[tb_fuki_start]` `[tb_fuki_stop]` | c | 吹き出し表示は `TextTheme` で実装する（手作業） |
| `[lr]` | a | `{click}{br}` |

## マクロ

`[macro]` 〜 `[endmacro]` は `@define` に変換する。インポートでは、本文ファイル、`data/scenario/system/` 配下、`[plugin]` と `[call]` で読み込まれるプラグインの `init.ks` からマクロを収集して 1 ファイル（既定は `macros.lim`）にまとめ、マクロを呼ぶファイルの先頭に `@use macros` を追加する。TyranoScript のマクロは定義後にどのファイルからでも呼べるため、`.lim` でも 1 か所に集約する。単一ファイルのみ `convert` する場合は、そのファイル内に `@define` を出力する。

- パラメータは、本体内で使用されている `%名前`、`mp.名前`、および `*` を使うマクロでは呼び出し側が渡している名前から抽出する
- パラメータの型は、そのパラメータを渡している先コマンドのパラメータ型から推論する（`[wait time=%t]` なら時間、`[chara_hide wait=%w]` なら真偽値）。マクロから別マクロへ渡すケースがあるため、型が収束するまで反復して決定し、決まらなければ文字列とする
- `.ks` のマクロパラメータはすべて省略可能（省略時は空文字列）のため、`@define` のパラメータにもすべて既定値を付ける。`%名前|既定値` の既定値、無ければ渡し先コマンドの既定値、それも無ければ型ごとの空値（`""`、`0`、`false`、`0ms`、`#000000`）を使う
- パラメータ名の `_` は `-` に変換する（`first_name` → `first-name`）。内部の式では `-` を `_` に戻した名前で参照する（`{= first_name}`）
- `%名前` は `(名前)`、`mp.名前` は `名前`、`[emb exp=mp.名前]` は `{= 名前}` に変換する。`*` はマクロのパラメータをすべてそのタグへ転送する
- 本体内のファイル省略ジャンプ（`[jump target=*x]`）は、マクロを定義したファイルのラベルへ解決する（TyranoScript のマクロ実行ルールに合わせる）
- 呼び出し `[greet who=レン]` は `@greet who=レン` に変換し、パラメータ値は `@define` の型に合わせて整形する（時間なら `300ms`）
- `&式` と `%名前` はマクロ外でもタグパラメータとして `(式)` に変換する。マクロ外の `%名前|既定値` はパラメータが無いため既定値に展開する

以下のケースは変換せず、理由付きでレポートに出力する。

| 診断 | 内容 |
|---|---|
| `macro-direct`（info） | 変換器が直接扱うタグと同名のマクロ（TyranoBuilder の `tb_*` など）。`@define` にせず直接変換を使う |
| `macro-shadowed`（info） | TyranoScript 組み込みタグと同名のマクロ（TyranoScript でも呼ばれない） |
| `macro-redefined` | 同名で内容の異なるマクロが複数存在する。先に見つかったもの（`system/` とプラグイン優先）を採用する |
| `macro-name`、`macro-param-name` | `.lim` の識別子として使えないマクロ名、パラメータ名 |
| `macro-label` | マクロ内のラベル（`@define` 内にラベルを配置できないためジャンプ不可） |
| `manual-script` | マクロ内の `[iscript]`（`mp` を参照する JS） |
| `manual-entity` | `&式`、`%名前` を式として記述できない位置（ジャンプ先など）で使用している |
| `entity-dropped`（警告） | `&式`、`%名前` の値が変換結果で使われなかった（変換処理が値の比較のみに使用した場合など） |
