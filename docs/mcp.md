# AI のアシスタントから使う（MCP）

`lim mcp` は、Claude Desktop、Claude Code、Codex などの AI アシスタントから Liminalia を操作するための MCP サーバー（標準入出力）。
「ノベルゲームを作りたい」と依頼すると、アシスタントがプロジェクトの作成、シナリオ執筆、チェック、実行、スクリーンショット確認、書き出しまで一連の作業を進められる。

## 道具

| ツール | 内容 |
|---|---|
| `list_projects` | ルートフォルダにあるプロジェクトの一覧を返す |
| `create_project` | テンプレートからプロジェクトを作成する（タイトル、画面サイズ、サウンドノベル、白紙、原文の言語、`ci` で GitHub Actions のチェックとシナリオテスト） |
| `list_files` | シナリオ、素材、キャラクターの一覧を返す |
| `read_scenario` | シナリオ（シナリオフォルダの `.lim`）を読み込み、末尾に `hash` を返す。`numbered` で行番号を付与する |
| `write_scenario` | シナリオを丸ごと保存する。既存のシナリオは読み込み時の `hash` を `baseHash` に渡す（下の「制作画面と一緒に使う」）。保存するとエラーが増えるなら保存しない（下の「エラーを増やさない」）。保存後はプロジェクト全体をチェックして結果を返す |
| `edit_scenario` | シナリオの一部の行を書き換える。書き換え前の行（`expect`）を確認してから保存する。エラーが増えるなら保存しない。保存後はプロジェクト全体をチェックする |
| `restore_scenario` | シナリオを `.liminalia/history/` の変更履歴から復元する。`id` を省くと直前の履歴（最後に保存する前の内容）、`list` なら履歴一覧を返す。復元するとエラーが増えるなら復元しない |
| `apply_fixes` | 診断に付いた修正案（綴りの近い名前への置換、不要な行の削除、複数行の統合など。制作画面の「修正」と同じ）を適用して保存する。`codes` と `lines` で絞り込める。話者の追加など行外を書き換える修正案は適用せず返す |
| `fmt` | シナリオをフォーマットする（`lim fmt` と同じ）。`file` を省くとすべて対象（パックのシナリオも `packs/<id>/scenario/<シナリオ>` で指定可）。構文エラーのあるシナリオはフォーマットせず理由を返す。変更前の内容は変更履歴に残る |
| `read_cast` | キャラクター（`cast.json`）の話者名、名前の色、立ち絵セット（既定のもの）、差分（標準の差分）、立ち位置（`at=` に書ける名前と `auto`）、パーツ合成の層、話者一覧を JSON で返す。`who` で 1 人に絞り込める |
| `list_macros` | マクロ（`@define`）の名前、パラメータ（名前: 型 = 既定値）、要約（直上の `//` 行）、定義箇所、`@with` で中身を渡せるか（`@content` があるか）、呼び出し回数を返す |
| `line_state` | シナリオの行時点のステージ（背景、立ち絵、BGM、ループ効果音、ウィンドウなど）、変数、そこまでに選んだ選択肢（制作画面の「この行の状態」と同じ）を返す。`line` または `from`〜`to`（50 行まで） |
| `check_text` | シナリオの内容を保存せずにチェックし、そのファイルの診断を JSON で返す（制作画面プラグインの `ctx.check` と同じ規則） |
| `check` | 全シナリオのチェック（`lim check`）。`format` を `json` にすると `lim check --json` の JSON を返す |
| `query` | ラベル、変数、素材の定義と参照を JSON で返す（`lim query --json`）。`project` と `kind`（`label`、`var`、`asset`）を指定する。`name` を省くと一覧。存在しない名前は候補付きの結果と `isError` を返す |
| `scenario_guide` | シナリオ記法ガイド（行の種類、台詞、ラベル、ルビなど本文中の記法、値の型、立ち絵、選択肢、`@if`、変数と式、マクロ、式の関数）。resource の `liminalia://guide/scenario` も同じ内容 |
| `trace` | 画面無しで実行した結果（`lim trace`）。ページ先頭の `[N]` は開始位置から 1 始まりの番号で、`screenshot` の `skip`（`lim shot --skip`、プレイヤーの `?skip=`）に渡すとそのページで停止する |
| `scene_context` | シナリオの 1 か所を編集する前の前提情報（`lim context`）。その行のシーン、到達する代表ルートと変数の値、話者と登場キャラクターを返す。キャラクターの知識は返さない |
| `screenshot` | スクリーンショットを画像で返す（`lang` で言語を指定可。`lim shot --lang`）。プロジェクトを制作アプリか `lim studio` で開いていればその開発サーバーで撮影し、開いていなければ `lim shot`（Chromium が必要）。下の「開いている制作画面を使う」 |
| `list_screens` | 標準の画面（セーブ、コンフィグ、バックログ、エンディングなど）の一覧を JSON で返す。画面ごとに名前、見本データで開けるか（開けなければ理由）、選べる状態、パーツ一覧（パーツ名、CSS セレクタ、見た目を決めるテーマ値と CSS 変数）、テーマ値、文言キー、CSS クラスと変数、差し替えフックを返す。`project` を渡すと選択可能なテーマも返す。`screen` で 1 つに絞り込める（[screens.md](screens.md) の表と同じ内容） |
| `screen_shot` | 標準の画面を見本データが入った状態で開いて撮影し、画像で返す（`lim shot --screen`。制作画面の「画面パーツとCSS」と同じ見本）。`state`（`filled`、`empty`、`long`）、`orientation`（`portrait` または `landscape`。プロジェクトと異なる向きなら幅と高さを入れ替えて撮影）、`lang`、`theme` を指定可能。開けなければ理由と `problems` を返す。撮影できても画面が見えない、覆う要素（ロード幕、全画面演出レイヤー）が残っている、見本データが出ていない場合は画像を添えて `ok` を `false` にし、`problems` に理由を返す。プラグインが差し替えた画面なら `replacedBy` にプラグイン名を添える。Chromium が必要 |
| `copy_screen` | 標準の画面テンプレートをプロジェクトにコピーする（`lim screens copy` と同じ）。`ui/screens/<画面>/<画面>.html`（登録済みの場所があればそこ）にコピーして `ui.templates` に登録し、コピー元の内容を `.liminalia/screens/` に残す。`parts` でパーツのみ、`js` で画面用 JS のテンプレートも作成。既存のファイル（パーツ）は `force` が無ければ上書きしない。コピーしたファイル、パーツ、登録有無、プラグインが優先されるなら `overriddenBy`、コピー後のテンプレートチェック結果（`diagnostics`）を返す |
| `read_screen_files` | 画面のファイルを読む。プロジェクトのテンプレート（無ければ `text` は `null`）、現在の標準テンプレートとパーツ名、画面の仕様（有効な `data-role` と `data-field`、必須の `data-role`）、画面の JS、プロジェクトの CSS（`ui.css`）を返す |
| `write_screen_file` | 画面のファイルを書き込む。`kind` は `template`（未登録なら登録する）、`script`（画面の JS）、`css`（プロジェクトの CSS。`file` で指定。`ui.css` が無ければ `ui/screens.css` に書いて登録する）。書き込み後に `lim check` と同じテンプレートチェック（`css` なら CSS チェック）を実行し、`diagnostics` と `ok`（エラーが無いか）を返す |
| `diff_screen` | プロジェクトのテンプレートと標準テンプレートの差分（`lim screens diff` と同じ）。パーツごとの、現在の標準からプロジェクトへの差分（`authorDiff`）、コピー元バージョンから現在の標準で変わった箇所（`standardChange`）、人向けのテキスト（`text`）を返す |
| `command_reference` | コマンドの仕様を返す。`query` にやりたいこと（「揺らす」「暗転」「雨」）やコマンド名を入れると絞り込める |
| `set_theme` | ゲーム全体の見た目テーマ（既定、和紙、夜、パステル、端末風、洋館、近未来、学園、縦長プロジェクト専用のチャット、プロジェクトの `themes/<id>/theme.json`）を適用し、素材をプロジェクトへコピーする。縦長専用のテーマを横長プロジェクトに適用しようとすると理由を返して拒否する |
| `install_plugin` | 公式プラグインをインストールする（`id` を省くと一覧を返す） |
| `import_asset` | ローカルファイルを素材としてコピーする（種類を指定する） |
| `register_character` | キャラクター（`cast.json` の定義）を登録し、立ち絵を紐づける。名前の色、話者名、立ち絵セット、標準の差分も指定可能。画像はローカルの絶対パスなら `assets/characters/<キャラクターフォルダ>/` にコピーする |
| `read_settings` / `update_settings` | プロジェクト設定（タイトル、バージョン、作者、画面サイズ、開始位置、セーブ、書き出しなど）と変数の初期値を読み込む / 変更する |
| `list_variables` | シナリオで使っている変数と初期値、代入行と参照行を返す |
| `search` | 全シナリオを検索する（本文のみ、正規表現、ひらがなとカタカナの同一視に対応） |
| `story_map` | 分岐図（シーンとつながり。フローチャートと同じデータ）を返す |
| `coverage` | 全ルートテスト（到達行と未到達行、実行時診断）。パックのシナリオも `lim coverage` と同じく本体にパックを重ねて実行する |
| `text_stats` | 文字数（全体、ファイル、シーン、話者ごと）と表記ゆれ候補を返す |
| `rename_label` | シーン（ラベル）の名前を変更し、ジャンプ先や `liminalia.json` の参照も書き換える |
| `i18n_sync` | 指定言語の翻訳ファイル（`lang/<言語>.json`）を現在のシナリオに同期する（`lim i18n` と同じ）。`stampIds` で先に固定の行 ID（`#line:`）を振る（`lim i18n --stamp-ids`） |
| `read_translation` | 現在のシナリオに合わせた翻訳をページ分割して JSON で返す。既定は未翻訳項目のみ（`only` を `changed` にすると翻訳後に原文が変わった項目、`all` ですべて）。`file` でシナリオに絞り、`offset` と `limit`（既定 100）で分割する。各項目にキー、原文、訳、前の原文と訳、翻訳時の原文、位置（ファイル、行、シーン、前後の行）と `hash` を返す |
| `write_translation` | 訳をキーごとに保存する（`read_translation` の `hash` を `baseHash` に渡す）。本文の行と選択肢の訳は構文をチェックし、読めない訳は保存せず何番目の項目かと理由を返す。`source` を添えると原文が変わった項目は保存しない |
| `voice_script` | 収録用の台本データ（`lim voice-script` と同じ。ボイスファイル、話者、台詞、演技メモ、前の行、シーン、位置、鳴らない理由、要再収録）を JSON で返す。`speaker` で絞り、`offset` と `limit` で分割する。`write` で `exports/voice-script/` に CSV を書き出す |
| `open_studio` | 制作画面を開いて URL を返す（人が手で編集する場合）。開いている制作画面があればそれを使う |
| `build` | 書き出し（`browser`、`mac`、`windows`、`linux`）を実行する |
| `run_tests` | シナリオテスト（`tests/*.limtest`、`lim test --json`）を実行し、テストごとの結果を JSON で返す。`paths` でファイルまたはフォルダに絞り込める |
| `reach` | はじめから指定箇所へ到達する選択順を探す（`lim reach --json`）。`target`（`ファイル#ラベル`、`ファイル:行`、`ファイル`）、`ending`（エンディングの種類または名前）、`endings`（すべてのエンディング）を指定。見つかればそのまま使えるテスト記述（`test`）も返す |
| `migrate` | シナリオと設定を最新の書式へ移行する（`lim migrate --json`）。既定は書き換えずに変更箇所を返すのみで、`write` 指定時に書き換える。`keepBehavior` で以前の挙動を残す設定も書く（`--keep-behavior`） |
| `rename` | 名前を変更し、参照も一括更新する（`lim rename`。`kind` は `label`、`file`、`variable`、`character`、`speaker`、`asset`、`macro`） |
| `playtest` | 書き出したブラウザ版を最後まで自動実行し、エラーと停止箇所を JSON で返す（`lim playtest --json --fast --log`。`rebuild` で先に書き出す） |
| `read_playtest_log` | `lim playtest --log` の記録（書き出し先の `playtest/run-N.jsonl`）を読み、ページと選択肢を順に JSON で返す。`run` で何通り目か、`offset` と `limit`（既定 200）で分割する |
| `read_crash_report` | 書き出したゲームのクラッシュレポートを読み、プログラム位置をソースマップのバックアップから元のファイルと行へ戻し、シナリオ位置と並べて JSON で返す（`lim crash --json`） |
| `record_video` | 指定位置から実機の速さで送りながら録画する（`lim shot --video`。ffmpeg と Chromium が必要）。出力先は書き出しフォルダ内のみ。`split`、`until`、`resume`、`redo`（区切りを 1 つだけ録り直す）に対応 |

