---
title: 背景の切り替え方を変える
category: stage
order: 1
summary: 背景を時間をかけて切り替え、動き方やルール画像で見せ方を変える
---

背景（`@bg`）は、指定しなければ一瞬で切り替わります。切り替え時間（`time`）を指定すると、前の背景から少しずつ入れ替わります。さらに、横から滑り込ませたり、円や斜めの形で切り替えたりすることもできます。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

ここでは、図書室から夕方の丘へ切り替える背景を例にします。

## 時間をかけて切り替える

切り替えたい `@bg` の行に `time` を付けます（コマンド行にカーソルを置くと、右側のパネルでもパラメータを選べます）。2 秒なら `2s`（または `2000ms`）です。

```
@bg hill_dusk.webp time=2s
```

図書室が 2 秒かけて夕方の丘に入れ替わります。

[![図書室の景色に夕方の丘が重なり、少しずつ入れ替わる](/video/howto/bg-transition-fade.webp)](/video/howto/bg-transition-fade.mp4)

切り替え中にメッセージウィンドウを隠すには、`hide-window=true` を付けます。次の本文でウィンドウが再び表示されます。

切り替えの途中でプレイヤーがクリックすると、演出は即座に完了状態へスキップされます。暗転、揺れ、カメラなど、時間のかかる他の演出も同じです。スキップさせたくない行には `skip=false` を付けます。プロジェクト全体でスキップを無効にする場合は、`liminalia.json` の `ui.input.skipEffects` を `false` に設定します。

## 動き方を変える

`method` で、新しい背景の出現アニメーションを選べます。たとえば `method=slideInLeft` を付けると、新しい背景が左から滑り込みます。

```
@bg hill_dusk.webp time=2s method=slideInLeft
```

[![左から夕方の丘が滑り込む](/video/howto/bg-transition-method.webp)](/video/howto/bg-transition-method.mp4)

| method | 新しい背景の動き方 |
|---|---|
| crossfade、fadeIn | その場で少しずつ現れる（既定） |
| fadeInLeft、fadeInRight、fadeInUp、fadeInDown | 左、右、下、上から動きながら現れる |
| slideInLeft、slideInRight、slideInUp、slideInDown | 左、右、下、上から滑り込む |
| puffIn | 拡大した状態から縮小しながら現れる |
| vanishIn | 大きくぼかした状態から縮小しながら現れる |

`cross=true` を付けると、前の背景も同時に、対になる動きで消えていきます。

## 形を決めて切り替える

`pattern` を指定すると、決まった図形パターンで切り替わります。境界のぼかし幅は `vague`（0〜255）で指定し、値が大きいほど境界が柔らかくなります。

```
@bg hill_dusk.webp time=2s pattern=circle-out
```

画面の中央から円が広がるように丘が現れます。

[![中央から円が広がり、丘が現れる](/video/howto/bg-transition-pattern.webp)](/video/howto/bg-transition-pattern.mp4)

| pattern | 入れ替わり方 |
|---|---|
| wipe-left、wipe-right、wipe-up、wipe-down | 左、右、上、下へぬぐうように |
| circle-in、circle-out | 外から中へ円が縮む、中から外へ円が広がる |
| blinds、blinds-vertical | ブラインドのように横、縦の帯で |
| diamond | ひし形が広がる |
| noise | ランダムなます目で |

`pattern` を指定した場合、`method` は使われません。

## 自分で作ったルール画像で切り替える

白黒の画像（ルール画像）を用意すると、その明るさの順に切り替えられます。暗い部分から先に切り替わります。

1. 「素材」画面の「画像」にルール画像を追加しておきます。ここでは左上が黒く、右下に向かって白くなる画像（`rule_diagonal.png`）を使います。
2. `@bg` の行に `rule=rule_diagonal.png` を書きます（`rule=` に続けて入力すると画像の候補が出ます）。

```
@bg hill_dusk.webp time=2s rule=rule_diagonal.png
```

左上から右下へ、斜めに切り替わります。

[![左上から右下へ、斜めに背景が切り替わる](/video/howto/bg-transition-rule.webp)](/video/howto/bg-transition-rule.mp4)

`rule` を指定した場合、`pattern` と `method` は使われません。

## コードで書くと

```
@bg library.webp
　放課後の図書室は、いつもより静かだった。
@bg hill_dusk.webp time=2s method=slideInLeft
　帰り道、借りた本を胸に抱えて、坂をくだった。
```

形やルール画像で切り替えるときは、次のように書きます。

```
@bg hill_dusk.webp time=2s pattern=circle-out
@bg hill_dusk.webp time=2s rule=rule_diagonal.png
```

時間は `time=2000ms` のようにミリ秒でも、`time=2s` のように秒でも書けます。詳しくは [@bg](/reference/bg/) をご覧ください。
