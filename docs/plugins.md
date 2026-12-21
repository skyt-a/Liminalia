# プラグインの書き方

プロジェクト固有のコマンド、演出、システム画面は、プラグイン（npm のパッケージ）として追加する。エンジン本体には手を入れない。
動く例は [examples/stamp-plugin](../examples/stamp-plugin)（画面にスタンプを押す `@stamp` と `@stamp-clear`）と、途中セーブ、巻き戻し、全ルートテスト、録画に対応した操作画面の例 [examples/training-plugin](../examples/training-plugin)。
新しいプラグインのひな形は、制作画面の「プラグイン」→「新規作成」（テンプレートは「基本コマンド」または「ミニゲームと育成画面」）か、`lim plugin new <名前> [--template basic|minigame]` で作成できる。

## 置き方

プロジェクトの `liminalia.json` の `plugins` に、パッケージ名かフォルダを書く。

```json
{ "plugins": ["./plugins/stamp"] }
```

プロジェクトの外のフォルダ（`../my-plugin` や絶対パス）も指定できる。そのフォルダが存在しない環境（ほかの Mac など）では、そのプラグインを読み込まずにスキップし、一度だけ警告する（`lim check`、`lim build`、制作画面は止まらない）。一方、プロジェクト内のフォルダやパッケージ名が見つからない場合はエラーで停止する。

読み込めないプラグイン（パッケージが見つからない、フォルダや `package.json` が無い、`./commands` の読み込みで例外が発生する、default export が無い場合）があると、`lim check` や `lim build` では「プラグイン X を読み込めません（理由）」の一文を出して停止する。`lim studio` と制作画面ではそのプラグインを除外して開き、上部のバーとチェックの「プラグイン」分類に同じ一文を表示する。そのプラグインのコマンドは未定義になるため、未定義コマンドの指摘はこの診断にまとめられる。プレビューのプレイヤーも、読み込めないエントリポイントを飛ばして残りで動作する。修正したら「更新」で開き直す。

パッケージの `package.json` の `exports` に、次のエントリポイントを定義する（どれも任意）。

