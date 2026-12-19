---
title: 画面効果
category: stage
order: 6
summary: 映像の乱れやモザイクなどの画面効果をかけて解除し、被写界深度で背景をぼかす
---

`@effect` を使うと、画面をゆがませたり、映像が乱れたように見せたり、モザイクをかけたりできます。適用した画面効果は、`@effect-off` で解除するまで続きます。人物にピントを合わせて背景をぼかしたいときは、被写界深度の `@dof` を使います。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 画面効果

適用したい位置（ここでは「こんばんは。ここ、入ってもいいですか？」の後ろ）に `@effect` を書き、種類に `glitch` を指定します。入力すると候補が表示され、コマンド行にカーソルを置けば右側のパネルからも選べます。

```
@effect glitch
```

次の本文から、画面全体の映像が乱れて見えます。

[![映像が乱れ、アカリの輪郭に色のずれが出る](/video/howto/glitch.webp)](/video/howto/glitch.mp4)

| type | 画面効果 | strength の単位と既定値 |
|---|---|---|
| wave | 揺らぎ | px、12 |
| glitch | 映像の乱れ | px、30 |
| chromatic | 色ずれ | px、4 |
| noise | 粒子（砂嵐） | %、25 |
| vignette | 周辺を暗くする | %、60 |
| scanlines | 走査線 | %、30 |
| radial-blur | 回転のぼかし | 回転角、8 |
| zoom-blur | ズームのぼかし | %、15 |
| mosaic | モザイク | px、16 |
| ripple | 波紋 | px、6 |
| shader | プロジェクトのシェーダー | シェーダーに渡す値、1 |

## 強さを変える

強さは `strength` で指定します。省略すると種類ごとの既定値が適用されます。たとえば `mosaic` で `strength=24` を指定すると、モザイクの 1 マスが 24px になります。

```
@effect mosaic strength=24
```

![mosaic をかけたところ](/shots/h-effect-mosaic-game.webp)

ほかに、次のパラメータがあります。

| パラメータ | 内容 |
|---|---|
| layer | 適用先（screen は画面全体、base は背景、fg0〜fg2 は画像レイヤー。noise、vignette、scanlines は画面全体のみ） |
| speed | アニメーション速度の倍率（0 で停止、既定値は 1） |
| color | 色（vignette と scanlines のみ。省略時は黒） |
| x、y | 中心座標（radial-blur、zoom-blur、ripple、shader で有効。左上からの %） |
| name | 識別名（同名の効果は上書きされる。`@effect-off` で個別に解除するときに使う） |

## 画面効果を解除する

解除したい位置（ここでは「一瞬、視界がゆがんだ気がした。」の後ろ）に `@effect-off` を書きます。

```
@effect-off
```

`name` を省略すると、適用中の画面効果をすべて解除します。

一定時間だけ適用して自動で解除したいときは、`@effect` の `time` に時間を指定します。この場合、`@effect-off` は不要です（[一瞬の演出を挟む](/howto/oneshot-effects/)）。

## 被写界深度で背景をぼかす

被写界深度（`@dof`）は、指定した対象にピントを合わせ、それ以外をぼかす機能です。

ぼかし始めたい位置（ここでは「まばたきをすると、元の夕焼けに戻っていた。」の後ろ）に `@dof` を書き、ピントの対象に `sprites`（立ち絵）、ぼかしの強さに `blur=8`（px）、かける時間に `time=600ms` を指定します。

```
@dof sprites blur=8 time=600ms
```

0.6 秒かけて背景がぼけ、アカリにピントが合います。

[![背景がぼけて、アカリにピントが合う](/video/howto/dof.webp)](/video/howto/dof.mp4)

| on | ピントの対象 |
|---|---|
| sprites | 立ち絵（背景と画像レイヤーをぼかす） |
| background | 背景（立ち絵と画像レイヤーをぼかす） |
| none | ぼかさない（解除する） |

`who` でキャラクターを指定すると、そのキャラクターにピントを合わせ、背景をぼかし、ほかの立ち絵を半分の強さでぼかします。解除するときは `@dof none` を書きます。

## コードで書くと

```
アカリ「こんばんは。ここ、入ってもいいですか？」
@effect mosaic strength=24
　一瞬、視界がゆがんだ気がした。
@effect-off
　まばたきをすると、元の夕焼けに戻っていた。
@dof sprites blur=8 time=600ms
アカリ「どうかしましたか？」
```

詳細は [@effect](/reference/effect/)、[@effect-off](/reference/effect-off/)、[@dof](/reference/dof/) を参照してください。
