---
title: 立ち絵の出方と消え方、重なり順
category: chara
order: 8
summary: 横から滑り込ませる、立ち位置を滑らせて移す、手前に重ねる、一人ずつ出す
---

立ち絵（`@chara`）は、既定ではその場でフェードイン、フェードアウトします。パラメータを指定すると、横や下からのスライドイン、立ち位置変更時のスライド移動、重なり順の指定ができます。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 横から滑り込ませる

`@chara` の行に `enter` で出方を、`time` で表示にかける時間を指定します（コマンド行にカーソルを置くと、右側のパネルでも選べます）。`left`、`right`、`top`、`bottom` はそれぞれの方向からスライドインし、`zoom` は縮小状態から拡大して現れます。移動距離は `distance`（px。既定は 160）で指定します。

```
@chara アカリ normal enter=right time=1200ms
```

[![アカリが右から滑り込む](/video/howto/chara-enter.webp)](/video/howto/chara-enter.mp4)

`enter` が有効なのは、そのキャラクターがまだ表示されていないときだけです。表情を切り替えるだけの行に `enter` を書いてもスライドインしません。

## 横へ滑らせて消す

退場させる `@chara-hide` の `exit` で消え方を選べます。指定できる値は `enter` と同じで、`exit=left` なら左へスライドアウトします。全員を退場させる `@chara-hide-all` でも同じ `exit` が使えます。

## 立ち位置を滑らせて移す

表示中のキャラクターの `at` を別の立ち位置に変更すると、既定では一度消えてから新しい位置に表示されます。`slide=true` を付けると、消さずに `time` の時間をかけて新しい位置へスライド移動します。

```
@chara アカリ smile at=left slide=true time=400ms
```

## 重なる順を決める

2 人の立ち絵が重なる場合、後から表示した方が手前になります。`z` に数値を指定すると、値が大きいほど手前に表示されます（未指定時は 0）。

![アカリの z を 1 にして、あとから出たソウより手前に重ねた画面](/shots/h-chara-enter-z.webp)

## 一人ずつ出す

`solo=true` を付けると、他のキャラクターの立ち絵を消してからそのキャラクターを表示します（`time` の時間で入れ替わります）。話しているキャラクターだけを 1 人ずつ表示する作品で、毎回 `@chara-hide` を書く手間を省けます。

プロジェクトのすべての立ち絵を 1 人ずつ出すなら、[コマンドの既定値](/howto/command-defaults/)で `@chara` の `solo` を `true` にしておきます。

## コードで書くと

```
@chara アカリ normal enter=right time=1200ms z=1
@chara ソウ normal at=right
@chara アカリ smile at=left slide=true time=400ms
@chara ソウ smile solo=true time=300ms
@chara-hide アカリ exit=left time=400ms
```

詳しくは [@chara](/reference/chara/) と [@chara-hide](/reference/chara-hide/) をご覧ください。
