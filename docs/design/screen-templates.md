# 標準の画面の HTML テンプレート

標準のシステム画面（確認、メニュー、セーブとロード、バックログ、タイトル画面など）を HTML テンプレートと機能属性（`data-role` など）で定義する設計仕様。プロジェクトはテンプレートを自分のフォルダへコピーし、HTML と CSS だけで構造を編集できる。属性の付いた要素には、クリック動作、キーボード、ゲームパッド、フォーカス、読み上げをエンジンが自動付与する。JavaScript が必要な場合のみ、テンプレートと並べて置く画面 JS（下の「画面の JS」）または従来のプラグイン `screens.*` を使用する。

本設計は 0.4.0 向けのもので、確認画面（`confirm`）の試作を皮切りに、段 f1 でメニュー、操作説明、エンディング画面、選択肢、段 f2 でセーブとロード、バックログ、タイトル画面、段 f3 でコンフィグをテンプレート化した。コピー、標準との差分表示、標準へのリセットは `lim screens`、MCP ツール、Studio の「画面パーツとCSS」から行える（下の「写し出し」および [studio.md](../studio.md)）。テンプレートのチェック（`lim check` と Studio のチェック）は下の「テンプレートの検査」を参照。

呼び方について、ユーザー向け UI とドキュメントでは「テンプレート」「属性」を使用する（[wording.md](wording.md)）。

## なぜこの形か

- 従来、CSS だけで対応できない構造変更には `WebPlugin.screens.*` で TypeScript から白紙実装する必要があり、標準画面のコード（`packages/web/src/system/*.ts`）をそのままコピーして編集できなかった
- Ren'Py の `screens.rpy` やティラノスクリプトの `save.html` のように、動いている標準画面をコピーして編集する導線を用意する
- 標準画面自体をプロジェクトと同じテンプレート形式にすることで、コピー直後から同一挙動を保証し、エンジン更新時には元バージョンとの差分を提示できる

## テンプレートのファイルの形

```html
<!-- 標準の確認の画面（Liminalia 0.4.0、版 2）から写した -->
<style>
  .lm-dialog { border-radius: 0; }
</style>
<template data-part="screen" data-version="2">
<div class="lm-dialog-backdrop">
  <div class="lm-dialog" role="alertdialog">
    <h2 class="lm-sr-only" data-text="confirm.heading"></h2>
    <p class="lm-dialog-message" data-field="message"></p>
    <div class="lm-dialog-buttons">
      <button class="lm-button" data-role="cancel" data-field="no"></button>
      <button class="lm-button lm-primary" data-role="ok" data-field="yes" data-autofocus></button>
    </div>
  </div>
</div>
</template>
```

- 1 画面を 1 つの HTML フラグメントとして記述する（`<html>` や `<body>` は不要）
- 中身は `<template data-part="部品名" data-version="バージョン">` の並び。画面全体は `screen`、セーブスロットの 1 行など繰り返し要素や部分差し替え対象は別部品として定義する
- 各部品のルート要素は 1 つにする。2 つ以上の場合はエンジンが `div.lm-template` でラップする
- 要素間のインデント改行のみの空白テキストノードは読み込み時に除去する（インラインボタン間の隙間を防ぐため。`pre` と `textarea` 内は保持）
- `<template>` 外の要素は無視するが、`<style>` とコメントは保持する

### CSS の置き場所

- 標準画面のスタイルは従来どおり `default.css` に置き、テンプレート側はクラス名のみ持つ（テーマ、`ui.*`、プロジェクト CSS がそのまま機能するため）
- コピーしたテンプレートの固有スタイルは同一ファイル内の `<style>` に書ける。初回表示時に `<head>` へ注入し、変更時に差し替える。1 画面を 1 ファイルで完結させ、差分管理を単純化するため
- プロジェクト全体へ適用するスタイルは `liminalia.json` の `ui.css` に記述する。テンプレート内 `<style>` はドキュメント全体に効くため、他画面へ影響させないよう画面固有のクラス名でスコープを切る

## 属性の語彙

制作者が記述する属性は `data-*`（`lm` なし）、エンジンが設定する状態属性は `data-lm-*` とする。`data-lm-*` はエンジンが上書きするため手動記述しない。

### 操作の割り当て（`data-role`）

どの要素にも付与できる。`<button>` 以外の要素にはエンジンが `role="button"` と `tabindex="0"` を付与し、Enter と Space で実行可能にする。

| 値 | 動作 | 効果音 |
|---|---|---|
| `ok` | 確定（確認ダイアログの「はい」） | select |
| `cancel` | キャンセル（確認ダイアログの「いいえ」） | cancel |
| `close` | 画面を閉じる（Esc、右クリック、ゲームパッド B と同等） | cancel |
| `back` | 1 段階戻る（階層がなければ `close` と同等） | cancel |
| `prev-page`、`next-page`、`page` | ページやタブの切り替え | page |
| システム操作名（`save`、`load`、`backlog`、`config`、`title`、`exit` など `SYSTEM_ACTIONS`） | 該当操作を実行（メニュー、タイトル、クイックメニュー） | select |
| リスト行の操作（`pick`、`delete`、`protect`、`jump` など） | 該当行に対する操作（画面ごとに定義） | select |

- 画面ごとに有効な値を定義し、`docs/screens.md` に一覧化する。未知の値は無動作となり、開発サーバーのコンソールおよび `lim check` / Studio のチェックで警告する（`template-unknown-value`）
- 効果音は `data-sound="select|cancel|page|choice|none"` で上書きできる（`none` はホバー音も含めて無音）。標準メニューの「ゲームに戻る」は `close` だが `select`、エンディング画面の進むボタンは `none` を指定している
- 現在の環境で利用できない操作（ブラウザ版の終了など）は要素ごと除去する。操作不可状態（ロック済み選択肢など）には `data-lm-disabled` と `aria-disabled`（`<button>` なら `disabled` も）を付与する

### テキストと属性のバインド（`data-field`、`data-text`）

- `data-field="名前"`: 画面が渡す動的な値をテキストとして挿入する（確認画面では `message`、`yes`、`no`、`kind`）
- `data-text="キー"`: 標準文言（`strings.ts` の `TEXT` キー、例: `confirm.no`）を挿入する。`WebPlugin.texts` での上書きと選択言語が反映される
- どちらも未指定なら記述したテキストをそのまま表示する
- `data-attr-<属性>="名前"`: 画面の値を対象属性へ設定する（`data-attr-aria-label="spoken"`、`data-attr-src="image"` など）。値が空なら属性を削除する。`on*`、`srcdoc`、`target`、`formtarget`、`action`、`formaction`、`ping` は設定不可。URL 属性は相対パス、`data:` 画像（SVG 除く）、`blob:`、同一オリジンの絶対 URL のみ許可し、`style` はサニタイズ後に反映する
- `data-if="名前"`: 指定値が空（`undefined`、`""`、`0`、`false`）なら要素ごと除去し、内部の属性処理も行わない

### リストの展開（`data-list`、`data-item`）

```html
<ol class="lm-slot-list" data-list="slots" data-item="slot"></ol>
<template data-part="slot" data-version="1"><li class="lm-slot">…</li></template>
```

- `data-list="リスト名"` の子要素を、`data-item` で指定した部品で 1 件ずつ生成して置き換える。行内部の `data-field` と `data-role` は行データにバインドされ、ネストも可能
- `<template data-list="名前" data-item="部品">` と書くとラッパー要素を作らず直接展開する（`.choices > button` のように直接の子要素を前提とする CSS に使用。再描画用のコメントマーカーのみ残る）
- 1 つのリスト内でアイテムごとに別部品を混在させることもできる（`data-item` は既定部品）

