---
title: AI と作る流れの実例
category: ai
order: 2
summary: MCP でプロジェクトを作成し、シーンを追加して動作を確認する実例
---

AI アシスタントとゲームを作るとき、どのツールをどの順番で使うのかを実例で紹介します。次の依頼を想定して、MCP サーバー（`lim mcp`）を実行しました。

> 見本の物語が入ったプロジェクトを『星を待つ丘』という題で作って。物語の最初に、主人公が朝のラジオで流星群の知らせを聞く短いシーンを足して、構文チェックとスクリーンショットで確認して。

ツールは AI の代わりに Node.js スクリプトから呼び出し、シナリオは人が書いています。出力は実際のもので、長い箇所は「…」で省略し、ホームフォルダは `~` で表記します。

## 呼び出した順

| 順 | ツール | 内容 |
|---|---|---|
| 1 | `create_project` | 見本の物語が入ったプロジェクトを作成した |
| 2 | `scenario_guide` | シナリオの書き方ガイドを読み込んだ |
| 3 | `check_text` | 保存前に構文チェックを行い、立ち絵に存在しない差分のエラーを検出した |
| 4 | `list_files` | 素材一覧から利用可能な差分を確認した |
| 5 | `write_scenario` | 差分を修正したシーンを書き込んだ。プロジェクト全体のチェック結果も返った |
| 6 | `update_settings` | 「はじめから」の開始位置を追加したシーンに変更した |
| 7 | `check` | プロジェクト全体をチェックした |
| 8 | `screenshot` | 2 枚撮影し、画面の表示を確認した |
| 9 | `story_map` | シーンのつながりを確認した |

## つないだときの案内

接続すると、MCP サーバーは `initialize` の応答でツールの使い方を案内します。上の表は、その案内に沿って実行した順番です。

<details>
<summary>サーバーが返した案内の全文</summary>

> Liminalia はビジュアルノベルのエンジン。シナリオ（.lim）を初めて書く前に scenario_guide で書き方の手引き（台詞、ラベル、ルビ、選択肢、@if、式の関数）を読む。プロジェクトは create_project で作成し、シナリオは read_scenario で読んで（hash も返る）、write_scenario（丸ごと。すでにあるシナリオは baseHash に読んだ hash）か edit_scenario（一部の行）で書く。読んだあとで Studio などで編集されていたら書かずに今の中身を返すので、合わせ直して書く。書くとエラーが増えるなら書かずに増えるエラーを返すので、直して書き直す（restore_scenario で前のバージョンに戻せる）。書く前に check_text、書いたら check でチェックし、trace で流れ、screenshot で見た目を確認する。コマンドの書き方は command_reference で調べる（query にやりたいことを入れる）。人が手で直すときは open_studio で Studio を開く。

</details>

続く `tools/list` では、26 個のツール一覧が返りました。

## プロジェクトを作る

```json
{
  "name": "create_project",
  "arguments": { "name": "hoshi", "title": "星を待つ丘" }
}
```

```text
Liminalia/hoshi に「星を待つ丘」（id: hoshi）を作成しました

  Studio:       lim studio Liminalia/hoshi（Liminalia Studio では「プロジェクトを開く」でこのフォルダを開きます）
  テストプレイ: lim dev Liminalia/hoshi
  チェック:     lim check Liminalia/hoshi
  書き出し:     lim build Liminalia/hoshi browser

プロジェクトのフォルダ: ~/Liminalia/hoshi
```

`--root` を渡さずに MCP サーバーを起動したため、`~/Liminalia` 内に作成されました。見本の物語（`scenario/start.lim` と `scenario/epilogue.lim`）と、背景、立ち絵、BGM、効果音が入っています。

## 書き方ガイドを読む

`scenario_guide` はパラメータなしで呼び出します。返ってきたのは 7,233 文字の Markdown で、見出しは次のとおりです。

行の種類、台詞、ラベルとジャンプ先、本文の中の書き方、コマンドの書き方、立ち絵、ボイス、条件分岐（@if）、選択肢（@choice）、変数と式、マクロ（@define、@use）、書いたあとの確かめ、式の関数

同じガイドは、このサイトの [/llms-full.txt](/llms-full.txt) でも参照できます。

## 書く前にチェックする

`check_text` は、シナリオをファイルに保存せずにチェックします。ここでは 7 行目の立ち絵差分に、プロジェクトに存在しない `sleepy` を意図的に指定して渡しました。

```json
{
  "name": "check_text",
  "arguments": {
    "project": "hoshi",
    "file": "prologue",
    "text": "…（7 行目が @chara アカリ sleepy at=center time=400ms）…"
  }
}
```

```json
{
  "file": "prologue",
  "errors": 1,
  "warnings": 0,
  "diagnostics": [
    {
      "severity": "error",
      "code": "unknown-variant",
      "message": "アカリ の default に差分 sleepy はありません",
      "file": "prologue",
      "line": 7,
      "column": 12
    }
  ]
}
```

エラーにはファイル名、行番号、桁番号が付きます。`list_files` でプロジェクトの素材一覧を確認すると、アカリの差分は `normal`、`smile`、`surprised` の 3 つだと分かります。