| エントリポイント | default export | 読み込むもの |
|---|---|---|
| `./commands` | `CommandPlugin`（`@liminalia/sdk` の `defineCommandPlugin`） | チェック、画面なしの実行、インポート、書き出し、プレイヤー（Node でもブラウザでも読み込む） |
| `./web` | `WebPlugin`（`@liminalia/sdk/web` の `defineWebPlugin`） | プレイヤーだけ（ブラウザ） |
| `./import` | `TyranoImportProfile`（`@liminalia/sdk/import`） | `lim import`、`lim backport`、`lim reference`、開発サーバーの立ち絵の位置調整画面（`writeCast`）だけ（Node） |
| `./studio` | `StudioPlugin`（`@liminalia/sdk/studio` の `defineStudioPlugin`） | 制作画面（Liminalia Studio）だけ（ブラウザ）。「プラグイン」タブにプロジェクト専用の画面を追加する |
| `./studio-server` | `StudioServerPlugin`（`@liminalia/sdk/studio-server` の `defineStudioServerPlugin`） | 制作画面の開発サーバーだけ（Node）。`./studio` の画面から呼ぶ API を追加する（[開発サーバー API](#開発サーバー-apistudio-server)） |

TyranoScript からのインポートに関わる処理（.ks のタグ名、変換、`@liminalia/sdk/import` の import）は `./import` だけに書く。`./commands` と `./web` は書き出すゲームに含まれるため、インポート用パッケージ（`@liminalia/ks-import`）を読み込まない。読み込むと `lim build` が読み込み元を表示して停止する。

デスクトップ版のストア連携（GOG Galaxy、Epic Games Store など）は、これらのエントリポイントではなく、`liminalia.json` の `build.store.desktop.module` に指定する CommonJS ファイルで組み込む。デスクトップ版のメインプロセスで動作し、書き方は [distribution.md](distribution.md) の「ほかのストア」を参照する。

標準コマンド（`@liminalia/std`）は記述しなくても先頭に追加される。同じ名前のコマンドは後から読み込んだプラグインが優先される。

**対応エンジンの宣言**

プラグインの API（`CommandPlugin`、`WebPlugin` とその `api` に渡すオブジェクト）にはバージョンがある。バージョン番号は `@liminalia/sdk` の `PLUGIN_API_VERSION` から参照できる（現在は 8。バージョン 8 で `@liminalia/sdk` のエントリポイントを追加した）。

- プラグインの `package.json` に、必要な API バージョンを `"liminalia": { "api": 2 }` または `"engines": { "liminalia": ">=2" }`（`>=`、`<`、`^`、`2 - 3`、`||` を解釈する）で宣言しておくと、現在のエンジンで不足しているときに `lim check` と Studio のチェックが警告する（`plugin-engine-version`）。
- `defineCommandPlugin` と `defineWebPlugin` の `apiVersion` にも指定できる。コマンド側は `lim check` が `plugin-api-version` として警告し、描画側はプレイ画面の開発者ツールに出力する。
- 同じ形式の `engines.liminalia` は、テーマの `theme.json`（[player.md](player.md) の「テーマ」）、プロジェクトおよびテンプレートの `liminalia.json` にも書ける。どれも同じ API バージョンで比較し、合わなければ `lim check` が警告する（`theme-engine-version`、`engine-version`）。
- 配布されたテンプレートから `lim new <フォルダ> --template <テンプレート>` でプロジェクトを作る際も、バージョンが合わなければ `lim new` が警告を出してから作成する（テンプレートの `engines` と `format` は作成後のプロジェクトに残る）。
- API バージョンは、テーマで指定できる `ui` 項目やプロジェクト設定項目を追加したときにも引き上げる。制作画面の「新しいプラグイン」と「今の見た目をテーマとして保存」では、現在の API バージョンを基にした `engines.liminalia`（`">=2"` など）が自動で書かれる。

### 読み込むパッケージ（`@liminalia/sdk`）

プラグインは、プラグイン向け SDK `@liminalia/sdk`（MIT）とそのエントリポイントだけを読み込む。

| エントリポイント | 中身 |
|---|---|
| `@liminalia/sdk` | コマンドプラグイン（`defineCommandPlugin`、`t`、`d`、`defineState`、`withEnglish`、`argOrigin`、`PLUGIN_API_VERSION`）と、`Cast`、`Value`、`StageState` などの型 |
| `@liminalia/sdk/std` | 標準コマンドの部品（`leaveParam`、`presentLeaving`） |
| `@liminalia/sdk/web` | 描画プラグイン（`defineWebPlugin`、`ui`、`systemText`、`dataText`、`loadScript`、`registerLayerItem`、`ChoiceHistory` など）と型 |
| `@liminalia/sdk/studio` | 制作画面プラグイン（`defineStudioPlugin` と画面部品）と型 |
| `@liminalia/sdk/studio-server` | 開発サーバープラグイン（`defineStudioServerPlugin`、`StudioServerError`、`findRunningStudio`）と型 |
| `@liminalia/sdk/import` | インポート設定の型（`TyranoImportProfile` など）と `castFromTatieSettings` |

sdk はインターフェース（型と軽い関数）だけを持ち、描画部品のように実装が必要なものは、動作中の `lim` または制作アプリの実装を呼ぶ。プラグインは `lim` と制作アプリの中で動作するため、プロジェクトのフォルダに sdk をインストールしなくても動く（プロジェクトに入れても、実行時は `lim` と制作アプリの実装が使われる）。

プラグインを別リポジトリで開発する場合は、`@liminalia/sdk` を `devDependencies` に入れれば、制作者の `tsconfig` のまま型を参照できる。テストでシナリオを読んでチェックし、画面なしで実行するなら、`@liminalia/cli` も `devDependencies` に入れ、テスト用 API `@liminalia/cli/testing`（`parse`、`check`、`createRegistry`、`CORE_COMMANDS`、`Runtime`、`HeadlessHost`、`combinePlugins`、`runPluginChecks`、`checkPluginManifest`、`convert`、`resolveImportProfile`）から読み込む。

前のバージョンのプラグインが読み込む `@liminalia/web`、`@liminalia/lang`、`@liminalia/studio/plugin` などの名前は、`lim` と制作アプリの中では今も動作する。ただしこれらは `lim` の内部モジュールで npm には公開していないため、型を参照するには `@liminalia/sdk` のエントリポイントへ書き換える。

テンプレートは URL からも作成できる（`lim new <フォルダ> --from github:人/リポジトリ#タグ`、`--from https://…/template.zip`、https の Git URL）。取得後は `--template` と同じ手順でプロジェクトを作成する。Git は浅くクローンし、サブモジュールとリポジトリのフックは使わない。暗号化しない `http://` はローカルホストのみ許可する。取得したテンプレートにプラグインや署名コマンドなど開くと動くコードが含まれる場合は、何が動くかを表示し、制作元が分からないときは開く前に中身を確認するよう一度だけ警告する。

### 制限付きで開く

プラグインはプロジェクトを開くだけで動き、そのコンピューター内のファイルを読み書きできる。ツールごとの扱いは次のとおり（`packages/project/src/trust.ts`）。

| ツール | 扱い |
|---|---|
| デスクトップ版 | 実行対象のない作品は通常モードで開く。未確認のコード、手動の制限、初回のダウンロード検疫や検疫情報の読み取り失敗がある場合は制限付きで開く |
| `lim` | `--restricted`（どのサブコマンドにも付けられる。`LIMINALIA_RESTRICTED=1` と同じ）で制限付き |
| VS Code | ワークスペースの信頼に従う。信頼していないワークスペースではプラグインのコードを動かさず、「ここからテストプレイ」もプロジェクト内の `lim` を動かさない（起動する `lim studio` は制限付き）。設定の `liminalia.lim`、`liminalia.node`、`liminalia.studioApp` は、信頼するまでワークスペースの値を使わない |
| ブラウザ版 | PC のフォルダごとに、初めて開くときにプラグインを動かすかを尋ねる（[studio-mobile.md](studio-mobile.md) の「PC のブラウザでフォルダを開く」）。スマホからデスクトップ版に接続するときは、デスクトップ版のプラグインを使う |

実行されるコードとして対象になるのは次の項目。

- `plugins` のプラグインと `import.tyrano.profile`（エントリポイントごとに表示）
- Windows 版の署名コマンド（`build.windows.sign.command`）と実行ファイルを包むコマンド（`build.windows.wrap`）
- デスクトップ版のストア連携モジュール（`build.store.desktop.module`。書き出し後の確認で動作）

デスクトップ版では、標準画面のテンプレートと同名の JavaScript も確認する。確認した版には、入口から読み込むローカルのファイルと依存解決に使う設定を含める。Studio のバージョンや未使用の制作ツールの変更だけでは再確認しない。動的な読み込みなどで依存先を絞れない場合や外部コマンドを使う場合は、作品とプラグイン内のコードを広く照合する。任意の動的読み込みや外部ツール、間接的な npm 依存のすべてを検出できるわけではない。

制限付きでは、プロジェクトのプラグインとインポート設定を読み込まず（標準コマンドだけでチェックし、プレビューにもプラグインの描画は出ない）、書き出しを止める。制作画面は上部のバーに「制限付きで開いているので、プラグインを動かさずに開いています: …」と表示する。

## 公式のプラグイン

Liminalia Studio の「プラグイン」→「公式のプラグイン」には、[liminalia-plugin](https://github.com/skyt-a/liminalia-plugin) で公開している Live2D、Spine、外出先から接続などが並ぶ。AI への相談は Studio 本体に入っているため、プラグインは不要。インストールすると、ダウンロードしたプラグインがプロジェクトの `plugins/<id>` に保存され、`liminalia.json` の `plugins` に `./plugins/<id>` が追加される。プロジェクトを開き直すと反映される。

インストールすると、そのプラグインの「はじめに」が開く。左パネルのプラグイン名の下に「はじめに」と進み具合が表示され、再起動して読み込む、シナリオにコマンドを追加する、ファイルを配置する、画面を開く、といった手順を順に進められる。シナリオで使ったコマンドと配置したファイルは自動で確認され、そのほかの手順は「完了にする」で終える。完了状態は `.liminalia/plugin-guides.json` に保存し、プロジェクト内で共有しない。はじめにの「再起動」で開き直したときは、プラグインのタブの同じページに戻る。公式プラグインのカードの「詳細」では、インストール前に画像、できること、インストール後の手順、コマンド一覧を確認できる。

自作のプラグインにも「はじめに」を付けられる。プラグインのフォルダに `guide/guide.json` を配置し、`steps` に手順を並べる。手順の種類（`kind`）は次の 6 種類。

- `command`: シナリオに追加する行（`code`）
- `view`: 開く画面の id（`view`）
- `file`: 配置するファイル（`path`。`*` で名前の一部を表せる）
- `cli`: ターミナルで実行する `lim` コマンド（`code`）
- `link`: https のページ（`url`）
- `task`: 自分で完了にする手順

文言は日本語と英語を `{ "ja": "…", "en": "…" }` で書く。画像は `guide/images/` に配置して `images` に並べると、詳細ページに表示される。最初の「再起動して読み込む」は Studio が自動追加するため書かない。形式が合わない `guide.json` は読み込まず、そのプラグインには「はじめに」を表示しない。

```json
{
  "schemaVersion": 1,
  "title": { "ja": "揺れる文字", "en": "Shaking text" },
  "steps": [
    {
      "id": "add",
      "kind": "command",
      "title": { "ja": "台詞を揺らす", "en": "Shake a line" },
      "body": { "ja": "シナリオで選んでいる行の後ろに追加します", "en": "It's added after the selected line" },
      "code": "@shake-text strength=4"
    },
    { "id": "check", "kind": "task", "title": { "ja": "プレビューで確認", "en": "Check it in the preview" } }
  ]
}
```

公開版がインストール済みのバージョンより新しければ「<バージョン> に更新」が表示される。再インストールや更新では、前の中身を `.liminalia/backups/plugins/` に残す。`plugins/<id>` に別のパッケージがある場合は、フォルダの名前を変えてからインストールする。

公開リリースとは別に、開発時は `LIMINALIA_PLUGIN_CATALOG` でローカルの `catalog.json` があるフォルダを指定できる。たとえば `{"plugins":[{"id":"demo","name":"開発用プラグイン","folder":"./demo"}]}` の `folder` は一覧からの相対パス。バージョンとエントリポイントはプラグインの `package.json` を読む。

## 命令（`./commands`）

コマンドは `CommandDefinition` の表で書く。この一つの表から、仕様（`lim check` のチェックと補完、`lim reference`）と
実行時の処理が作られる。.ks のタグからの変換は書かない（[取り込み](#取り込みimport)）。

```ts
const stamp: CommandDefinition = {
  name: "stamp",                 // .lim のコマンド名（英小文字、数字、-）
  summary: "画面にスタンプを押す",
  positional: ["image"],         // 名前なしのパラメータ（名前付きでは書けない）
  params: {
    image: t.required(t.asset("images", "スタンプの画像")),
    x: t.number("中心の横位置（px）", "640"),
    wait: t.bool("押し終わるまで次に進まない", true),
  },
  example: "@stamp stamps/ok.png x=900",
  waits: true,
  apply(args, extra) { /* stage.extra を書き換える */ },
};
```

- **パラメータの型**: `t.string` `t.number` `t.int` `t.bool` `t.duration` `t.color` `t.enum` `t.asset(フォルダ)` に加え、次の型が使える。
  - `t.variable`: 値を代入する変数（`game.x` など）
  - `t.target`: ジャンプ先。`lim check` がラベルとファイルの実在を確認し、Studio が補完候補を出す
  - `t.cast`: キャラクター。表示中の立ち絵に効くパラメータは `t.cast(説明, 既定値, { shown: true })`（下を参照）
  - `t.condition`: 条件。`(…)` の式で書き、実行時に評価された真偽値が渡る
  - `t.dataKey(ファイル, パス, 説明)`: プロジェクトのデータ内のキー。`t.dataKey("stamps.json", "books", "スタンプ帳")` なら `data/stamps.json` の `books` のキーか、配列なら項目の `id` を指す（パスは `/` 区切り）。`lim check` が実在を確認し（`unknown-data-key`）、Studio の右パネルが名前を候補に出す
  - 数値の範囲は `t.number(説明, 既定値, { min, max })` で指定できる（`t.int` も同様）。範囲外の値は `lim check` が警告し、Studio の入力フィールドもその範囲に制限される
  - 立ち絵セット、差分、立ち位置は `{ type: { kind: "appearance" | "variant" | "position" } }` を使う
  - `asset` は書き出し前に素材の実在を確認し、ページごとの先読みにも使われる
- **表示中の立ち絵に効くキャラクター**: 消す、動かす、揺らす、漫符を付けるなど、表示している立ち絵にだけ意味のあるパラメータは、`t.cast("揺らす人物", undefined, { shown: true })`（型で書くなら `{ kind: "cast", shown: true }`）にする。Studio の補完では、その行で表示中のキャラクターが候補の上位に並ぶ（ほかのキャラクターも候補に残る。`lim check` と実行時の挙動は変わらない）。組み込みと標準コマンドでは `@chara-hide`、`@chara-move`、`@chara-shake`、`@emote`、`@emote-off`、`@dof`、`@tone`、`@scene-change` の `hide-who` が対象で、`@chara`（これから出すキャラクター）と `@face` には付けない。API バージョン 7 で追加したフラグであり、それ以前のエンジンでは無視される（表示中のキャラクターが上位に並ばないだけ）。`@define` のマクロのキャラクターパラメータは、本文の順で最初にそのまま（`(who)`）渡すコマンドがこのフラグを持てば表示中のキャラクターを上位に並べる（最初に `@chara` へ渡すマクロは、これから出すキャラクターにも使うため対象外）。
- **翻訳対象の文字列**: プレイヤーに見せる文（章題、テロップ、ダイアログの文など）は `t.string` ではなく `t.text` で書く。多言語プロジェクトでは、シナリオにそのまま書いた値が `lim i18n` の翻訳ファイルに「コマンドの文字」として並び、実行時にプレイ中の言語の訳へ置き換わってコマンドに渡る（訳が空なら原文のまま）。人名（話者や相手の名前）は `t.name` で書くと翻訳ファイルの `speakers` に並ぶ。人名は判定にも使うためランタイム側では自動置換せず、表示時に `ctx.runtime.translator?.speaker(名前) ?? 名前` で訳す。`ctx.runtime.chapter` の題などプロジェクト設定の文字列は、プレイ中の言語に訳された値が渡る。訳した文字列を `stage.extra` に保持するコマンドは、`argOrigin(args, "パラメータ名")`（`@liminalia/sdk`）で原文情報を受け取り、文字列と並べて `i18n: { フィールド名: 原文情報 }` を保存する。言語を切り替えたときや別言語でロードしたときに、ランタイムがそのフィールドを現在の言語へ書き換える。画面に表示中の要素を書き換えるには、`extensions.relocalizers`（`restorers` と同じ形式）で書き換え済みの状態から表示を更新する。
- **既定値**: インポート元の .ks のタグがあるなら、そのタグで省略したときの値と同じにする。インポート時は「既定値と異なる値」だけを書き出す。
- **bare**: 名前なしのパラメータ（`positional`）を埋めたあと、名前なしの値を 1 つ受け取るパラメータ名（名前付きでも書ける）。対象を取らないコマンドの時間などに使う（`bare: "time"` なら `@stamp-off 300ms` が `time=300ms` と同じになる）。0.6.0 で追加した項目で API バージョンは 6 のままのため、0.4.0 から 0.5.x のエンジンでは解釈されず、名前なしの値が余分なパラメータ（`too-many-positional`）扱いになる。古いエンジンでも動かすなら、例とドキュメントでは名前付きで書く。
- **waits**: 演出の終わりを待ってから次へ進むかどうか（コマンド行で `wait` を書けばそちらが優先）。`wait` パラメータを持つコマンドは省略するとその既定値になる。`run` で実装するコマンドは `ctx.present()` に渡す待ち指定と揃える。制作画面の「タイムライン」と `lim reference` がこの値を参照する。
- **variables**（`defineCommandPlugin` の任意項目）: そのプラグインのコマンドが値を代入する変数（`"game.x"`。`"game.archive.*"` のように末尾を `.*` にすると配下の名前すべて）。`lim check` と制作画面のチェックは、どこでも代入されずに参照だけの変数を綴り違いとして検出する（`unset-variable`）ため、`ctx.runtime.setVariable` などで値を設定する変数はここに宣言する。プロジェクトのデータ構造宣言（`data`）で立てるフラグは書かなくてよい。
- **replaces**（任意）: 組み込みコマンドや先に読み込んだプラグイン（標準コマンドなど）と同名のコマンドを意図的に置き換えるときに `true` にする。後から読み込んだプラグインのコマンドが使われる。これを書かずに同名コマンドを定義すると、`lim check` と制作画面のチェックが警告する（`plugin-replaces-command`。エンジンの新バージョンで標準コマンドが増えて衝突したときに気づくため）。
- **category**（任意）: 制作画面のパーツパネルでの分類（`screen`、`sprite`、`sound`、`motion`、`flow`、`system`）。省略すると「カスタムコマンド」に並ぶ。
- **keywords**（任意）: 用途を表す検索用キーワード（`["揺らす", "衝撃"]` など）。パーツパネルで検索するとき、コマンド名や説明を知らなくてもヒットするようにする。
- **英語表記**（任意）: `summaryEn`（要約）、パラメータの `docEn`（説明）、`keywordsEn`（検索用キーワード）、`exampleEn`（例）を書くと、Studio と VS Code の英語表示、`lim reference --lang en`、`lim reference --json` に反映される。未指定の項目は英語表示でも日本語が使われる。`exampleEn` は、例にキャラクター名や表示テキスト（`@chara ユイ`、`@notify 鍵を手に入れた` など）が含まれる場合に英語の例を書く（素材パスと数値だけの例なら不要）。パラメータには `{ ...t.bool("押し終わるまで次に進まない", true), docEn: "Wait until the stamp is pressed before continuing" }` のように追加する。コマンドが多いときは、名前ごとの表を `withEnglish`（`@liminalia/sdk`）で重ねてもよい（組み込みと標準コマンドもこの形式）。表には名前ごとに `summary`、`params`、`keywords`、`example`（英語の例）を書く。

  ```ts
  commands: withEnglish([stamp], {
    stamp: { summary: "Press a stamp on the screen", params: { image: "Stamp image", x: "Horizontal center (px)" }, keywords: ["stamp"] },
  }),
  ```
- **状態**: `apply(args, extra)` で `stage.extra` に書き込む。セーブデータに含まれるため JSON 化できる素の値だけにし、キーにはプラグイン名を付ける（`"stamp.list"` など）。空になったらキーごと削除するとセーブデータを小さく保てる。型付きで読み書きするなら `defineState<型>(キー, 初期値)`（`@liminalia/sdk`）で一度定義し、コマンド側と描画側で共有する（`as unknown as Value` が不要になる。`read` はコピーを返し、`update(extra, (v) => { … })` で更新し、`clear` でキーごと削除する）。
  ```ts
  interface Stamps { list: { image: string; x: number }[] }
  export const stamps = defineState<Stamps>("stamp.list", () => ({ list: [] }));
  // 命令: apply(args, extra) { stamps.update(extra, (s) => void s.list.push({ image: String(args.image), x: Number(args.x) })); }
  // 描画: restorers: [async (ctx, stage) => draw(ctx, stamps.read(stage.extra))]
  ```
- **状態更新以外の処理（`run(args, ctx)`）**: 結果を変数に入れる、ジャンプする、クリックを待つなど、状態の更新だけで済まないコマンドは `run(args, ctx)` で記述する（`ctx.runtime.jump()`、`setVariable()`、`waitClick()`、`ctx.present()` で描画側へ渡す）。
  - UI を表示して待つコマンドは、待つ前に `ctx.resumeHere()` を呼ぶと、その間のセーブがこのコマンドから再開する位置になる。
  - `ctx.present(args, false)` の代わりに `ctx.atSceneBreak(args)` を呼ぶと、描画側へ渡すタイミングを次の場面の切れ目（`@scene-change`、別の絵の `@bg`、`@mask`、ほかのファイルへの `@jump` と選択肢）まで遅らせ、切れ目を過ぎた次の本文か選択肢の前に渡す（`@notify when=scene-break`。待機中はセーブデータに入る。[format.md](design/format.md) 5 章の「場面の切れ目」）。
  - 変数は `setVariable()` で設定する（変更が図鑑の更新などに伝わる）。`ctx.state.game` などを直接書き換えた場合は `ctx.runtime.variablesChanged("game.x")` で通知する。変更を受け取るには `runtime.onVariableChange(path => …)` を使う（返り値の関数で解除）。
  - コマンドが独自に表示した画像（調べる場所の一時画像など）をおまけの CG に登録するときは、`ctx.unlockCg(画像)` で解放する（`@cg-unlock` と同じ。system 変数を直接書き換えない）。
- **コンプリート率**: 既読、エンディング、CG、回想、音楽、ムービー、実績の `{ done, total }` と全体の割合 `rate` は、`ready` で受け取る `system` の `completion()` から取得できる（プロジェクト独自のおまけ画面では `ExtraScreenApi.completion()`、カウント型実績の現在値は `achievementProgress(実績)`）。
- **章情報**: 章タイトル画面や章末画面のようなコマンドは、`ctx.runtime.chapter`（`liminalia.json` の `chapters` における現在の章。`{ id, title, number, subtitle, … }` または `null`）から番号と題を取得できる。パラメータ省略時に章情報を使うようにすれば、章ごとに同じ値を書かずに済む（[format.md](design/format.md) 10 章の「章」）。プレイ開始前（`ready` 時点、タイトル、おまけ）は `system.runtime` が `null` なので、`ready` で受け取る `system.chapters`（全章の一覧。題、番号、副題はプレイ中の言語の訳。無ければ空）と `system.chapterOf("ファイル")`（そのシナリオファイルの章。`runtime.chapter` と同じ規則で、無ければ `null`）を使う。セーブスロットの位置から章名を表示するときにも使える。
  ```ts
  ready({ system }) {
    const titles = (system.chapters ?? []).map((c) => c.number ?? c.title); // タイトル画面の章の並び
    const first = system.chapterOf?.("chapter1_1"); // そのファイルの章
  }
  ```
- **独自画面での行き先選択（`ctx.pick`）**: 地図や調べる画面などで行き先を選ばせるコマンドは、起こりうる結果の一覧（見出し、ジャンプ先、値）を 1 つ作り、`await ctx.pick(一覧, 答え)` で結果を決める。答えは描画側が返した値をコマンド側で読み替えたもので、値があればそれが結果になる。描画側が答えを返さない場合（制作画面のルート探索、全ルートテスト、`lim trace` など画面なしでの実行時）は、エンジンが一覧をそのまま選択肢として扱うため、探索や全ルートテストがすべての行き先を試せる（一覧の先頭が既定の選択）。ジャンプ先（`"ファイル"` または `"ファイル#ラベル"`）を書いておくと、探索時に目標に近い行き先から優先して試す。
  ```ts
  const outcomes = spots.map((s) => ({ label: s.name, target: `${file}#${s.label}`, value: s.id }));
  const spot = await ctx.pick(outcomes, readAnswer(await ctx.present(args, true)));
  ```
  行き先を一覧に入れ忘れると、画面なし実行ではその先へ進めず、制作画面で「未到達」のままになる。`targets` と `run` で同じ一覧生成関数を共有すると漏れを防げる（`ctx.choose(選択肢の文, ジャンプ先)` も使えるが、一覧を二重に持つことになる）。
- **自動確認での進め方（`autoplay`）**: プレイヤーの操作を待つ画面（地図、調べる場所、ミニゲーム）や、飛ばしたい長い演出を出すコマンドには `autoplay(args, ctx)` を定義する。人手を介さず自動実行するとき（`lim playtest`、`lim shot`、制作アプリの「通しプレイで確認」、全ルートテスト、`lim trace`）は、`ctx.present()` が描画側（`renderers`）を呼ばずに `autoplay` を呼び、その返り値を描画側の答えの代わりにする（`args` は `ctx.present()` に渡したもの）。何も返さなければ答えなしとなり、`ctx.pick` を使うコマンドではエンジンが一覧を選択肢として選ぶ。`lim playtest` はほかの選択肢と同様に実行ごとに選び方を変え、`--choose` でも指定できる。ミニゲームの結果のように具体的な答えが必要なら、その値を返す。
  ```ts
  const map: CommandDefinition = {
    name: "door-select",
    // …
    async run(args, ctx) {
      const outcomes = doorOutcomes(await ctx.data("doors"));                  // 行き先の一覧（targets と同じ関数で作る）
      const picked = await ctx.pick(outcomes, readAnswer(await ctx.present(args, true)));
      if (picked) await ctx.runtime.jump(picked.target);
    },
    autoplay: () => undefined,                                                  // 画面を出さず、一覧を選択肢にして選ぶ
  };
  const puzzle: CommandDefinition = { name: "puzzle", /* … */ autoplay: () => ({ solved: true }) }; // 解いたことにして進む
  ```
  `autoplay` が無いコマンドの画面は送るだけでは進まないため、`lim playtest` では停止箇所になる。標準コマンドでは、`@investigate` は場所一覧を選択肢にし、`@movie` は再生せず、`@archive` と `@open-screen` は開かず、`@text-input` は `initial`、`@dialog` は OK のまま進む。例は `examples/stamp-plugin` の `@stamp-pick`（スタンプを画面で選ばせる）。プレイヤーでは `?autoplay=1` を付けるか、外部ツールが `window.__liminalia.host.automated = true` を設定すると自動確認モードになる。

  `lim shot` は撮影地点に着くまでだけ自動確認にする（`?autoplay=shot`）。開始位置から最初のページまで（`--skip` が 1 以下のとき）に出た `autoplay` 付きコマンドの画面は、`autoplay` を使わずに描画側で表示し、0.5 秒待ってから撮影する（選択肢も同様）。`--skip` が 2 以上の場合、N ページ目より前の画面は `autoplay` で進め、途中で選択肢に達したら時間切れを待たずに失敗する。自作コマンドの画面を撮るなら、直前にラベルを置いて `lim shot <ファイル#ラベル>` で撮影する。
- **録画での進め方（`ctx.offer`）**: 録画（`lim shot --video`）は `autoplay` と違い、画面を表示したまま進行する。プレイヤーの操作を待つ画面の描画（`renderers`）は、画面を出している間、選べる項目を `ctx.offer(…)` で録画側へ通知する。録画は `--read` の時間だけ画面を見せてから、通常の選択肢と同じ選び方（`--choose`、`--avoid-choice`、`--avoid-ending`、同じ画面に戻るたびに次の項目）で 1 つ選ぶ。指定方法は次の 2 通り。
  - `{ buttons }`: 押せる要素の配列。選んだ要素をクリックする（ラベルは要素の文字、`aria-label`、画像の `alt` の順で取得し、`disabled` や `aria-disabled="true"` は選ばない）
  - `{ options, choose(i) }`: 選択肢の文言配列（押せないものは `null`）と、i 番目を選ぶ関数。選ぶ前に説明を見せる、二度押しで確定するなど、画面内の手順はここに書く

  どちらの形式にも `targets`（各項目のジャンプ先 `ファイル#ラベル`。指定があれば `--avoid-ending` が参照する）と `proceed`（選び方に従わず常にこの番号で進める。閉じるだけの画面や OK のみのダイアログ向け）を追加できる。`ctx.offer` は登録を解除する関数を返すため、画面を閉じるときに `finally` で呼ぶ。古いエンジンには無い API なので `ctx.offer?.(…)` と書く。
  ```ts
  renderers: {
    "door-select": async (ctx, args) => {
      const screen = buildDoorSelect(ctx, args);                                   // 行き先のボタンを並べた画面（押すと picked が解決する）
      ctx.layers.overlay.append(screen.el);
      const withdraw = ctx.offer?.({ buttons: screen.buttons, targets: screen.targets });
      try {
        return await screen.picked;                                              // 押した行き先を命令の run へ返す
      } finally {
        withdraw?.();
        screen.el.remove();
      }
    },
    "card-game": async (ctx, args) => {
      const game = startCardGame(ctx, args);
      // 選んだら、画面の中で手札を出して勝ち負けまで進める（答えは画面が返す）
      const withdraw = ctx.offer?.({ options: game.hand.map((c) => c.name), choose: (i) => game.play(i) });
      try {
        return await game.result;
      } finally {
        withdraw?.();
      }
    },
  }
  ```
  `ctx.offer` で登録されていない画面は送るだけでは進まないため、録画は `--stuck` 秒（既定 60 秒）で停止箇所として終了する。標準コマンドでは、通常の選択肢、`@investigate`（場所を選んで説明を見せてから決定）、`@map-choice`（地点を選んで説明を見せてから「ここに決める」）、`@text-input`（`initial` のまま）、`@dialog`（OK）、`@archive`、`@open-screen`、`@item-select`（閉じる）が対応している。録画側は `window.__liminalia.host.offered()`（現在登録されている選択肢）と `host.chooseOffered(番号, i)` を使って選択する。
- **データ依存のジャンプ先（`targets`）**: プロジェクトのデータでジャンプ先が決まるコマンド（調べる場所や地図など）は、`targets(args, data)` でジャンプしうる先（`#ラベル`、`ファイル#ラベル`）を返すと、制作画面のフローチャートに矢印が引かれる。`args` はシナリオに書いたままの値（名前なしのパラメータも名前で参照できる）、`data(name)` はプロジェクトのデータ（`data/*.json`）を読み込む。必ずどれかへジャンプして次の行へ進まないコマンドは `leaves: true` を返す（`{ targets: […], leaves: true }`）。全ルートテスト（`lim coverage`、制作画面のチェック）では、通ったコマンドが `targets` で返した行き先のうち、画面なし実行で一度も選択肢に出なかったものを警告（`target-never-offered`）として報告する。その行から決して選ばれない行き先は `targets` に含めない。
- **プロジェクト全体のチェック**: `defineCommandPlugin({ name, commands, check(project) { … } })` の `check` は、プロジェクト全体を読み込んで診断の配列を返す（[下](#作品全体のチェックcheck)）。
- **コマンドごとのチェック（`validate`）**: コマンドの `validate(args, ctx)` は、シナリオ内のそのコマンド行ごとに呼ばれる（`lim check`、`lim build`、Studio のチェック）。パラメータの型、必須、素材の実在は仕様からエンジンが確認するため、ここにはパラメータ同士の組み合わせやデータとの突き合わせを書く。`args` は書いたままの文字列（名前なしのパラメータも名前で参照できる。式で書いたものは含まれない）、`ctx` は `file`、`line`、`data(name)`、`assetExists(フォルダ, パス)`、`isCast(名前)`、`targetExists(ジャンプ先)` を持つ。返す診断の `file` と `line` を省略するとその行になり、`fix`、`fixes` に修正案を書ける（[下](#作品全体のチェックcheck)）。同期関数として実装し、例外を投げてもチェック全体は止まらない。
  ```ts
  validate(args, ctx) {
    if (args.x !== undefined && args.at !== undefined)
      return [{ severity: "warning", code: "stamp-both", message: "x と at は一緒に書きません", fix: { kind: "replace", find: ` x=${args.x}`, with: "" } }];
  }
  ```
- **式の関数（`functions`）**: `defineCommandPlugin({ …, functions: { 名前: { args, doc, docEn, usage, run(args, env) } } })` で、シナリオの式（`@if`、`@set`、`{…}`、条件式）から呼べる関数を追加できる。`args` は引数の数（数値または `[最小, 最大]`）、`run` は評価済みの値のコピーを受け取り、値（数値、文字列、真偽、`null`、配列、オブジェクト）を返す。乱数には `env.random()` を使う（プロジェクトの乱数シードに従うため、ロードしても同じ値になる）。`lim check` は追加された関数の引数チェックを行い、`lim reference` の式の関数一覧にも載る。組み込み関数と同名は使えない（`plugin-function-clash`。組み込み側が優先される）。
  ```ts
  functions: { rank: { args: 1, doc: "点数から段位（S、A、B）", run: ([score]) => (Number(score) >= 90 ? "S" : Number(score) >= 70 ? "A" : "B") } },
  ```
- **プロジェクトのデータを読み込む**: `run` の中では `await ctx.data("items")`（`data/items.json`。拡張子は省略可。無ければ `undefined`）で読み込む。同じプレイの中では一度だけ読み込まれる。プレイヤーは書き出しに含めたデータを、`lim coverage` と制作画面の探索はプロジェクトのフォルダから読み込む。
- **シーンを呼び出して自動で戻る**: `await ctx.runtime.callScene("#ラベル", again)` は、呼び出したシーンが次のラベルかファイル末尾に到達したら `@return` 無しで自動的に戻る（シーン内で `@jump` した場合は戻らない）。`again` が真なら、戻ったときにこのコマンドをもう一度実行する（調べる画面を出し直す用途など）。
- **式の元の文字列（`ctx.sources`）**: `ctx.sources` は、式（`(…)`）で書いたパラメータの括弧内の文字列マップ（パラメータ名 → 文字列）。評価済みの値は `args` に入るため、変数が変わるたびに再評価したいもの（`@hud-button` の `show-if=` など）はこの文字列を状態に残し、描画側で `parseExpr` と `runtime.eval` で評価する。
- **立ち絵に紐づく状態**: 立ち絵の状態の `extra`（`ctx.state.stage.sprites[キャラクター].extra`。キーにはプラグイン名を接頭辞にする）は、`@chara` で差し替えても保持され、立ち絵を消すと一緒に消える（std の `@emote` の漫符が利用している）。
- **演出の終わりに暗転を残す**: `@liminalia/sdk/std` の `leaveParam("none")` をパラメータ `leave` に使い、`run` で `presentLeaving(args, ctx, wait)` を呼ぶと、`leave=mask` のとき待機後に暗転（`stage.mask`）を残す。描画側は終了時に `ctx.mask.cover("#000000")` で覆う（std の `@chapter-end` と同じ）。
- **データから CG を解放する**: `ctx.runtime.unlockCgImage("backgrounds", パス)` は、`extra.cg` に登録された画像なら CG として解放する。データ構造の宣言でそのフィールドに CG 指定を付けておく（[下](#作品のデータの形data)）。
- **プレイを終えるコマンド（`ends: true`）**: タイトルへ戻る、ゲームを終えるなどのコマンドには `ends: true` を書く。制作画面のフローチャートは、このコマンドで終わるシーンに「終わり」のマークを付け、次のラベルへの線を引かない（バッドエンドが独立した枝になる）。コマンドに `ending` パラメータ（と `title`）を持たせておくとエンディングの種類として解釈され（`@title-screen ending=bad` と同じ。[format.md](design/format.md) の「プレイの終わり」）、マーク、回避指定、`lim coverage`、実績に利用される。

### 操作の途中から再開する画面

`CommandDefinition.interaction` は、選択肢で進む独自画面の定義。状態を `snapshot.plugins[id]` に保存し、ロードすると操作済みの箇所から再開する。プレビューと全ルートテストは、プレイヤーと同じ選択肢を使う。

- `id` は作品内で一意にする。`version`、`schema`、`initialState`、`entry`、`screens` を指定する。状態スキーマには JSON Schema の `null`、`boolean`、`number`、`integer`、`string`（`enum` 可）、`array`、`object` を使える。`object` には `properties` と `additionalProperties: false` を指定する。
- `version` を上げる場合は、例えば `migrations: [{ from: 1, state: "{ blue: state.blue, red: false }", screens: { old: "inspect" } }]` で旧版から現行版への変換を指定する。対応する旧版ごとに直接変換を定義する。式で参照できるのは旧保存値 `state` のみで、関数は使えない。画面名は指定したものだけ変更し、閉じた画面は閉じたままにする。未定義の版や変換後の画面・値が不正な場合はロードを拒否する。更新前に `lim test --record-saves` で保存し、更新後に `lim test --check-saves` で確認する。
- 選択肢の `when`、`state`、`gamePatches` は式。今の状態は `state`、コマンドのパラメータは `args`、ゲーム変数は `game` から読む。関数呼び出しは使えない。`next: null` でシナリオへ戻る。
- `interaction` を指定したコマンドには `apply`、`run`、`autoplay` を書かず、シナリオの独立したコマンド行で呼ぶ。例は [stamp-challenge](../examples/stamp-plugin/src/commands.ts) にある。

標準の `@investigate` と `@map-choice` も、画面で選んだ視点や地点をスナップショットに保存する。途中から開いた画面では、保存した視点、調べた場所のマーク、地点の説明を表示する。全ルートテストでは、その画面と同じ入力を使う。

### 作品全体のチェック（`check`）

プロジェクトのデータとシナリオの食い違いなど、コマンド単体では判定できないルールは、`./commands` の `check` で検出する。`lim check`、`lim build`、制作画面のチェックから呼ばれ、制作画面では「プラグイン」分類に表示される。

```ts
export default defineCommandPlugin({
  name: "stamp",
  commands: [stamp, stampClear],
  check(project) {
    const memos = (project.data("stamps.json") ?? {}) as Record<string, string>;
    return Object.keys(memos)
      .filter((image) => !project.assetExists("image", image))
      .map((image) => ({
        severity: "warning" as const,
        code: "stamp-memo-orphan",
        message: `スタンプ帳のメモの画像 ${image} が素材にありません`,
        messageEn: `The image ${image} of a stamp memo isn't in the assets`,
        file: "data/stamps.json",
      }));
  },
});
```

- **`project`（`PluginCheckProject`）**: `root`（プロジェクトのフォルダ）、`config`（`liminalia.json`）、`scripts`（ファイル → 構文木）、`text(file)`（シナリオ本文）、`cast`、`speakers`、`registry`（コマンド仕様）、`data(name)`（`data/*.json`。無ければ `undefined`）、`assetExists(folder, path)` を持つ。
- **戻り値（`PluginDiagnostic`）**: `severity`（`error`、`warning`、`info`）、`code`、`message` は必須。`file`（省略時は `liminalia.json`）、`line`（省略時は 1）、`column`、`hint` は任意。`file` がシナリオ（拡張子なしの名前）なら、制作画面でクリックするとその行へ移動する。
- **修正案**: `fix`（1 つ）または `fixes`（推奨順の配列）に自動適用できる修正案を書くと、制作画面のチェックとエディタに「修正」ボタンが出る。指定できる形式は次の 4 種類（形式に合わない修正案は無視される）。
  - `{ kind: "replace", find, with }`: その行の `find` を置き換える
  - `{ kind: "delete-line", text }`: その行を削除する
  - `{ kind: "add-speaker", name }`: 話者に追加する
  - `{ kind: "add-label", file, label }`: シナリオ末尾にラベルを追加する

  `replace` では、`column` を指定すると、その桁の文字を含むか、その桁から始まる語（`"…"` と `(…)` の外の空白または `}` まで）の中で始まる `find` にだけ適用する（該当しなければ適用しない）。`column` が無ければ行の最初の `find` に適用する。同じ行に同じ文字列が複数現れる場合（本文中の `{@…}` のパラメータなど）は `column` を付ける。
- **英語表示**: 訳があれば `messageEn`、`hintEn` に書く。未指定なら英語表示でも `message`、`hint` がそのまま使われる。
- **同期関数で書く**: 保存のたびにも呼ばれるため重い処理は避ける。`error` を返すと `lim build` は停止する。
- **例外でも止まらない**: 例外や配列以外の戻り値、不正な形式の診断があってもチェック全体は止めず、そのプラグインのエラー（`plugin-check-failed`、`plugin-check-invalid`）として報告する。
- `./commands` は書き出すゲームにも含まれる（ゲーム実行時は `check` を呼ばない）ため、`check` のために Node のモジュールを読み込まない。ファイルは `project` の関数経由で読み込む。

### 作品のデータの形（`data`）

プラグインが読み込むプロジェクトのデータ（`data/*.json`）は、`./commands` の `data` に構造を宣言できる。この 1 つの宣言から次の機能が有効になる。

- **`lim check` と制作画面のチェック**: データ構造（型、必須フィールド、配列内の重複キー）、素材の実在、キャラクター、ジャンプ先のファイルとラベル、式を検証し、該当する JSON の行を報告する（`data-*`）。
- **フラグの突き合わせ**: データが参照する変数（条件式や読み取りフラグ）にどのシナリオの `@set` もデータも代入していなければ警告（`data-flag-unset`）、データ側で立てる（プラグインが代入する）のにどこからも参照されていなければ情報（`data-flag-unread`）を報告する。`liminalia.json` の `variables` に初期値がある変数は対象外。
- **未使用 CG チェック（`unshown-cg`）**: CG 指定（`d.asset(…, { cg: true })`）のあるフィールドの画像は、解放済み候補としてカウントされる。
- **制作画面の自動フォーム**: 「プラグイン」タブの左パネルの「データ」に、宣言ごとのフォームが自動で並ぶ。素材は一覧から選択でき（`also` に指定したフォルダの素材も候補に出る）、配列は並べ替えできる。矩形フィールドを持つ配列は背景上でドラッグして追加や移動ができ、点フィールドは画像上でクリックやドラッグをして配置できる。少し待ってから自動保存され、外部で書き換えられていた場合は 3 方向マージして保存し直す。ファイルが無い場合は「作成」で作れる。
- **名前の変更への追従**: 制作画面でシーン、ファイル、素材、変数、キャラクターの名前を変更すると、宣言済みデータ内の参照も自動で書き換わる（変更履歴は `.liminalia/history/@data/` に残る）。

```ts
import { d, defineCommandPlugin } from "@liminalia/sdk";

export default defineCommandPlugin({
  name: "stamp",
  commands: [stamp, stampClear],
  data: [
    {
      file: "stamps.json",
      title: "スタンプ帳",
      titleEn: "Stamp book",
      root: d.map(d.record({ image: d.required(d.asset("image", "画像", { cg: true })), memo: d.text("メモ"), when: d.expr("出す条件"), next: d.scene("押したら飛ぶ") })),
    },
  ],
});
```

| 書き方 | 中身 |
|---|---|
| `d.string` `d.text` `d.number` `d.int` `d.bool` `d.enum([…])` | 文字列（1 行、複数行）、数値、真偽、列挙。`d.string(見出し, { translate: true })` と `d.text(見出し, { translate: true })` はプレイヤーに見せる文として `lim i18n` の翻訳ファイルに並ぶ。描画側では `@liminalia/sdk/web` の `dataText(ファイル, 原文)` で現在の言語の訳を取得する（訳が無ければ原文） |
| `d.asset(フォルダ, 見出し, { cg, also })` | 素材パス。`cg` が真ならプラグインがこの画像を CG として解放する。`also` は指定フォルダに無ければ探す予備フォルダ（配置先を変更したフィールドで旧フォルダの素材も許容する。描画側も同じ順で探す） |
| `d.flag("set" \| "read")` | フラグ（`game.x` または `x`）。プラグインが設定するか参照するかを指定 |
| `d.expr()` | 条件式（中の変数は参照フラグとしてカウント） |
| `d.cast()` `d.file()` | キャラクター ID、シナリオファイル |
| `d.scene(見出し, { base, bare })` | ジャンプ先。`base` は `#ラベル` のファイル名を持つ外側フィールド名、`bare` が真なら `#` なしでラベル名だけを書く |
| `d.ref("/entries")` | 同じデータ内の参照（配列項目の `id` または辞書のキー） |
| `d.rect(見出し, { image })` | ゲーム画面上の px 矩形（`x` `y` `width` `height`）。`image` は背景素材のフィールド名（制作画面では背景上で矩形をドラッグして描く） |
| `d.point(見出し, { image, unit, keys })` | 画像上の点（`{ x, y }`）。`unit` が `percent`（既定）なら左上からの割合（0〜100）、`px` ならゲーム画面の px。`image` は背景素材のフィールド名で、`refフィールド>素材フィールド`（`category>map`）と書くと `ref` が指す項目の素材を参照する。`keys`（`["x", "y"]`）を指定すると、値をまとめずに同じレコードの 2 つのフィールドに分けて保存する（制作画面では画像上でクリックした位置に点を配置する） |
| `d.list(項目, 見出し, { sortable, key })` `d.record({…}, 見出し, { title })` `d.map(値)` `d.json()` | 配列（`key` は項目を識別するフィールド）、レコード（`title` は一覧の見出しにするフィールド）、辞書、任意の JSON 値 |
| `d.required(フィールド)` | 必須指定 |

見出しは文字列または `{ label, labelEn, doc, docEn }`。宣言は JSON 化できる素の値だけで書く（制作画面へそのまま送信される）。同じファイルを 2 つのプラグインが宣言した場合は後のものが優先される。標準コマンドも、調べる場所（`data/investigation.json`）と図鑑（`data/archive.json`）をこの形式で宣言している（`packages/std/src/commands/investigate.ts`、`archive.ts`）。

## 描画（`./web`）

```ts
export default defineWebPlugin({
  name: "stamp",
  extensions: {
    renderers: { stamp: async (ctx, args, wait, stage) => { /* 描く。wait なら終わるまで待つ */ } },
    restorers: [async (ctx, stage) => { /* ロード時に stage だけから組み立て直す */ }],
  },
});
```

- **renderer**: コマンド名ごとに 1 つ定義する。パラメータは既定値を補った値、`stage` はコマンド実行後の状態が渡る。見た目は状態とパラメータだけから決め、renderer 自身では進行状態を持たない。値を返すと `run` の `ctx.present()` が受け取る。
- **restorer**: ロード時に呼ばれる。演出はせず、`stage` から現在の状態をそのまま復元する。セーブとロードの往復で同じ画面になることは、`lim shot --eval` で `window.__liminalia.system.saveTo(1)` → `loadFrom(1)` を実行して確認できる。
- **ゲーム画面の大きさ**: `ctx.screen`（`{ width, height }`。`liminalia.json` の `screen`。`setup(host)` では `host.screen`）から取得する。縦長かどうかは `ctx.screen.height > ctx.screen.width` で判定でき、CSS ではゲーム画面のクラス `lm-portrait` と変数 `--stage-w`、`--stage-h`（どちらも px）が使える。ゲーム画面の座標（`ctx.layers` 内に配置する要素の px）は `screen` 基準となる。メッセージウィンドウ、選択肢、システム画面の中だけは基準サイズの px で、`ctx.uiScale` の倍率で拡大縮小される（横長 1280×720、縦長 720×1280 の作品では 1）。1280×720 専用プラグインは数値直書きでも動くが、ほかの解像度の作品でも使う場合は `1280`、`720` の代わりに `ctx.screen` を参照する。
- **`RenderContext` の主なメンバー**:
  - **レイヤー**: `layers.background`、`sprites`、`images`（カメラの内側）、`fx`（カメラの外、メッセージウィンドウの下）、`hud`（メッセージウィンドウの上、暗転の下。暗転しきっている間と章タイトル画面の間は非表示）、`overlay`（メッセージウィンドウと暗転の上）
  - **メディア音量連携**: プロジェクト独自の `<video>`、`<audio>` は `ctx.audio.bindMedia(要素, volume)` で標準の動画と同じ音量（`volume` × `ui.sound.movie` の系統音量 × 全体音量。ミュートや設定変更も即座に反映され、iOS では Web Audio を通す）に連動させる。要素の `muted` は維持される
  - **素材とユーティリティ**: `asset(種類, パス)`、`image(url)`（読み込みとデコードを待つ）、`spriteReady(who?)`（`@chara` で配置途中の立ち絵の読み込み完了まで待つ。`@chara` は待たずに次へ進むため、直後に立ち絵要素を操作するコマンドで待つ）、`fade(el, to, ms)`、`audio`、`loadData(name)`（`data/` からの相対パス。`loadData("items.json")` と `loadData("items")` は同じで `.json` 省略可。`loadData("code.en")` のようにドットを含んでもよく、`data/code.en.json` を JSON として読み込む）
  - **演出時間と早送り**: `time(ms)` はスキップ中や演出をクリックで早送りしたコマンドの描画中に 0 を返すため、演出時間は必ずこれを通す。演出コマンド（時間パラメータを持ち、終わりを待つ `waits` または `wait` 付きコマンド）の描画中にクリックされると、`layers` と `message` 内の `Element.animate`（ループを除く）が完了状態まで進み、描画終了まで後続のアニメーションも即座に終わる。`setTimeout` の代わりに `delay(ms)` を使う（早送りでも終了する）。`requestAnimationFrame` などで自前アニメーションする場合は `onFastForward(終わらせる関数)` を登録し、終了時に返り値の関数で解除する。コマンドごとに早送り可否を制御できるよう、パラメータに `skip: t.skip()` を追加しておくと `skip=false` 指定時に早送りされない
  - **基本参照**: `waitClick()`、`cast`（キャラクター定義）、`message`（メッセージウィンドウ要素）
  - **内部構造に依存しない API**（エンジンの要素構成やクラス名は変更される可能性があるため、`camera.parentElement` や `.layer.mask` を直接探さない）:
    - `world`: カメラ外側のレイヤー（`@quake` が揺らすレイヤー。背景、立ち絵、前景画像を含み、メッセージウィンドウは含まない）。画面全体を傾ける、寄せる、色を変える演出は、CSS の個別プロパティ（`translate`、`rotate`、`scale`、`filter`）で適用すると `@quake` や `@camera` と競合しない
    - `mask.cover(色)`、`mask.uncover()`: 暗転レイヤー（`@mask`）をアニメーションなしで覆ったり外したりする。見た目のみの変更なので、覆ったまま次へ進むコマンドはコマンド側で `stage.mask` も更新する
    - `window.hideWhile(job)`、`window.hide()`: メッセージウィンドウを `job` 完了まで（`hide` は返り値の関数を呼ぶまで）非表示にする。`@window` の状態は変えず、重ねがけでき、ロードで解除される
    - `systemLayer`: システム画面レイヤー（ゲーム画面の最前面。ロード幕など通知より上に配置するもの）。システム画面を差し替えたプロジェクトでは `overlay`
    - `setBackground(画像, { fade, method, folder })`: 背景を `@bg` と同じ演出で切り替える。見た目のみで状態は変えないため、ロードで元に戻ってよい一時的な背景に使う
    - `toStage(clientX, clientY)`: ビューポート座標をゲーム画面座標（`screen` の px）に変換する（拡大縮小とオフセットを補正）
  - **`scope({ keepOnSkip })`**: 一回限りの演出の後始末ヘルパー。`setTimeout`、`setInterval`、`requestAnimationFrame`、`frame(毎フレーム)`、`add(要素)`、`listen(相手, 種類, 受け手)`、`defer(片付け)` で登録したリソースを、ロード（状態復元）とスキップ開始時にエンジンが自動解放する（`keepOnSkip` が真ならスキップ時は維持）。`sleep(ms)` はスキップ中と早送り中は待機せず、早送りされた時点で即終了する。解放時にも終了するため、以降は `scope.disposed` を確認して続きの処理を行わない。演出完了時は `dispose()` を呼ぶ。
    ```ts
    const scope = ctx.scope();
    const el = scope.add(document.createElement("div"));
    ctx.layers.fx.append(el);
    await el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ctx.time(200) }).finished;
    await scope.sleep(800);
    scope.dispose();
    ```
  - **`on(種類, 受け手)`**: 描画側イベントの購読（返り値の関数で解除）。名前欄や立ち絵レイヤーを `MutationObserver` で監視せずに済む。
    - `page`（ページ表示開始。`at`、`speaker`、`label`）、`speaker`（話者が前ページから変化。地の文は `null`。`previous`）
    - `sprites`（表示中の立ち絵の人物、立ち絵セット、差分が変化。`sprites`、`stage`。要素操作には `spriteReady(人物)` を待つ）
    - `restore`（状態からの復元完了。`restorers` 実行後）、`load-end`（システムロード完了。`from`）
    - `screen-close`（システム画面クローズ。`name`）、`menu-close`（メニュークローズ）
  - **`notify` と `toast`**: `notify(文, { kind, title, time, delay, se, key, max })` は積み上げ通知（`@notify` と同じ。下の「通知」参照）、`toast(文, ms)` はシステム画面と同じトースト通知を出す
  - **`offer({ buttons }` または `{ options, choose })`**: プレイヤー操作を待つ画面が、選択できる項目を録画（`lim shot --video`）へ通知する（上の「録画での進め方」参照）。返り値の関数で解除する
  - **`host.coverUi()`**: 全画面動画などゲーム操作 UI を覆う表示中に呼ぶ。その間システムはクイックメニューとメニューボタンを表示しない（`status.menuBar` も `false`）。返り値の関数で解除する（`@movie` は `menu=true` でない再生中に使用）
  - **`studio`**: 制作画面のプレビュー動作中は `true`。プレビューでは行移動のたびにセーブから状態を復元（`restorer` 呼び出し）するため、ロード幕など復元のたびに出ると邪魔な演出は `ctx.studio` が真のときスキップする
  - **`reduceShake`、`reduceFlash`**: プレイヤーが画面の揺れや光の点滅を控えめに設定しているとき `true`。揺れ演出や点滅演出はこれらに従って抑止する
  - **`system`（`RenderSystem`）**: システム画面の API。モジュール変数に `ready` の `system` を保持せず、コマンドの描画、restorer、プロジェクト画面から直接参照できる。システム画面の生成後に設定され、`setup` 中は `null`。
    - `openScreen("save")`、`openScreen("sample.map")`: 名前で画面を開き、閉じるまで待つ（標準画面 `save`、`load`、`log`、`menu`、`config`、`extra`、`items`、`help`、`flowchart` または `defineScreen` で登録した独自画面。開けなければ `false`）。`openScreen(ファクトリ, options)` は `system.openScreen` と同じで、`overlay` 上に自前で重ねずに入力制御、重なり順、Esc、セーブをシステムへ任せられる
    - `status`、`onStatusChange(…)`: オート、スキップ、開いている画面、選択肢表示中などの状態（`SystemStatus`）
    - `perform("save")`、`perform("backlog")`、`perform("screen:sample.map")`: 標準操作または独自画面を実行する（非プレイ中は無視）
    - `systemVariables`: 全セーブ共通の変数（読み書き可。即時永続化は `saveSystemVariables()`）。ほか `defineScreen(…)`、`controller`（システム画面本体）
    - `callScene("#memo")`: 読んでいるページからシーンを呼び出し、`@return` か次のラベルで戻ったときにそのページを出し直す（`@hud-button` の `call=` と同じ。クリック待ち中または選択肢表示中に呼べ、選択肢なら戻ったあと選択肢を再表示する。呼び出せたら `true`）
    - `announce("第一章 雨の駅")`: 本文外の表示（章タイトル画面の題など）を即座にスクリーンリーダーとテキスト読み上げへ渡す（読み上げはプレイヤーが「テキスト読み上げ」を有効にしているときのみ。スキップ中は渡さない）
    - `ask("まだ調べていない場所があります。調べ終えますか？", "investigate-finish")`: はい／いいえの確認ダイアログ（標準または作品の `screens.confirm`）を開く。はいなら `true`。プレイヤーがコンフィグで確認を省略していれば尋ねずに `true`
- **前景レイヤー（fg0〜fg2）の独自アイテム**: 状態を標準画像一覧に `kind` 付きで積み、`@liminalia/sdk/web` の `registerLayerItem(kind, build)` でロード時の復元処理を登録する（`@free-image` でレイヤーごと消去される）。
- **見た目の差し替え**: `extensions.text`（`TextTheme`: フォント、既読表示、クリック待ちアイコン、文字の出し方）、`extensions.sprites`（`SpriteTheme`: 表情のみ切り替え時の時間倍率）。
- **本文の一文字**（公開 API。変更時はバージョン変更として通知する）:
  - 本文は 1 文字ずつ `span.ch` になる（ルビは親文字とルビで 1 つの `.ch.ruby`、`{img}` は `.ch.lm-inline-image-unit`）。縦書きの縦中横は `.ch.tcy`。
  - 表示開始時刻は要素の `animation-delay`（文字番号 × 1 文字の時間）。出し切ったら（クリック、スキップ、一括表示ページ）`.ch.shown` が付き、アニメーションが外れて表示される。
  - 出し方は CSS 変数 `--lm-reveal-animation`（`lim-reveal` はフェード、`lim-reveal-rise` は浮かび上がる）、`--lm-reveal-time`（1 文字が出きるまで）、`--lm-reveal-easing`（緩急）で制御する。`liminalia.json` の `ui.text.reveal`（`fade`、`none`、`rise`）と `revealTime` がステージに設定されるため、プロジェクトの CSS で上書きしてもよい。独自の動きにするなら `@keyframes` を定義して `--lm-reveal-animation` に名前を指定する（`opacity: 1` で終わる動きにする）。
  - `TextTheme.reveal(units, perChar)` は文字をメッセージウィンドウに入れた直後に 1 回、`TextTheme.char(el, { index, delay, perChar })` は 1 文字ずつ呼ばれる。`char` の中で `el.animate(…)` で付けた動き（`delay` から開始）は、クリックで出し切ったときにエンジンが完了状態まで進めるため、基本の出し方を書き換えずに 1 文字ごとの演出を追加できる（三点リーダーを 1 点ずつ灯すなど）。`perChar` が 0 なら一括表示（スキップ中を含む）。

  ```ts
  text: {
    char(el, { delay, perChar }) {
      if (perChar < 100 || el.textContent !== "…") return;
      el.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: perChar, delay, easing: "steps(3, jump-start)", fill: "both" });
    },
  },
  ```
- **本文を別の画面へ積む**: `extensions.dialogue`（`DialogueView`）。`ui.chat.dialogue` の作品で、ページごとに `page` が返す要素へ本文を入れる（標準の `std` がチャットの吹き出しに使用。後のプラグインが上書きする）。読み終えたページはランタイムが `stage.extra` の `std.chat` に積む（`RuntimeOptions.chatDialogue`）。
- **画像の代わりに描く立ち絵（Live2D、Spine など）**: 公式プラグインの `live2d`、`spine` もこの API で実装されている。`extensions.spriteParts` に、キャラクター差分の `model.type` ごとのファクトリ関数（`SpritePartFactory`）を登録する。
  - 引数として `{ who, variant, name, appearance, el, asset, skipping(), holdShot() }` を受け取る。`el`（立ち絵の位置とサイズを持つ要素）内にキャンバスなどを追加し、`{ update(variant, at), tick(now, mouth), dispose(), coversImage }` を返す。
  - `name` と `appearance` は差分名（`@chara` の `smile+blush` なら `smile`、省略時は標準の差分）と立ち絵セット。`update` は同一キャラクターの差分が切り替わったとき（表情、モーション切り替え）に新しい `variant` と `{ name, appearance }` を受け取る。`variant.model` はキャラクターの `model` に差分の同 `type` の `model` を重ねたもの。
  - `tick` は毎フレーム呼ばれ、`mouth` には口の開き（0〜1。ボイス音量、またはボイス無しの文字送り中の開閉）が渡る。`skipping()` はスキップ中かどうか、`holdShot()` は撮影（`lim shot`、書き出し後確認）を返り値の関数が呼ばれるまで待機させる（モデル読み込みと初回描画完了まで止める用途）。
  - `coversImage: true` なら差分の静止画 `image` を隠す（位置とサイズ決めに利用。描画完了後に隠すなら自分で `el` に `sprite-covered` クラスを付ける）。表示、消去、位置、`frame` 切り替え、話者強調と色調（`el` の CSS `filter`）は通常の立ち絵と同様に動作する。反転（`@chara` の `flip=true`）時は、エンジンが `el` 直下のキャンバス（非同期追加分も含む）を静止画と同じ軸（`frame` の `flipAxis`）で反転する（キャンバスの `left` と `width` を枠に対する `%` で指定すると、枠より大きいキャンバスでも軸が揃う）。
  - 外部ライブラリ（Cubism SDK など）は各ライブラリの使用許諾に従ってプロジェクト側で組み込む。素材フォルダに配置したスクリプトは `@liminalia/sdk/web` の `loadScript(asset("others", …))` で一度だけ読み込める（書き出したゲームの CSP は同一オリジンのスクリプトのみ許可するため、外部 URL は読み込めない）。
- **システム画面の差し替え（`system`）**: システム画面を丸ごと差し替える場合は `system: (env) => SystemController` を返す。差し替えないプロジェクトではエンジンの既定システム画面（`packages/web/src/system/`）が使われる。
  - **基本契約と Studio 連携**: 撮影と書き出し後の確認は `boot()`、`mode`、`screen`、`pages`、`devSkipUntil`、`startAt()` を参照するため、この契約を守る。制作画面（`lim studio`）のプレビューは任意の `loadSave(save)` を使う（スロットを通さずセーブデータから開始し、該当ページまたは選択肢の表示開始で解決し、終了してもタイトルへ戻らない実装にする。未実装だとプレビュー不可で警告のみ）。テストプレイの「この場所から読み直す」（⇧R）は任意の `reloadHere()` を使う（状態を保持して新しい `Runtime` でシナリオを読み直し、同じページから再開して `true` を返す。非プレイ中は `false`。未実装時は `loadSave` で読み直し、バックログは引き継がない）。コマンド行の画面（本文の前）はプレイヤー側が `runtime.dispose()` 後に描画側の `restore` と `restorers` だけで復元するため、システム画面側の対応は不要。生成する `Runtime` の `onAssign` には `env.onAssign` をそのまま渡す（制作画面の「この行の状態」パネルでプレビュー由来の値の代入元行を表示するために使う。省略時は「← プレビュー」のみ表示）。
  - **選択肢履歴**: 「前の選択肢へ」と「次の選択肢へ」は、`@liminalia/sdk/web` の `ChoiceHistory` と `findChoiceAhead` で実装できる。選択肢表示時（`setChoosing(true)`）に `history.remember(runtime, バックログ件数)` を呼び、戻るときは `history.previous(選択中か)` の `point.save` から新プレイを開始して `history.replace(before)` で履歴を戻す。次へ進むときは `findChoiceAhead({ runtime, loadSource, present })` で次の選択肢時点（`save`、`temp`、`system`）を取得して新プレイを開始する（`present` には途中の描画通知が届くため、バックログや CG 解放などスキップ時も反映したい処理に使う。無ければ `null`）。先送り用ランタイムは `runtime.options` と現在の言語や翻訳で作り、独自画面待機用の `beforeStep` は渡さない。セーブデータに含める場合は `history.forSave(除外件数)` を保存し、ロード時に `replace` で復元する。
  - **共通入力処理（`bindPlayerInput`）**: 差し替えたシステム画面でも、画面構成に依存しない操作（長押し、スワイプ、ゲームパッド、矢印キーによるボタン選択、タッチ端末のメニューボタン、横長作品を縦向きに持ったときの案内）は `@liminalia/sdk/web` の `bindPlayerInput({ stage, controls })` で組み込める。`controls` には「プレイ中か」「矢印キーの移動範囲（`navRoot`）」およびメニュー、バックログ、ウィンドウ非表示、画面クローズ、コンフィグ、押下中スキップなどのハンドラを渡す（未指定の操作は無視）。横スワイプは `rollback` / `rollforward`（右スワイプで戻る。`choosing` を渡せば選択肢表示中も有効、`swipeSide: false` で無効化）。ゲームパッドの RT と L3 は `auto` / `skip`、R3 は `mute`、プレイ中の十字キー左右は `quickSave` / `quickLoad` を呼ぶ。
  - **キーボードとゲームパッド操作の詳細**: プレイ中（`navRoot` が無いとき）の矢印キーと十字キー上下は、ステージ内の `data-lm-play-nav` 要素（常駐ボタンのルートなど）内の可視ボタンを選択し、ゲームパッド A または本文送りキーで決定、B または Esc で選択解除する（十字キー左右は選択中のみ有効。`reserved(キー)` が `true` の矢印キーは除外）。プラグインの常駐 UI もルートに `data-lm-play-nav` を付ければ同様に操作できる。`data-lm-key` に `KeyboardEvent.key` を指定した要素は、既定のシステム画面がプレイ中と選択肢表示中にそのキーでクリック扱いとし（英字は大文字と小文字を区別しない。ほかの既定キーより優先）、操作説明画面にも掲載する。右スティックは開いている画面（`navRoot`）内のスクロール可能要素を動かす。ゲームパッドのボタンは選択中要素（無ければ `navRoot`）へ `lm-pad`（`detail.button`）、右スティックは `lm-stick`（`detail.x`、`y`、`dt`）を送出し、受け手が `preventDefault()` すれば既定処理を抑止する（おまけの CG 鑑賞もこの仕組みを使う）。標準配置ではないゲームパッドは `onNonstandardPad(id)` で通知され、機種別表記は `padLabel(ボタン, 表記)`（`xbox`、`playstation`、`nintendo`、または `""` で自動判定）で取得できる。独自キー処理を行う場合は、その処理より前に `bindPlayerInput` を呼ぶ（既定システム画面も利用。操作一覧は `docs/player.md`）。
  - **モバイルと OS 連携**: Android アプリの戻るボタンとスマホブラウザの戻る操作は `system.back()` で受ける（処理したら `true`。未処理ならアプリはバックグラウンドへ、ブラウザは前ページへ戻る）。スマホアプリがプロセス再生成後に `?resume=1` で再読み込みしたときは `system.resumeLeft()` を呼ぶ（無ければ通常起動）。端末機能として `@liminalia/sdk/web` の `keepAwake(理由, on)`（スリープ抑止。理由ごとに参照カウント）、`vibrate([振動, 休み, …])`（空配列で停止）、`openExternal(URL)`（`http`、`https`、`mailto` のみ許可。スマホアプリでは端末ブラウザで開く）が使える。
- **`setup(host)`**: 描画側を生成した直後に一度だけ呼ばれる（フォントの読み込みなど）。フォントは `host.fonts.add(名前, URL)`（一度だけ登録して読み込み、成功すれば `true`）、`host.fonts.load('500 16px "名前"')`、`host.fonts.ready(ms)`（最大 `ms` ミリ秒待機、既定 3000）で待機する。いずれも読み込み失敗時に例外を投げない（`FontFace` 登録とタイムアウト処理を自前で書かずに済む）。
- **通知（`@notify`、`ctx.notify`）**: 右上に積み上げて表示する。同時表示の上限（`max`、既定 3）を超えたら古いものから閉じ、同じキー（`key`、既定は本文）の通知が表示中なら 1 つにまとめて出し直す（表示時間を延長し、`data-lm-count` を 1 増やす）。全画面演出（`host.coverUi()`）の間は待機させ、解除後に少しずつずらして表示する。スキップ中は表示時間を 1/10 にし、ロード時に消去する。見た目は CSS（`.lm-notices`、`.lm-notice`、`.lm-notice--<種類>`、`data-lm-state` の `enter`、`in`、`out`）で調整するか、`screens.toast(api)` で 1 枚を要素ごと差し替える（`api` は `text`、`kind`、`title`、`args`）。章タイトル画面のような全画面演出では表示中に `host.coverUi()` を呼んでおくと、その間の通知が待機する。`@notify when=scene-break` は場面の切れ目までランタイムが待機させてから描画側へ渡す（待機中はセーブデータに入る）。
- **画面切り替えの幕（`transitions`）**: `load: { cover(ctx, { from }), reveal(ctx, { from }) }` は、ロード（スロット、バックログ、前の選択肢、章、フローチャート）で現在のプレイを破棄する前に `cover` の完了を待ち、状態から復元したら `reveal` を呼ぶ（待たない）。`screen(ctx, { name, open })` はシステム画面を開いた直後と閉じた直後に呼ばれる（待たない。画面より上に描くなら `ctx.systemLayer` に配置する）。イベント通知だけでよければ `system.onEvent` の `load-start`、`load-end` を使う。標準システム画面使用時のみ有効。
  ```ts
  transitions: {
    load: {
      async cover(ctx) { curtain.show(ctx.systemLayer); await curtain.closed(); },
      reveal() { curtain.hide(); },
    },
  },
  ```
- **スクロールバー（`ui.scrollbar`）**: `ui.scrollbar(中身, { track, thumb, back, forward, orientation, minThumb, step })` で、プロジェクトが作った溝とつまみをスクロール領域（`overflow: auto`）に結び付ける。つまみの長さと位置は px で更新され（縦なら `height`、`top`）、スクロール割合を中身の `--lm-value`（0〜1）に、スクロール可能かを溝の `data-lm-scrollable` に出力する。ゲーム画面が拡大縮小していてもドラッグはつまみに追従する。`back`、`forward` ボタンは送れないとき `data-lm-disabled`（`<button>` なら `disabled`）になる。
- **撮影タイミングの制御（`host.holdShot`）**: 書き出し後の確認（`lim build`）と `lim shot` は、タイトル画面表示後 `build.verifyWait`（既定 2500 ミリ秒）待ってスクリーンショットを撮る。白からの長いフェードで始まるタイトルなど撮影タイミングを制御したい場合は、`const release = host.holdShot()` で待機させ、準備ができたら `release()` を呼ぶ（最大 60 秒でタイムアウト）。
- **標準操作を独自ボタンから呼ぶ**: `ready({ host, system })` はシステム画面生成直後に一度だけ呼ばれる。受け取った `system` を保持しておき、`system.perform("auto")` のように呼び出す。操作名は `SYSTEM_ACTIONS`（`quick-save`、`quick-load`、`save`、`load`、`auto`、`skip`、`prev-choice`、`next-choice`、`backlog`、`config`、`hide`、`title`、`exit`、`fullscreen` など）。クイックメニューのボタンと同じ動作で、`title`、`exit`、`prev-choice` は確認ダイアログを挟む。`fullscreen` はフルスクリーンとウィンドウを切り替える（標準メニューには並ばないため、クイックメニューに配置するなら `ui.menuBar.items` に書く）。選択中のテーマ（`ui.system.preset`）は `system.theme`（`RenderContext.system.theme` も同様。標準テーマなら `null`）で読める。非プレイ中（タイトルやシステム画面表示中）は何もしない。オート、スキップ、ウィンドウ非表示の状態は `system.toggles` で参照できる。標準クイックメニューを使わない場合は `liminalia.json` の `ui.menuBar.position` を `hidden` にし、タッチ端末のメニューボタンも不要なら `ui.menuBar.touchButton` を `false` にする。シナリオ途中でクイックメニューを出し入れするには `@menu-button` を使う（状態に残り、ロード後も維持される）。
- **プロジェクトの CSS による見た目変更**: エンジンの CSS はすべてカスケードレイヤー `liminalia` に入っている（`@layer liminalia { … }`）。プロジェクトの CSS はレイヤー外に書けば詳細度を競わずに優先される（`.stage .message …` のように強める必要はなく、`.nvl-page { margin: 0 }` で反映される）。`liminalia.json` の `ui.css` に CSS ファイルを並べればプラグインなしで読み込める（テーマとプラグイン CSS のあとに読み込まれるため、同詳細度ならプラグイン CSS に勝つ。中の `url()` の素材も書き出しに含まれる。[player.md](player.md) の「プロジェクトの CSS」参照）。プラグインからは `setup(host)` で `<style>` を追加するか、`./web` から `import "./my.css"` する。変更したい値はなるべく CSS 変数で指定する（ゲーム画面要素に書けば配下すべてに適用される）。
  - メッセージウィンドウ: `--message-left` `--message-top` `--message-right` `--message-bottom` `--message-width` `--message-height` `--message-min-height`（`ui.message` からも渡る）、`--message-padding` `--message-bg` `--message-image` `--message-border` `--message-radius`、縦書き幅 `--vertical-width`、NVL 余白と背景 `--nvl-padding` `--nvl-bg`
  - 文字サイズ: 本文と選択肢は `--text-scale`、名前欄、バックログ、標準システム画面は `--lm-text-scale`（1 が 100%。独自画面の文字に掛ければ連動する）。100% 超ではゲーム画面に `lm-text-large` クラスが付く（標準画面はレイアウトを詰める）
  - 本文文字: `--font` `--text-size` `--text-line` `--text-letter-spacing` `--text-shadow` `--text-align` `--message-fg` `--read-fg`、ルビ `--ruby-size` `--ruby-gap`、段落間 `--paragraph-gap`、1 行字数 `--line-chars`、禁則 `--line-break`、ぶら下げ `--hanging`
  - その他: 名前欄 `--name-fg` `--name-size` `--name-bg` `--name-image` `--name-border`、クリック待ちアイコン `--glyph-fg` `--glyph-size` `--glyph-gap`、選択肢 `--choice-*`、吹き出し `--balloon-*`、チャット画面 `--chat-*`（`--chat-bg` `--chat-head-bg` `--chat-other-bg` `--chat-me-bg` `--chat-radius` など。`ui.chat` が適用される）、標準システム画面 `--lm-*`（`docs/player.md`）

  エンジンの CSS は `@layer` 対応ブラウザで動作する（Chrome、Edge、Android WebView 99 以降、Safari と iOS 15.4 以降、Firefox 97 以降）。
- **プロジェクト独自の画面（`system.openScreen`、`defineScreen`）**: 捜査、地図、推理、独自セーブ画面などは `system.openScreen(content, options)` で開く。見た目（要素、CSS、画像）をプロジェクト側で作り、共通の制御はシステムに任せられる。
  - 標準システム画面と同じレイヤー、同じ重なり順に配置される（後に開いたものが上。`system.screen` に名前が入る）。
  - 下の入力を遮断する。本文送りクリックとホイール（バックログ、送り）は画面内で止まり、右クリック、Esc、ゲームパッド B はこの画面の「戻る」になる（`closeOnBack: true` なら閉じて結果は `null`、そうでなければ何もしない）。オートとスキップは閉じるまで停止する。
  - `allowMenu: true` はプレイヤー操作を待つゲーム内画面（調べる画面、地図、図鑑など）向けのフラグ。表示中もメニュー、セーブ、ロード、バックログ、コンフィグを開け（ショートカットキー、タッチ端末のメニューボタン、パッド START を含む）、閉じるとこの画面に戻る。右クリック、Esc、パッド B は `onBack` や `closeOnBack` で処理されなければメニューを開く。コマンドが開いて結果を待つ画面ならセーブはそのコマンド位置に残り、ロード時に再オープンされる。タッチ端末では右上にメニューボタンが出るため、右上のボタンは CSS で `var(--lm-menu-room-x, 0px)`（右から）または `var(--lm-menu-room-y, 0px)`（上から）だけ余白を取る（ボタン非表示時は 0）。
  - `pauseScenario`（既定 `true`）が真なら、表示中はシナリオの次コマンドを実行しない（標準画面は `ui.screen.pauseScenario`、既定は停止）。
  - 閉じると `handle.result`（Promise）が `handle.close(値)` の値で解決する。
  - `key` を指定すると、状態（`handle.state`、`handle.setState(新しい状態)`。JSON 化できる値）がセーブデータに入る。同じ `key` で開き直すと保存状態から再開するため、コマンド内で開く画面（`ctx.resumeHere()` 呼び出し）はロード時に元に戻る。コマンド外（独自ボタンなど）から開く画面は `system.defineScreen(key, ファクトリ, options)` で登録しておくと、ロード時にシステムが同じ状態で開き直す（画面ごとに `stage.extra` と `restorer` を書く手間が省ける）。
  - `defineScreen` で登録した画面は名前で開ける。シナリオの `@open-screen sample.map`（閉じるまで待機）、クイックメニューの `ui.menuBar.items` の `"screen:sample.map"`（独自クイックメニューにも `items` で渡る）、`system.perform("screen:sample.map")`、`ctx.system.openScreen("sample.map")` のいずれからも呼び出せる。`options.label`（文字列または `{ ja, en }`）がボタン表記になり、`menu: true` なら右クリックや Esc のメニューの「タイトルへ」の前に並ぶ。`extra: true`（または真を返す関数）ならおまけのタブ一覧にも追加され、ほかに未解放でもタイトルに「おまけ」が表示される（おまけから開いたときは非プレイ中のため `system.runtime` は `null`）。`state` は初期状態（セーブに状態が無いとき）。
  ```ts
  const h = system.openScreen((h) => buildMap(h), { key: "sample.map", state: { page: 0 }, closeOnBack: true });
  const picked = await h.result; // close(値) の値。戻るかロードで捨てたら null
  ```
  ```ts
  // ready で登録し、クイックメニュー（ui.menuBar.items に "screen:sample.notebook"）、メニュー、@open-screen sample.notebook、プロジェクトのボタンから開く
  ready({ system }) {
    system.defineScreen?.("sample.notebook", (h) => buildNotebook(h), { label: { ja: "手帳", en: "Notebook" }, menu: true, closeOnBack: true });
  },
  // コマンドの描画の中から（extensions.renderers）
  extensions: { renderers: { "open-notebook": async (ctx) => void (await ctx.system?.openScreen("sample.notebook")) } },
  ```
- **ヘッドレス UI 部品（`import { ui } from "@liminalia/sdk/web"`）**: プロジェクトが作った要素にインタラクションだけを付与する。状態は要素の属性に出力されるため、見た目はプロジェクトの CSS で制御する（`data-lm-hover`、`data-lm-focus`、`data-lm-pressed`、`data-lm-disabled`、`data-lm-selected`、`data-lm-on`、`aria-pressed`、つまみ位置 `--lm-value`（0〜1））。クリックは本文送りへ伝播しない。システム画面外でも使える。
  - `ui.button(el, { onPress, disabled, hit, se, hoverSe, sound, tapToSelect, label })`: 当たり判定 `hit` は要素矩形（既定）、`{ x, y, width, height }`（要素左上からの px）、`{ alpha: true, threshold }`（画像の不透明部分。`img`、背景画像、または `image` で別画像指定）。重なっている場合は判定内の一番上のボタンを押し、透明部分は下のボタンへ通す（ボタン以外の要素は通さない）。`<button>` 以外の要素もキーボード操作可能になり（Tab と矢印キーで選択、Enter と Space で決定）、`tapToSelect` はタッチ端末で 1 回目タップで選択、2 回目で決定にする。`se`、`hoverSe` は `sound` からの効果音で、省略時は `liminalia.json` の `ui.sound.ui` を使う（押下時は `sound` の種類。既定 `select`、閉じるボタンは `"cancel"`、タブは `"page"`、`false` で無音。マウスオーバーは `hover`）。
  - `ui.playSound(種類)`: `ui.sound.ui` の音を鳴らす（`hover`、`select`、`cancel`、`open`、`close`、`page`、`choice`。未設定なら無音）。独自画面の開閉時などに使う（`open`、`close` は押下音の直後なら鳴らさない）。
  - `ui.slider(el, { min, max, step, value, onChange, onCommit, orientation, thumb, setting })`: ドラッグ（タッチ含む）、矢印キー、Page Up/Down、Home/End で操作し、値変更ごとに `onChange` を呼ぶ。`<input type="range">` ならネイティブ挙動を使う。
  - `ui.toggle(el, { value, onChange, setting, se })`（オンとオフ）、`ui.choice([{ el, value }, …], { value, onChange, setting })`（単一選択）。
  - `setting: { system, key }` で設定にバインドできる（`key` は `bgm` など、またはプロジェクト独自の `"custom.名前"`）。変更時に `system.updateSettings` で保存と即時反映を行い、外部変更にも追従する。
  - 返り値ハンドルの `dispose()` で解除する（要素を破棄すれば一緒に消える）。
- **標準画面の見た目だけを差し替える（`screens`）**: `screens: { config?(api), saveload?(api), backlog?(api), menuBar?(api), menu?(api), confirm?(api), ending?(api), extra?(api), flowchart?(api), indicator?(api), archive?(api), toast?(api), choice?(api), name?(api), dialog?(api), help?(api), items?(api) }` に要素生成関数を渡す。開閉、入力遮断、重なり順は標準画面と同じで、中身だけ差し替えられる（CSS だけで調整するなら不要。標準画面も内部では同じ部品で組まれている）。各画面ごとの文言、テーマ値、CSS、差し替えフックの対応表は [screens.md](screens.md) を参照。
  - **共通のクローズ制御**: どの画面の `api` にも `onClose(受け手)`（閉じたとき、ロードで破棄されたとき。返り値関数で解除）と `leave` がある。`api.leave = (el) => el.animate([{ opacity: 1 }, { opacity: 0 }], 200).finished` のように閉じるアニメーションを設定すると、完了を待ってから要素を外す（その間は操作不可、2 秒で打ち切り。早送り中やロード、タイトル戻りでの一括破棄時は待たない）。独自画面（`openScreen`、`defineScreen`）の `handle` にも同じ `onClose`、`leave` があり、`handle.onBack(handler)` で戻る（Esc、右クリック、B）を先に受けられる。
  - **コンフィグ `config(api)`**: `system`（設定は `ui.slider` などの `setting` にバインド可能）、`languages`、`defaults`（「初期設定に戻す」の値。`liminalia.json` の `ui.defaults`）、`reset()`（初期設定に戻す。言語、フルスクリーンなどは維持）、`close`、`exportSaves`、`importSaves`。
  - **セーブとロード `saveload(api)`**: `mode`、`system`（`slots`、`slot`、`deleteSlot`、`autoSlots`。スロットの `chapterId` はセーブ位置の章）、`slotCount`、`autoSlotCount`（オートセーブのスロット数）、`lastSlot`（最後にセーブしたスロット）、`latestSlot`（最新セーブ。オートとクイック含む）、`pageSize`（標準セーブ画面の 1 ページあたりスロット数）、`chapterId`（現在プレイ中の章）、`inGame`、`save(slot)`、`load(slot)`、`ask(message, kind)`、`notify(message)`、`close`。
  - **バックログ `backlog(api)`**: `entries`、`playVoice(i)`、`jump(i)`、`color(speaker)`、`textStyle(speaker)`（`cast.json` の `text`）、`asset(種類, パス)`、`close`。
  - **フローチャート `flowchart(api)`**: `flow`（シーンとつながり）、`title(scene)`、`reached(scene)`、`canJump(scene)`、`jump(scene)`、`readRate`、`endings`（エンディングごとの `scene`、`reached`、`kind`、`label`、`title`、`name`）、`close`、`onBack`。シーン末尾の `scene.end.ending` は種類（`bad` など）、`scene.end.title` は名前の原文、`scene.end.legacy` は旧表記の文言。
  - **クイックメニュー `menuBar(api)`**: 一度だけ生成され、システムが配置して表示条件（`status.menuBar`: プレイ中で、画面が開いておらず、ウィンドウ非表示でなく、メッセージウィンドウが出ていて、選択肢表示中でなく、全画面動画などが覆っていない）のときだけ表示する（`hide-window` で次の本文まで一時非表示中も `false`）。`api` は `items`（`ui.menuBar.items` または既定）、`label(操作)`、`perform(操作)`、`status`、`onStatusChange`（オートやスキップの押下表示に連動）。
  - **オートとスキップの表示 `indicator(api)`**: 一度だけ生成され、システムが配置してオートまたはスキップ中だけ表示する（`hidden`、`data-state` に `auto` または `skip`、位置は `ui.indicator` のクラス `lm-indicator-at-<位置>`）。`api` は `status`、`onStatusChange`、`label("auto" | "skip")`。`menuBar` だけを差し替えたプロジェクトでは、`ui.indicator` を書かなければ表示されない。
  - **メニュー `menu(api)`**: 右クリック、Esc、パッド START、または `system.perform("menu")` で開く。`items`、`label`、`perform(操作)`（閉じてから実行）、`status`、`close`、`onClose(受け手)`（閉じたとき、ロード破棄時。`MutationObserver` で要素削除を監視せずに済む）。
  - **通知 `toast(api)`**: 上の「通知」を参照。
  - **確認 `confirm(api)`**: `kind`（`title`、`exit`、`end-replay`、`backlog-jump`、`prev-choice`、`import`、`delete`、`overwrite`、`load`、`investigate-finish`（調べる画面を調べ足りないまま終了）、または独自画面の `ask(message, kind)` や `ctx.system.ask` の名前）、`message`、`yes`、`no`、`answer(はいなら true)`。Esc と右クリックは「いいえ」。
  - **エンディング画面 `ending(api)`**: `@title-screen ending=` で終了したとき、タイトルへ戻る前に表示する。`kind`（エンディング種類。`bad` など）、`label`（種類の文言。BAD END など。`other` と旧表記は空）、`title`（`title=` の名前。無ければ空）、`name`（大きく出す名前。`title`、無ければ `label`。旧表記は指定文言）、`text`（終わりの表記。省略時は「終」または The End）、`proceed`（進む操作の読み上げ用文言）、`close`（タイトルへ進む）。すべてプレイ中言語の訳。Esc と右クリックでも進み、オート中は 4 秒表示後に進む。
  - **おまけ `extra(api)`**: `extra`（`liminalia.json` の `extra`）、`tab`、解放状態（`cgImages(cg)`、`replayUnlocked`、`musicUnlocked`、`movieUnlocked`、`achievement`）、`chapters`（プレイ中言語の訳）、`asset`、`audio`、`replay(回想)`、`close`、`onBack(handler)`（Esc で先に閉じるものがあれば `true`）、`onKey(handler)`（矢印、Enter などのキー。ゲームパッドの十字キー、A、B、LB、RB も `ArrowUp`、`Enter`、`Escape`、`PageUp` などの名前で届く。`true` を返せば標準のボタン移動や決定を抑止し、CG 拡大中の送りなどに使える）。CG の `group`（章などの見出し）と `description`（説明）も一覧に使える。
  - **図鑑 `archive(api)`**: `data/archive.json` があるプロジェクトのみ（`@archive`、メニュー、おまけから開く）。`data`（見出しと区分。区分の `type` は `list`、`timeline`、`relations`、`map`、`map` は地図画像）、`entries`（解放済み項目。`sections` と相関図の線 `links` は解放済みのみ、`fresh` は未読フラグ、`date`、`order`、`x`、`y`）、`entry`（`@archive 名前` で開いたときの項目）、`playing`（おまけから開いたときは `false`）、`markSeen(キー)`（既読にする。項目の `id` と段の `key`）、`text(ja, en)`（プレイ中言語の文字列）、`asset`、`close`、`onBack`。どの項目、段、線を解放するか、未読マークと通知は標準コマンドが受け持つ。
  - **選択肢 `choice(api)`**: `@choice` と選択肢ブロックで表示のたびに生成する。返した要素を選択肢レイヤー（`.choices`）に配置し、標準ボタンは作らない。`api` は `options`（`index`、`text`（プレイ中言語の訳）、`locked`（選択不可）、`read`（既読）、`look`（`image`、`x`、`y`、`width`、`height`、`tip` など。無ければ `null`））、`time`（制限時間ミリ秒。無ければ 0）、`choose(番号)`（選択。選択不可は無視。効果音も再生）、`asset`。制限時間バー（`.choice-timer`）、数字キー（選択肢レイヤー内の押せる `button` を上から数える）、録画側への通知、チャット画面への受け渡しはシステムが受け持つ。`ui.choice.position` は使われないため、位置は要素の CSS で指定する（表示中はレイヤーに `lm-choices-custom` が付き、標準ボタンのスタイルは当たらない）。
  - **名前欄 `name(api)`**: 一度だけ生成し、返した要素をメッセージウィンドウの `.name` 内に配置する（`.name` に `lm-name-custom` が付き、背景、枠線、余白を外す）。話者が替わるたびに `api.onChange(受け手)` が呼ばれる（`speaker`（地の文は `null`）、`label`（訳、二人同時発話時は二人の名前）、`color`（`cast.json` の `color`））。現在の話者は `api.current`。名前の無いページは `.name` に `is-empty` が付いて隠れる。位置は `ui.name` の `x`、`y` のまま。NVL とチャット画面では使われない。
  - **確認と入力のダイアログ `dialog(api)`**: `@dialog`、`@text-input` で表示のたびに生成する。返した要素をダイアログの幕（`.lm-panel` に `lm-panel-custom`）上に配置し、標準ダイアログ（`.lm-panel-box`）は作らない。`api` は `kind`（`alert`、`confirm`、`input`、`@text-input` は `text`）、`message`（`@dialog` の `text`、`@text-input` の `prompt`）、`input`（`initial`、`placeholder`、`max`、`mode`、`required`。入力なしは `null`）、`okLabel`、`cancelLabel`（`ok-label`、`cancel-label` または標準文言。キャンセルなしは `null`）、`accepts(文字)`（`required=` と `pattern=` で確定可能か）、`ok(文字)`、`cancel()`。戻る（Esc、右クリック、B）は `cancel`。キーの本文送り抑止、録画側への通知、ロード時の片付けはシステムが受け持つ。
  - **操作説明 `help(api)`**: メニューの「操作説明」と `@open-screen help` で開く。`rows`（操作ごとの `label`、`keyboard`、`touch`、`pad`。現在の割り当てから生成）、`pages`（`ui.help.pages`）、`asset`、`close`、`onClose`。
  - **持ち物 `items(api)`**: メニューの「持ち物」、`@open-screen items`、`@item-select` で開く。`items`（`liminalia.json` の `items`）、`held`（所持数）、`asset`、`select`（`@item-select` 時のみ。`title` と選択結果を渡す `pick(名前)`）、`close`、`onClose`。
- **テーマごとの画面と演出（`themes`）**: `themes: { <id>: { rootClass, text, title, splash, screens, texts } }`。`ui.system.preset` が `<id>` のときだけ同名の項目に重ねる（ほかのテーマでは標準画面に戻る）。色やサイズなどの値はプロジェクトの `themes/<id>/theme.json` に配置し（[player.md](player.md) の「テーマ」）、値で表現できない画面をここに登録する。`rootClass` はそのテーマ選択中だけゲーム画面に付くため、テーマ CSS をこの配下に閉じると切り替え時に自動で外れる。標準画面と同じクラス名を上書きする場合は `:where(.クラス)` にすると詳細度を変えずに済む。全テーマ共通の項目（コマンド描画、`setup`、`ready`、`slotMeta`）は `themes` の外に書く。
- **標準画面の文言を替える（`texts`）**: `texts: { "confirm.title": "タイトル画面に戻ります。よろしいですか？", … }`（キーは `system/strings.ts` の `TEXT` の入れ子。言語訳の `ui` より後に重ねる）。標準コマンドの画面（図鑑 `archive.*`、調べる画面 `investigate.*`、地図選択 `mapChoice.*`、章末 `chapter.end`）も同じ表から参照する。プラグインの画面から現在の言語の文言を読むには `import { systemText } from "@liminalia/sdk/web"` の `systemText()` を使う（言語切替で中身が変わるため、表示のたびに読む）。
- **起動の演出（`splash`）**: `splash(ctx)` を返すと、「クリックで開始」のあとタイトルの前に一度だけ流す（完了で解決する Promise）。ロゴと注意書きを出すだけなら、プラグインを書かずに `liminalia.json` の `ui.splash` で設定できる（[player.md](player.md) の「起動の演出」）。
- **終わりの演出（`endSplash`）**: `endSplash(ctx)` を返すと、シナリオ終了後にタイトルへ戻るたびタイトル前に流す。流さない場合は何もせず解決する（クリア後に起動演出をもう一度流すなど）。
- **状態とイベントの購読**: `ready` で受け取る `system` を使って、独自ボタンやクイックメニューの制御、演出の差し込みを行える。
  - `system.status`: `mode`、`screen`、`choosing`、`hidden`（ウィンドウ非表示中）、`window`（メッセージウィンドウ表示中）、`waiting`（クリック待ち）、`auto`、`skip`、`replay`、`menuBar`、`canPrevChoice`、`canRollback`、`canRollforward`。変化の購読は `system.onStatusChange((s) => …)`。
  - `system.onEvent((e) => …)`: `start`（「はじめから」でプレイ生成直後。`e.runtime` への変数初期化や画面調整など）、`load-start`（ロード、バックログジャンプ、前の選択肢で現在のプレイを破棄する直前。幕を下ろすなど）、`screen-open`、`screen-close`（`name` と開いたときの `from`）、`rollback`（巻き戻し復元直前。`direction` は `back` か `forward`。ロードではないため幕は下ろさない）、`title`、`load-end`（`load-start` の復元完了後。幕を上げる）。`start` と `load-start` は返した Promise の解決を待つ。
  - `system.systemVariables`（全セーブ共通変数。タイトルでも参照可）、`system.importData({ slots, system, read, settings })`（旧保存形式からの引き継ぎ。スロット、共通変数、既読、設定を保存し、保存できなかったスロット数を返す）。
- **設定の範囲と入力（`liminalia.json` の `ui`）**: `ui.settings`（`textSpeedMin`、`textSpeedMax`、`textSpeedStep`、`autoWaitMin`、`autoWaitMax`、`autoWaitStep`、`autoPerChar`、音量試聴の `samples`、話者別音量に並べる `voiceSpeakers`）で設定範囲とオート待ち時間を、`ui.input.rightClick: "hide"` で右クリックをウィンドウ非表示に、`ui.title.bgmVolume` でタイトル BGM 音量を変更できる。プレイ中の選択肢表示時はゲーム画面に `lm-choosing`、ウィンドウ非表示中は `lm-window-hidden` クラスが付く。
- **設定、バックログ、セーブスロットの利用**: `ready` で受け取った既定システム画面の `system` から操作できる。
  - **設定**: `system.settings`（読み取り専用: `textSpeed`、`autoWait`、`master`、`mute`、`bgm`、`se`、`voice`、`skipUnread`、`voiceStopOnPage`、`speakerVoice`、`fullscreen`、`language`）、`system.updateSettings({ bgm: 60 })`（範囲内に収めて保存し即時反映、更新後の設定を返す）、`system.onSettingsChange((s) => …)`（コンフィグ、`@config`、フルスクリーン切替でも発火。返り値関数で解除）。数値範囲は `SETTING_RANGES`。プロジェクト独自設定は `custom` に入れる（`updateSettings({ custom: { windowAlpha: 0.8 } })`。キーごとにマージ、`undefined` で削除。エンジンは読まない）。
  - **バックログ**: `system.backlog`（古い順: `speaker`、`label`（二人同時発話時は二人名）、`with`（同時発話の他話者）、`parts`（`text`、`ruby`、太字、斜体、色、`{ br: true }`）、`voice`、`at`、`canJump`、`choice`）、`system.playBacklogVoice(i)`、`system.jumpToBacklog(i)`（確認後に該当項目から読み直す）。
  - **セーブスロット**: `system.slots({ from, to })`（番号付きスロット。空スロット含む）、`system.slot("quick")`。各スロットは `date`、`title`（本文冒頭）、`thumb`（縮小画像）、`meta`（プラグインの `slotMeta({ runtime, host })` がセーブごとに返す値に `system.saveTo(slot, meta)` の `meta` をマージ）、`chapter`（章名）、`playTime`（プレイ時間ミリ秒。旧セーブデータには無し）を持つ。削除は `system.deleteSlot(slot)`。セーブデータ保護（`saves.protect`）時でも透過的に読めるため、`localStorage` を直接読まない。章名を独自に決めるならプラグインの `slotChapter({ runtime, host, label })` で返す（`null` なら標準規則、`""` なら非表示）。
  - **オートセーブ**: `system.autoSlots()`（新しい順、空は後ろ。`slot` は `"auto:0"` など）、`system.autosave(meta)`（`@autosave` と同じ）。`system.loadFrom("auto:0")`、`system.slot("auto:0")`、`system.deleteSlot("auto:0")` も使える。終了時やバックグラウンド移行時のオートセーブは `ui.autosave.leave` で制御する（ロード画面を差し替えたプロジェクトでは明示しなければ無効。オートセーブを並べるなら `true`）。独自にバックグラウンド移行を検出する場合は `system.leave()` を呼ぶ（全セーブ共通データを保存し、設定に従ってオートセーブ）。
  - **クイックセーブ**: `system.quickSlots()`（新しい順。`slot` は `"quick"`、`"quick:1"` など。スロット数は `ui.quickSave.slots`、セーブとロード画面の `api.quickSlotCount`）。`system.perform("quick-save")` は空きまたは最古スロットへ保存、`system.perform("quick-load")` は最新スロットから読み込み、`system.saveTo("quick")` は 1 番目スロットへ保存する。
- **タイトル画面だけを差し替える（`title`）**: `title: (api) => HTMLElement` を返す。返した要素をゲーム画面いっぱいに配置し、ほかのシステム画面（セーブ、コンフィグ、バックログなど）は標準のまま使う。`api` には標準タイトルボタンと同じ操作（`start()`、`load()`（一覧を開く）、`loadLatest()`（最新セーブから再開）、`hasSave()`、`config()`、`extra()`、`hasExtra()`、`exit()`、`canExit()`）に加え、`project`、`host`（素材パスは `host.context.asset(種類, パス)`）、`ask(message, kind)`（標準確認）、`intro`（起動後最初のタイトルか。導入演出の判定用）が渡る。タイトル表示のたびに呼ばれる（言語切替時も再生成）。背景と BGM は `ui.title` の設定どおり標準で再生される。システム画面を丸ごと差し替えたプロジェクトでは使えない。

## 取り込み（`./import`）

TyranoScript のプロジェクトを `lim import` でインポートするときの設定。`lim import` は、組み込みの標準コマンド変換表に、`plugins` の順で各プラグインの `./import`（および `import.tyrano.profile` が指すパッケージの `./import`）を重ねて使う。コマンド仕様（パラメータの型、名前なしのパラメータ、既定値）は `./commands` の定義から引くため、ここには .ks との対応だけを書く。

```ts
const profile: TyranoImportProfile = {
  mappings: [
    // [stamp_show storage=… x=…] を @stamp にする。.ks の storage は @stamp の image
    { command: "stamp", tags: ["stamp_show"], params: { image: "storage" } },
    { command: "stamp-clear", tags: ["stamp_clear"] },
  ],
};
export default profile;
```

- `mappings`（`TagMapping` の配列）: .ks のタグからコマンドへの変換表。
  - `command` は変換先のコマンド名、`tags` は変換元の .ks タグ名。
  - `params` は「.lim のパラメータ名 → .ks のパラメータ名」。省略したパラメータは名前の `-` を `_` にしたもの、`null` は .ks に対応なし。
  - 省略時は機械的に変換する（.ks に書かれていた値のうちコマンドの既定値と異なるものだけを書き出し、変換しなかったパラメータは診断に残す）。
  - 機械変換できない場合は `convert(pm, tag, ctx)` を使う。`ctx.spec` はコマンド仕様、`ctx.mechanical(pm)` は値を整えてから機械変換するとき、`ctx.convertAs(命令, pm, タグ)` はほかの変換表に任せるときに呼ぶ。`null` を返すと機械変換にフォールバックする。
  - 組み込み変換に任せたい条件は `defer(pm)`（`[jump]` のうち特定の行き先だけを独自コマンドにするなど）、変換しない .ks パラメータは `ignore`、直後の `[s]` を取り除く場合は `swallowStop` を指定する。
- `scriptRules`、`scriptProfile`: `[iscript]` の JS をコマンドに置き換える（置き換えた .lim の行を返す。該当しなければ `null`）。
- `unsupportedTags`: 扱わないタグとその理由（インポート時に理由付きエラーになり、`lim reference` にも載る）。
- `tags`: 変換表で書けないタグの変換（タグ名 → `(pm) => TagConversion | null`。変換表より優先）。
- `plugins`: 処理を引き受ける TyranoScript プラグイン名（JS があっても手作業対象として報告しない）。
- `skipFiles`: 本文として変換しない .ks ファイル（タイトル画面などシステム画面が受け持つもの）。
- `afterImport(ctx)`: プロジェクト固有のデータ（`data/` 以下の JSON）を書き出し、キャラクター定義を返す（Tyrano Tatie と同じ形式の設定を別名で持つ場合は、`castFromTatieSettings` でキャラクター定義へ変換できる）。
- `writeCast(ctx)`: 立ち絵の位置調整画面で保存したキャラクター定義をインポート元へ書き戻す。
- `backport`: 書き戻し（`lim backport`）で、コマンド行を .ks のタグへ戻す逆変換（コマンド名 → `(行, 元のタグ) => タグの字面 | null`）。通常は変換表と元のタグを手本にパラメータを書き換えるため不要で、`tags` で実装した変換のように手本だけでは戻せないコマンドに使う（[tyrano-backport.md](tyrano-backport.md)）。

標準コマンド（`@image` など）の変換表はエンジンの `STD_MAPPINGS`（公開リポジトリの `packages/ks-import/src/std-tags`）にある。変換表の書き方の参考になる。

## 制作画面（`./studio`）

プロジェクト専用の管理画面（設定表、データ編集など）を、制作画面の「プラグイン」タブに追加する。制作画面（開発サーバー）だけが読み込み、書き出すゲームには含まれない。タブの左パネルにプラグイン名（`name`）ごとにまとめられ、`views` の順に並ぶ。新しいプラグインは「プラグイン」タブの「新規作成」から、動作する例が入ったテンプレートで始められる。

```ts
import { defineStudioPlugin } from "@liminalia/sdk/studio";