ツールは原則として `lim` コマンドを子プロセスで実行する（コマンドの標準出力が MCP 通信に混ざるのを防ぐため）。シナリオの読み書き、保存前チェック、コマンドリファレンス、ガイドは標準出力を使わないため同一プロセス内で処理する（同一プロセスで読み込むプロジェクトプラグインの `console.log` 出力は標準エラーへ回す）。

`register_character` 以降のツールは、制作画面の開発サーバー API と同じ処理（`@liminalia/studio/server` と、立ち絵の位置調整画面の保存 API `@liminalia/web/caster-server`）を同一プロセス内で呼ぶ（`packages/cli/src/commands/mcp-studio.ts`）。規則と変更履歴の扱いは制作画面と同じで、具体的には次のとおり。

- `register_character`: キャラクター ID の規則（空白と `" = ( ) # @` を禁止）、キャラクター作成時の話者追加、`castProblems` チェック、外部変更検知時の保存中止、保存前内容の `.liminalia/backups/cast-<日時>.json` へのバックアップ、インポート由来プロジェクトでの書き戻しを行う。差分の位置とサイズ（`frame`）は制作画面への画像ドロップ時と同じく、標準の差分（`normal` → `default` → 最初の差分）の不透明部分に合わせて算出し、基準が無ければ画面に収める（PNG の透明部分は同一プロセスで読み取る。`packages/cli/src/image-info.ts`）。同名の差分は画像のみ差し替える
- `update_settings`: `settings` は現在の設定に再帰的にマージし、`null` の項目は削除する。スキーマチェックと `baseHash` 指定時の外部変更確認は「プロジェクト設定」画面と同じ（`setSettings`）。変数の初期値は「変数」画面と同じ（`setVariable`。`temp.` には設定不可）。変更前の `liminalia.json` は `.liminalia/history/@config/` に残る。なお、外部コマンドやモジュールを実行する設定（`build.windows.wrap`、`build.windows.sign`、`build.mac`、`build.store.desktop`、`build.store.android`）、シナリオ内スクリプトを許可する `allowScript`、プロジェクト外を指せる `paths` と `import` は変更できない（AI が読んだ文書内の指示による任意実行を防ぐため。利用者が `liminalia.json` か制作画面で編集する）
- `rename_label`: シーン名の変更と同じ（`renameLabel`）。シナリオの変更履歴は `.liminalia/history/` に残る
- `line_state`: 制作画面の「この行の状態」（`StudioWorkspace` の `sweep`。はじめから本番どおりに実行して生成）。本文と選択肢の行はその行を表示する直前、コマンド行は実行直後の状態を返す。未到達の行は `reached: false`。シナリオを書き換えるまでキャッシュするため 2 回目以降は高速
- `read_translation` と `write_translation`: 制作画面の翻訳画面と同じ（`readTranslation` と `writeTranslation`）。変更前の翻訳ファイルは `.liminalia/history/@lang/<言語>/` に残る。日本語と英語以外の言語では、システム画面の文言も `ui:キー` の項目として並ぶ（原文は英語）

