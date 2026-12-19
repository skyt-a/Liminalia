---
title: 同じシーンや演出を使い回す
category: flow
order: 5
summary: 呼び出しでシーンを使い回し、マクロで演出をまとめる
---

何度も出てくるシーンや、いつも同じ組み合わせで使う演出は、1 か所にまとめて使い回せます。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

- シーンを使い回すときは、呼び出し（`@call`）と戻る（`@return`）を使います。呼び出したシーンの `@return` まで進むと、呼び出した行の次に戻ります。
- コマンドの組み合わせを使い回すときは、マクロ（`@define`）を作ります。マクロはコマンドと同じ形で使え、パラメータも渡せます。

ここでは共通ファイル `common.lim` を作成し、チュートリアルの 2 つのルートから同じシーンを呼び出す例と、扉の鈴を鳴らして間を置く演出をマクロ化する例を示します。ファイルの作り方は[シナリオを複数のファイルに分ける](/howto/files/)をご覧ください。

## 使い回すシーンとマクロを書く

1. シーン一覧の「新しいファイル」で `common` を作ります。
2. 中身を次のように書きます。

```
// どのファイルからも使うシーンとマクロ

@define bell(volume: int = 100, time: duration = 600ms)
@se chime.wav volume=(volume)
@wait (time)
@end

# rules
@chara 栞 normal
栞「貸し出しは二週間です。延ばしたいときは、声をかけてください」
@return
```

![common.lim。マクロ bell と、@return で終わるシーン rules](/shots/h-call-define-common.webp)

`# rules` は呼び出し用のシーンです。末尾の `@return` で呼び出し元の次の行へ戻ります。

`@define bell(…)` から `@end` までがマクロです。`( )` の中にパラメータを `名前: 型` で並べ、`= 値` で既定値を指定します。型は `string`（文字列）、`number`（数値）、`int`（整数）、`bool`（真偽値）、`duration`（時間）、`color`（色）です。中のコマンドには、パラメータを `(名前)` の形で渡します。

マクロ内での繰り返し、呼び出し元の本文を包む処理、値の返し方は、[マクロで繰り返し、中身を包み、値を返す](/howto/macro-control/)をご覧ください。

## シーンを呼び出す

1. シーン一覧で `start.lim` を開き、`# stars` の栞の台詞「星の図鑑ですか…」の次の行に `@call common#rules` を書きます（`@call` に続けて入力するとラベルの候補が出ます）。
2. `# tales` の栞の台詞「童話集……」の後ろにも、同じように `@call common#rules` を書きます。

`@call` のジャンプ先の書き方は `@jump` と同じです（`#ラベル`、`ファイル`、`ファイル#ラベル`）。どちらのルートでも栞の説明が入り、その後それぞれのルートの続きへ戻ります。

![呼び出したシーンの台詞](/shots/h-call-define-game.webp)

## マクロを使う

別ファイルのマクロを使うには、呼び出すファイルの先頭付近に `@use ファイル名` を記述します。

1. `start.lim` の `# start` の前に `@use common` の行を追加します。
2. `# ending` の `@se chime.wav` の行を `@bell volume=60` に置き換えます。

![# ending の下の行を @bell volume=60 にしたところ](/shots/h-call-define-macro.webp)

`volume` と `time` には既定値があるため省略できます。`@bell` だけなら音量 100 で再生して 0.6 秒待ち、`@bell volume=60 time=1s` なら音量 60 で再生して 1 秒待ちます。

![鈴を鳴らしたあと、結末の最後のページまで進んだ画面](/shots/h-call-define-game2.webp)

## コードで書くと

```
// common.lim
@define bell(volume: int = 100, time: duration = 600ms)
@se chime.wav volume=(volume)
@wait (time)
@end

# rules
@chara 栞 normal
栞「貸し出しは二週間です。延ばしたいときは、声をかけてください」
@return
```

```
// start.lim
@use common

# stars
@set game.book = "星の図鑑"
@chara 栞 surprised
栞「星の図鑑ですか。今夜は晴れるそうですよ」
@call common#rules
@jump #ending

…

# ending
@bell volume=60
　下校のチャイムが鳴った。
```
