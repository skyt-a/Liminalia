---
title: 暗転してシーンを切り替える
category: stage
order: 9
summary: 暗転、立ち絵の消去、背景の切り替え、明転を 1 つのコマンドでまとめ、BGM の停止や変更も指定する
---

シーンが切り替わるときは、暗転して立ち絵をすべて消し、背景を替えてから明転する流れをよく使います。`@scene-change` は、この 4 つを 1 行で実行します。暗転中に BGM を止めたり切り替えたりもできます。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。背景の `hill_night.webp` と `hill_morning.webp` はサンプル素材です（素材画面の「…」メニューから「サンプル素材から追加」で追加できます）。

## シーン切り替えを追加する

ここでは、図書室のシーンから夜の丘のシーンへ切り替えます。

シーンを切り替えたい位置（ここでは「下校のチャイムが鳴った。」の後ろ）に `@scene-change` を書き、次の背景（ここでは `hill_night.webp`）と `time`（暗転と明転それぞれにかける時間。ここでは `1500ms`）を指定します。入力中に背景の補完候補が表示され、コマンド行にカーソルを置くと右側のパネルでもパラメータを選べます。

```
@scene-change hill_night.webp time=1500ms
```

ゲームでは、画面が暗くなって立ち絵が消え、明るくなると夜の丘に切り替わっています。メッセージウィンドウは暗転時に非表示になり、次の本文で再表示されます。

[![暗転中に栞が消え、図書室から夜の丘に切り替わる](/video/howto/scene-change.webp)](/video/howto/scene-change.mp4)

## 暗転のあいだに BGM を止める、替える

BGM を止めるなら `stop-bgm=true` を、替えるなら `bgm` に曲を指定します。`bgm-fade` には、止める曲が消えるまでと、新しい曲が入るまでの時間を入れます。

```
@scene-change hill_night.webp stop-bgm=true bgm-fade=300ms
```

どちらも暗転が完了したタイミングで切り替わります。`bgm` で指定した曲はループ再生、音量 100 で流れます。音量やループ位置を指定したい場合は、`@scene-change` の後ろに `@bgm` を別途書きます。

## そのほかのパラメータ

| パラメータ | 内容 | 既定 |
|---|---|---|
| fade-out、fade-in | 暗転と明転の時間を別々に指定する | time と同じ |
| hold | 暗転したまま保つ時間 | 0ms |
| color | 暗転の色 | 黒 |
| hide-window | 暗転時にメッセージウィンドウを非表示にする | `true` |

背景を省いて `@scene-change` だけを書くと、背景はそのままで立ち絵を消すだけになります。

プロジェクト内でいつも同じ時間で暗転させるなら、[コマンドの既定値](/howto/command-defaults/)で `@scene-change` の `time` を設定しておくと、毎回指定せずにすみます。

## コードで書くと

```
@scene-change hill_night.webp time=1500ms
@scene-change hill_night.webp stop-bgm=true bgm-fade=300ms
@scene-change hill_morning.webp bgm=quiet_night.wav
```

詳しくは [@scene-change](/reference/scene-change/) をご覧ください。