実装の配置は次のとおり。

- `packages/cli/src/commands/mcp-authoring.ts`: `read_cast`、`list_macros`、`line_state`、翻訳とボイス台本のツール、`restore_scenario`、`apply_fixes`、`fmt`
- `packages/cli/src/commands/mcp-testing.ts`: `run_tests` から `record_video` まで（いずれも `lim` コマンドを子プロセスで実行）
- `packages/cli/src/commands/mcp-screens.ts`: `list_screens`、`screen_shot`、`copy_screen`、`read_screen_files`、`write_screen_file`、`diff_screen`（`screen_shot` は `lim shot --screen --json` を子プロセスで実行。コピーと差分取得は `lim screens` と共通の `@liminalia/project/screen-copy`）

初期化（`initialize`）時の説明では、初めてシナリオを書く前に `scenario_guide` を読むこと、`hash` と `baseHash` の扱い、`edit_scenario` と `check_text`、`read_cast` と `list_macros`、エラーが増えると保存しない仕様（`allowErrors`）と `restore_scenario`、標準の画面の見た目変更（`list_screens`、`screen_shot`）と構造変更（「コピー → 編集 → 撮影して確認」の `copy_screen`、`read_screen_files`、`write_screen_file`、`screen_shot`、`diff_screen`）を案内する。