export default defineStudioPlugin({
  name: "stamp",
  views: [{ id: "stamp-book", title: "スタンプ帳", mount: (el, ctx) => { /* el の中に組み立てる */ return { flush, refresh }; } }],
});
```

- `mount(el, ctx)` は初めてタブを開いたときに一度だけ呼ばれる。戻り値（すべて任意）には `show`、`hide`（タブ切替）、`flush`（保存待ちを即座に保存。ウィンドウを閉じる前、⌘S、「更新」の前に呼ばれる。保存できなければ理由文字列で拒否）、`refresh`（「更新」でプロジェクト再読込時）、`navState`、`restoreNav`（「戻る」と「進む」。`navState` は画面内の現在位置を JSON 化できる値で返し、`restoreNav` はその位置へ復元する）を指定できる。
- `ctx` の API:
  - `readData(name)`、`writeData(name, text, baseHash)`: プロジェクトのデータ（`paths.data` の `.json`）。読み込み時の `hash` を `baseHash` に渡すと、外部で書き換えられていた場合は保存せず `{ ok: false, current }` を返す（マージして再保存するなど画面側で対処する）。変更履歴は `.liminalia/history/@data/` に残る。
  - `onDataChanged(listener)`: データが外部（別エディタ、AI、git）で変更されたときに呼ばれる。`onProjectChanged(listener)` はファイル、キャラクター、素材一覧が変わったときに呼ばれる。
  - `project`（題、画面サイズ、ファイル、キャラクター、素材一覧）、`assetUrl(kind, path)`、`uploadAsset(kind, path, file, overwrite)`（画像、音、動画、フォントのみ）。
  - `openScript(file, line)`（シナリオタブで該当行を開く）、`notify(text)`（画面下部に表示される通知）。
  - `remember()`: 画面内でページや選択項目を移る前に呼ぶと、現在の `navState` を戻る履歴に残す（「戻る」「進む」での移動中は何もしない）。
  - `server(path, init)`、`stream(path, init)`: 同じプラグインの開発サーバー側 API を呼ぶ（[開発サーバー API](#開発サーバー-apistudio-server)）。
  - `script`: シナリオタブで編集中のシナリオ（[シナリオ編集 API](#シナリオ編集-apictxscript)）。
- 見た目は制作画面の CSS 変数で揃える（色 `--sheet`、`--paper`、`--rule`、`--ink`、`--ink-soft`、`--cue`、`--cue-wash`、`--mark` など、文字 `--fs-s`（12px）、`--fs-m`（14px）、`--fs-l`（20px、見出し）、`--fs-xl`（36px）、線 `--line`、角丸 `--r-s`、`--r-m`、`--r-l`。いずれも Radix Colors の段階を指し、ダークテーマでも使える。灰は mauve、操作と現在地は violet、影は使わない）。ボタン、入力フィールド、セレクトは制作画面の既定スタイルがそのまま適用される（`button.primary`、`button.ghost`）。
- パネル幅を境界ドラッグで変えるスプリッター `splitter` も `@liminalia/sdk/studio` から使える（API バージョン 5 から。コンテナの CSS 変数に px 値を入れて永続化する）。`` splitter({ host, side: "left", variable: () => "--list-w", min: 200, max: (w) => w - 480, storageKey: (v) => `作品.画面${v}`, onChange }) `` のように呼び、`host` の末尾につまみを追加して `{ el, restore }` を返す（`restore()` は保存済みの幅を再適用する。変数を切り替えたときに呼ぶ）。つまみのスタイルは `.splitter`（`position: absolute`。位置は画面 CSS で `left: calc(var(--list-w) - 4px)` のように指定）。`mount` 内で呼ぶと、その画面に紐付いて生成される（`await` 後やクリック時に作る場合は `splitter(options, ctx)` のように `ctx` を渡す。バージョン 4 までの `new Splitter(options)` も動作するが、新規作成時は `splitter` を使う）。
- 例は [examples/stamp-plugin/src/studio.ts](../examples/stamp-plugin/src/studio.ts)（素材画像ごとのメモを `data/stamps.json` に保存する）。

### 画面の部品（`@liminalia/sdk/studio`）

- `dataDocument(ctx, 名前, { fallback, delay, indent, history })`: プロジェクトのデータを 1 つのドキュメントとして扱う。`value` を参照し、`update(コピー => …)` や `set(値)` で変更すると、`delay`（既定 800 ミリ秒）後に自動保存する。外部（別エディタ、AI、git）で書き換えられていた場合は読み込み時点の中身を基に 3 方向マージして保存し直す（片方だけ変更した項目はその値、双方変更時はローカル優先。`mergeJson` も利用可）。保存待ちが無い間に外部変更があれば再読み込みする。`undo()`、`redo()`、`bindKeys(要素)` で ⌘Z と ⇧⌘Z に対応し（入力欄内のテキスト Undo はブラウザ既定のまま）、`onChange((値, 理由) => …)`（`local`、`remote`、`undo`、`redo`、`load`）、`flush()`（画面の `flush` からそのまま返せる）、`reload()`（`refresh` から呼べる）、`dispose()` を持つ。
  ```ts
  const memos = dataDocument<Record<string, string>>(ctx, "stamps.json", { fallback: {} });
  memos.update((m) => void (m[path] = text));
  return { flush: () => memos.flush(), refresh: () => memos.reload() };
  ```
- `assetField(ctx, { kind, value, onChange, placeholder, allowEmpty, preview, label })`: 素材選択フィールド（`el` を配置する）。プロジェクトの素材一覧から候補を出し、画像フォルダならプレビューを添え、一覧に無いパスには `data-missing` 属性を付けて警告する。プロジェクト変更時は候補を再読み込みする。`ctx` には `mount` で受け取ったものをそのまま渡す（フィールドはその画面に紐付けて生成される）。不要になったら `dispose()` を呼ぶ。
- `askConfirm(文, { ok })`、`askText(見出し, { ok, placeholder, value })`: 制作画面と同じ見た目の確認ダイアログ（表示言語の「はい」「キャンセル」）。
- `ctx.apiVersion`（と `STUDIO_PLUGIN_API_VERSION`）: プラグインの API バージョン。バージョン 2 から本節の部品と開発サーバー側の `cast`、`speakers`、`assets`、`scripts`、`parse` がある。古い制作画面では `undefined` になるため、新しい API を使うプラグインはこれで分岐する（バージョン 5 から `splitter`。4 までは `new Splitter(…)` を使用）。
- `ctx.language`（バージョン 3 から）: 制作画面の表示言語（`"ja"` または `"en"`）。画面文言をこれに合わせる。画面、ペイン、操作の名前は `title` と並べて `titleEn` を書くと英語表示で使われる。
- `suggestAssets(request, ctx)`（バージョン 4 から。プラグイン定義に `views`、`panes`、`commands` と並べて記述）: シナリオ補完に、執筆中のシーンに合う素材を追加する。素材型パラメータ（`@bg`、`@se`、`@bgm` など）の値入力位置で呼ばれ、`request` にコマンド名、パラメータ名、素材フォルダと候補（`candidates`）、前後テキスト（前の台詞や地の文 3 行 `before`、後ろ 2 行 `after`）、入力継続で中断される `signal` が渡る。`{ path }` の配列を返すと、上位 5 件まで「場面に合う」バッジ付きで候補の先頭に並ぶ（通常候補はその下にそのまま表示され、応答を待たない。失敗時は何も追加しない）。
- `assetActions`（バージョン 7 から。プラグイン定義に `views`、`panes`、`commands` と並べて記述）: 素材に対する操作ボタンを追加する。素材画面で選択中の素材と、キャラクター画面の単一画像差分（パーツ合成やモデル差分は対象外）にボタンとして並ぶ。`{ id, title, titleEn, accepts(asset), run(asset, ctx) }` の配列で記述し、`asset` にはフォルダ `kind`、パス `path`、キャラクター画面からの実行時は `cast: { who, appearance, variant }` が入る。`accepts` で対象素材を絞り込める（描画ごとに呼ばれるため高速に返す。省略時は全素材対象）。`run` が例外を投げた場合は通知に表示する。
- `ctx.openView(id, state)`（バージョン 7 から）: プロジェクトのプラグイン画面（上部バーの画面、「プラグイン」タブ内の画面のどちらも可）を開く。`state` を渡すと開いたあとにその画面の `restoreNav` へ渡される。遷移前の場所は戻る履歴に残る。存在しない画面や組み込み画面は開かずに `false` を返す。素材操作から独自画面を開く用途に使える。
  ```ts
  assetActions: [{ id: "tidy", title: "整える", accepts: (a) => a.path.endsWith(".png"), run: (a, ctx) => void ctx.openView?.("tidy", { path: a.path }) }],
  ```

### 右パネルと操作（`panes`、`commands`）

執筆しながら使うツール（AI 相談、辞書など）は、タブではなくシナリオタブの右パネルに追加する。

```ts
export default defineStudioPlugin({
  name: "stamp",
  panes: [{ id: "stamp-pane", title: "スタンプ", mount: (el, ctx) => { /* el の中に組み立てる */ } }],
  commands: [{ id: "stamp-first", title: "最初のスタンプを押す行を足す", key: "Mod-Alt-s", run: (ctx) => { /* … */ } }],
});
```

- **`panes`**: 右パネルに、タイムラインなどと同じ折りたためるセクションとして並べる（コメントパネルの下）。初期状態は折りたたんであり、初めて展開したときに `mount(el, ctx)` を一度だけ呼ぶ。展開時に `show`、折りたたみ時に `hide`、ほかは画面と同じく `flush`、`refresh` が呼ばれる（`navState` は使わない）。右パネル全体が縦スクロールするため、チャット領域のように縦長になる UI は自前で高さを決めて内部スクロールさせる。
- **`commands`**: 上部バーの「その他」メニューの末尾に並ぶ。`key`（CodeMirror 形式。`Mod` は Mac で ⌘、それ以外で Ctrl）を指定すると、シナリオタブからショートカットキーで呼べる。`run(ctx)` が例外を投げた場合は通知に表示する。

### シナリオ編集 API（`ctx.script`）

シナリオタブで開いているシナリオと、その本文の読み取りおよび書き換えを行う API。行番号は 1 始まり、行内位置は 0 始まり。

- `current()`: `{ file, line, selection, readOnly }` を返す。`selection` は選択範囲（`{ from: { line, ch }, to, text }`。未選択なら `null`）。シナリオを開いていなければ `null`。
- `text()`: 開いているシナリオの未保存分を含む本文。`read(file)`: 指定シナリオを読み込む（開いているシナリオなら編集中の本文）。
- `onChange(listener)`: シナリオを開き直した、カーソルが動いた、選択範囲が変わったときに呼ばれる（文字入力中は呼ばない）。
- `apply(edits)`: 開いているシナリオの行を書き換える。まとめて 1 回の変更として ⌘Z で元に戻せ、変更後は自動保存される。
  ```ts
  // 3〜4 行目を書き換え、10 行目の前に一行追加する
  ctx.script.apply([
    { file, from: 3, to: 4, expect: "書き換える前の3行目\n書き換える前の4行目", text: "新しい行" },
    { file, from: 10, to: 9, expect: "", text: "@stamp stamps/ok.png" },
  ]);
  ```
  - `from`〜`to` の行（両端を含む）を `text` に置き換える。`text` は改行を含んでよく、`null` なら行ごと削除する。`to` を `from - 1` にすると `from` 行目の前に挿入する。
  - `expect` には書き換え前の対象行（改行結合）を指定する。AI に案を作成させている間も書き手が編集を続けられるよう、ファイル全体ではなく対象行がそのままかだけを確認する。一致しなければ何も書き換えず `{ ok: false, reason: "changed", index }` を返す。
  - そのほかの失敗理由: `not-open`（開いていないシナリオ。開発サーバー側の `ctx.writeScript` で保存する）、`readonly`（インポートしたプロジェクトでまだ編集を許可していないシナリオ）、`invalid`（行範囲が不正または重複）。
- 例は [examples/stamp-plugin/src/studio.ts](../examples/stamp-plugin/src/studio.ts) の「スタンプ」パネルと操作（カーソル行の前に `@stamp` を追加する）。

### 開発サーバー API（`./studio-server`）

子プロセスの起動（AI の CLI など）やプロジェクト外ファイルの読み込みなど、ブラウザ画面だけではできない処理は、開発サーバー（Node）側に API を追加して画面から呼ぶ。開発サーバー（`lim studio`、`lim dev`、デスクトップ版）だけが読み込み、書き出すゲームには含まれない。`name` は同じプラグインの `./studio` の `name` と一致させる（エンドポイントパスは `STUDIO_API/plugin/<name>/…` になる）。

```ts
import { defineStudioServerPlugin, StudioServerError } from "@liminalia/sdk/studio-server";