### 設定とのバインド（`data-setting`）

コンフィグ画面専用（段 f3 で追加）。

```html
<div class="lm-config-row" data-setting="bgm">
  <span class="lm-config-label" data-text="config.bgm"></span>
  <input class="lm-range">
  <output data-field="bgm"></output>
</div>
<div class="lm-config-row" data-setting="skipUnread">
  <button class="lm-toggle" data-value="false" data-text="config.skipRead"></button>
  <button class="lm-toggle" data-value="true" data-text="config.skipAll"></button>
</div>
```

- `data-setting="設定名"` を項目の行要素に記述する（`settings.ts` の `Settings` キー、独自設定は `custom.名前`）。表示切替や並べ替えの単位が行であるため、入力要素ではなく行に付与する
- 行内の `<input>` はスライダー（`type="range"`、範囲とステップは設定定義から自動付与、独自設定は `min` / `max` / `step` を記述、既定 0〜100 刻み 1）、`data-value="値"` は選択肢（選択中に `aria-pressed="true"`、型は自動変換）、`data-toggle` はトグル（`role="switch"`、`aria-checked`、`data-lm-on`）として機能する。1 行にスライダーと選択を併用してもよい
- 環境非対応や未使用の項目はエンジンが行ごと除去する。未知の設定名は無動作で `template-unknown-value` 警告を出す

### 状態属性（`data-lm-*`）

エンジンが付与し、CSS のスタイル条件として利用する。値なし属性は該当状態のみ付与される。

| 属性 | 意味 | 付与対象 |
|---|---|---|
| `data-lm-hover`、`data-lm-focus`、`data-lm-pressed` | ホバー、フォーカス、押下中 | `data-role` 要素 |
| `data-lm-disabled` | 無効状態（`aria-disabled` 併用） | `data-role` 要素、リスト行 |
| `data-lm-selected` | タッチ初回選択状態 | `data-role` 要素 |
| `data-lm-read` | 既読（バックログ、選択肢、おまけ） | リスト行 |
| `data-lm-protected` | 保護済みセーブ | リスト行 |
| `data-lm-empty` | 空きスロット | リスト行 |
| `data-lm-current="page"` など | 現在のページ、タブ、選択値 | リスト行、タブ |
| `data-lm-new` | 新規解放項目 | リスト行 |
| `data-lm-locked` | 未解放項目（おまけ） | リスト行 |
| `data-lm-on` | オン状態のトグル（コンフィグの `data-toggle`） | トグル要素 |

画面ごとの固有状態も任意の名前で付与できる。

### その他

- `data-autofocus`: 画面を開いたときの初期フォーカス先。未指定時は画面の外枠にフォーカスする

## 属性の付いた要素に、エンジンが付けるもの

次の 2 段階で付与する。

1. **部品生成時（`template.ts` の `renderPart`）**: `data-role` 要素を `ui-parts.ts` の `button` として初期化し、`role="button"`、`tabindex`、Enter / Space 操作、ゲーム画面へのクリック伝播停止、効果音、`data-lm-hover` などの状態を付与する（`<button>` に `type` がなければ `type="button"`）
2. **画面表示時（`default.ts` の `openStandard` と `pushScreen`）**:
   - クリックとホイールのゲーム画面への伝播を止める
   - `role="dialog"`（内部に `alertdialog` / `dialog` があればそれを優先）、`aria-modal`、見出し（`.lm-screen-title`、`h1`、`h2`）があれば `aria-labelledby` を設定する
   - 外枠に `tabindex="-1"` を付けてフォーカスを移し、閉じたときに元のフォーカス先へ戻す
   - Tab / Shift+Tab のフォーカストラップ、矢印キーとゲームパッド十字キーの方向フォーカス移動、ゲームパッド A（Enter）/ B（Esc）を提供する
   - Esc、右クリック、ゲームパッド B で画面を閉じる（確認画面では「いいえ」）
   - テキスト読み上げ有効時は、キー選択したボタンのラベルを読み上げる
- 確認画面では、テンプレートに `dialog` も `alertdialog` もなければ外枠へ `alertdialog` を自動付与する

## 型から作った画面の口（コードの側）

`renderPart` と `ScreenTemplates.render` が返す `TemplateView` オブジェクトの API。

- `el`: 部品のルート要素。`autofocus`: `data-autofocus` 対象要素
- `items(リスト名)`: 生成されたリスト行のルート要素配列（メニュー項目の `data-action` 付与や選択肢の録画通知などに使用）
- `list(リスト名, 行データ配列)`: 画面表示中にリストを再構築する。内部にフォーカスがあれば同じインデックスの行へフォーカスを維持する（操作説明のタブ切替、セーブのページ切替、バックログ検索などに使用）
- `update(値)`: 部品内の `data-field` と `data-attr-*` のみ部分更新する（リスト行内や `data-if` で除去済みの要素には触れない。バックログ検索件数などで使用。コンフィグのスライダー表示値はプレビュー要素を消さないよう直接更新する）
- `data-role` ハンドラはクリックされた要素を引数で受け取る（コンフィグのタブが `data-page` を参照するため。画面 JS の `api.press` 経由では渡さない）
- 属性だけでは表現できない初期フォーカス（最初の選択可能な選択肢、前回選択スロットなど）は画面実装コード側で制御する

## 標準のテンプレートをいつ読むか

- 確認画面のテンプレートとパーサー（`template.ts`）は初期バンドル（`core`）に含める。通信断やファイル欠損、アップデート確認時に即座に表示する必要があるため
- その他の標準テンプレート（メニュー、操作説明、エンディング画面、選択肢、セーブとロード、バックログ、タイトル、コンフィグ）は遅延バンドル（`engine/lazy-screens-<キー>.js`、エントリ `system/lazy-screens.ts`）に分離し、いずれかを初めて開くときに `loadScreenTemplates` で読み込んで `ScreenTemplates.addStandard` へ登録する
- 画面構築ロジック本体（`menu-panel.ts`、`help.ts`、`ending.ts`、`choice-view.ts`、`saveload.ts`、`backlog-view.ts`、`title-view.ts`、`config.ts`）は初期バンドルに置く（別バンドル化すると圧縮効率低下で総サイズが増加したため）
  - 読み込み完了待ち: メニュー、操作説明、セーブとロード、バックログ、コンフィグは読み込み完了後に開く（二重起動は抑止）。エンディング画面、選択肢、タイトル画面も完了を待って表示する（タイトル BGM は待たずに再生）
  - 読み込み失敗時: システム画面は開かず次回再試行、エンディング画面はスキップしてタイトルへ進む、選択肢とタイトル画面は 1 秒間隔で再試行する
  - 選択肢の読み上げは描画完了を待ってから実行する（80ms 間隔、最大 2 秒待機）
- 開発サーバー（`import.meta.hot`）、Studio プレビュー、スマホ版 Studio（`studio-mobile/scripts/build.ts`）では起動時に先読みする
- 書き出し時は `packages/cli/src/strip-docs.ts` の `squeezeScreenTemplates` で要素間のインデントと改行を除去し、開発用エラー文や `ScreenTemplates.stale` も除外する
- バンドルサイズ推移（ひな形プロジェクト、gzip、`packages/cli/test/engine-bundle.test.ts`）:
  - 試作前: 初期 222.8 KB / 全体 254.6 KB
  - 段 f1 後: 初期 226.9 KB / 全体 259.6 KB（上限目安 240 KB / 260 KB → 段 f2 前に全体上限を 270 KB へ引き上げ）
  - 段 f2 後: 初期 227.4 KB / 全体 260.9 KB
  - 段 f3 後: 初期 226.7 KB / 全体 261.6 KB（コンフィグの UI 構築コード削減で初期バンドルが 0.7 KB 減少）