### エラーを増やさない

`write_scenario`、`edit_scenario`、`restore_scenario`、`apply_fixes` は、保存前に変更前後のプロジェクトをチェックして比較する（対象シナリオの診断とプロジェクト全体のチェック。行番号は見ず、ファイル、code、メッセージで集計する）。エラーが増える場合は保存せず、増えるエラーを JSON（`addedErrors`）で返す。AI はそれを修正してから保存し直す。既存のエラーが残るだけなら保存する。

エラーがあっても保存する場合は `allowErrors` を `true` にする（従来の挙動。書きかけのシナリオを途中保存するときなど）。保存した内容は `restore_scenario` で直前の履歴に戻せる。

### 標準の画面の見た目を変更して確認する

作者から「セーブスロットを横並びにして」のように標準の画面の見た目変更を依頼された場合、AI は次の順に進める。

1. `list_screens` の `screen`（例: `saveload`）で対象画面のパーツ一覧を読み、変更対象のパーツ（`.lm-slots` など）と対応するテーマ値（`saveSlots` など）を選ぶ
2. `update_settings` で `liminalia.json` の `ui` を変更する（テーマ値が無いパーツは、プロジェクトの CSS でセレクタを上書きする）
3. `screen_shot` で見本データが入った状態で撮影して確認する。項目が多い場合や長文は `state` に `long`、空の画面は `empty`、縦長画面は `orientation` に `portrait` を指定する

