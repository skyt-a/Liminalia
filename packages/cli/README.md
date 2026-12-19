# @liminalia/cli (`lim`)

**日本語** | [English](#english)

[Liminalia](https://liminalia.skyta.dev/) のコマンドラインツール `lim` です。プロジェクトの作成、開発サーバーでのテストプレイ、構文チェック、シナリオテスト、ブラウザ、デスクトップ、モバイル向けの書き出し、AI アシスタント連携（MCP サーバー `lim mcp`）を行えます。

> **制作画面（GUI）について**
> `@liminalia/cli` には Liminalia Studio の制作画面は含まれていません。画面で編集するには [Liminalia Studio](https://liminalia.skyta.dev/download/) アプリをダウンロードしてプロジェクトフォルダを開いてください。ブラウザでゲームをテストプレイするには `lim dev` を使います。

## 動作環境

- **Node.js**: 22.23.4 以降の 22 系、24.22.1 以降の 24 系、または 26.12.1 以上
- 画面撮影（`lim shot`）とブラウザ版の自動プレイテスト（`lim playtest`）には Chromium が必要です（`npx playwright install chromium-headless-shell`）

## クイックスタート

```sh
npm install -g @liminalia/cli
lim new my-game --title "わたしの物語"
cd my-game
lim dev              # 表示された URL をブラウザで開いてテストプレイ
lim check            # 構文、ラベル、立ち絵、素材のチェック
lim test             # シナリオテストの実行
lim build browser    # ブラウザ版への書き出し
```

## ドキュメントと関連ツール

- [コマンドラインで始める](https://liminalia.skyta.dev/docs/start/)
- [コマンドリファレンス](https://liminalia.skyta.dev/reference/)
- [VS Code 拡張機能](https://liminalia.skyta.dev/vscode/)（[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia) / [Open VSX](https://open-vsx.org/extension/liminalia/liminalia)）
- [AI アシスタントをつなぐ（MCP）](https://liminalia.skyta.dev/howto/ai-connect/)
- ソースコード: [skyt-a/Liminalia](https://github.com/skyt-a/Liminalia)
- ライセンス: [MIT](https://github.com/skyt-a/Liminalia/blob/main/LICENSE)。書き出したゲームのライセンス表示と素材の扱いは [NOTICE.md](https://github.com/skyt-a/Liminalia/blob/main/NOTICE.md) を参照してください。

---

<a id="english"></a>

## English

`@liminalia/cli` provides the `lim` command-line tool for [Liminalia](https://liminalia.skyta.dev/en/): creating projects, running the browser dev server, syntax checks, script tests, exporting for web, desktop and mobile, and connecting AI assistants over MCP (`lim mcp`).

> **About the Studio editor UI**
> `@liminalia/cli` does not include the Liminalia Studio visual editor UI. To edit visually, download [Liminalia Studio](https://liminalia.skyta.dev/en/download/) and open your project folder. To playtest in your browser from the CLI, use `lim dev`.

### Requirements

- **Node.js**: 22.23.4 or later on 22.x, 24.22.1 or later on 24.x, or 26.12.1 or later
- Screenshots (`lim shot`) and automated browser playtests (`lim playtest`) also require Chromium (`npx playwright install chromium-headless-shell`)

### Quick start

```sh
npm install -g @liminalia/cli
lim new my-game --title "My Story" --lang en
cd my-game
lim dev              # open the URL in your browser to playtest
lim check            # check syntax, labels, sprites and assets
lim test             # run script tests
lim build browser    # export for the browser
```

### Links

- [Start with the command line](https://liminalia.skyta.dev/en/docs/start/)
- [Command reference](https://liminalia.skyta.dev/en/reference/)
- [VS Code extension](https://liminalia.skyta.dev/en/vscode/) ([VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia) / [Open VSX](https://open-vsx.org/extension/liminalia/liminalia))
- [Connect an AI assistant (MCP)](https://liminalia.skyta.dev/en/howto/ai-connect/)
- Source repository: [skyt-a/Liminalia](https://github.com/skyt-a/Liminalia)
- License: [MIT](https://github.com/skyt-a/Liminalia/blob/main/LICENSE). See [NOTICE.md](https://github.com/skyt-a/Liminalia/blob/main/NOTICE.md) for the terms for assets and exported games.