## 標準のテンプレートをエンジンの中にどう持つか

- `packages/screens/src/<画面>.ts` に文字列定数として定義し、`packages/screens/src/index.ts` の `STANDARD_TEMPLATES` に集約する。ランタイムでは `template.ts` の `ScreenTemplates` が標準とプロジェクトのテンプレートを部品単位でマージしてキャッシュする
- `.html?raw` を採用しない理由は、`@liminalia/web` を参照する他パッケージ（Studio、スマホ版、テスト）が Vite の型定義なしで型チェックできるようにするため
- 画面ごとのルール（有効な `data-role`、値名、必須 `data-role`、差し替えプラグインフック）は各ファイルの `<画面>_SCREEN`（`StandardScreen`）に定義し、`packages/screens/src/rules.ts` の `STANDARD_SCREENS` に並べる（チェック、コピー、`docs/screens.md` の表生成で使用し、ランタイムバンドルには含めない）

## 作品のテンプレートをどう登録し、どう読むか

```json
{ "ui": { "templates": { "confirm": "ui/screens/confirm/confirm.html" } } }
```

- `liminalia.json` の `ui.templates` に「画面 ID（`screen-catalog.ts` の `id`）→ プロジェクト相対パス」を記述する。標準の配置先は `ui/screens/<画面>/<画面>.html` だが任意のパスも指定可能（`UiConfig.templates`、`checkUi`、JSON Schema で `.html` とプロジェクト内パスを検証）
- 開発サーバーとビルド時にファイルを読み込み、`virtual:liminalia/project` の `project.templates` へ埋め込む（`player-info.ts` の `liveConfig`）。ランタイムから fetch しないことで 404 回避、CSP / オフライン互換、確認画面の即時表示を実現する
- 開発サーバーは登録ファイルを監視し、更新時に `liminalia:live-config` で配信する（次に開く画面から反映）。読み込み不可ファイルはコンソール出力し、欠損や未知の画面名は `lim check` と Studio で通知する（`template-missing`、`template-unknown-screen`）

## 写したファイルに、元の標準の版を残す形

- 標準部品はすべて `data-version="バージョン"` を持ち、クラス名や属性の追加を含めコピー元に通知したい変更があればインクリメントする
- コピー時は `data-version` をそのまま出力し、どの標準バージョン由来かの記録として保持する（制作者が編集しても書き換えない）
- プロジェクト部品のバージョンが標準より古い場合、`lim check` と Studio のチェックが `template-outdated` 警告を出し、`lim screens diff <画面>` を案内する（ランタイム側では通知しない）
- 3 方向比較で標準側の変更点のみを抽出するため、コピー時に元テンプレートの原文を `.liminalia/screens/<画面>/<部品>.<バージョン>.html` へ保存する。部品ごとにバージョンが上がるため、保存単位も部品別としている（保存がない場合はバージョン番号のみで通知）
- ファイル先頭のバージョンコメントは人間向けであり、エンジンは参照しない

## 部品一つだけを差し替える形

```html
<template data-part="slot" data-version="1">
<li class="lm-slot my-slot">…</li>
</template>
```

- 記述した部品のみ標準部品を上書きする（`mergeTemplates`）。`screen` を省略すれば画面全体は標準のまま、指定した 1 部品だけ差し替えられる
- `<style>` は標準スタイルへ追加適用される
- 部品名は公開インターフェースとして扱う。新規追加は後方互換だが、改名や削除は破壊的変更として CHANGELOG に明記する

## 今の `screens.*`（TypeScript の口）との関係

JavaScript で画面を構築したいプロジェクトや、既存プロジェクト、プラグインとの互換性のため `screens.*` は維持する。

### 優先順位

同一画面に対して上位が優先される。

1. プラグインの `WebPlugin.screens.<画面>`（タイトル画面は `WebPlugin.title`）。テーマ選択時はテーマ側の `screens.*` がプラグイン側を上書きする
2. プロジェクトのテンプレート（`ui.templates.<画面>`）を標準テンプレートへ部品単位で重ねたもの
3. 標準テンプレート

この優先順位を採る理由は 2 つある。第一に、既存プロジェクトが確認、メニュー、セーブとロード、バックログ、タイトルを `screens.*` で差し替えているため、後からテンプレートを登録しても既存のコード実装が黙って置き換わらないようにする。第二に、テーマやプラグインの画面を使っている状態でコピー操作を行っても、テーマの見た目が標準テンプレートで上書きされる事故を防ぐため。

両方存在する場合は、開発サーバーではテンプレートを読み込むが使用せず、`lim check` が `template-overridden` 警告を出す。Studio のコピー機能も事前に `screens.*` の存在を通知して確認する。テンプレートへ移行する際はプラグインやテーマから `screens.<画面>` を外す。

### テーマの `screens.*` と作品のテンプレート

- テーマの `screens.*` はコード実装のためプラグインと同列（優先順位 1）に入り、プロジェクトのテンプレートより優先される
- 将来テーマがテンプレートを持てるようにする場合（`PluginTheme.templates`）は、部品ごとに「プロジェクト → テーマ → 標準」の順で重ねる設計とする
- テーマ切り替え時は現状リロードが走る（`main.ts`）ため、テンプレートも自動的に再読み込みされる

### 部品一つだけを差し替えたテンプレートと `screens.*`

- `screens.<画面>` が画面全体をコード生成している場合、部分差し替えのテンプレートは使用されない（`template-overridden` で警告）
- 将来 `screens.*` の `api` にテンプレート部品を生成する関数（`api.render("slot", 値)` など）を追加すれば、コード実装内から部分テンプレートを利用できるようになる（API バージョン変更を伴うため今後の課題とする）

## 作品の HTML を安全に扱うこと

外部素材のコピーや貼り付けによって意図しないコードが混入するリスクに備え、ランタイムでは次のサニタイズを行う。

- 読み込み時は `<template>` の不活性フラグメント内でサニタイズしてから複製して使用し、ライブ DOM へ直接 `innerHTML` しない
- **除去する要素**: `script`、`iframe`、`frame`、`frameset`、`object`、`embed`、`applet`、`link`、`meta`、`base`、`portal`、`noscript`、および `href` を書き換える SVG の `animate` / `set`
- **除去する属性**: `on*`、`srcdoc`、`target`、`formtarget`、`action`、`formaction`、`ping`。`<a>` の `href` はページ内アンカー（`#` 始まり）のみ許可する
- **`<form>`**: 要素自体は残すが通常の送信をキャンセルし、ページ再読み込みを防ぐ（`method="dialog"` は除く。`submit` イベントは画面 JS へ届く）
- **URL 属性（`href`、`src`、`srcset`、`poster`、`data` など）**: 相対パス、`#`、`data:` 画像（SVG 除く）、`blob:` のみ許可し、`javascript:`、`http:`、`//` 始まりは属性ごと除去する
- **`style` 属性と `<style>`**: `@import` を除去し、外部 URL を参照する `url()` と `image-set()` を `none` に置換する（CSS エスケープや引用符内括弧、除去後の再結合も考慮）
- 書き出し版は CSP（`packages/cli/src/csp.ts`）でも外部読み込みとスクリプトを制限しているが、上記処理は開発サーバーや `build.csp` 無効時にも有効
- テンプレート内の画像参照は出力ページからの相対パス（`assets/images/…`）で記述する。JavaScript は画面 JS またはプラグインの `screens.*` で記述し、テンプレート内の `<script>` と `on*` は常に無効化する

## 写し出し

`lim screens` と MCP ツール（`copy_screen`、`read_screen_files`、`write_screen_file`、`diff_screen`。[mcp.md](../mcp.md)）の共通実装（`@liminalia/project/screen-copy`）。対象は `packages/screens/src/rules.ts` の `STANDARD_SCREENS` に登録された全画面。