`screen_shot` は撮影のたびに開発サーバーとヘッドレス Chromium を起動する（開いている制作画面は使わない）。見本データはページ内のみに存在し、プロジェクトファイルやセーブデータには書き込まない。プラグインで差し替えた画面（`replacedBy`）では、標準のパーツ一覧やテーマ値が効かないことがある。

### 標準の画面の構造を変更する（コピー → 編集 → 撮影して確認）

ボタンの並び替えや要素の追加など、テーマ値とプロジェクトの CSS だけでは対応できない構造変更は、標準の画面テンプレートをプロジェクトにコピーして編集する（[design/screen-templates.md](design/screen-templates.md)）。

1. `copy_screen` でコピーする（例: `confirm`）。コピー直後は標準と同じ動作になる
2. `read_screen_files` でコピーしたテンプレートと画面仕様（有効な `data-role` と `data-field`）を読む
3. `write_screen_file` でテンプレート（HTML と属性）、プロジェクトの CSS、画面用 JS を書き込む。書き込み後のテンプレートチェック結果が返るため、エラーがあれば修正して書き直す
4. `screen_shot` で撮影して確認する

エンジンを更新して `lim check` が `template-outdated` を検出したら、`diff_screen` で標準側の変更点を確認して反映し、パーツの `data-version` を最新バージョンへ更新する。

### シナリオ記法ガイド

`scenario_guide` は [design/format.md](design/format.md) を AI 向けに要約したもの（`packages/cli/src/commands/scenario-guide.ts`）。
コマンドごとのパラメータは載せず、`command_reference` に任せる。式の関数一覧は `lim reference` と同じ定義（`@liminalia/lang` の `FUNCTION_*`）から生成する。
`format.md` の主な見出し、本文中の記法一覧、行の種類と値の型の表、式の関数名がすべて含まれていることを `packages/cli/test/scenario-guide.test.ts` が検証するため、`format.md` を編集したらガイドも同期する。

## 制作画面と一緒に使う

シナリオの書き込みは、制作画面の開発サーバーと同じ処理（`@liminalia/studio/server` の `StudioWorkspace` の `write`）を使う。

