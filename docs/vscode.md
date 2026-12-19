# VS Code の拡張機能

`.lim` のシナリオを VS Code で手動編集するときや、AI と共同で書くための拡張機能（`packages/vscode`）。Cursor など、VS Code 互換の拡張機能を読み込めるエディタでも動作する。

## 入れる

1. VS Code の拡張機能一覧で「Liminalia」を検索してインストールする（[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia)。Cursor や VSCodium などの互換エディタでは [Open VSX](https://open-vsx.org/extension/liminalia/liminalia)）
2. `liminalia.json` のあるフォルダを開き、`.lim` を開く

`.vsix` からインストールする場合は、[リリースページ](https://github.com/skyt-a/liminalia-releases/releases/latest)から `liminalia-<バージョン>.vsix` をダウンロードする（Studio と同じバージョンを配布している）。VS Code のコマンドパレットで「Extensions: Install from VSIX…」（日本語環境では「拡張機能: VSIX からのインストール…」）を選び、ダウンロードした `.vsix` を指定する。
自分でビルドする場合は `pnpm --filter @liminalia/vscode run package` を実行すると、`packages/vscode/liminalia-<バージョン>.vsix` が生成される（下の「作る」）。再インストール時も同じ手順で上書きできる。

## できること

- **色分け**: ラベル `# 名前`、コマンド `@名前 key=value`、コメント `//`、台詞の話者 `名前「…」` と `Name "…"`、本文中の記法 `{r 漢字|かんじ}` `{br}` `{= 式}` `{b …}` `{@コマンド …}`、選択肢の行 `- 文 -> ジャンプ先 key=value`、`(式)` の値、文字列、時間、色、行末の固定行 ID `#line:…`（コメントと同様に控えめな色）をハイライトする
- **チェック**: `lim check` と同じ検証結果をリアルタイムで表示する。開いているファイルは保存前の内容で、ほかのファイルはディスク上の内容で検証する。`cast.json`、`liminalia.json`、翻訳ファイル（`lang/<言語>.json`）への指摘も該当ファイルに表示する
- **補完**
  - `@` の後にコマンド名（要約付き。そのファイルと `@use` したファイルの `@define` も対象）
  - コマンドのパラメータ名（`key=`）と、型に応じた値（列挙値、`true` / `false`、キャラクター、立ち絵セット、差分、立ち位置、素材ファイル）
  - ジャンプ先（`@jump` `@call`、選択肢の `->` の後ろ、ジャンプ先型のパラメータ）に `#ラベル`、ファイル、`ファイル#ラベル`
  - 行頭に話者名（`cast.json` の `speakers`）。括弧も自動で挿入し、原文が英語の作品（`languages` の先頭が `en`）では `Name "…"` の形式で補完する
  - 本文の `{` の後に本文中の記法
  - 式の中（`@if` `@elif` `@while` `@set` `@let` `@return` の後ろ、パラメータの `(…)`、本文の `{= …}`）に変数（シナリオ内の変数、`liminalia.json` の `variables`、エンジンが設定する `system.…`）と式の関数（シグネチャ付き）。`item("…")` 内では持ち物名（`liminalia.json` の `items`）、`visits("…")` と `read("…")` 内ではジャンプ先を補完する
- **説明（ホバー）**: コマンド名に要約、使用例、パラメータ一覧を表示し、`key=` や名前なしパラメータにはそのパラメータの説明を表示する。式の中では、関数の記述法と説明、変数の初期値と書き込み箇所、読み込み箇所の数、`item("…")` の持ち物の名前と説明、`visits("…")` のジャンプ先を表示する
- **定義へ移動**: ジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）、`@use` のファイル、`@define` したマクロの呼び出し（`@use` したファイルのものも含む）へ移動する。検出と解決には Studio の「ジャンプ先へ移動」（⌘クリック、F12）と同じ処理（`@liminalia/lang` の `goto.ts`）を使う
- **目次（アウトライン）**: ラベルと `@define` を一覧表示する
- **参照の一覧**（⇧F12、「すべての参照を検索」）: カーソル位置のシーン（ラベル）、シナリオファイル、マクロ（`@define`）、変数、キャラクター、話者、素材を参照している箇所をすべて表示する。本文中の `{@chara …}` `{= …}` `{img …}` も対象とする
- **ワークスペースの記号**（⌘T）: プロジェクト内のすべてのシナリオのシーンと `@define` を検索できる（ワークスペースフォルダ直下のプロジェクトは `.lim` を開く前から対象）
- **設定の補完と説明**: `liminalia.json`、`cast.json`、翻訳ファイル（`lang/*.json`）に JSON Schema（`packages/project/schemas`。型から生成）を適用し、キー名の補完、説明、未定義キーの警告を表示する。翻訳ファイルは `language` と `lines` があるもの（`lim i18n` と Studio が出力する形式）のみを検証対象とする（`schemas/lang-file.schema.json`。他用途の `lang/*.json` に波線を出さないため。`"$schema"` を明記すれば `lines` が無くても適用される）
- **折りたたみ**: 構文解析に基づき、シーン（ラベルから次のラベルの手前まで。末尾の空行とコメントは次のシーンに含める）、`@if`（`@elif` `@else` の分岐ごと）、`@while`、`@with`、`@choice`、`@define`、`@script`、ブロック形式のコマンド（`@html`、`file=` の無い `@staff-roll`）、連続した `//` コメントを折りたためる
- **編集補助**: `//` のコメント切り替え、括弧 `「」『』（）""{}` の自動閉じに対応する
- **整形**（「ドキュメントのフォーマット」、⇧⌥F）: `lim fmt` と同じルール（`@liminalia/lang` の `formatLim`）でコマンド行を整形する。本文は変更しない。構文エラーがある場合は整形せず理由を表示する。`.lim` の既定のフォーマッターはこの拡張機能に設定されている
- **Quick Fix**（電球、⌘.）: 修正案付きの診断（`DiagnosticFix`。名前の綴りミスの置換、不要な行の削除など）を適用する。適用前に対象行が変更されていないか検証する（`@liminalia/lang` の `applyFix`。Studio の「修正」と同じ）
- **名前の変更**（F2）: カーソル位置の名前とすべての参照箇所を一括で書き換える。処理は Studio や `lim rename` と共通（`@liminalia/studio/label-rename`、`label-follow`、`name-rename`、`asset-rename`）。
  - シーン: ラベル行の名前、またはラベルを指すジャンプ先（`#ラベル`、`ファイル#ラベル` のラベル部分、選択肢、ジャンプ先型のパラメータ）で実行する。他ファイルの参照、`liminalia.json` の `entry`、`afterLoad`、おまけのジャンプ先、翻訳キー（`lang/<言語>.json`）、ボイス番号の固定（`voice-lock.json`）、レビューのコメント（`reviews/`）、フローチャートのカード位置、プラグインがスキーマを宣言したプロジェクトデータ内のジャンプ先、および `lim regress` の基準画像名を一括更新する
  - シナリオファイル: ジャンプ先のファイル部分または `@use` のファイルで実行する。ジャンプ先、`liminalia.json`、翻訳と `voice-lock.json` のキー、レビューのコメント、制作画面のデータ（ブックマークなど）を書き換え、`.lim` ファイル、変更履歴フォルダ（`.liminalia/history/`）、基準画像名も変更する
  - マクロ: `@define` の名前、呼び出しコマンド名、`@with` のマクロ名で実行する。`@define`、呼び出し（本文中の `{@…}` を含む）、`liminalia.json` の `commandDefaults` のキーを書き換える
  - 変数: 式、`@set`、`{= …}` 内の `game.…` `system.…` `temp.…` で実行する。シナリオ、`liminalia.json` の初期値と条件（`"if"`）、ブレークポイントの条件を書き換える
  - キャラクター: キャラクター型のパラメータ（`@chara ユイカ …`、本文中の `{@chara …}` を含む）で実行する。シナリオ、`cast.json` のキー、顔の切り出しとメモ、システムボイスの担当を書き換える
  - 話者: 台詞の行頭の名前で実行する。台詞行、`cast.json` の `speakers` と `speaker`、翻訳の話者名、`voice-lock.json` のキーと話者を書き換える
  - 素材: 素材型のパラメータ値または `{img …}` で実行する（新しい名前は同じ種類のフォルダ内のパスとし、拡張子は変更しない）。シナリオ（マクロと `@with` の素材パラメータ、本文中のコマンドも含む）、訳文中の本文コマンドと `{img …}`、`cast.json` の立ち絵画像、`liminalia.json` の `ui` `extra` `items` の素材、プロジェクトの CSS の `url()` と `@import` を書き換え、素材ファイル名を変更する。自動書き換えできない箇所（式に渡す文字列、データ、翻訳、テンプレート、プラグイン内など）は警告通知に表示する（`lim rename … asset` と同じ。通知は 10 か所まで、全件は出力パネルの「Liminalia」に出力する）
  - 本文を書き換えた行（`{= 変数}`、`{@chara …}`、`{@マクロ}`、`{img …}`）は、翻訳キーと `voice-lock.json` のキーも新しいキーへ付け替える
- **シナリオのテスト**: ワークスペースのシナリオテスト（`tests/*.limtest`）を VS Code のテストビューに表示する（ファイルごとに `# 名前` 行をテスト項目として扱う）。
  - 編集すると自動で再読み込みし、解析できない行はファイルエラーとして表示する。エディタの `# 名前` 行の先頭からも実行でき、`.limtest` の色分けにも対応する（`syntaxes/limtest.tmLanguage.json`）
  - 実行前に未保存のシナリオとテストを保存し、プロジェクトごとに `lim test --json` を実行する（`lim` の探索方法は下の「ここからテストプレイ」と同じ）。成否と、期待値と異なった行や理由をテスト項目と該当行に表示する
  - 信頼していないワークスペースでは、プロジェクト内の `lim` を実行しない（`src/testing.ts`、`src/extension-tests.ts`）
- **ここからテストプレイ**（右クリック、⌘⌥P / Ctrl+Alt+P）: Studio の「ここからテストプレイ」と同様に、カーソル行を実行する直前の状態（前のシーンや他ファイルで決めた背景、立ち絵、BGM、変数）から始まるプレイヤーをブラウザで開く。
  - 開始状態の生成には Studio と同じ処理（`@liminalia/studio/play-from` の `findPlayStart`）を使う。現在のルートで通らない行は到達ルートを探索し、見つからなければ手前の行の状態から開始してその旨を通知する。マクロ（`@define`）内など直接開始できない行は、そのシーンの先頭から変数を初期値にしてカーソル行のページまで早送りする（`?start=ファイル#ラベル&skip=N`）
  - プロジェクトを開いている制作画面（デスクトップ版 Studio または `lim studio`。`.liminalia/studio-server.json` を参照）の開発サーバーを使う。起動していなければ「制作アプリで開く」か「lim studio を起動」を選んで起動を待つ（`src/studio-launch.ts`。npm から別パッケージを取得しないよう `npx` は使わない）
  - デスクトップ版 Studio は設定 `liminalia.studioApp` から探し、空なら Mac の `/Applications` と `~/Applications`、Windows の `%LOCALAPPDATA%\Programs` と `Program Files` を探索してプロジェクトフォルダを渡す
  - `lim` は設定 `liminalia.lim`（`lim.mjs` などのスクリプトは `liminalia.node` または VS Code 同梱の Node で実行）、空ならプロジェクトの `node_modules` 内の `@liminalia/cli` をシェルを通さずターミナルで実行する。見つからなければ `liminalia.lim` の設定を促す通知を出す
  - 各行の状態は開発サーバーの `GET /sweep`（と `GET /sweep/reach`）から取得し、制作画面が無いか応答しないときは言語サーバー内で生成する（`@liminalia/studio/sweep`。プラグインのコマンドは言語サーバー内で読み込めたもののみ実行）。生成したセーブデータは開発サーバーへ渡し（`POST /play-from`）、`/?play=1&from=<id>&start=<シーン>` を開く。この仕組みに未対応の古いデスクトップ版 Studio では従来どおり早送りで開く
- **表示言語**: UI の文言（コマンド名、Quick Fix、エラーメッセージ）は VS Code の表示言語に合わせて日本語または英語で表示する（`package.nls.json`、`package.nls.ja.json`）。補完とホバーのコマンド説明も同じ言語を使う（英語はコマンド定義の `summaryEn`、`docEn`。英語定義が無いプラグインコマンドは日本語）

コマンド仕様は、組み込みコマンド、標準コマンド（`@liminalia/std`）、プロジェクトの `plugins` にあるプラグインから収集する。TypeScript で書かれたプラグインは、拡張機能内で読み込めない場合に別プロセスで読み込み直す（プロジェクトに `tsx` があれば利用し、Node.js は既定で VS Code 同梱のものを使用。設定 `liminalia.node` で変更可能）。それでも読み込めない場合は出力パネルの「Liminalia」に理由を出力し、未定義コマンドの指摘を警告に落とす。

信頼していないフォルダやワークスペース外のプロジェクト（ワークスペース外で開いた `.lim`）では、プラグインのコードを実行しない。信頼していないワークスペースでは、「ここからテストプレイ」でもプロジェクト内の `lim`（`node_modules` およびプロジェクト内を指す設定）を実行せず、起動する `lim studio` もプラグインを読み込まない（`LIMINALIA_RESTRICTED=1`）。設定の `liminalia.lim`、`liminalia.node`、`liminalia.studioApp` は、ワークスペースを信頼するまでワークスペース側の値を無視する（[plugins.md の「制限付きで開く」](plugins.md#制限付きで開く)）。

設定、キャラクター、プラグインを書き換えると自動で再読み込みする。反映されない場合は、コマンドパレットから「Liminalia: 言語サーバーを再起動」を実行する。

## 作る

```bash
pnpm install --frozen-lockfile
pnpm --filter @liminalia/vscode run build     # packages/vscode/dist/ にバンドルする（esbuild）
pnpm --filter @liminalia/vscode run package   # build のあと .vsix を生成する（@vscode/vsce）
```

- 拡張機能側（`src/extension.ts`）は `dist/extension.cjs`、言語サーバー（`src/server.ts`）は `dist/server.mjs` として出力される。`@liminalia/lang`、`@liminalia/runtime`、標準コマンドを言語サーバーにバンドルするため、`.vsix` はエンジンのリポジトリ無しで動作する
- 補完、ホバー説明、定義へ移動、チェックの本体は `src/features.ts` と `src/model.ts` にあり、VS Code 無しで単体テストできる（書きかけの行の解析とジャンプ先解決は Studio と共通の `@liminalia/lang` の `line-syntax.ts` と `goto.ts` を使用。`packages/vscode/test/` をリポジトリ直下の `npx vitest run` で実行）
- 開発中に動作確認するときは、先に `build` を実行したうえで `packages/vscode` を VS Code で開き、「実行とデバッグ」から拡張機能の開発ホストを起動する

## Marketplace と Open VSX に出す

`package` で生成する `.vsix` は公開可能な構成になっている（アイコン `resources/icon.png`、日本語と英語の UI 文言、リポジトリ、カテゴリ、キーワード）。拡張機能 ID は `liminalia.liminalia`（publisher が `liminalia`、配布用 `package.json` の `name` が `liminalia`）。

- **ライセンス**: `packages/vscode/package.json` の `license` は `MIT`（npm 配布形式と同じ）で、`scripts/package.ts` がリポジトリの `LICENSE` を `.vsix` に同梱する。バンドルした依存パッケージ（`vscode-languageclient` など）の著作権表示とライセンス文は、`scripts/build.ts` が esbuild の metafile から `THIRD-PARTY-NOTICES.txt` にまとめて同梱する（`scripts/third-party-notices.ts`。ライセンスファイルが無い依存があればビルドを中止する）
