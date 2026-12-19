---
title: 立ち絵を動かす、揺らす
category: chara
order: 5
summary: 表示中の立ち絵を横へ滑らせる、驚いたときに揺らす、退場させる
---

立ち絵を表示した後で、位置の移動、揺れ、退場を指定できます。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 立ち絵を動かす

動かしたい台詞の前に `@chara-move` を書き、キャラクターと移動先の位置（`left` は左端からの px）を指定します。滑らかに動かす場合は `anim=true` を付けます（コマンド行にカーソルを置くと、右側のパネルでもパラメータを設定できます）。

```
@chara-move アカリ left=100 anim=true
```

`anim` が `false`（既定）の場合は一度消えて新しい位置に現れます。`top`（上端）、`width`（幅）、`height`（高さ）も同じように指定でき、省略した項目は現在の値を維持します。`time` は移動時間（既定は `600ms`）で、`wait` が `true`（既定）の場合は移動完了まで次へ進みません。

[![アカリが左へ動いてから、右にソウが現れる](/video/howto/chara-move.webp)](/video/howto/chara-move.mp4)

移動後の位置は、同じキャラクターの `@chara` で表情などを切り替えるまで維持されます。切り替えると、その行の立ち位置（省略時は前の立ち位置）に戻ります。表情を替えた後も別の位置に置きたい場合は、`@chara` の `at` で立ち位置を変えるか、`x` と `y` で座標を指定します（[立ち絵の位置と大きさを整える](/howto/chara-position/)）。

## 立ち絵を揺らす

揺らしたい台詞の前に `@chara-shake` を書き、キャラクターと `swing`（揺れ幅、px）を指定します。`swing` は必須です。必要に応じて `count`（回数。既定は 5）と `time`（1 回にかける時間。既定は `500ms`）を指定します。

```
@chara-shake アカリ swing=10 count=2 time=200ms
```

`direction` が `y`（既定）なら縦に、`x` なら横に揺れます。揺れている間も次の台詞へ進みます。驚いて跳ねるような動きは、`swing` を小さく、`count` と `time` を少なめにすると表現できます（例では 10px、2 回、200ms）。

[![アカリが小さく上下に2回揺れる](/video/howto/chara-shake.webp)](/video/howto/chara-shake.mp4)

## 退場させる

退場させたい位置に `@chara-hide` を書き、キャラクターと `time`（消えるまでの時間）を指定します。

```
@chara-hide ソウ time=500ms
```

[![ソウの立ち絵が徐々に消える](/video/howto/chara-hide.webp)](/video/howto/chara-hide.mp4)

`wait=true` を付けると、消え終わるまで次へ進みません。全員をまとめて退場させる場合は `@chara-hide-all` を使います。

## コードで書くと

```
@chara アカリ normal
アカリ「この丘、夜はだれも来ないんだよ」
@chara-move アカリ left=100 anim=true
@chara ソウ normal at=right
ソウ「……悪かったな、来て」
@chara-shake アカリ swing=10 count=2 time=200ms
アカリ「わっ！？　い、いつからそこに」
@chara-hide ソウ time=500ms
　気がつくと、ソウの姿はもうなかった。
```

パラメータの一覧は [@chara-move](/reference/chara-move/)、[@chara-shake](/reference/chara-shake/)、[@chara-hide](/reference/chara-hide/) にあります。
