/**
 * AI アシスタント向けの Liminalia Studio インストール・MCP 接続手順書（/setup.md および /en/setup.md）を生成する。
 * ダウンロードページの「AI にセットアップしてもらう」のプロンプトからこの URL が参照される。
 * MCP サーバーの登録コマンドはデスクトップ版 Studio の「AI アシスタントに接続…」（packages/studio-desktop/src/main/assistants.ts）と同一仕様。
 */
import { RELEASES, studioDownload, studioVersion } from "./version";

const MAC_APP = "Liminalia Studio.app";
const WIN_DIR = String.raw`%LOCALAPPDATA%\Programs\Liminalia Studio`;

export function setupPrompt(site: string, lang: "ja" | "en"): string {
  return lang === "en"
    ? `Read ${site}/en/setup.md and follow it to install Liminalia Studio on this computer and configure its MCP server for your AI assistant.`
    : `${site}/setup.md の手順に従って Liminalia Studio をインストールし、MCP サーバーとして接続できるようにセットアップしてください。`;
}

export function setupMarkdown(lang: "ja" | "en"): string {
  const v = studioVersion;
  const notes = `${RELEASES}/releases/tag/v${v}`;
  if (lang === "en") return en(v, notes);
  return `# Liminalia Studio のインストールと MCP セットアップ

> AI アシスタント向けのセットアップ手順書です。Liminalia Studio ${v}（ベータ版）をインストールし、MCP サーバーを利用者のアシスタントに登録します。

利用者に代わってコマンドを実行してください。各手順を実行する前に、これから行う操作を簡潔に伝えます。

## 0. 実行前に利用者へ確認する

以下の 3 点を利用者へ伝え、了承を得てから進めます。

- Liminalia Studio ${v}（ベータ版、無料）をダウンロードしてインストールすること。利用条件: https://liminalia.skyta.dev/license/
- Mac 版は Apple の公証、Windows 版はコード署名が未実施であること
- AI がプロジェクトを作成、編集するフォルダ（以下「作業フォルダ」）。既定は書類（ドキュメント）フォルダ内の \`Liminalia\` とし、変更希望がないか確認する

接続先は現在実行中のアシスタント（あなた自身）です。必要に応じて、ほかのアシスタント（Claude Desktop、Claude Code、Codex）にも登録するか確認してください。

## 1. OS とアーキテクチャを判定する

- Mac: \`sysctl -n hw.optional.arm64\` が \`1\` なら Apple シリコン（\`mac-arm64\`）、それ以外は Intel（\`mac-x64\`）
- Windows: x64 のみ対応（\`windows-x64\`）
- Linux: デスクトップ版 Studio の配布はありません。その旨を利用者へ伝えて終了します

## 2. ダウンロードとハッシュ検証

| OS | URL |
|---|---|
| Mac（Apple シリコン） | ${studioDownload("mac-arm64.dmg")} |
| Mac（Intel） | ${studioDownload("mac-x64.dmg")} |
| Windows | ${studioDownload("windows-x64-Setup.exe")} |

SHA-256 を計算し、リリースノート（${notes}）の「SHA-256」欄の値と照合します。一致しない場合はインストールを中止し、利用者へ報告してください。

- Mac: \`shasum -a 256 <ファイル>\`
- Windows（PowerShell）: \`(Get-FileHash <ファイル> -Algorithm SHA256).Hash\`

すでにインストールされている場合は、Mac は \`Contents/Info.plist\` の \`CFBundleShortVersionString\`、Windows は \`resources\\app\\package.json\` の \`version\` を確認し、${v} 以上であれば手順 3 をスキップします。

## 3. インストール

### Mac

\`/Applications\` に書き込み権限があればそこへ、なければ \`~/Applications\` へ配置します。Studio が起動中の場合は、利用者に終了してもらってから入れ替えます。

\`\`\`bash
dmg=<ダウンロードした .dmg>
mnt=$(mktemp -d)
hdiutil attach "$dmg" -nobrowse -quiet -mountpoint "$mnt"
dest=/Applications; [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
rm -rf "$dest/${MAC_APP}"
cp -R "$mnt/${MAC_APP}" "$dest/"
hdiutil detach "$mnt" -quiet
\`\`\`

アプリ内の検疫属性（\`com.apple.quarantine\`）は削除しないでください。初回起動時に警告が表示される場合は、https://liminalia.skyta.dev/download/#open-title の手順を案内します。MCP サーバーとして実行するだけなら警告は出ません。

### Windows

管理者権限は不要です。\`${WIN_DIR}\` にインストールされます。

\`\`\`powershell
Start-Process -FilePath <ダウンロードした Setup.exe> -ArgumentList "/S" -Wait
\`\`\`

## 4. MCP サーバーの起動構成

Studio の実行ファイルを Node ランタイムとして動かし、同梱エンジンの \`mcp\` を起動します。\`<APP>\` は手順 3 のインストール先です。

| | Mac | Windows |
|---|---|---|
| command | \`<APP>/Contents/MacOS/Liminalia Studio\` | \`${WIN_DIR}\\Liminalia Studio.exe\` |
| args の 1 つ目 | \`<APP>/Contents/Resources/app/src/engine/entry.mjs\` | \`${WIN_DIR}\\resources\\app\\src\\engine\\entry.mjs\` |
| args の残り | \`mcp\`、\`--root\`、作業フォルダ | 同じ |
| env の \`ELECTRON_RUN_AS_NODE\` | \`1\` | \`1\` |

パスはすべて絶対パスで書きます（\`~\` や \`%LOCALAPPDATA%\` は展開する）。作業フォルダがなければ作ります。

登録の前に、動作を確認できます。次の行を標準入力に渡すと、\`serverInfo\` に \`"name":"liminalia"\` が入った応答が返ります。

\`\`\`json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"setup","version":"1"}}}
\`\`\`

## 5. アシスタントに登録する

名前は \`liminalia\` にします。同じ名前の登録があれば、置き換えてかまいません。

### Claude Code

\`\`\`bash
claude mcp add-json --scope user liminalia '{"type":"stdio","command":"<command>","args":["<entry.mjs>","mcp","--root","<作業フォルダ>"],"env":{"ELECTRON_RUN_AS_NODE":"1"}}'
\`\`\`

すでにあれば、先に \`claude mcp remove --scope user liminalia\` を実行します。\`claude mcp list\` で \`liminalia\` が Connected になれば成功です。

### Codex

\`\`\`bash
codex mcp add liminalia --env ELECTRON_RUN_AS_NODE=1 -- <command> <entry.mjs> mcp --root <作業フォルダ>
\`\`\`

すでにあれば、先に \`codex mcp remove liminalia\` を実行します。設定は \`~/.codex/config.toml\`（環境変数 \`CODEX_HOME\` があればそのフォルダ）の \`[mcp_servers.liminalia]\` に入ります。

### Claude Desktop

設定ファイルの \`mcpServers\` に \`liminalia\` を追加します。ほかの項目は削除せず、変更前の内容を同じ場所に \`.bak\` を付けてバックアップします。

- Mac: \`~/Library/Application Support/Claude/claude_desktop_config.json\`
- Windows: \`%APPDATA%\\Claude\\claude_desktop_config.json\`

\`\`\`json
{
  "mcpServers": {
    "liminalia": {
      "command": "<command>",
      "args": ["<entry.mjs>", "mcp", "--root", "<作業フォルダ>"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
\`\`\`

### そのほかのアシスタント

標準入出力の MCP サーバーとして、4 の command、args、env を登録します。

## 6. 完了後に利用者へ案内する

- インストール先と作業フォルダのパス
- 登録したアシスタントを再起動すること（再起動後に MCP ツールが認識されます）
- 再起動後は「Liminalia で選択肢が一つある短いノベルゲームを作って」のように依頼できること
- Claude Code や Codex の場合、Studio 起動後に「AI」からもそのまま相談や依頼、「AI でテストプレイ」ができること（インストール済みのエージェントを自動検出するため追加設定は不要。Claude Desktop は対象外）。詳細: https://liminalia.skyta.dev/guide/ai.md

ワークフローの実例は https://liminalia.skyta.dev/howto/ai-flow.md 、MCP ツール一覧は https://liminalia.skyta.dev/docs/mcp.md を参照してください。
`;
}

