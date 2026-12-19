---
title: 動画を再生する
category: stage
order: 8
summary: オープニングなどの動画を全画面で再生し、背景動画の再生と停止も制御する
---

`@movie` は動画を画面全体で再生し、終了するまで待ってから次へ進みます。オープニングや回想映像などに使います。背景として動画を再生し続けたい場合は `@bg-movie` を使います。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

動画ファイルは事前に「素材」画面の「動画」へ追加しておきます。ここでは 4 秒の `opening.mp4` と、ループ再生する `night_sky.mp4` を使います。

## 動画を全画面で再生する

再生したい位置（ここでは「ふと、あの丘の夕焼けを思い出した。」の後ろ）に `@movie` を書き、動画ファイル `opening.mp4` を指定します。プレイヤーがクリックでスキップできるよう `skip=true` を付けます。入力すると動画ファイルの候補が表示され、コマンド行にカーソルを置けば右側のパネルからも選べます。

```
@movie opening.mp4 skip=true
```

本文が進むと動画が全画面で再生されます。再生中、メッセージウィンドウは非表示になります。再生が終わるか、`skip=true` の場合はクリックすると次の本文へ進みます。

[![夕方の丘にゆっくり寄っていく動画を全画面で再生する](/video/howto/movie.webp)](/video/howto/movie.mp4)

| パラメータ | 内容 |
|---|---|
| volume | 音量（0〜100。既定値は 100） |
| skip | クリックでスキップ可能にする（既定値は `false`） |
| skip-seen | 一度最後まで再生した動画は、`skip=true` がなくてもクリックでスキップ可能にする（既定値は `true`） |
| mute | ミュートで再生する |
| time | フェードインにかける時間 |
| menu | 再生中もクイックメニューを表示する |
| subtitles | 字幕ファイル（WebVTT 形式の `.vtt`。素材の「動画」から選択） |

## 背景で動画を再生する

`@bg-movie` に `night_sky.mp4` を指定します。既定でループ再生（`loop=true`）になり、音声のない動画には `mute=true` を付けます。

```
@bg-movie night_sky.mp4 mute=true
```

背景画像の上、立ち絵の下で動画が再生され続けます。本文はそのまま読み進められます。

[![栞の後ろで夜の丘の映像が左右に動く](/video/howto/movie-bg.webp)](/video/howto/movie-bg.mp4)

## 背景の動画を停止する

停止したい位置（ここでは「星が、ゆっくりと流れていく。」の後ろ）に `@stop-bg-movie` を書き、`time` にフェードアウト時間（`1s`）を指定します。

```
@stop-bg-movie time=1s
```

動画が消え、背面にあった背景（図書室）に戻ります。

[![夜の丘の映像が消え、図書室に戻る](/video/howto/movie-stop.webp)](/video/howto/movie-stop.mp4)

最後まで再生し終えてから停止したい場合は `@wait-bg-movie` を使います。ループを解除し、動画の末尾まで再生が完了するのを待ちます。

## コードで書くと

```
　ふと、あの丘の夕焼けを思い出した。
@movie opening.mp4 skip=true
@bg-movie night_sky.mp4 mute=true
　気がつくと、夜の丘に立っていた。
　星が、ゆっくりと流れていく。
@stop-bg-movie time=1s
　目を開けると、そこは図書室だった。
```

詳細は [@movie](/reference/movie/)、[@bg-movie](/reference/bg-movie/)、[@stop-bg-movie](/reference/stop-bg-movie/) を参照してください。