```text
lim screens [プロジェクト] copy <画面> [--part 部品,…] [--js] [--force] [--json]
lim screens [プロジェクト] diff <画面> [--json]
lim screens [プロジェクト] reset <画面>
lim screens [プロジェクト] js <画面> [--force]
```

- `copy`: 標準テンプレートを `ui/screens/<画面>/<画面>.html`（登録済みパスがあればそこ）へコピーし、`ui.templates` に未登録なら追記する。先頭にバージョンコメントと空の `<style>` を添え、元部品の原文を `.liminalia/screens/<画面>/<部品>.<バージョン>.html` へ保存する
  - `--part`: 指定部品のみコピー（ファイル未作成ならその部品だけで新規作成、既存なら末尾へ追記）
  - `--force`: 既存ファイルや既存部品を上書き（`--part` 併用時は対象 `<template>` のみ置換）
  - `--js`: 画面 JS のひな形も同時に生成する
  - 同一画面がプラグインの `screens.*` で差し替え済みなら `template-overridden` と同じ警告を表示する
- `diff`: 部品ごとに「現在の標準 → プロジェクト版」と「コピー元の標準バージョン → 現在の標準」の unified diff を出力する（`--json` で機械可読出力）
- `reset`: `ui.templates` から対象画面を外して標準へ戻す。既存の HTML と JS は削除せず `<名前>.reset-<日時>.html`（`.js`）へリネームして退避する
- `js`: 画面 JS のひな形のみ生成する（テンプレート未コピーでも標準画面へ適用可能）
- `liminalia.json` は `JSON.stringify(…, null, 2)` で他項目と順序を維持したまま更新する

## 画面の JS

属性だけで書けない動的処理（条件付き要素追加、独自ショートカット、アニメーションなど）を、プラグインを作らずにテンプレートと同居させて記述する仕組み。

### 配置ルール

- テンプレートと同じフォルダ、同じファイル名の `.js`（例: `ui/screens/confirm/confirm.html` に対し `ui/screens/confirm/confirm.js`）。テンプレート未登録時は `ui/screens/<画面>/<画面>.js` を標準画面へ適用する
- `liminalia.json` への個別登録は不要。パス解決は `@liminalia/lang` の `screenScriptFile` に統一し、チェック、ランタイム、リセットで共有する（対象は `STANDARD_SCREENS` かつプロジェクト内パスのみ）

### 記述形式と `api`

```js
// ui/screens/confirm/confirm.js
export default function (screen, api) {
  screen.dataset.kind = String(api.values.kind);
  const key = (e) => { if (e.key === "y") api.press("ok"); };
  document.addEventListener("keydown", key);
  return () => document.removeEventListener("keydown", key); // 閉じるときに呼ぶ
}
```

- `export default` 関数は引数にルート要素（`screen`）と `api` を受け取る。DOM 挿入直後の microtask（初期フォーカス前）に実行され、返り値のクリーンアップ関数は画面終了時に 1 回だけ呼ばれる
- 画面 JS 内の例外はコンソールへ出力し、テンプレート画面自体の動作は継続する

`ScreenScriptApi`（バージョン 1、`@liminalia/web`）のメンバーは次のとおり。

| メンバー | 内容 |
|---|---|
| `version` | API バージョン（`1`） |
| `screen` | 画面 ID（`confirm` など） |
| `values` | 画面データ（`data-field` に入る値。確認画面は `message`、`yes`、`no`、`kind`） |
| `press(role)` | 対象画面で有効な `data-role` を実行（無効な値は `false`） |
| `close()` | 画面を閉じる（`close`、なければ `cancel` / `back` 相当） |
| `result(value)` | 画面の結果を返して閉じる（確認画面は `true` で「はい」、それ以外は「いいえ」） |
| `render(part, data)` | 対象画面の部品をマージ済みテンプレートから生成する（`{ fields, roles, state }`）。`fields` には `data-attr-*` と同じサニタイズが適用される |
| `text(key)` | 標準文言（`strings.ts` の `TEXT` キー、`WebPlugin.texts` と選択言語を反映） |
| `perform(action)` | システムの操作を実行する（`SYSTEM_ACTIONS` の名前、または作品の画面を開く `"screen:<名前>"`）。確認が要る操作（タイトルへ戻る、終了など）はエンジンの確認をそのまま通る。実行できない名前なら `false`。ゲーム中でなければ働かない操作（オート・スキップなどゲームの進行に関わるもの）がある点はメニューのボタンと同じ |

メンバー一覧は `@liminalia/lang` の `SCREEN_SCRIPT_API` にも定義し、チェックとブラウザテストで同期を検証する。

### セキュリティ境界

- プロジェクトフォルダ内の `.js` はプロジェクトプラグイン（`plugins: ["."]`）と同じ信頼境界で扱い、ビルドにバンドルする
- `--restricted`（`lim build`、`lim dev`、`lim studio`）や `LIMINALIA_RESTRICTED=1` ではプラグインと同様に読み込まない
- テンプレート HTML 内の `<script>` と `on*` は引き続き除去し、実行コードは明示的な `.js` ファイルに分離する

### 読み込みとライフサイクル

- 開発サーバーとビルドでは仮想モジュール `virtual:liminalia/screen-scripts`（`packages/web/screen-scripts-module.ts`）経由で import し、開発時は保存やファイル増減をリロードなしで反映する（次に開く画面から有効）。スマホ版 Studio（`@liminalia/studio-mobile`）では未対応
- ランタイムでは `system/screen-script.ts` がスクリプトを保持し、`ScreenTemplates.screen(名前, 値, 対象要素?)` が画面生成と JS 実行、`dispose()` の返却を行う。選択肢は既存レイヤー（`.choices`）へ展開するため第 3 引数に `.choices` を渡す

### チェック

`lim check`、Studio、VS Code、MCP がテンプレートチェックと併せて静的に検証する（[format.md](format.md) の「画面のテンプレート」）。

| 検出内容 | code | レベル |
|---|---|---|
| `export default` がない | `template-script-export` | 警告 |
| `api` に存在しないプロパティや、その画面で無効な `api.press` 値 | `template-script-unknown` | 警告 |

実行せずにソーステキストを解析し、引数名が `api` の場合のみプロパティ参照を検証する（コメント内は除外）。

## 部品のクラス名を保つこと

- 標準テンプレートは `screen-catalog.ts` の `classes` と `parts` にあるクラス名をすべて維持する（プロジェクト CSS、テーマ値、Studio の「画面パーツとCSS」が機能し続けるため）
- `packages/web/test/screen-templates.test.ts` が各標準テンプレートのクラス名欠損と `data-part` / `data-version` の存在を検証する

## 試作（確認の画面）

- 実装: `packages/web/src/system/template.ts`（パーサー、サニタイズ、マージ、バインダー、古い部品検出）、`packages/screens/src/confirm.ts`（標準テンプレート）、`packages/web/src/system/confirm.ts`（画面構築）、`default.ts` の `ask`（`screens.confirm` 優先）
- 段 f1 での改訂: スクリーンリーダー向け不可視見出し（`confirm.heading`）を `aria-labelledby`、確認本文を `aria-describedby` に分離した（バージョン 2。見出しのないプロジェクトテンプレートでは本文を名前に使用）
- テスト: `test/e2e/confirm-template.test.ts`、`test/e2e/screen-template-binder.test.ts`、`test/screen-templates.test.ts`、`test/e2e/screen-templates-author.test.ts`（段 f1）、`test/e2e/screen-templates-author-saves.test.ts`（段 f2）、`test/e2e/screen-templates-author-config.test.ts`（段 f3）