export default defineStudioServerPlugin({
  name: "stamp",
  routes: {
    "GET /total": (req, ctx) => ({ count: 3 }),            // 値を返す → JSON
    "POST /scan": async function* (req, ctx) {             // 非同期イテレーター → 一つずつ送る
      const { folder } = await req.json<{ folder: string }>();
      if (!folder) throw new StudioServerError(400, "folder を送ってください");
      for (const f of list(folder)) {
        if (req.signal.aborted) return;                    // 画面が止めた
        yield { path: f };
      }
    },
  },
  dispose() { /* 開発サーバーを閉じるとき。起動した子プロセスを止める */ },
});
```

画面側からは、`ctx.server` で単一の値を受け取り、`ctx.stream` でストリーム応答を 1 件ずつ受け取る。

```ts
const total = await ctx.server<{ count: number }>("/total");
for await (const s of ctx.stream<{ path: string }>("/scan", { body: { folder: "stamps" } })) show(s);
```

- **`routes`**: キーは `"GET /status"` のようにメソッドと `name` 以降のパスを書く。戻り値は JSON 値（`undefined` なら空応答）、非同期イテレーター（1 行ずつストリーミング送信）、`Response`（画像や音声などをそのまま返す）のいずれか。`StudioServerError(status, message)`（または 400〜599 の `status` を付けた `Error`。sdk を読み込まないプロジェクト外プラグイン向け）を投げるとそのステータスで返り、画面側の `server`、`stream` は `status` を持つ `Error` を投げる。
- **キャンセル**: 画面側が `for await` を `break` で抜けるか `init.signal` を中断すると接続が切れ、サーバー側の `req.signal` が中断される。送信途中ならイテレーターが閉じられて `finally` が実行される。子プロセスなど長い処理は `req.signal` を監視して止める。
- **`req`**: `method`、`path`、`query`、`json()`（本文が無ければ `null`）、`text()`、`signal`。
- **`ctx`（サーバー側）**:
  - `root`、`paths`: プロジェクトフォルダとシナリオ、素材、データのパス。
  - `stateDir()`: このプラグイン専用に使えるフォルダ（`.liminalia/plugins/<name>/`。無ければ作成）。会話履歴や設定など制作画面専用データに使う。
  - `readScript(file)`、`writeScript(file, text, baseHash)`: シナリオ（拡張子なし）。読み込み時の `hash` を `baseHash` に渡すと、外部変更があれば保存せず `{ ok: false, current }` を返す。保存すると旧内容が変更履歴に残り、制作画面へ外部変更として通知する（開いていれば編集中の内容とマージされる）。
  - `readData(name)`、`writeData(name, text, baseHash)`: 画面の `ctx` と同じプロジェクトデータ。保存すると画面の `onDataChanged` へ通知する。
  - `commands()`: プロジェクトで使えるコマンド仕様（組み込み、標準、プラグイン）。組み込みコマンドには検索用キーワード（`keywords`。`command-meta.ts`）が含まれており、AI にコマンドを選ばせる際のガイドに使える。
  - `check(file, text)`: シナリオを保存せずにチェックし、そのファイルの診断を返す（他ファイルのラベル、キャラクター、素材も含め `lim check` と同じ規則）。AI の案を反映する前に検証する用途に使える。
  - `log(message)`: 開発サーバーのログへ出力する。
  - `apiVersion`（バージョン 2 から）とプロジェクト参照ヘルパー（古い制作画面には無いため `ctx.parse?.(…)` のように呼ぶ）: `cast()`（`cast.json` の `cast`）、`speakers()`（`cast.json` の `speakers` とキャラクターの `speaker`）、`assets()`（フォルダ → パス一覧）、`scripts()`（シナリオ名一覧）、`parse(file, text?)`（解析済みシナリオ `@liminalia/sdk` の `Script`。`text` を渡すと保存前の案を解析。存在しないファイルは `null`）。
  - `agents`（API バージョン 6 から。古い制作画面、制限付きプロジェクト、スマホ版では利用不可）: 作者が導入している AI エージェント（制作画面の「AI」と同じ。Claude Code、Codex、Antigravity などの ACP エージェント）に相談する API。作者自身のログインで動作し、資格情報には触れない。`list()`（利用可能なエージェント一覧）、`options(id)`（モデル、推論レベル、モードなどの設定項目）、`consult(id, { instructions, options })`（相談セッション。`ask(prompt, { onDelta, signal })` で回答テキストを受け取り、`close()` で終了）を持つ。相談時はファイル書き込みやコマンド実行を行わず、空フォルダで動作する（プロジェクトファイルは読ませず、渡したテキストのみで回答する）。
- **読み込み**: 初めて API が呼ばれたときに一度だけ読み込まれる。書き換えたら制作画面の「更新」で再起動が必要になる。読み込めないプラグインは開発サーバーのログに出力され、API 呼び出し時に理由を返す。
- **保護**: API は制作画面と同一オリジンからのリクエストで、ヘッダー `x-liminalia-studio: 1` が付いたものだけを受け付ける（`ctx.server`、`ctx.stream` が自動付与）。外部ページから子プロセス起動などの API が呼ばれないようにするため。
- 例は [examples/stamp-plugin/src/studio-server.ts](../examples/stamp-plugin/src/studio-server.ts)（スタンプ画像のサイズを Node 側で調べ、合計を返す API と 1 枚ずつ送る API）。

## 確かめ方

```bash
lim check     # コマンド名、パラメータ、型、キャラクターのエラーを、位置と修正案付きで（プラグインの check も）
lim reference # 自分のコマンドがリファレンスにどう載るか
lim trace <ファイル>  # 画面なしで実行し、状態（stage.extra）を JSON で見る
lim shot <ファイル> --skip N --settle  # N ページ目（lim trace の [N]）のスクリーンショット
lim shot <ファイル#ラベル>             # ラベルの直後が自分のコマンドの画面なら、その画面のスクリーンショット
lim playtest --rebuild --runs 2       # 書き出したブラウザ版を最後まで流す（画面を出すコマンドは autoplay で進める）
```

単体テストは、`combinePlugins([plugin])` の `implementations` を `Runtime` に渡し、`HeadlessHost` で実行して
`runtime.state.stage.extra` を確認するのが手早い。インポートは、`specs` から作った registry と `./import` を
`resolveImportProfile` に渡し、その `tags` を `convert` の `profile` にして確認する
（[examples/stamp-plugin/test](../examples/stamp-plugin/test)）。
