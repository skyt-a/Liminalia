---
title: マクロで繰り返し、中身を包み、値を返す
category: flow
order: 8
summary: マクロで繰り返し処理を行い、呼び出し側の本文を演出で包み、戻り値を返す
---

マクロ（`@define`）では、繰り返し処理、呼び出し側の行を中身として受け取る書き方、値を返す書き方が使えます。マクロの基本的な作り方は[同じシーンや演出を使い回す](/howto/call-define/)を参照してください。

このページの例は、新規作成の「サンプル」で作るプロジェクト「星を待つ丘」（キャラクターはアカリとソウ）で書いています。

## 本文を演出で包む（`@with` と `@content`）

回想シーンのように前後に同じ演出を置き、間の本文だけが変わる場合は、本文をマクロへ渡せます。

1. マクロ内で本文を差し込みたい位置に `@content` と書きます。
2. 呼び出し側では `@with マクロ名` と `@end` の間に本文を書きます。

![flashback マクロの @content と、@with flashback 〜 @end のあいだの台詞](/shots/h-macro-control-with.webp)

`@with` と `@end` の間の行が、マクロ内の `@content` の位置で実行されます。この例では、立ち絵をセピア調にしてから本文を表示し、終了後に色を戻します。

![セピアになった立ち絵と、回想の台詞](/shots/h-macro-control-game.webp)

- `@content` は複数回書いても構いません。
- `@content` のないマクロを `@with` で呼び出すと、中身は実行されずチェックで警告が出ます。
- 中身にラベルは書けません。

## 同じ行を繰り返す（`@while`）

`@while 条件` と `@end` の間は、条件が真の間だけ繰り返されます。

```
@let i = 0
@while i < 3
　鐘が鳴った。{= i + 1} 回目。
  @let i = i + 1
@end
```

条件式の書き方は条件分岐（`@if`）と同じです。ブロック内にラベルは置けません。終了しないループは一定の回数で停止します。

## 配列を順に回す（`@for`）

`@for 名前 in 式` と `@end` の間は、式の評価結果が配列であれば要素を 1 つずつ変数に入れて反復します。見つけたアイテムを配列にためておき、あとでまとめて列挙する処理などに使います。

```
@set game.found = []
@set game.found = push(game.found, "古い鍵")
@set game.found = push(game.found, "星の地図")

@for thing in game.found
　{= thing}を、机の上に置いた。
@end
```

この例では、「古い鍵を、机の上に置いた。」と「星の地図を、机の上に置いた。」の 2 ページが表示されます。

式の評価結果が辞書であれば、キーを 1 つずつ変数に入れます。次の例は、`game.flags` 内のすべての値を `false` に戻します。

```
@for name in keys(game.flags)
  @set game.flags[name] = false
@end
```

- 式はループ開始前に 1 度だけ評価されます。ループ内で配列を書き換えても、反復対象の要素は変わりません。
- ループ変数は `@for` と `@end` の間でのみ有効です。`game`、`system`、`temp`、`save` は変数名にできません。
- 配列でも辞書でもない値を渡すと実行時エラーになります。
- ブロック内にラベルは置けません。`@for` は入れ子にできます。

配列に要素を追加する `push` や要素数を取得する `len` などの関数は、[式の関数](/reference/functions/)を参照してください。

## 値を返す（`@return (式)`）

マクロのパラメータに `variable` 型を 1 つ定義し、`@return (式)` でその変数に値を代入してマクロを終了します。呼び出し側では、結果を受け取る変数を渡します。

```
@define roll(sides: int = 6, into: variable)
@return (randint(1, sides))
@end

@roll sides=20 into=temp.r
　出た目は {= temp.r} だった。
```

`@return (式)` は `@define` 内でのみ使えます。値を指定しない `@return` は、従来どおり呼び出し元へ戻ります。

マクロの戻り値は `@if` の条件式や本文の `{= }` 内では使えません。値の計算だけであれば、式中で呼び出せる関数を `@function` で定義します（[来た回数や選んだ選択肢で分ける](/howto/functions/)の「関数を作る」を参照）。

## コードで書くと

```
@define flashback(time: duration = 1s)
@tone sepia time=(time)
@content
@tone none time=(time)
@end

@with flashback time=600ms
アカリ「……あの日も、こんな空だった」
@end
```
