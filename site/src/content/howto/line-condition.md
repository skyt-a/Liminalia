---
title: 一行だけ条件で実行する
category: flow
order: 9
summary: コマンド行の末尾に if=(式) を付け、条件を満たすときだけその行を実行する
---

1 行だけを条件付きで実行したい場合は、`@if` 〜 `@end` で囲まずにコマンド行の末尾へ `if=(式)` を書けます。式が偽であれば、その行をスキップして次の行へ進みます。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 行末に条件を書く

1. 条件を付けたいコマンド行の末尾にカーソルを置きます。
2. 半角スペースに続けて `if=(式)` を書きます。

```
@chara アカリ smile if=(game.trust >= 2)
```

この 1 行は、次の 3 行と同じ動作になります。

```
@if game.trust >= 2
@chara アカリ smile
@end
```

チェックやフローチャートでも、`@if` で囲んだ場合と同様に扱われます。条件式の書き方は `@if` と同じで、変数のほかに関数も使えます（[来た回数や選んだ選択肢で分ける](/howto/functions/)）。

式は必ず `()` で囲みます。`if=game.night` のように囲まずに書くとチェックでエラーになり、修正案に `if=(game.night)` が表示されます。

## 書ける行

演出コマンドのほか、変数（`@set`、`@let`）、ジャンプ（`@jump`）、呼び出し（`@call`）、戻る（`@return`）、マクロ、カスタムコマンドの行に書けます。

```
@bg hill_night.webp if=(game.night)
@set game.met = true if=(!game.met)
@se chime.wav if=(visits("#room") == 1)
@call #rules if=(!read("#rules"))
@jump #angry if=(game.trust < 0)
@return if=(game.met)
```

- 夜のときだけ背景を切り替える。
- まだ会っていなければ、会ったことを変数に記録する。
- そのシーンに初めて入ったときだけ効果音を鳴らす。
- 説明シーンを未読であれば呼び出して読ませる。
- 信頼が下がっていれば別シーンへジャンプする。条件が偽なら次の行へ進むため、`@jump` より後ろの行にも到達します。
- 呼び出されたシーンの途中で、条件を満たすときだけ戻る。

`if=` を付けた `@let` の変数名は、後続の行でも参照できます。条件が偽だった場合は値が設定されないままになります。

## 書けない行

- 台詞や地の文の行には書けません。行末に書いても本文の一部として表示されます。本文に条件を付ける場合は `@if` で囲みます。
- ブロックを開くコマンド（`@if`、`@while`、`@for`、`@choice`、`@define` など）と `@end`、`@with`、本文中の `{@…}` には書けません。記述するとチェックでエラーになります。
- 選択肢を条件で出し分ける場合は、`@choice` 行ではなく各選択肢の行に `if=` を書きます（[条件で選択肢を出す、選べなくする](/howto/choice-condition/)）。

TyranoScript の `cond=` に相当する書き方です。

## コードで書くと

```
# room
@bg hill_night.webp if=(game.night)
@chara アカリ smile if=(game.trust >= 2)
@set game.met = true if=(!game.met)
@se chime.wav if=(visits("#room") == 1)
アカリ「こんばんは」
@call #rules if=(!read("#rules"))
@jump #angry if=(game.trust < 0)
アカリ「今夜は、よく晴れてるね」
@jump #night

# angry
アカリ「……今日は、もう帰って」
@title-screen

# rules
ソウ「望遠鏡には、勝手にさわらないこと」
@return if=(game.met)
ソウ「それから、名前を書いておいてくれ」
@return

# night
　空いっぱいに、星が出ていた。
```