## 4画面の部品と属性（段 f1）

標準テンプレートは `packages/screens/src/<画面>.ts`、描画側コードは `menu-panel.ts`、`help.ts`、`ending.ts`、`choice-view.ts`（いずれも `packages/web/src/system/`）。
書き換え前と DOM 構造（クラス名、要素順、`type`、`role`、`aria-pressed`、`data-action`、`data-kind`）を一致させ、既存のテスト（`test/e2e/screens-behavior-*.test.ts`）がそのまま通ることで互換性を確認した。

### メニュー（`menu`）

| パーツ | 内容 |
|---|---|
| `screen` | `.lm-screen.lm-menu` 内の `.lm-menu-panel`（見出し `.lm-screen-title`、項目一覧 `.lm-menu-list`、「ゲームに戻る」ボタン `.lm-menu-resume`） |
| `screen-button` | 作品固有の画面（`defineScreen` の `menu`）を開くボタン 1 行 |

- 操作（`data-role`）: 各項目にはシステム操作名（`SYSTEM_ACTIONS` の `save`、`backlog`、`title` など）を指定する。クリックするとメニューを閉じて該当操作を実行する。`close` はメニューを閉じる（Esc、右クリック、ゲームパッドの START と B も同様）。`screen-button` の `open` は作品画面を開く。
- 表示順序と表示条件: テンプレートに記述した順序と項目のまま表示する。記述された操作でも現在利用できない項目（ブラウザ版の終了、ボイスのないページのボイス再生、回想中のセーブとロード、未使用のフローチャートと持ち物、プレイヤーの入力待ち画面上での読み進め操作。`menu.ts` の `menuAllows` で判定）は自動的に除去する。標準の並びにない操作（`fullscreen`、`rollback`、`rollforward`）も記述すれば動作する。
- 作品画面のボタンは `<template data-list="screens" data-item="screen-button">` の位置に展開される（標準では「タイトルへ」の前）。
- バインド値（`data-field` など）: `auto`、`skip`（`"true"` または `"false"`。標準では `data-attr-aria-pressed` に設定）、`screen-button` の `label`。
- エンジンによる自動補完: 各項目に `data-action`（操作名。既存の CSS とテストとの互換用）を付与する。中身が空の項目には標準の文言（`menu.save` など、`WebPlugin.texts` で上書きされた値を含む）を補完する（標準テンプレートではバンドルサイズ削減のため空にしている）。テキストを直接書けばそのまま表示される。最外部の要素（背景オーバーレイ）をクリックすると閉じる。
- 初期フォーカス: `data-autofocus`（標準は「ゲームに戻る」）。

### 操作説明（`help`）

| パーツ | 内容 |
|---|---|
| `screen` | `.lm-screen.lm-help` 内のヘッダー（見出し、タブ `.lm-tabs`、閉じるボタン）と本文 `.lm-help-body` |
| `tab` | タブ 1 件（`.lm-tab`） |
| `controls` | 操作一覧テーブル（`.lm-help-table`）。行は `rows` リスト |
| `row` | 操作一覧テーブルの 1 行 |
| `page` | 作品が追加したページ（`ui.help.pages`。`.lm-help-page` に画像とテキスト） |

- 操作（`data-role`）: `close`（閉じる）、`tab` の `page`（該当タブを表示）。
- バインド値: `screen` は `tabs`（作品追加ページの有無。`data-if` 用）、`tab` は `label` と `current`（`"true"` または `"false"`）、`row` は `label`、`keyboard`、`touch`、`pad`（未割り当ては「—」）、`page` は `title`、`image`（画像 URL）、`text`。
- 状態属性: 選択中のタブに `data-lm-current` を付与する。
- タブをクリックすると、タブ一覧（`tabs`）と本文（`body`。先頭タブは `controls`、それ以外は `page`）を `view.list` で再構築する。フォーカスはクリックしたタブに維持される。
- 初期フォーカス: 画面の外枠（従来と同じ）。

### エンディング画面（`ending`）

| パーツ | 内容 |
|---|---|
| `screen` | `.lm-screen.lm-ending` 内の全画面クリックボタン `.lm-ending-go`（種別 `.lm-ending-kind`、タイトル `.lm-ending-name`、区切り線 `.lm-ending-rule`、終端表記 `.lm-ending-mark`） |

- 操作（`data-role`）: `proceed` と `close`（タイトルへ進む。Enter、Space、ゲームパッドの A で選択中のボタンを押下。Esc、右クリック、ゲームパッドの B でも進む）。標準の進むボタンは従来どおり効果音を鳴らさない（`data-sound="none"`）。
- バインド値: `name`、`kind`（種別名。`data-attr-data-kind` で `data-kind` に反映し、既存の `.lm-ending[data-kind="bad"]` を維持）、`kind-label`（`title=` 指定時のみ種別ラベルを設定）、`mark`、`proceed`、`spoken`（読み上げ用テキスト）。
- 終端表記の配置クラス（`lm-ending-mark-above`、`lm-ending-mark-none`）はステージ側に付与されるため、テンプレートには記述しない。
- 初期フォーカス: `data-autofocus`（標準は進むボタン）。

### 選択肢（`choice`）

| パーツ | 内容 |
|---|---|
| `screen` | レイアウト枠。最外部要素が選択肢レイヤー（`.choices`）自体に対応。標準では制限時間バー（`.choice-timer`）と選択肢リストを含む |
| `option` | テキスト選択肢 |
| `option-image` | 画像選択肢（シナリオの `image=`。`.choice-image`） |
| `option-area` | 透明なクリック領域（`width=` と `height=` のみ指定。`.choice-area`） |

- 選択肢レイヤーはステージ上に常駐する要素（配置設定 `ui.choice.position`、チャット形式のレイアウト、作品の `screens.choice` が参照）であるため、`screen` 要素でレイヤー自体を置き換えない。表示中のみ `screen` 最外部要素のクラスと属性をレイヤーへ付与して子要素を挿入し、選択完了後に外す。
- 各選択肢は `<template data-list="options">` によってレイヤー直下に展開される（既存の `.choices > button` の CSS や配置計算をそのまま維持できる）。行ごとに使用するパーツ（画像、クリック領域、テキスト）はエンジンが選択する。
- 操作（`data-role`）: 各選択肢の `choose`（決定。効果音は `choice`）。
- バインド値: `screen` は `timer`（制限時間のミリ秒。未設定時は空になり、`data-if="timer"` のバーは非表示。バーが参照する `--choice-time` はエンジンがレイヤーへ設定）。各選択肢は `text`、`image`（画像 URL）、`index`（上からの連番、1 始まり）。
- 状態属性: 選択先が既読の選択肢に `data-lm-read`、選択不可の選択肢（`locked=` や巻き戻し時の未選択項目）に `data-lm-disabled`（`<button>` の場合は `disabled` も）を付与する。既存 CSS との互換性のため `is-read`、`is-locked` クラスも併せて付与する（`screen-catalog.ts` の `classes` にも `.is-read` を追加済み）。
- シナリオ指定の見た目（`hover=` の画像差し替え、`x=`、`y=`、`width=`、`height=`、`cursor=`、`tip=`）はエンジンがクリック要素へ反映する。
- キー操作（矢印キー、Enter、ゲームパッドの十字キーと A）、数字キー（選択可能な項目を上から数えて決定）、リプレイ録画への通知、読み上げは従来どおりエンジンが処理する（クリック要素は `data-role="choose"` があれば `<button>` 以外でも可）。
- 初期フォーカス: 最初の選択可能な選択肢（コード側で設定）。

## 3画面の部品と属性（段 f2）

