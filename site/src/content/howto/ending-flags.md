---
title: フラグで結末を分ける
category: flow
order: 3
summary: 選択肢の結果を変数に記録し、条件分岐で結末の文章を変える
---

プレイヤーの選択を変数（フラグ）に記録し、結末で条件分岐を使って文章を切り替えます。ここでは、チュートリアルの結末に「『必ず来ます』と約束する」「会釈して図書室を出る」の選択肢を追加し、約束したかどうかと借りた本（`game.book`）の組み合わせで最後の一文を変えます。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

```
@choice
- 「必ず来ます」と約束する -> #promise
- 会釈して図書室を出る -> #leave
@end

# promise
栞「はい。待っています」

# leave
@scene-change hill_dusk.webp
　帰り道、借りた{= game.book}を胸に抱えて、坂をくだった。
```

## 選択を変数に記録する

`# promise` ラベルの下に `@set game.promise = true` を追加します（`@` に続けて入力するとコマンドや変数の候補が表示されます）。

```
# promise
@set game.promise = true
栞「はい。待っています」
```

`# promise` のシーンに進んだときだけ、`game.promise` が `true` になります。

## 条件分岐を書く

1. 最後の地の文「帰り道、借りた…」の下に `@if` と `@end` を書き、条件式に `game.promise && game.book == "星の図鑑"` を指定します。`&&` は「かつ」、`==` は「等しい」を表します。
2. `@if` と `@end` の間に、条件を満たすときの地の文（「その夜、約束を思い出しながら、窓から星を探した。」）を書きます。

## 条件に合わない場合の分岐を書く

1. 条件を満たすときの地の文の下に `@elif game.promise` を書き、その下に該当するときの文（「次の放課後が、少し待ち遠しかった。」）を書きます。
2. 続けて `@else` を書き、どの条件にも一致しないときの文（「図書室の鈴の音が、まだ耳に残っていた。」）を書きます。

![@if、@elif、@else、@end の並び](/shots/h-ending-flags-code.webp)

上から順に条件を評価し、最初に一致した分岐だけを実行します。

## 変数画面で初期値を設定する

画面上部の「変数」をクリックすると、プロジェクト内の変数一覧が表示されます。`game.promise` の「初期値」フィールドに `false` を入力して Enter キーを押すと、「はじめから」を選ぶたびに `false` で初期化されます。行をクリックすると代入箇所と参照箇所が表示され、各項目をクリックすると該当行へ移動します。

![変数の画面。game.promise の初期値を false にしたところ](/shots/h-ending-flags-vars.webp)

## テストプレイで確認する

星の図鑑を借りて約束したときは、`@if` の文が表示されます。

![星の図鑑を借りて約束したとき](/shots/h-ending-flags-game.webp)

約束しなかったときは、`@else` の文が表示されます。

![約束しなかったとき](/shots/h-ending-flags-game2.webp)

## コードで書くと

```
# promise
@set game.promise = true
栞「はい。待っています」

# leave
@scene-change hill_dusk.webp
　帰り道、借りた{= game.book}を胸に抱えて、坂をくだった。
@if game.promise && game.book == "星の図鑑"
　その夜、約束を思い出しながら、窓から星を探した。
@elif game.promise
　次の放課後が、少し待ち遠しかった。
@else
　図書室の鈴の音が、まだ耳に残っていた。
@end
```

初期値は `liminalia.json` の `variables` に保存されます（`"game.promise": false`）。
