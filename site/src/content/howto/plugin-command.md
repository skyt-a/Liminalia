---
title: はじめてのコマンドを作る
category: work
order: 8
summary: プラグインを新規作成し、画面にテロップを出すコマンドを 1 つ作ってシナリオで使う
---

標準コマンドにない演出は、プラグインでカスタムコマンドとして追加できます。ここでは、画面中央に短い文（テロップ）を表示する `@caption` を作り、シナリオで使う手順を説明します。

このページの例は、[チュートリアル](/tutorial/)で作るプロジェクト「図書室の栞」で書いています。

プラグインは TypeScript で書きます。ファイルを編集するテキストエディタ（VS Code など）を用意してください。

## プラグインを新規作成する

1. 画面上部の「プラグイン」をクリックし、左側のパネルの「一覧」を選びます。
2. 「新規作成」フィールドにプラグイン名 `caption` を入力します。名前には英小文字、数字、`-` が使え、先頭は英小文字にします。
3. 含める機能のうち、「コマンド」と「描画」にチェックを入れ、「Studio」のチェックを外します。「描画」は、ゲームの画面に絵や文字を出すための部分です。
4. 「作成」をクリックします。

![プラグインの画面の「新規作成」。名前に caption を入れ、コマンドと描画にチェックを入れたところ](/shots/h-plugin-command-create.webp)

プロジェクトの `plugins/caption` にサンプル入りのプラグインが作成され、`liminalia.json` の `plugins` に追加されます。一覧に「再起動すると読み込まれます」と表示されるので、上部の「再起動」をクリックします。

![一覧に caption のプラグインが追加され、上に「プラグインを変更しました。再起動すると反映されます」と「再起動」のボタンが出たところ](/shots/h-plugin-command-created.webp)

## できたファイル

`plugins/caption` には、次の 3 つのファイルがあります。一覧の「フォルダを開く」で、このフォルダを開けます。

| ファイル | 中身 |
|---|---|
| `package.json` | プラグインの名前と、どのファイルに何が書いてあるか |
| `src/commands.ts` | コマンドの定義。名前、説明、パラメータを書く |
| `src/web.ts` | 描画。コマンドを実行したときに、画面に何を出すかを書く |

サンプルのままでも、`@caption-hello こんにちは` と書くと、画面に「こんにちは」と出るコマンドとして動きます。ここからは、このサンプルを書き換えて `@caption` にします。

## コマンドを定義する

`src/commands.ts` を次のように書き換えます。

```ts
import { defineCommandPlugin, t, type CommandDefinition } from "@liminalia/sdk";

/** 画面の中央に短い文（テロップ）を表示するコマンド。 */
const caption: CommandDefinition = {
  name: "caption",
  summary: "テロップを表示する。画面の中央に短い文を出し、time のあいだ表示してから消す",
  positional: ["text"],
  params: {
    text: t.required(t.text("表示する文")),
    time: t.duration("表示しておく時間", "2s"),
    wait: t.bool("消えるまで次に進まない", true),
  },
  example: "@caption 三日後",
  waits: true,
  keywords: ["テロップ", "字幕"],
};

export default defineCommandPlugin({ name: "caption", commands: [caption] });
```

| 項目 | 意味 |
|---|---|
| `name` | シナリオで書くコマンドの名前（`@caption`）。英小文字、数字、`-` で書く |
| `summary` | コマンドの説明。補完の候補やコマンドリファレンスに出る |
| `positional` | 名前なしで渡せるパラメータ。`@caption 三日後` の「三日後」が `text` になる |
| `params` | パラメータと、その型、説明、既定値 |
| `example` | 書き方の例。右側のパネル（「コマンドの編集」）とコマンドリファレンスに出る |
| `waits` | 演出の終わりを待ってから次の行へ進むか |
| `keywords` | 検索用のキーワード。AI がコマンドを選ぶときなどに使う |

パラメータの型は `t.text`（プレイヤーに見せる文。翻訳の対象になる）、`t.string`（文字）、`t.number`（数）、`t.bool`（true か false）、`t.duration`（`500ms` や `2s` のような時間）などから選びます。型を定義しておくと、`time=fast` のような誤った値を事前のチェックで検出できます。

## 描画を書く

`src/web.ts` を次のように書き換えます。

```ts
import { defineWebPlugin } from "@liminalia/sdk/web";

/** @caption の描画。文を出して、time のあいだ表示してから消す。 */
export default defineWebPlugin({
  name: "caption",
  extensions: {
    renderers: {
      caption: async (ctx, args, wait) => {
        const el = document.createElement("div");
        el.textContent = String(args.text);
        Object.assign(el.style, {
          position: "absolute", left: "50%", top: "40%", translate: "-50% 0",
          padding: "12px 32px", background: "rgb(0 0 0 / 0.6)", color: "#fff", fontSize: "32px", borderRadius: "8px",
        });
        ctx.layers.overlay.append(el);
        // ctx.time は、スキップ中は 0 を返す（演出が一瞬で終わる）
        const shown = el
          .animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: ctx.time(Number(args.time)) })
          .finished.catch(() => {})
          .then(() => el.remove());
        if (wait) await shown;
      },
    },
  },
});
```

- `renderers` の `caption` が、`@caption` を実行したときに呼ばれます。`args` には、既定値を補ったパラメータが入ります。時間（`time`）はミリ秒の数値です。
- `ctx.layers.overlay` は、メッセージウィンドウより手前に重なるレイヤーです。
- 演出の時間は、`ctx.time()` に渡して返ってきた値を使います。スキップ中は 0 が返り、演出が一瞬で終わります。
- `wait` が `true` のときは、テロップが消えるまで次の行へ進みません。

## シナリオで使う

ファイルを保存したら、画面右上の「…」（その他）メニューから「更新」（⌘⇧R）をクリックします。Studio がプラグインの変更を検知して再起動し、新しいコマンドを読み込みます。`lim studio` で開いている場合は再起動してください。

「シナリオ」画面で、テロップを入れたい位置に `@caption` を書きます。`@` のあとに入力すると `caption` も候補に出て、コマンド行にカーソルを置くと右側のパネルで `text` や `time` を編集できます。

```
@bg library.webp
@caption 放課後
　放課後の図書室は、いつもより静かだった。
@caption 三日後 time=3s
```

テストプレイで、テロップが表示されてから消え、次の行へ進むことを確認します。

![図書室の背景の中央に「放課後」のテロップが出ているゲームの画面](/shots/h-plugin-command-game.webp)

## コマンドラインで確認する

CLI の `lim` を使うと、プロジェクトのフォルダで次のコマンドを実行して動作を確認できます。

```bash
lim check       # text が無い @caption や、time=fast のような値を、行番号つきで検出する
lim reference   # コマンドリファレンスの「プラグイン caption のコマンド」に @caption が載る
lim trace start # 画面なしで流し、@caption に渡ったパラメータを出す
```

たとえば `@caption` とだけ書くと、`lim check` は「@caption には text が必要です」と報告し、修正案に `@caption 三日後` を出します。

## 次に読むもの

このテロップのように、出して消えるだけのコマンドは、セーブとロードを気にせずに作れます。画面に残り続けるもの（スタンプや、置いたままの画像）を出すコマンドは、状態を記録して、ロードしたときに画面を再構成する処理も書きます。書き方は[プラグインの書き方](/docs/plugins/)にあり、画面にスタンプを押す `@stamp` を例に説明しています。