標準テンプレートは `packages/screens/src/<画面>.ts`、描画側コードは `saveload.ts`、`backlog-view.ts`、`title-view.ts`（いずれも `packages/web/src/system/`）。
書き換え前と DOM 構造（クラス名、要素順、`type`、`aria-pressed`、`aria-label`、`title`）をおおむね一致させ、既存テスト（`test/e2e/screens-behavior-*.test.ts`）がそのまま通ることで互換性を確認した（バックログ検索の不具合を修正した箇所のみ、修正後の挙動へテストを更新した）。
主な変更点は次の 3 点。コピーと移動のバナー（`.lm-slot-banner`）は宛先未選択時に `hidden` で隠すのではなく DOM に配置しない。スロット番号（`.lm-slot-name`）のテキストは内部の `span` に配置する。バックログ検索で一致しなかったページは非表示にせず一覧から除外する。

### セーブとロード（`saveload`）

ゲーム中に開いたときは、画面の中でセーブとロードを切り替えられる。`data-role="mode-save"`（セーブへ）と `data-role="mode-load"`（ロードへ）のボタンを置くと働く（標準テンプレートには無い。切り替えは画面を開き直す）。今のモードの見た目は、外の要素に付く `lm-save`・`lm-load` のクラスから当てる。タイトルから開いたロード画面ではセーブへは切り替えられないので、ボタンは両方とも外れる。


| パーツ | 内容 |
|---|---|
| `screen` | `.lm-screen.lm-saveload` 内のヘッダー（見出し、ページタブ `.lm-tabs`、閉じるボタン）、コピーと移動のバナー（`banner` リスト）、スロット一覧 `.lm-slots` |
| `page` | ページタブ 1 件（`.lm-tab`） |
| `banner` | コピーまたは移動の宛先選択中に表示するバナー（`.lm-slot-banner`。案内文と「やめる」ボタン） |
| `slot` | スロット 1 行（`.lm-slot-wrap` 内に、クリック対象の `.lm-slot`（サムネイル、番号、保護アイコン、日時、章タイトルとプレイ時間、本文冒頭、メモ）とツール欄 `.lm-slot-tools`） |
| `memo` | メモ入力欄（`.lm-slot-memo-input`。メモボタン押下時にツール欄の位置へ表示） |

- セーブとロードは同一テンプレートを共有し、最外部要素へエンジンが `lm-save` または `lm-load` クラスを付与する（画面名は `save` と `load`）。
- 操作（`data-role`）: `close`（閉じる）、`page` の `page`（該当ページを表示）、`banner` の `cancel`（宛先選択を中止。効果音は従来どおり `select`）、`slot` の `pick`（セーブ、ロード、宛先選択）、`memo`、`protect`（保護の切り替え）、`copy`、`move`、`delete`。番号のないスロット（オートセーブとクイックセーブ）では `memo`、`protect`、`copy`、`move` を除去する。
- 無効化される要素: ロード時の空きスロット、宛先選択中のコピー元と保護済みスロットと番号なしスロットの `pick`、保護済みスロットの `delete`（`data-lm-disabled` と `disabled` を付与）。
- バインド値: `screen` は `heading`、`page` は `label`、`current`（`"true"` または `"false"`。`aria-pressed` 用）、`spoken`（オートセーブページの読み上げ名）、`banner` は `message`、`slot` は `name`、`date`、`chapter`、`time`、`text`、`memo`、`thumb`（サムネイル URL）、`protect`（保護ボタンのラベル）と表示判定用の `sub`、`locked`、`tools`、`memo` は `memo`、`placeholder`、`label`。
- 状態属性: タブに `data-lm-current`、スロット行に `data-lm-empty`、`data-lm-protected`、`data-lm-source`（コピー元）。既存 CSS 互換のため、`pick` 要素には `lm-empty`、`is-locked`、`is-source` クラスも付与する。
- ページ切替、保存、保護、コピー、移動、削除時は、タブ、バナー、スロット一覧を `view.list` で再構築する。一覧内にフォーカスがあれば、同じ順番の行の `pick` 要素へフォーカスを維持する。
- 初期表示ページ（セーブは前回保存スロット、ロードは最新セーブ）はコード側で決定する。初期フォーカスは画面の外枠（従来と同じ）。

### バックログ（`backlog`）

| パーツ | 内容 |
|---|---|
| `screen` | `.lm-screen.lm-backlog` 内のヘッダー（見出し、検索欄 `.lm-log-find`、閉じるボタン）と一覧 `.lm-log` |
| `entry` | 1 ページ分（`.lm-log-entry` 内にボイス再生と話者 `.lm-log-speaker`、本文 `.lm-log-text`、「ここに戻る」ボタン `.lm-log-jump`） |
| `empty` | 未読状態で一覧に表示するメッセージ（`.lm-log-empty`） |

- 操作（`data-role`）: `close`（閉じる。最下部での下方向ホイールでも閉じる）、`entry` の `voice`（ボイス再再生。ボイスなしのページでは除去）と `jump`（確認後に該当ページから再開。現在ページと戻れないページでは除去）。
- バインド値: `screen` は `search-label`（検索欄のラベルとプレースホルダー）と `count`（一致件数。未検索時は空）、`entry` は `name`（話者名。地の文は空、選択済み選択肢は「選択肢」）、`text`、`voice-label`、`jump-title`。
- `data-field="text"` の要素には、エンジンがルビ、太字、色、改行、画像を含む本文と、キャラクター別の台詞スタイル（`cast.json` の `text`）を流し込む。`data-field="name"` には話者カラーを設定する。
- 検索欄は `data-input="search"` を付けた `<input>`。入力のたびに話者または本文が一致するページだけで一覧（`entries`）を再構築し、件数を `view.update` で更新する。入力中の Esc は検索語をクリアするだけにとどめる。
- 状態属性: 各行に `data-lm-choice`（選択済み選択肢）、`data-lm-narration`（地の文）、`data-lm-hit`（検索一致）。既存 CSS 互換のため `lm-log-choice`、`lm-narration`、`is-hit` クラスも付与する。
- 一覧要素（`data-list="entries"`）は表示時に最下部へスクロールする。初期フォーカスは `data-autofocus`（標準は一覧）。

### タイトル画面（`title`）

| パーツ | 内容 |
|---|---|
| `screen` | `.lm-title` 内のタイトルテキスト（`.lm-title-name`）またはロゴ（`.lm-title-logo`）と、メニュー項目一覧 `.lm-title-menu` |

- 操作（`data-role`）: `start`（はじめから）、`load`（つづきから。`ui.title.resume` が有効なら最新セーブから再開）、`resume`（ロード画面を開かず最新セーブから再開。セーブがなければ除去。`load` と並べれば「つづきから」と「データロード」の両方を置ける）、`extra`、`flowchart`、`config`、`help`（操作説明）、`exit`。クリック時に `ui.systemVoice.actions` の該当システムボイスを再生する。
- 章ボタン: `data-role="jump:<ファイル>"`（または `<ファイル>#<ラベル>`）のボタンは新しいプレイをその位置から始める。`data-if` と `data-field` には全セーブ共通の変数を `system.<名前>` で書ける（真偽は 1・0 で渡る）ので、`data-if="system.endchap1"` のような開放条件と組み合わせられる。タイトルは開くたびに作り直すため、変数の変化は次に開いたときに効く。
- 表示順序と表示条件: テンプレートの記述順どおりに表示する。現在利用できない項目（おまけのない作品の `extra`、非表示のフローチャート、`ui.help.title` 未設定の操作説明、ブラウザ版の `exit`）は除去する。セーブデータがないときの `load` は無効化する（`data-lm-disabled` と `disabled`）。
- バインド値: `name`（作品タイトル。現在の表示言語の翻訳）、`logo`（`ui.title.logo` の画像 URL）、`heading`（タイトルテキストを表示するか。ロゴがある場合と `ui.title.showName` が偽の場合は非表示）。
- 背景（`ui.title.background` と `ui.backgroundFocus`）と BGM（`ui.title.bgm`）は従来どおりエンジンが最外部要素とステージへ適用する。`ui.title.variants` によるタイトル切り替えも同様。
- タイトル画面は画面スタック（`pushScreen`）に積まない。表示時は初期選択を置かず、矢印キーとゲームパッドの十字キーで項目を選ぶ（従来と同じ）。画面 JS はタイトル画面を取り外すとき（再構築時を含む）に `dispose` を呼ぶ。
- プラグインの `WebPlugin.title`（テーマの `title` を含む）が定義されている場合はそちらを優先する（従来と同じ）。