- `read_scenario` が返す `hash` を `write_scenario` の `baseHash` に渡す。読み込み後に制作画面や外部エディタで編集されていれば保存せず、現在の内容と `hash` を返す。AI はそれに合わせて修正してから保存し直す。既存のシナリオには `baseHash` 無しでは保存できない（新規作成時のみ省略可）
- `edit_scenario` は、プラグインの `ctx.script.apply` と同じ形式（`from`、`to`、`expect`、`text`。[plugins.md](plugins.md#シナリオ編集-apictxscript)）。ファイル全体ではなく書き換える行が一致するかのみを確認するため、制作画面でほかの行を編集し続けていても保存できる
- 保存前の内容は制作画面の保存と同じく `.liminalia/history/<ファイル>/` に残る（制作画面の「変更履歴」から復元可能）
- 制作画面が開いていれば、開発サーバーのファイル監視が外部変更として通知し、開いているシナリオは編集中の内容とマージする（入力中は待機し、同じ行の変更が競合したときは制作画面で選択する）

## 開いている制作画面を使う

制作アプリ（`packages/studio-desktop` の `engine/run.ts`）と `lim studio` は、プロジェクトを開くと `.liminalia/studio-server.json` に開発サーバーの URL とプロセス情報を書き込み、終了すると削除する（`@liminalia/studio/running`）。MCP はこれを読み込み、プロセスが稼働しており、開発サーバーが同じプロジェクトを開いていると応答する（`GET /__liminalia/studio/api/server`）ときだけ利用する。異常終了で残ったファイルは無効として扱う。

- `open_studio`: 開いている制作画面があれば、別の開発サーバーを起動せずにその URL を返す。制作アプリから登録した MCP（アプリの実行ファイルを `ELECTRON_RUN_AS_NODE` で実行したもの。`process.versions.electron` がある）は、アプリの実行ファイルにプロジェクトを渡して起動し（起動済みのアプリがあればそちらが開くか前面に出る）、開発サーバーが立ち上がるまで待って URL を返す。開発時のアプリは「AI のアシスタントにつなぐ」が設定に書き込んだ `LIMINALIA_STUDIO_APP_PATH` を参照する。いずれにも該当しない場合は従来どおり `lim studio` を起動する
- `screenshot`: 開いている制作画面があれば、その開発サーバーの `POST /__liminalia/studio/api/shot/play` で撮影する（`lim shot` と同じ開き方と待ち方。制作アプリは不可視ウィンドウで撮影するため Playwright も Chromium も不要）。開いていなければ `lim shot` で撮影する。`playwright-core` や Chromium が無い場合（制作アプリから登録した MCP は必ず無い）は、`open_studio` で開いてから撮り直すよう案内してエラーを返す

## 触れてよい場所

ツールが扱えるファイルは「プロジェクトのルートフォルダ」の中のみ。ルートフォルダは `--root`（複数指定可）と環境変数 `LIMINALIA_MCP_ROOTS`（OS のパス区切り文字で連結）で指定し、どちらも無ければ `~/Liminalia` を使う。プロジェクトはルートフォルダ内のフォルダ名、またはルートフォルダ内を指す絶対パスで指定する。読み書きできるシナリオは、シナリオフォルダ（`liminalia.json` の `paths.scenario`。既定 `scenario/`）内の `.lim` に限る。

## つなぎ方（デスクトップ版）

デスクトップ版のメニューから「ヘルプ → AI のアシスタントにつなぐ…」を開き、Claude Desktop、Claude Code、Codex、Devin のいずれかと、プロジェクトのルートフォルダを選ぶと、対象アシスタントの設定に自動登録される。Node や npm は不要（アプリの実行ファイルを `ELECTRON_RUN_AS_NODE=1` で Node として起動し、内蔵エンジンの `mcp` 処理を実行する）。

- Claude Desktop: `claude_desktop_config.json` の `mcpServers.liminalia` を書き込む（ほかのサーバーと項目は保持。変更前の中身は `.bak` に保存）
- Claude Code: `claude mcp add-json --scope user liminalia …` を実行する（`claude` コマンドが必要）
- Codex: `~/.codex/config.toml`（`CODEX_HOME` があればそこ）の `[mcp_servers.liminalia]` セクションを書き換える（ほかのセクションは保持）
- Devin: `~/.config/devin/mcp_config.json`（Windows は `%APPDATA%\devin\mcp_config.json`）の `mcpServers.liminalia` を書き込む（ほかのサーバーと項目は保持。変更前の中身は `.bak` に保存）

登録が完了したら、対象のアシスタントを再起動する。実装は `packages/studio-desktop/src/shared/assistants.ts`。

## つなぎ方（このリポジトリから動かす場合）

### Claude Code

```bash
claude mcp add liminalia -- node /path/to/liminalia/packages/cli/bin/lim.mjs mcp --root ~/Liminalia
```

### Codex（`~/.codex/config.toml`）

```toml
[mcp_servers.liminalia]
command = "node"
args = ["/path/to/liminalia/packages/cli/bin/lim.mjs", "mcp", "--root", "/Users/me/Liminalia"]
```

### Claude Desktop（`claude_desktop_config.json` の `mcpServers`）

```json
{ "liminalia": { "command": "node", "args": ["/path/to/liminalia/packages/cli/bin/lim.mjs", "mcp", "--root", "/Users/me/Liminalia"] } }
```

Node.js は README の「はじめかた」と同じバージョンが必要。
