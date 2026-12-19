---
title: AI アシスタントをつなぐ
category: ai
order: 1
summary: Claude Desktop、Claude Code、Codex に Liminalia の MCP サーバーを登録し、接続を確認して最初の依頼を送る手順
---

Claude Desktop、Claude Code、Codex を接続すると、プロジェクトの作成やシナリオの執筆、構文チェック、スクリーンショットの撮影を依頼できます。接続には、AI が外部ツールを扱うための仕組み MCP（Model Context Protocol）を使用します。

- **デスクトップ版の Studio がある場合**：Studio のメニューから登録できます。
- **コマンドラインで使う場合**：アシスタントに `lim mcp` を登録します。

## デスクトップ版の Studio からつなぐ

デスクトップ版の Studio では、メニューから登録できます。Node.js や npm は不要です。

1. メニューの「ヘルプ」から「AI のアシスタントにつなぐ…」を選びます。
2. 接続するアシスタントを「Claude Desktop」「Claude Code」「Codex」から選びます。
3. 「AI が作品を置き、触ってよいフォルダ」を選び、「このフォルダにする」をクリックします。初期状態では、ドキュメントフォルダ内の `Liminalia` が選ばれています。
4. 「つなぎました」と表示されたら、選んだアシスタントを終了して起動し直します。

選んだアシスタントに応じて、次のように登録されます。

| アシスタント | 登録内容 |
|---|---|
| Claude Desktop | `claude_desktop_config.json` の `mcpServers` に `liminalia` を追加する。他のサーバーの設定はそのまま残し、変更前の内容は同じ場所に `.bak` を付けて保存する |
| Claude Code | `claude mcp add-json --scope user liminalia …` を実行する。`claude` コマンドがインストールされている必要がある |
| Codex | `~/.codex/config.toml`（環境変数 `CODEX_HOME` があれば、そのフォルダの `config.toml`）の `[mcp_servers.liminalia]` セクションを書き換える。他のセクションはそのまま残す |

登録した MCP サーバーは、デスクトップ版 Studio に同梱されたエンジンで動作します。

## 設定を手で書いてつなぐ

コマンドラインの `lim` が使える場合は、アシスタントの設定に `lim mcp` を追加します。`lim` のインストール方法は[コマンドラインで始める](/docs/start/)をご覧ください。

`--root` で、AI にプロジェクトの作成や編集を許可するフォルダを指定します。省略時は `~/Liminalia` です。

### Claude Code

ターミナルで次のコマンドを実行します。

```bash
claude mcp add --scope user liminalia -- lim mcp --root ~/Liminalia
```

`--scope user` を付けると、どのフォルダで Claude Code を起動しても使えます。省略すると、現在のフォルダにあるプロジェクトでのみ有効です。

### Claude Desktop

設定ファイル `claude_desktop_config.json` の `mcpServers` に追加します。ファイルは、Claude Desktop の設定にある「Developer」の「Edit Config」から開けます。

| OS | 設定ファイルの場所 |
|---|---|
| Mac | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Windows | `%APPDATA%\Claude\claude_desktop_config.json` |

```json
{
  "mcpServers": {
    "liminalia": {
      "command": "lim",
      "args": ["mcp", "--root", "~/Liminalia"]
    }
  }
}
```

他の MCP サーバーがすでに設定されている場合は、`mcpServers` 内に `liminalia` の項目だけを追加します。保存したら、Claude Desktop を終了して起動し直します。

### Codex

ターミナルで次のコマンドを実行します。

```bash
codex mcp add liminalia -- lim mcp --root ~/Liminalia
```

`~/.codex/config.toml` に直接記述してもかまいません。Codex の CLI と IDE 拡張機能、ChatGPT のデスクトップアプリはこの設定を共有します。

```toml
[mcp_servers.liminalia]
command = "lim"
args = ["mcp", "--root", "~/Liminalia"]
tool_timeout_sec = 600
```

Codex のツール実行タイムアウトは既定で 60 秒です。書き出し（`build`）は数分かかることがあるため、`tool_timeout_sec` で待機時間を延ばしておきます。`codex mcp add` で登録した場合も、後からこの行を追加できます。

### lim が見つからないとき

アシスタントによってはターミナルと異なる `PATH` でサーバーを起動するため、`lim` が見つからず接続できないことがあります。その場合は、`command` に `lim` の絶対パスを指定します。絶対パスはターミナルで `which lim` を実行して確認できます。

## つながったかを確認する

| アシスタント | 確認方法 |
|---|---|
| Claude Code | ターミナルで `claude mcp list` を実行し、`liminalia` に `✔ Connected` が付いていれば接続済み。起動中は `/mcp` でも確認できる |
| Claude Desktop | 入力欄左下のボタン（Add files, connectors, and more）から「Connectors」の「Manage connectors」を開き、一覧に `liminalia` があれば接続済み |
| Codex | `codex mcp list` の一覧に `liminalia` が表示される。起動中は `/mcp` で利用可能な MCP サーバーを確認できる |

Claude Desktop で接続できない場合はログを確認します。Mac では `~/Library/Logs/Claude/`、Windows では `%APPDATA%\Claude\logs\` にあり、`mcp-server-liminalia.log` に Liminalia MCP サーバーの出力が記録されます。

## 最初に頼む文の例

接続できたら、自然言語で指示を出します。アシスタントは接続時に受け取る案内に従い、初めてシナリオを書く前に `scenario_guide` で書き方ガイドを読み込みます。括弧内は、それぞれの依頼でアシスタントが使うツールです。

- 「Liminalia で、見本の物語が入ったプロジェクトを『星を待つ丘』という題で作って。できたら、タイトル画面のスクリーンショットを見せて」（`create_project`、`screenshot`）
- 「物語の最初に、主人公が朝のラジオで流星群の知らせを聞く短いシーンを追加して。書いたら構文チェックをして、そのシーンのスクリーンショットを撮って」（`scenario_guide`、`write_scenario`、`check`、`screenshot`）
- 「このプロジェクトのシーンのつながりを説明して。一度も通らない行があれば教えて」（`story_map`、`coverage`）
- 「台詞の文字数を話者ごとに出して、表記ゆれの候補も見せて」（`text_stats`）
- 「テーマを和紙にして、タイトル画面で見た目を確認して」（`set_theme`、`screenshot`）
- 「自分で編集したいので、Studio で開いて」（`open_studio`）

Studio でプロジェクトを開いたまま依頼することもできます。アシスタントがシナリオを読み込んだ後に Studio 側で編集された箇所は上書きされません。スクリーンショットも、開いている Studio 上で撮影されます。

これらのツールを実際に呼び出した記録は、[AI と作る流れの実例](/howto/ai-flow/)にあります。ツールの一覧は[AI のアシスタントから使う（MCP）](/docs/mcp/)をご覧ください。

## AI が扱えるファイルの場所

AI がファイルの読み書きを行えるのは、`--root` で指定したフォルダ内に限られます。デスクトップ版の Studio から接続した場合は、設定時に選んだフォルダ内だけです。複数フォルダを許可する場合は `--root` を複数指定するか、環境変数 `LIMINALIA_MCP_ROOTS` に設定します。

AI が読み書きできるシナリオは、シナリオフォルダ（既定は `scenario/`）内の `.lim` ファイルに限られます。変更前の内容は `.liminalia/history/` に保存され、Studio の「変更履歴」から元に戻せます。
