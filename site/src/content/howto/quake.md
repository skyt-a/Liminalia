---
title: 画面を揺らす
category: stage
order: 3
summary: 地震や衝撃に合わせて画面を揺らし、だんだん弱まる揺れも使う
---

`@quake` で背景や立ち絵を揺らせます。地震や大きな音、衝撃の瞬間などに使います。揺れが徐々に収まるようにしたいときは `@quake-decay` を使います。

## 画面を揺らす

揺らしたい位置（ここでは「帰り道、借りた本を胸に抱えて、坂をくだった。」の後ろ）に `@quake` を書き、揺れの長さ（`time`）、回数（`count`）、横と縦の揺れ幅（`horizontal`、`vertical`、単位は px）を指定します。コマンド行にカーソルを置くと、右側のパネルでもパラメータを入力できます。

```
@quake time=800ms count=6 horizontal=20 vertical=20
```

次の本文に進むとき、画面が 0.8 秒の間に 6 回揺れます。揺れ方は、右のプレビューで行を選んで確認できます。

[![画面が縦横に6回揺れる](/video/howto/quake.webp)](/video/howto/quake.mp4)

| パラメータ | 内容 | 既定 |
|---|---|---|
| time | 揺れの長さ | 300ms |
| count | 揺れる回数 | 5 |
| horizontal | 横の揺れ幅（px） | 0 |
| vertical | 縦の揺れ幅（px） | 10 |
| wait | 揺れ終わるまで次に進まない | `true` |

`@quake` では、メッセージウィンドウは揺れません。`wait=false` を付けると、揺れを待たずに次の本文が表示されます。

## だんだん弱まるように揺らす

最初に大きく揺れて、少しずつ収まる揺れです。メッセージウィンドウも一緒に揺れます。

揺らしたい位置（ここでは「そのとき、足もとが大きく揺れた。」の後ろ）に `@quake-decay` を書き、`time` に `1500ms`、`vertical` に揺れ始めの幅 `60` を指定します。

```
@quake-decay time=1500ms vertical=60
```

1.5 秒かけて揺れが収まります。揺れて生じた画面の端の余白は、背景を折り返して埋めます（`fill-edges=false` を付けると埋めません）。

[![大きな縦揺れが少しずつ収まる](/video/howto/quake-decay.webp)](/video/howto/quake-decay.mp4)

`vertical` の既定値は 200 と大きめなので、軽く揺らしたいときは小さい値を指定します。

プレイヤーがコンフィグで「画面の揺れ」を「控えめ」にしていると、画面は揺れません。

## コードで書くと

```
　帰り道、借りた本を胸に抱えて、坂をくだった。
@quake time=800ms count=6 horizontal=20 vertical=20
　そのとき、足もとが大きく揺れた。
@quake-decay time=1500ms vertical=60
　揺れはすぐに収まり、また静かになった。
```

詳しくは [@quake](/reference/quake/) と [@quake-decay](/reference/quake-decay/) をご覧ください。
