# @liminalia/sdk

**日本語** | [English](#english)

[Liminalia](https://liminalia.skyta.dev/) 向けのプラグインを作成するための公式 SDK（型定義、コマンド、状態、データ宣言、描画や Studio 拡張のインターフェース）です。MIT ライセンスで公開されています。

## インストール

実行時には `lim`（`@liminalia/cli`）および Liminalia Studio 側の実装が使われるため、プラグインプロジェクトでは `devDependencies` に追加します。

```sh
npm install --save-dev @liminalia/sdk
```

プラグインのテストでシナリオを構文解析、検査、ヘッドレス実行する場合は、`@liminalia/cli` も `devDependencies` に入れて `@liminalia/cli/testing` を利用してください。

## 基本の例

```ts
import { defineCommandPlugin, t } from "@liminalia/sdk";

export default defineCommandPlugin({
  name: "sample",
  commands: [
    {
      name: "hello",
      summary: "メッセージを出力する",
      params: {
        who: { type: t.string(), required: true },
      },
      run: () => {},
    },
  ],
});
```

エントリポイント: `@liminalia/sdk`、`@liminalia/sdk/std`、`@liminalia/sdk/web`、`@liminalia/sdk/studio`、`@liminalia/sdk/studio-server`、`@liminalia/sdk/import`

## ドキュメント

- [はじめてのコマンドを作る](https://liminalia.skyta.dev/howto/plugin-command/)
- [プラグインの書き方](https://liminalia.skyta.dev/docs/plugins/)
- ソースコード: [skyt-a/Liminalia](https://github.com/skyt-a/Liminalia)
- ライセンス: MIT（[LICENSE](LICENSE)）

---

<a id="english"></a>

## English

Official SDK for writing plugins for [Liminalia](https://liminalia.skyta.dev/en/) (types, command definitions, `defineState`, `defineData`, and entry points for rendering, Studio panels, Studio server routes and importers). Licensed under MIT.

### Install

At runtime, plugins use the implementation provided by `lim` (`@liminalia/cli`) and Liminalia Studio, so install `@liminalia/sdk` in `devDependencies`:

```sh
npm install --save-dev @liminalia/sdk
```

To parse, check and run scripts headlessly in plugin tests, also install `@liminalia/cli` in `devDependencies` and import from `@liminalia/cli/testing`.

### Minimal example

```ts
import { defineCommandPlugin, t } from "@liminalia/sdk";

export default defineCommandPlugin({
  name: "sample",
  commands: [
    {
      name: "hello",
      summary: "Print a message",
      params: {
        who: { type: t.string(), required: true },
      },
      run: () => {},
    },
  ],
});
```

Entry points: `@liminalia/sdk`, `@liminalia/sdk/std`, `@liminalia/sdk/web`, `@liminalia/sdk/studio`, `@liminalia/sdk/studio-server`, `@liminalia/sdk/import`

### Links

- [Make your first command](https://liminalia.skyta.dev/en/howto/plugin-command/)
- [Writing plugins](https://liminalia.skyta.dev/en/docs/plugins/)
- Source repository: [skyt-a/Liminalia](https://github.com/skyt-a/Liminalia)
- License: MIT ([LICENSE](LICENSE))
