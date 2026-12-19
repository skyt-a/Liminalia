---
title: 雪や雨を降らせる
category: stage
order: 5
summary: パーティクルで雪や雨、桜を降らせ、止める
---

`@particles` で、画面に雪や雨、桜の花びらなどを降らせられます。`@particles-off` で止めるまで降り続け、ページが進んでも止まりません。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 雪を降らせる

降らせ始めたい位置（ここでは「夜になって、丘はすっかり冷えこんでいた。」の後ろ）に `@particles` を書き、種類に `snow` を指定します。横風を付けるときは `wind`（正の値で右へ流れる。ここでは `30`）、立ち絵の前にも降らせたいときは `layer=front` を加えます。入力中に補完候補が表示され、コマンド行にカーソルを置くと右側のパネルでも選択できます。

```
@particles snow wind=30 layer=front
```

次の台詞から、雪が右へ流れながら降ります。

[![ソウの前を雪が右へ流れながら降る](/video/howto/particles-snow.webp)](/video/howto/particles-snow.mp4)

種類を `rain` にすると雨になります。

[![ソウの前を雨が降る](/video/howto/particles-rain.webp)](/video/howto/particles-rain.mp4)

| preset | 降らせるもの |
|---|---|
| rain | 雨 |
| snow | 雪 |
| sakura | 桜の花びら |
| sparkle | 光の粒 |
| dust | ちり |

| パラメータ | 内容 |
|---|---|
| count | 数（省略時は種類ごとの既定値） |
| speed | 速さの倍率（既定は 1） |
| wind | 横風（px/秒。正の値で右へ流れる） |
| size | 大きさの倍率（既定は 1） |
| color | 色 |
| opacity | 不透明度（0〜100） |
| layer | 表示レイヤー（back は背景と立ち絵の間、front は立ち絵の前、fx は画面全体。既定は fx） |
| image | 降らせる画像（素材の「画像」から選択。省略時は種類ごとの形） |
| time | 降り始めのフェードイン時間（既定は 500ms） |

## 止める

止めたい位置（ここでは「……雪だ」の後ろ）に `@particles-off` を書き、`time` に消えるまでの時間を指定します（ここでは `2s`）。

```
@particles-off time=2s
```

次の本文に進むと、雪が 2 秒かけて消えていきます。

[![雪が2秒かけて消えていく](/video/howto/particles-off.webp)](/video/howto/particles-off.mp4)

`name` を省略すると、降らせているパーティクルをすべて止めます。雪と雨を同時に降らせて片方だけ止めたい場合は、`@particles` と `@particles-off` に同じ `name` を指定します。

## コードで書くと

```
@bg hill_night.webp
@chara ソウ normal
　夜になって、丘はすっかり冷えこんでいた。
@particles snow wind=30 layer=front
ソウ「……雪だ」
@particles-off time=2s
　雪はしばらく降り続き、やがて止んだ。
```

詳しくは [@particles](/reference/particles/) と [@particles-off](/reference/particles-off/) をご覧ください。
