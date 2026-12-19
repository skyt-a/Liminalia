---
title: 画像を重ねて表示する
category: stage
order: 7
summary: 写真や図を背景の上に重ねて表示、消去し、一枚絵のイベント CG を表示する
---

`@image` を使うと、背景や立ち絵の上に写真、地図、手紙などの画像を重ねて表示できます。重ねた画像は `@free-image` で消去するまで残ります。画面全体に表示する一枚絵（イベント CG）には `@bg` を使います。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

## 画像を重ねて表示する

ここでは、「素材」画面の「画像」に追加しておいた写真（`photo.png`）を、図書室の背景の上に表示します。

表示したい位置（ここでは「本の間から、一枚の写真がすべり落ちた。」の後ろ）に `@image` を書き、画像ファイル、素材のフォルダ `folder=images`、消去時に使う識別名 `name=photo`、左上の座標 `x=404` と `y=120`（px）、表示時間 `time=500ms` を指定します。入力すると画像の候補が表示され、コマンド行にカーソルを置けば右側のパネルからも選べます。

```
@image photo.png folder=images name=photo x=404 y=120 time=500ms
```

次の本文で、写真が図書室の上に重なって表示されます。

[![図書室の背景に写真が浮かび上がる](/video/howto/image-show.webp)](/video/howto/image-show.mp4)

| パラメータ | 内容 |
|---|---|
| folder | 画像を格納した素材フォルダ（characters は立ち絵、images は画像、backgrounds は背景。既定値は characters） |
| x、y | 画像左上の座標（px） |
| width、height | 幅と高さ（px。省略時は元画像のサイズ） |
| layer | 配置先レイヤー（fg0、fg1、fg2。既定値は fg1） |
| zindex | 同一レイヤー内での重なり順 |
| flip | 左右反転 |

## 重ねた画像を消去する

消去したい位置（ここでは「朝の丘を写した、古い写真だった。」の後ろ）に `@free-image` を書き、配置先のレイヤー（ここでは既定値の `fg1`）と識別名 `name=photo` を指定します。`time=500ms` を付けると 0.5 秒かけてフェードアウトします。

```
@free-image fg1 name=photo time=500ms
```

[![写真が消え、図書室の背景だけが残る](/video/howto/image-free.webp)](/video/howto/image-free.mp4)

`name` を省略すると、そのレイヤーに配置した画像をすべて消去します。

## 一枚絵のイベント CG を表示する

画面全体に表示する一枚絵は、背景と同じ仕組みで扱います。

1. 「素材」画面の「背景」に一枚絵を追加します。ここでは `stills` フォルダに入れた `stills/morning_akari.png` を使います。
2. 表示したい位置（ここでは「写真を本に戻して、目を閉じた。」の後ろ）に `@bg stills/morning_akari.png time=1s` を書きます。

![一枚絵を出したところ](/shots/h-image-cg-game.webp)

立ち絵を表示している場合は、一枚絵の前に立ち絵を消去しておきます（暗転して立ち絵を消し、一枚絵へ切り替えるなら[シーン切り替え](/howto/scene-change/)の `@scene-change` 1 行で処理できます）。トランジションは [背景の切り替え方を変える](/howto/bg-transition/) と同様に指定できます。

一枚絵をおまけの CG で閲覧できるようにするには、その画像を CG 一覧に登録します。本編で表示せずに解放だけ行う場合は `@cg-unlock` を使います。詳細は [おまけ](/howto/extra-gallery/) を参照してください。

## コードで書くと

```
　本の間から、一枚の写真がすべり落ちた。
@image photo.png folder=images name=photo x=404 y=120 time=500ms
　朝の丘を写した、古い写真だった。
@free-image fg1 name=photo time=500ms
　写真を本に戻して、目を閉じた。
@bg stills/morning_akari.png time=1s
　あの朝、丘の上で、アカリが笑っていた。
```

詳細は [@image](/reference/image/)、[@free-image](/reference/free-image/)、[@cg-unlock](/reference/cg-unlock/) を参照してください。