## コンフィグの部品と属性（段 f3）

標準テンプレートは `packages/screens/src/config.ts`、描画側コードは `packages/web/src/system/config.ts`。
書き換え前と DOM 構造（クラス名、要素順、`type`、`aria-pressed`、`aria-label`、`hidden`）を一致させ、既存テスト（`test/e2e/screens-behavior-config.test.ts`）および項目別テスト（`settings-extra`、`settings-display`、`volume`、`controls`、`config-window`、`desktop-shell` など）がそのまま通ることで互換性を確認した。
唯一の変更点は、キーとゲームパッドの割り当て変更ボタンが他のボタンと同じくクリック効果音を鳴らし、初期状態から `aria-pressed="false"` を持つこと。

| パーツ | 内容 |
|---|---|
| `screen` | `.lm-screen.lm-config` 内のヘッダー（見出し、タブ `.lm-tabs`、閉じるボタン）、タブ別項目一覧 `.lm-config-rows`（テキスト、画面、サウンド、操作）、プレビュー `.lm-preview`、フッター `.lm-config-footer` |
| `option` | 動的に数が変わる選択肢 1 件（`.lm-toggle`）。言語（`languages`）、ウィンドウサイズ（`sizes`）、システムボイス（`voices`） |
| `speaker` | 話者別ボイス音量の 1 行（`.lm-config-row` 内に名前、スライダー、値）。リスト `speakers` |
| `binding` | キーまたはゲームパッド割り当ての 1 行（操作名、現在の割り当て `.lm-config-keys`、「変更」ボタン）。リスト `keys`（キーボード）と `buttons`（ゲームパッド） |

- 各設定行は `data-setting` で設定項目と紐づける（前節「設定と結ぶ」を参照）。標準テンプレートの項目一覧は以下のとおり。
  - テキストタブ: `textSpeed`、`autoWait`、`skipUnread`、`skipSpeed`、`autoAfterChoice`、`skipAfterChoice`、`choiceTimer`、`language`
  - 画面タブ: `windowOpacity`、`textScale`、`font`、`reduceShake`、`reduceFlash`、`readColor`、`lineSpacing`、`textEdge`、`selfVoicing`、`highContrast`、`contentFilter`、`fullscreen`、`colorVision`、`captions`、`confirm`、`hideCursor`、`analytics`、`windowScale`
  - サウンドタブ: `master`、`mute`、`bgm`、`se`、`voice`、話者別ボイス音量、`voiceStopOnPage`、`duckBgm`、`systemVoice`、`whenHidden`、`whenUnfocused`
  - 操作タブ: `padStyle`
- 特殊な扱いになる項目: `readColor` は `on` と `off` で選択する（プレイヤー未設定時は作品の `ui.text.readColor` 設定有無に従う）。`analytics` は設定値ではなく端末側に別途保存する統計送信フラグを操作する。`windowScale` を選ぶとフルスクリーンを解除する。`language`、`windowScale`、`systemVoice` の選択肢は各リストの行として展開する。
- エンジンが行ごと除去する項目: `language`（対応言語が 1 つのみ）、`fullscreen`（フルスクリーン非対応環境）、`windowScale`（デスクトップ版以外、または選択肢が 1 つのみ）、`analytics`（`build.analytics` 未設定）、`contentFilter`（作品未使用、またはエディション設定で固定）、`systemVoice`（作品未使用）、`whenHidden` と `whenUnfocused`（デスクトップ版以外）。
- タブ切り替え: `data-role="page"` と `data-page="名前"` を持つボタンをクリックすると、`data-page` にその名前を含む要素のみ表示し（他は `hidden`）、ボタンへ `aria-pressed` と `data-lm-current` を付与する。`data-page` には空白区切りで複数指定できる（標準プレビューは `text screen`）。タブボタンがなければ全要素を表示する。再表示時は前回開いていたタブ（なければ先頭）を復元する。タブ名は作品側で自由に構成できる（統合や追加が可能）。
- 操作（`data-role`）: `close`（閉じる。Esc、右クリック、ゲームパッドの B も同様）、`page`（タブ切り替え）、`reset`（初期設定へ戻す。作品独自設定は作品の初期値定義がある項目のみ戻す）、`export` と `import`（セーブデータの書き出しと読み込み。非対応環境では除去）、`reset-controls`（キーとパッドの割り当てを初期化）、`binding` の `change`（次に入力されたキーやボタンを割り当て。待機中の行を再クリックすると中止）。
- バインド値: `screen` は各スライダーの現在値テキスト（`textSpeed`、`autoWait`、`windowOpacity`、`textScale`、`master`、`bgm`、`se`、`voice` を該当の `data-field` 要素へ出力）、`filter-label`（表現フィルターのラベル。作品の `ui.contentFilter.label`）、`preview`（プレビュー文。エンジンが中身を注入）、`controls`（キーとパッド割り当ての表示有無。`data-if` 用）。`option` は `label` と `lang`（言語のみ）、`speaker` は `label`（スライダーの読み上げ名にも使用）と `volume`、`binding` は `label`、`keys`、`waiting`（待機中は `"true"`。標準は `aria-pressed` に設定）。
- スライダーの読み上げ名（`aria-label`）はエンジンが標準の設定名を自動付与する（`<input>` に `aria-label` を明記すればそちらを優先）。
- 状態属性: タブに `data-lm-current`、トグルに `data-lm-on`、選択ボタンに `aria-pressed`。
- キーとパッドの割り当て待機開始、割り当て確定、中止時は、`keys` と `buttons` の一覧を `view.list` で再構築する。フォーカスは同じ順番の行の「変更」ボタンに維持される。
- コンフィグ画面外で変更された設定（M キーによるミュートなど）は、開いたままの画面にも即時反映する。
- 初期フォーカス: 画面の外枠（従来と同じ）。

## テンプレートの検査

`lim check`、制作画面のチェック、VS Code 拡張、MCP の `check` と `check_text` は、共通のロジックでプロジェクトの `ui.templates` を検証する（`@liminalia/sdk` の `projectDiagnostics`。診断コード一覧は [format.md](format.md) の「画面のテンプレート」を参照）。

| 診断内容 | code | 重大度 | 報告箇所 |
|---|---|---|---|
| 登録したファイルが存在しない、または読み込めない | `template-missing` | エラー | `liminalia.json` の `ui.templates` の該当画面行 |
| テンプレート非対応の画面名 | `template-unknown-screen` | 警告 | 同じ |
| 同一画面をプラグインの `screens.*` が差し替えている | `template-overridden` | 警告 | 同じ |
| 未知のパーツ名、`data-part` のない `<template>`、パーツも `<style>` もないファイル | `template-unknown-part` | 警告 | 該当 `<template>` 行（ファイル全体なら 1 行目） |
| 対象画面で無効な `data-role`、`data-field`、`data-text`、`data-setting` | `template-unknown-value` | 警告 | 該当要素の行 |
| 対象画面で必須の `data-role` が欠けている | `template-missing-role` | エラー | パーツ `screen` の行 |
| `data-list` に `data-item` がない、または `data-item` のパーツが存在しない | `template-list-item` | エラー | 該当要素の行 |
| ランタイム側で除去される記述（「作品の HTML を安全に扱うこと」の一覧） | `template-unsafe` | 警告 | 該当要素または `<style>` 内の該当行 |
| コピー元のバージョンが標準より古い、またはバージョン記載がない | `template-outdated` | 警告 | 該当 `<template>` の行 |

