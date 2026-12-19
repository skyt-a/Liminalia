---
title: 暗転、明転、フラッシュ
category: stage
order: 2
summary: 画面を単色で覆ってシーンを切り替え、白で一瞬覆ってフラッシュを演出する
---

`@mask` は画面を単色で覆い、`@mask-off` はその覆いを解除します。暗転している間に背景を切り替えると、シーンの切り替わりがはっきり伝わります。色を白にして短時間だけ覆えば、フラッシュ演出になります。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

## 暗転して背景を切り替える

1. 暗転したい本文（ここでは「下校のチャイムが鳴った。」）の後ろに `@mask` を書き、`time` に暗くなるまでの時間を指定します（ここでは `1s`）。コマンド行にカーソルを置くと、右側のパネルからもパラメータを入力できます。
2. `@mask` の直後に `@bg hill_dusk.webp` を置きます。暗転している間に背景が切り替わります（暗転、立ち絵の消去、背景の切り替え、明転をまとめて行うなら、[シーン切り替え](/howto/scene-change/)の `@scene-change` 1 行で処理できます）。
3. `@bg` の後ろに `@mask-off time=1s` を書きます。

```
@mask time=1s
@bg hill_dusk.webp
@mask-off time=1s
```

実行すると、図書室が 1 秒かけて暗くなり、暗転中に背景が丘へ切り替わってから、1 秒かけて明るくなります。

[![図書室が暗くなり、明るくなると夕方の丘が現れる](/video/howto/mask.webp)](/video/howto/mask.mp4)

暗転はメッセージウィンドウを含む画面全体を覆います。次の本文でウィンドウが再び表示されます。明転後も直前の本文を残したい場合は、`@mask` に `hide-window=false` を付けます。

`method`、`pattern`、`rule` を指定して、覆い方や解除のトランジションを変えられます。指定できる種類は背景の切り替えと同じです（[背景の切り替え方を変える](/howto/bg-transition/)）。

## 白く光らせる（フラッシュ）

覆う色は `color` で指定します。白で短く覆ってすぐ解除するとフラッシュになります。白や黒の画面を一瞬挟むだけであれば、`@flash` も使えます（[一瞬の演出を挟む](/howto/oneshot-effects/)）。

フラッシュを入れたい位置（ここでは「帰り道、借りた本を胸に抱えて、坂をくだった。」の後ろ）に `@mask color=#ffffff time=100ms` を書き、続けて `@mask-off time=600ms` を書きます。

```
@mask color=#ffffff time=100ms
@mask-off time=600ms
```

0.1 秒で白くなり、0.6 秒かけて元の画面に戻ります。

[![画面が白く光り、元の景色に戻る](/video/howto/mask-flash.webp)](/video/howto/mask-flash.mp4)

## コードで書くと

```
　下校のチャイムが鳴った。
@mask time=1s
@bg hill_dusk.webp
@mask-off time=1s
　帰り道、借りた本を胸に抱えて、坂をくだった。
@mask color=#ffffff time=100ms
@mask-off time=600ms
　そのとき、空が白く光った。
```

詳細は [@mask](/reference/mask/) と [@mask-off](/reference/mask-off/) を参照してください。
