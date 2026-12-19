---
title: カメラで寄る、引く
category: stage
order: 4
summary: カメラコマンドで画面全体をズームやパン移動させ、背景レイヤーだけを動かす手順
---

`@camera` を使うと、画面全体（背景と立ち絵）を拡大したり、上下左右に動かしたりできます。人物の顔に寄る、景色を見回すといった演出に使います。背景だけを動かすこともできます。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 人物に寄る

寄りたい位置（ここでは「こんばんは。ここ、入ってもいいですか？」の後ろ）に `@camera` を書き、`zoom` に倍率 `1.5`、顔のあたりに寄せるための `y=-100`、移動時間 `time=1500ms` を指定します。コマンド行にカーソルを置くと、右側のパネルでもパラメータを設定できます。

```
@camera zoom=1.5 y=-100 time=1500ms
```

1.5 秒かけてアカリの顔のあたりへ寄ります。

[![背景とアカリが一緒に大きくなる](/video/howto/camera-zoom.webp)](/video/howto/camera-zoom.mp4)

`x` と `y` はカメラの位置です。`x` を正の値にするとカメラが右へ動き、画面の中身は左へ流れます。`y` を負の値にするとカメラが上へ動き、画面の中身は下へ流れます。

| パラメータ | 内容 |
|---|---|
| zoom | 倍率（1 で等倍。1 より大きいと寄り、小さいと引き） |
| x、y | カメラの横と縦の位置（px） |
| rotate | 回転の角度（度） |
| from-zoom、from-x、from-y、from-rotate | 開始時の値（省略時は現在の値から） |
| time | 移動にかける時間（既定は 1 秒） |
| ease | 動きの緩急（ease、linear、easeOutSine など。入力すると候補が出る） |
| wait | 完了まで次へ進まないか（既定は `true`） |

メッセージウィンドウはカメラの影響を受けません。

## 元に戻す

戻したい位置（ここでは「この丘から見る夕焼けが、好きなんです」の後ろ）に `@reset-camera` を書き、`time` に戻す時間を指定します。

```
@reset-camera time=800ms
```

## 背景だけを動かす

`@camera` は立ち絵も含めて動かします。背景だけを動かしたい場合は、指定したレイヤーだけを動かす `@layer-camera` を使います。

最初のパラメータに対象レイヤー `base`（背景）を指定し、`zoom=1.3`、`x=150`、`time=2000ms` を書きます。

```
@layer-camera base zoom=1.3 x=150 time=2000ms
```

背景だけが 2 秒かけて拡大し、左へ流れます。アカリの立ち絵は動きません。

[![アカリの大きさは変わらず、背景だけが拡大して左へ流れる](/video/howto/camera-layer.webp)](/video/howto/camera-layer.mp4)

レイヤーは `base`（背景）のほか、画像を表示する `fg0`〜`fg2` から選べます。動かしたレイヤーは `@reset-layer-camera` で元に戻します。

## コードで書くと

```
@bg hill_dusk.webp
@chara アカリ normal
アカリ「こんばんは。ここ、入ってもいいですか？」
@camera zoom=1.5 y=-100 time=1500ms
アカリ「この丘から見る夕焼けが、好きなんです」
@reset-camera time=800ms
@layer-camera base zoom=1.3 x=150 time=2000ms
　風が吹いて、遠くの街の灯りがにじんだ。
```

詳しくは [@camera](/reference/camera/)、[@reset-camera](/reference/reset-camera/)、[@layer-camera](/reference/layer-camera/) をご覧ください。