```text
プロジェクト: ~/Liminalia/hoshi

# シナリオ
scenario/epilogue.lim
scenario/start.lim

# 素材
assets/backgrounds/hill_dusk.webp
assets/backgrounds/hill_morning.webp
assets/backgrounds/hill_night.webp
assets/bgm/quiet_night.wav
assets/characters/akari/normal.webp
assets/characters/akari/smile.webp
assets/characters/akari/surprised.webp
…

# キャスト
アカリ、ソウ
```

## シナリオを書く

7 行目の差分を `normal` に修正し、`write_scenario` で `scenario/prologue.lim` を作成しました。渡したシナリオは次のとおりです。

```
// その日の朝。丘の上で流星群の知らせを聞き、夜にまた来ると決める。

# prologue
@bg hill_morning.webp
@window show time=300ms
　丘のふもとの町は、まだ朝の{r 靄|もや}の中にあった。
@chara アカリ normal at=center time=400ms
アカリ「ふあ……。早く起きすぎたかな」
@se radio.wav
　鞄の中で、つけっぱなしのラジオが鳴った。
ラジオ「――今夜は、百年に一度の{r 流星群|りゅうせいぐん}が見られる見込みです」
@chara アカリ surprised
アカリ「百年に一度……？」
　振り向くと、古い天文台の丸い屋根が、朝日を受けて光っていた。
@chara アカリ smile
アカリ「決めた。今夜は、ここで見よう」
@chara-hide アカリ time=300ms
@jump start
```

```text
scenario/prologue.lim を保存しました（hash: 876eb5763237d787）。

# チェック
3 ファイル、エラー 0 件、警告 0 件
```

`write_scenario` は保存後にプロジェクト全体をチェックし、その結果も返します。新規ファイルのため `baseHash` は渡していません。既存ファイルを書き換える場合は、`read_scenario` で取得した `hash` を `baseHash` に渡します。読み込み後に Studio などで編集されていた場合は、上書きせず現在の内容を返します。

## 「はじめから」の位置を変える

タイトル画面の「はじめから」で追加したシーンから始まるよう、`update_settings` で `liminalia.json` の `entry` を変更しました。

```json
{
  "name": "update_settings",
  "arguments": { "project": "hoshi", "settings": { "entry": "prologue" } }
}
```

```text
設定を書きました（hash: 4e053d4464b321c5）。
Studio を開いていれば、起動し直すと効きます。
```

`check` でプロジェクト全体を再度チェックしました。

```text
3 ファイル、エラー 0 件、警告 0 件
```

## スクリーンショットで確認する

`screenshot` は、指定した位置から進めた画面を画像で返します。`skip` は進めるページ数です。ここでは Studio でプロジェクトを開いていなかったため、ヘッドレスの Chromium で撮影されています。

```json
{
  "name": "screenshot",
  "arguments": { "project": "hoshi", "start": "prologue", "skip": 4 }
}
```

![朝焼けの丘に古い天文台が建ち、肩掛けの鞄を下げたアカリが中央に立つゲームの画面。メッセージウィンドウの話者は「ラジオ」で、「今夜は、百年に一度の流星群が見られる見込みです」の流星群に「りゅうせいぐん」のルビ](/shots/ai-flow-radio.webp)

```text
撮影: /var/folders/…/liminalia-mcp-zLlYeV/shot.png（prologue:11）
```

画像と一緒に、撮影した行（`prologue.lim` の 11 行目）が返ります。話者名とルビが表示されていることを画像で確認できます。

`skip` を 7 にすると、このシーンの最後の台詞が表示されます。立ち絵は `@chara アカリ smile` で切り替えた笑顔の差分です。

![同じ丘と天文台の前で、笑顔のアカリが「決めた。今夜は、ここで見よう」と話すゲームの画面](/shots/ai-flow-decide.webp)

## シーンのつながりを見る

`story_map` は、Studio のフローチャートと同じシーンのつながりをテキストで返します。

```text
はじめから: prologue#prologue

# シーン
epilogue#dawn（epilogue.lim 3〜26 行、7 ページ、ファイルの終わり） 気がつくと、空の端が白みはじめていた。
prologue#prologue（prologue.lim 3〜19 行、7 ページ） 丘のふもとの町は、まだ朝の靄の中にあった。
start#start（start.lim 15〜42 行、13 ページ） 坂をのぼりきった先に、小さな天文台がある。
…（start のシーンがあと 10 個）

# つながり
prologue#prologue → start#start（@jump、18 行）
start#start → start#night（次へ、42 行）
…
start#ending → epilogue#dawn（@jump、153 行）
```

追加した `prologue` シーンが「はじめから」の開始位置になり、`@jump` で見本の物語の `start` につながっています。

## 自分のアシスタントで試す

同じ流れを試すには、[AI アシスタントをつなぐ](/howto/ai-connect/)の手順で登録したうえで、上記の依頼を送ります。シナリオは、アシスタントがガイドを参照して記述します。ツールの一覧と詳細な仕様は、[AI アシスタントから使う（MCP）](/docs/mcp/)にあります。
