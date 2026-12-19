---
title: Steam に上げる
category: release
order: 5
summary: Steam で配信する版を書き出し、必要に応じて実績や DLC の連携を追加する
---

Steam で販売する作品は、ゲーム内で Steam に接続しなくても配信できます。`lim publish steam` でアップロードに必要な設定ファイル（VDF）を作成し、SteamCMD を使って送信します。

## App ID と実績を決める

1. 画面左上のプロジェクトボタンをクリックし、右上の「書き出し」を選びます。
2. 「Steam」までスクロールし、「App ID」に Steamworks の App ID を入力します。
3. 販売とクラウドセーブだけなら、「ゲーム内で Steam の実績や DLC を使う」をオフにします。Steam 以外に配布する版は書き出し時に「Steam 向けにしない」を選択します。

## 実績や DLC を使う場合

Steam パートナーは「ゲーム内で Steam の実績や DLC を使う」をオンにして、書き出し画面の「Steam 連携」から「この端末に追加」を選びます。コマンドでは `lim plugin install steam` です。npm から steamworks.js を取得してこの端末に保存します。Steamworks のライブラリは [Valve の配布条件](https://partner.steamgames.com/doc/sdk/api?l=japanese) とご自身の契約を確認してから配布してください。

ゲーム側の実績名が Steamworks の実績 API 名と異なる場合は「実績の名前」で対応付けます。進捗を数える実績には「数える実績の統計」で Steamworks の統計 API 名を指定します。

![Steam の実績の設定](/shots/h-steam-settings.webp)

下の例は配信のみの設定です。ゲーム内連携を使うときは `integration` を `true` にします。以前の作品でこの項目がない場合もゲーム内連携が有効なため、最初の書き出し前にこの端末へ追加してください。

## デポを書く

Steamworks の「SteamPipe」にある「デポ」で OS ごとにデポを作成し、その ID を `liminalia.json` の `build.steam.depots` に記述します。記述した OS のみがアップロード対象になります。

```json
"build": {
  "steam": { "appId": 1234560, "integration": false, "depots": { "windows": 1234561, "mac": 1234562, "linux": 1234563 } }
}
```

## クラウドセーブ（Auto-Cloud）を設定する

Steamworks の「Steam Cloud」で Auto-Cloud を設定するときは、パターンを `*.json` にし、OS ごとのルートとサブディレクトリを次のように指定します（既定の保存先の場合）。

| OS | ルート | サブディレクトリ |
|---|---|---|
| Windows | `WinAppDataRoaming` | `<タイトル>/saves` |
| Mac | `Mac Application Support` | `<タイトル>/saves` |
| Linux | `LinuxHome` | `.config/<タイトル>/saves` |

デスクトップ版は書き込みごとに直前の正常なファイルを `.bak` として保持し、破損時は起動時に自動で復旧します。また、既読と解放記録（CG、回想、音楽室、図鑑、エンディング、実績の進捗など）は端末別の `*.json` にも書き出して起動時と保存時に統合するため、PC と Steam Deck など複数の端末で交互に遊んでも進捗が古い状態へ巻き戻りません。

## 書き出して上げる

```bash
lim build mac,windows,linux
lim publish steam --dry-run
```

`--dry-run` を付けると、アップロードせずに VDF を生成し、実行予定のコマンドを表示します。内容を確認してからアカウント名を指定してアップロードします。

![lim publish steam --dry-run の出力。作った VDF と、上げるフォルダが並ぶ](/shots/h-steam-dry-run.webp)

```bash
lim publish steam --login my_steam_builder
```

パスワードと Steam Guard のコードは steamcmd が尋ねます。lim はパスワードを受け取りません。ビルドを上げる専用のアカウントを作り、「ビルドの編集」の権限だけを与えておくと安全です。

| オプション | 内容 |
|---|---|
| `--branch beta` | アップロード後にそのブランチで公開する（省略時は公開しない） |
| `--desc "1.2.0"` | ビルドの説明 |
| `--build windows=フォルダ` | アップロードする書き出しを指定する（省略時は最新の書き出し） |
| `--preview` | アップロードせず、対象ファイルの一覧のみを作成する |

steamcmd は Steamworks SDK の `tools/ContentBuilder` にあります。見つからないときは、`lim doctor --target steam` でインストール方法を確認します。