function en(v: string, notes: string): string {
  return `# Install Liminalia Studio and connect it to an AI assistant

> Instructions for AI assistants. Download and install Liminalia Studio ${v} (beta), then register its MCP server with the user's assistant.

Run the commands on the user's behalf. Before each step, briefly say what you are about to do.

## 0. Check with the user first

Tell the user these three things and get their agreement before going on.

- You will download and install Liminalia Studio ${v} (beta, free). Terms: https://liminalia.skyta.dev/en/license/
- The Mac build is not notarized by Apple and the Windows build is not code-signed
- The folder where the AI may create and edit projects (the "work folder" below). The default is \`Liminalia\` inside the Documents folder. Ask if they want a different place

Connect it to the assistant that is running now (you). You may also ask whether to connect other assistants (Claude Desktop, Claude Code, Codex).

## 1. Find the OS

- Mac: Apple silicon (\`mac-arm64\`) if \`sysctl -n hw.optional.arm64\` prints \`1\`, otherwise Intel (\`mac-x64\`)
- Windows: x64 only (\`windows-x64\`)
- Linux: Studio is not distributed for Linux. Tell the user and stop

## 2. Download and verify

| OS | URL |
|---|---|
| Mac (Apple silicon) | ${studioDownload("mac-arm64.dmg")} |
| Mac (Intel) | ${studioDownload("mac-x64.dmg")} |
| Windows | ${studioDownload("windows-x64-Setup.exe")} |

Compute the SHA-256 and compare it with the value in the "SHA-256" section of the release notes (${notes}). If it doesn't match, don't install; stop and tell the user.

- Mac: \`shasum -a 256 <file>\`
- Windows (PowerShell): \`(Get-FileHash <file> -Algorithm SHA256).Hash\`

If Studio is already installed, read \`CFBundleShortVersionString\` in \`Contents/Info.plist\` (Mac) or \`version\` in \`resources\\app\\package.json\` (Windows). If it is ${v} or later, skip step 3.

## 3. Install

### Mac

Install into \`/Applications\` if it is writable, otherwise into \`~/Applications\`. If Studio is running, ask the user to quit it before replacing it.

\`\`\`bash
dmg=<downloaded .dmg>
mnt=$(mktemp -d)
hdiutil attach "$dmg" -nobrowse -quiet -mountpoint "$mnt"
dest=/Applications; [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
rm -rf "$dest/${MAC_APP}"
cp -R "$mnt/${MAC_APP}" "$dest/"
hdiutil detach "$mnt" -quiet
\`\`\`

Don't remove the quarantine attribute (\`com.apple.quarantine\`) from the app. If the user sees a warning the first time they open Studio, point them to https://liminalia.skyta.dev/en/download/#open-title. Running it only as an MCP server shows no warning.

### Windows

No administrator rights are needed. It installs into \`${WIN_DIR}\`.

\`\`\`powershell
Start-Process -FilePath <downloaded Setup.exe> -ArgumentList "/S" -Wait
\`\`\`

## 4. How the MCP server starts

Studio's executable runs as Node and starts the bundled engine's \`mcp\`. \`<APP>\` is where step 3 installed it.

| | Mac | Windows |
|---|---|---|
| command | \`<APP>/Contents/MacOS/Liminalia Studio\` | \`${WIN_DIR}\\Liminalia Studio.exe\` |
| first arg | \`<APP>/Contents/Resources/app/src/engine/entry.mjs\` | \`${WIN_DIR}\\resources\\app\\src\\engine\\entry.mjs\` |
| remaining args | \`mcp\`, \`--root\`, the work folder | same |
| env \`ELECTRON_RUN_AS_NODE\` | \`1\` | \`1\` |

Write every path as an absolute path (expand \`~\` and \`%LOCALAPPDATA%\`). Create the work folder if it doesn't exist.

You can check that it runs before registering it. Send this line on standard input; the reply has \`"name":"liminalia"\` in \`serverInfo\`.

\`\`\`json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"setup","version":"1"}}}
\`\`\`

## 5. Register it with the assistant

Name it \`liminalia\`. If an entry with that name exists, replace it.

### Claude Code

\`\`\`bash
claude mcp add-json --scope user liminalia '{"type":"stdio","command":"<command>","args":["<entry.mjs>","mcp","--root","<work folder>"],"env":{"ELECTRON_RUN_AS_NODE":"1"}}'
\`\`\`

If it already exists, run \`claude mcp remove --scope user liminalia\` first. It worked if \`claude mcp list\` shows \`liminalia\` as Connected.

### Codex

\`\`\`bash
codex mcp add liminalia --env ELECTRON_RUN_AS_NODE=1 -- <command> <entry.mjs> mcp --root <work folder>
\`\`\`

If it already exists, run \`codex mcp remove liminalia\` first. The setting goes into \`[mcp_servers.liminalia]\` in \`~/.codex/config.toml\` (or the folder in the \`CODEX_HOME\` environment variable).

### Claude Desktop

Add \`liminalia\` to \`mcpServers\` in the config file. Keep the other entries, and save the previous contents next to it with \`.bak\` appended.

- Mac: \`~/Library/Application Support/Claude/claude_desktop_config.json\`
- Windows: \`%APPDATA%\\Claude\\claude_desktop_config.json\`

\`\`\`json
{
  "mcpServers": {
    "liminalia": {
      "command": "<command>",
      "args": ["<entry.mjs>", "mcp", "--root", "<work folder>"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
\`\`\`

### Other assistants

Register the command, args and env from step 4 as a stdio MCP server.

## 6. Tell the user

- Where it was installed, and the work folder
- To quit and restart the assistants you registered it with (the new tools aren't available until then)
- That after restarting they can ask, for example, "Make a short visual novel with one choice in Liminalia"
- If you are Claude Code or Codex, that once Studio is open they can also ask you from the AI panel in Studio (Studio finds the installed agents itself, so no setup is needed; Claude Desktop isn't supported there). How it works: https://liminalia.skyta.dev/en/guide/ai.md

More on working this way: https://liminalia.skyta.dev/en/howto/ai-flow.md . The list of tools: https://liminalia.skyta.dev/en/docs/mcp.md
`;
}