- 画面ごとの検証ルールは検査コード側にハードコードしない。各標準テンプレートの定義元（`packages/screens/src/<画面>.ts`）が `StandardScreen`（`@liminalia/lang`）として保持し、`packages/screens/src/rules.ts` の `STANDARD_SCREENS` に登録する。定義項目は有効な `data-role`（`roles`）、`data-field` 名（`fields`）、必須の `data-role`（`required`。グループごとにいずれか 1 つを満たせばよい）、その画面を差し替えるプラグインフック（`replacedBy`。`screens.confirm`、`system` など）、設定項目名（`settings`。コンフィグのみ。`custom.` 接頭辞は常に許可）。パーツ名とバージョンは標準テンプレートのソーステキストから抽出する。新しい画面をテンプレート化した際は、ルールを定義して登録するだけで検査が有効になる。
- `data-text` に指定できるキーは、標準文言（`strings.ts` の `TEXT`）に含まれる文字列キーすべて。
- 必須の `data-role` は、作品テンプレートのパーツを標準パーツへ重ねた最終構成に対して判定する（一部パーツだけを上書きしたテンプレートでは、残りを標準パーツ側で補って判定する）。
- 検査は DOM を使わずソーステキストの静的解析で行う（`@liminalia/lang` の `screen-templates.ts`）。解析仕様はランタイム側に合わせる（最外部の `<template data-part>` をパーツとして扱い、サニタイズ対象リストも共有する）。
- 検証ルールは描画側（`@liminalia/web/screen-rules`）に置き、`@liminalia/lang` と `@liminalia/sdk` からは直接参照しない。`lim check` と VS Code 拡張は自ら読み込んで渡し、制作画面では開発サーバー側（`web` の `vite.config.ts`、スマホ版の Service Worker、`lim mcp`）が `setScreenTemplateRules` で注入する（標準画面一覧の `setScreenTable` と同じ構成）。
- プラグインによる画面差し替えの検出は、プラグインの `./web` のソーステキストを静的に解析する（`@liminalia/project/screen-templates` の `pluginScreens`。描画側コードは Node.js 上で実行できないため）。判定条件はランタイム側の `replacedScreens`（`ui-probe.ts`）と揃え、`name` と `WebPlugin` 固有プロパティのみを持つオブジェクトの `system`、`title`、`screens`、および `ui.system.preset` で選択したテーマの `screens` と `title` を対象とする。別変数に退避した `screens` の中身など静的に追えないものは誤警告を避けるため報告しない。

## 残りの画面を書き直すときに気をつけること（試作で分かったこと）

- 画面ルール（`StandardScreen`）を `packages/screens/src/<画面>.ts` に記述し、`packages/screens/src/rules.ts` に登録する（前節「テンプレートの検査」を参照）。メニューやタイトル画面の `roles` にはシステム操作名（`SYSTEM_ACTIONS`）を含める。
- 書き換え前に既存挙動（DOM 構造、クラス名、キー操作、フォーカス、読み上げ、実行結果、閉じ方）のテストを追加し、書き換え後もそのまま通ることで互換性を検証する。確認画面ではテンプレート化後も DOM 構造（クラス名、ボタン順、`type`、`role`）が完全に一致した。
- インデント用の空白は除去されるため、テンプレートは読みやすくインデントしてよい。要素間の意味のある空白（`<b>名前</b> <a>…</a>` の間など）は保持される。
- 初期フォーカスは `data-autofocus` で指定する。動的に決まるフォーカス（保存位置、現在ページ、前回選択スロットなど）は属性で表現できないため、画面側のコードで制御する（段 f1 の選択肢では「最初の選択可能な選択肢」をコード側で設定した）。
- 表示中に内容が変わる画面では `view.list` で一覧を再構築する（段 f1 で導入。操作説明のタブ、セーブとロードのページ、バックログの検索）。値だけを更新する場合は `view.update(値)` を使う（段 f2 で導入。バックログ検索の件数表示）。再構築時はフォーカスと読み上げ位置の維持に注意する。
- 段 f2 での知見: リスト行の内部をエンジンが動的に組み立てる箇所（バックログ本文のルビ、色、画像など）は、`data-field` 要素の中身をコード側で差し替える（作品側は要素の配置とスタイルを決め、中身はエンジンが流し込む）。テンプレート検査も `data-field` 名で検証できるため新属性を増やさずに済む。入力欄（バックログ検索など）に `data-role` を付けるとクリックボタン扱いになるため、`data-input` でマークして画面側コードで監視する。
- 段 f1 での知見: 既存要素（選択肢レイヤー）の内部へ展開する画面では、テンプレート最外部のクラスと属性をレイヤーへ重ねる方式にした。直接の子要素を前提とした既存 CSS（`.choices > button`）を保つには `<template data-list>` を使う。既存属性（`data-kind`、`data-action`、`aria-pressed`）は `data-attr-*` またはコード側で同等に付与する。
- 段 f3 での知見: コンフィグのスライダー、トグル、選択ボタンは `data-role` とは別の属性（`data-setting`）で扱い、値とのバインドは既存の UI 部品（`ui-parts.ts` の `slider`、`toggle`、`choice`）を呼び出した。表示制御や並び替えの単位が行であるため、`data-setting` は入力要素ではなく行要素に付与し、行内のコントロールは要素種別（`<input>`）と属性（`data-value`、`data-toggle`）で判別する。タブのようにクリック対象ごとに挙動が変わる操作は、`data-role` ハンドラへクリック要素を渡し、ボタンの属性（`data-page`）を読み取る。
- 画面見出しに `.lm-screen-title` または `h1`、`h2` を付けておけば、`pushScreen` が自動検出して `aria-labelledby` を設定する。
- 効果音は `data-role` の値で自動決定される（戻る系は `cancel`、ページ切替は `page`、選択肢の `choose` は `choice`、その他は `select`）。既存画面で別の効果音を使う箇所は `data-sound` で合わせる（段 f1 のメニューの「ゲームに戻る」、エンディング画面など）。
- 画面ごとにバンドルサイズ増加量を計測する（前節「標準のテンプレートをいつ読むか」を参照）。全体上限までの余裕が少ないため、次の画面に着手する前に上限値を見直す。
- メニューとタイトル画面の操作は、`data-role` にシステム操作名（`SYSTEM_ACTIONS` と同一）を書けば動作するようにする。コンフィグによる非表示や体験版での制限は、エンジンが `data-lm-disabled` または `hidden` で制御する。
- 作品テンプレートで誤ったパーツ名（標準に存在しないパーツ）を指定した場合、ランタイム側では黙って無視される。検出は `lim check` と制作画面のチェック（`template-unknown-part`）が担う。

## まだ作っていないもの

- テンプレート非対応の標準画面（おまけ、フローチャート、持ち物、注意書きなど）の書き換え。0.4.0 では対象外。
- テーマ側のテンプレート指定（`PluginTheme.templates`）と、プラグインの `screens.*` の `api` からテンプレートパーツを生成する API（画面 JS の `api.render` は先行実装済み）。
- スマホ版の制作画面での画面 JS の読み込み。
