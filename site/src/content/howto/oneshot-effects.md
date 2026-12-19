---
title: 一瞬の演出を挟む
category: stage
order: 10
summary: フラッシュ、瞬き、カットイン、コマ送り、時間指定の画面効果など、表示後に自動で消える演出を使う
---

衝撃の瞬間の白いフラッシュ、目を覚ますときの瞬き、手がかりの絵を差し込むカットインのように、表示後に自動で消える演出は、それぞれのコマンドを1行書くだけで使えます。終了用のコマンドは不要です。いずれも演出が終わるまで次へ進まず、クリックでスキップできます。

## フラッシュ

演出を入れたい位置に `@flash` を書き、種類（`white` は白、`black` は黒、`color` は指定色、`invert` は画面の色反転）と `count`（回数）を指定します。入力中に補完候補が表示され、コマンド行にカーソルを置くと右側のパネルでも選択できます。

```
@flash invert count=2 time=50ms
```

[![画面の色が2回反転する](/video/howto/flash.webp)](/video/howto/flash.mp4)

## 瞬き

`@blink` は、上下から瞼が閉じてから開く演出です。目を覚ますシーンや、気を失うシーンに使います。`count` で回数を指定し、`close`、`hold`、`open` で閉じる時間、閉じたまま保つ時間、開く時間を設定します。

[![上下から瞼が閉じて開く動きを2回繰り返す](/video/howto/blink.webp)](/video/howto/blink.mp4)

## カットイン

`@cutin` は、枠付きの画像を横から差し込み、一定時間表示してから退場させます。手がかりや持ち物、顔のアップを見せるときに使います。

差し込む画像（素材の「画像」に追加したファイル）を指定し、`from` で差し込む向き、`time` で表示時間、`rotate` で傾きを設定します。

```
@cutin photo.png from=left time=1.5s rotate=-3
```

[![白い枠の写真が左から入り、中央で止まってから画面の外に戻る](/video/howto/cutin.webp)](/video/howto/cutin.mp4)

## コマ送り

`@flipbook` は、`slash_01.png`、`slash_02.png` のような連番画像を順に再生します。斬撃や爆発、光の筋の演出に使います。番号部分を `{nn}`（2桁）または `{n}` にしたファイル名と、`frames` にコマ数を指定します。コマごとに表示時間を変える場合は、`durations` にミリ秒をカンマ区切りで並べます。

## 画面効果を決めた時間だけかける

`@effect`（映像の乱れ、色ずれ、波紋など）は、通常は `@effect-off` を実行するまで続きます。`time` を指定すると、その時間だけ適用したあと自動で解除されます。

```
@effect glitch time=800ms
```

## 光の点滅を控えめにしているプレイヤー

コンフィグの「光の点滅」を「控えめ」にしているプレイヤーには、フラッシュを点滅させず、薄い色を一度だけ重ねます。

## コードで書くと

```
@flash invert count=2 time=50ms
@blink count=2
@cutin photo.png from=left time=1.5s rotate=-3
@flipbook effects/slash_{nn}.png frames=8 blend=screen
@effect glitch time=800ms
```

詳しくは [@flash](/reference/flash/)、[@blink](/reference/blink/)、[@cutin](/reference/cutin/)、[@flipbook](/reference/flipbook/)、[@effect](/reference/effect/) をご覧ください。
