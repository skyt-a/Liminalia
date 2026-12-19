<div align="center">
  <a href="https://liminalia.skyta.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://liminalia.skyta.dev/brand/logo-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://liminalia.skyta.dev/brand/logo.svg">
      <img alt="Liminalia" src="https://liminalia.skyta.dev/brand/logo.svg" width="360" height="72">
    </picture>
  </a>

  <p><strong>日本語</strong> | <a href="README.en.md">English</a></p>

  <p><strong>AI と相談して書ける、ビジュアルノベルのエンジンと制作ツール</strong></p>

  <p>
    TypeScript 製のオープンソース ノベルゲームエンジン。<br>
    制作アプリの Studio、コマンドラインの <code>lim</code>、VS Code 拡張機能、MCP サーバーを備え、<br>
    Web、Mac、Windows、Linux、Android、iOS 向けに商用ゲームを書き出せます。
  </p>

  <p>
    <a href="https://liminalia.skyta.dev/"><img alt="Website" src="https://img.shields.io/badge/Website-liminalia.skyta.dev-5b76f5?style=flat-square"></a>
    <a href="https://liminalia.skyta.dev/download/"><img alt="Liminalia Studio" src="https://img.shields.io/badge/Studio-Mac_%2F_Windows_%2F_Web-4f46e5?style=flat-square"></a>
    <a href="https://www.npmjs.com/package/@liminalia/cli"><img alt="@liminalia/cli on npm" src="https://img.shields.io/badge/npm-%40liminalia%2Fcli-2563eb?style=flat-square"></a>
    <a href="https://www.npmjs.com/package/@liminalia/sdk"><img alt="@liminalia/sdk on npm" src="https://img.shields.io/badge/npm-%40liminalia%2Fsdk-2563eb?style=flat-square"></a>
    <a href="https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia"><img alt="VS Code Marketplace" src="https://img.shields.io/badge/VS_Code-Marketplace-7c3aed?style=flat-square"></a>
    <a href="https://open-vsx.org/extension/liminalia/liminalia"><img alt="Open VSX" src="https://img.shields.io/badge/Open_VSX-Extension-7c3aed?style=flat-square"></a>
    <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-0d9488?style=flat-square"></a>
  </p>

  <p>
    <a href="https://liminalia.skyta.dev/">公式サイト</a> /
    <a href="https://liminalia.skyta.dev/download/">ダウンロード</a> /
    <a href="https://liminalia.skyta.dev/try/">ブラウザで試す</a> /
    <a href="https://liminalia.skyta.dev/tutorial/">チュートリアル</a> /
    <a href="https://liminalia.skyta.dev/guide/">Studio ガイド</a> /
    <a href="https://liminalia.skyta.dev/reference/">リファレンス</a> /
    <a href="https://liminalia.skyta.dev/plugins/">プラグイン</a> /
    <a href="https://liminalia.skyta.dev/migrate/">他エンジンから移行</a>
  </p>

  <p>
    <a href="https://liminalia.skyta.dev/">
      <img alt="Liminalia Studio のシナリオ編集画面とライブプレビュー" src="https://liminalia.skyta.dev/studio-mock/ja.webp" width="920">
    </a>
  </p>
</div>

---

## 目次

- [特徴](#特徴)
- [制作ツールと関連パッケージ](#制作ツールと関連パッケージ)
- [はじめかた](#はじめかた)
- [プロジェクト構成とシナリオ例](#プロジェクト構成とシナリオ例)
- [コマンドライン（`lim`）](#コマンドラインlim)
- [書き出し](#書き出し)
- [プラグインと他エンジンからの移行](#プラグインと他エンジンからの移行)
- [モノレポ構成](#モノレポ構成)
- [ドキュメント](#ドキュメント)
- [開発](#開発)
- [ライセンス](#ライセンス)

---

## 特徴

- **実行前に誤りを見つけられる `.lim` シナリオ**
  1行で意味が閉じる見通しのよいテキスト形式です。存在しない立ち絵の差分、未定義のジャンプ先、時間の単位抜け、参照切れの素材などを、テストプレイの前に行番号と修正案つきで検出します（[シナリオ形式の仕様](docs/design/format.md)）。
- **同じプロジェクトをどの制作スタイルでも共有**
  専用アプリの **Liminalia Studio**、普段のエディタ（**VS Code 拡張機能**）と **`lim` コマンド**、ローカルの **AI エージェント**のどれを使っても、同じ `.lim` ファイルと `liminalia.json`、`cast.json` をそのまま扱えます。AI を使わずに最初から最後まで制作することもできます。
- **DOM と CSS による日本語組版と標準システム画面**
  jQuery に依存しない TypeScript 製プレイヤーです。ルビ、禁則処理、字下げはブラウザの組版機能で描画し、タイトル画面、セーブ、ロード、バックログ、オート、スキップ、コンフィグ、クイックメニュー、おまけ（CG、回想、音楽、実績、用語集）、多言語切替、ボイス連番再生、口パクとまばたき、NVL、パーティクル、ゲームパッドとタッチ操作を標準で備えています。
- **JSON で完結する状態管理と自動テスト**
  変数、背景、立ち絵、再生中の音声、乱数シードまでプレーンな JSON データだけで保持します。どの行からでも本番と同じ状態を即座に再現でき、シナリオテスト（`.limtest`）、全ルートテスト、セーブデータの互換チェック、多言語での文字はみ出し検出を自動化できます。
- **ローカル AI エージェントとの共同編集と MCP 連携**
  Studio 上で行やシーンを選んで手元の Claude Code、Codex、Gemini CLI などに相談し、分離された作業コピー上のインライン差分を確認して採用できます。`lim mcp` で MCP サーバーを起動すれば、外部の AI アシスタントから構文チェック、到達ルート探索、画面撮影を実行できます（[MCP ガイド](docs/mcp.md)）。

<table>
  <tr>
    <td width="50%" valign="top">
      <img alt="Liminalia Studio のチェック画面" src="https://liminalia.skyta.dev/studio-mock/check-ja.webp">
      <p align="center"><sub>構文チェック、修正案の適用、全ルートテスト、文字数と表記ゆれの集計</sub></p>
    </td>
    <td width="50%" valign="top">
      <img alt="Liminalia の標準プレイヤー画面" src="https://liminalia.skyta.dev/shots/g4-smile.webp">
      <p align="center"><sub>DOM と CSS による組版、立ち絵演出、カスタマイズ可能な標準システム画面</sub></p>
    </td>
  </tr>
</table>

---

## 制作ツールと関連パッケージ

制作スタイルに合わせて、GUI アプリ、CLI、エディタ拡張、プラグイン SDK を組み合わせて利用できます。

<table>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://liminalia.skyta.dev/download/">
        <img alt="Liminalia Studio" src="https://liminalia.skyta.dev/brand/icon-128.png" width="44" height="44">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://liminalia.skyta.dev/download/">Liminalia Studio</a></strong>（デスクトップ版 / ブラウザ版）<br>
      ターミナル不要の制作アプリ。ライブプレビュー付きのシナリオ編集、フローチャート、立ち絵の位置調整、構文チェック、全ルートテスト、AI 相談と AI でテストプレイ、各プラットフォームへの書き出しを1つの画面で行えます。<br>
      <sub>
        <a href="https://liminalia.skyta.dev/download/">ダウンロード（Mac / Windows）</a> /
        <a href="https://github.com/skyt-a/liminalia-releases/releases/latest">GitHub Releases</a> /
        <a href="https://liminalia.skyta.dev/try/">ブラウザで試す</a> /
        <a href="https://liminalia.skyta.dev/guide/">Studio ガイド</a> /
        ソース: <a href="packages/studio-desktop"><code>packages/studio-desktop</code></a>, <a href="packages/studio"><code>packages/studio</code></a>, <a href="packages/studio-mobile"><code>packages/studio-mobile</code></a>
      </sub>
    </td>
  </tr>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://www.npmjs.com/package/@liminalia/cli">
        <img alt="@liminalia/cli" src="https://img.shields.io/badge/CLI-2563eb?style=for-the-badge&logo=gnubash&logoColor=white" height="28">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://www.npmjs.com/package/@liminalia/cli"><code>@liminalia/cli</code></a></strong>（コマンドラインツール <code>lim</code>）<br>
      プロジェクトの作成、開発サーバー（<code>lim dev</code>）、構文チェック（<code>lim check</code>）、シナリオテスト（<code>lim test</code>）、マルチプラットフォーム書き出し（<code>lim build</code>）、他エンジンからのインポート、AI 連携用の MCP サーバー（<code>lim mcp</code>）を提供します。<br>
      <sub>
        <a href="https://www.npmjs.com/package/@liminalia/cli">npm</a> /
        <a href="https://liminalia.skyta.dev/docs/start/">コマンドラインで始める</a> /
        <a href="docs/ci.md">CI 連携</a> /
        <a href="packages/cli/README.md">パッケージ README</a> /
        ソース: <a href="packages/cli"><code>packages/cli</code></a>
      </sub>
    </td>
  </tr>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia">
        <img alt="Liminalia for VS Code" src="https://img.shields.io/badge/VS%20Code-7c3aed?style=for-the-badge&logo=vscodium&logoColor=white" height="28">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://liminalia.skyta.dev/vscode/">Liminalia for VS Code</a></strong>（<code>liminalia.liminalia</code>）<br>
      VS Code や Cursor などの互換エディタで <code>.lim</code> シナリオを執筆するための拡張機能。シンタックスハイライト、リアルタイム構文チェック、入力補完、ホバー説明、定義へ移動、一括の名前変更、Quick Fix、ここからテストプレイに対応しています。<br>
      <sub>
        <a href="https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia">VS Code Marketplace</a> /
        <a href="https://open-vsx.org/extension/liminalia/liminalia">Open VSX</a> /
        <a href="https://liminalia.skyta.dev/vscode/">紹介ページ</a> /
        <a href="packages/vscode/README.md">パッケージ README</a> /
        ソース: <a href="packages/vscode"><code>packages/vscode</code></a>
      </sub>
    </td>
  </tr>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://www.npmjs.com/package/@liminalia/sdk">
        <img alt="@liminalia/sdk" src="https://img.shields.io/badge/SDK-0d9488?style=for-the-badge&logo=typescript&logoColor=white" height="28">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://www.npmjs.com/package/@liminalia/sdk"><code>@liminalia/sdk</code></a> と公式プラグイン</strong><br>
      カスタムコマンド、前景レイヤー描画、ミニゲーム画面、Studio パネル拡張、インポート設定を作成するための公式 TypeScript SDK。Live2D、Spine、リモート接続などの公式プラグインも公開しています。<br>
      <sub>
        <a href="https://www.npmjs.com/package/@liminalia/sdk">npm</a> /
        <a href="https://liminalia.skyta.dev/plugins/">公式プラグイン一覧</a> /
        <a href="https://github.com/skyt-a/liminalia-plugin">プラグインリポジトリ</a> /
        <a href="docs/plugins.md">プラグイン作成ガイド</a> /
        <a href="packages/sdk/README.md">パッケージ README</a> /
        ソース: <a href="packages/sdk"><code>packages/sdk</code></a>
      </sub>
    </td>
  </tr>
</table>

---

## はじめかた

### 1. Liminalia Studio（GUI アプリ）で始める

コマンドラインや Node.js のインストールなしで始められます。

1. [ダウンロードページ](https://liminalia.skyta.dev/download/)から Mac 版（`.dmg`）または Windows 版（`Setup.exe`）を入手して起動します（インストール不要の[ブラウザ体験版](https://liminalia.skyta.dev/try/)もあります）。
2. スタート画面で「新規プロジェクト」を選び、テンプレートや画面サイズを指定して作成します。
3. シナリオの執筆、プレビュー確認、テストプレイ、書き出しまでアプリ内で完結します。使い方は[チュートリアル](https://liminalia.skyta.dev/tutorial/)と [Studio ガイド](https://liminalia.skyta.dev/guide/)を参照してください。

### 2. npm の `@liminalia/cli` で始める

普段のエディタ、Git、CI、AI エージェントと組み合わせて制作する場合の手順です。

- **必要な Node.js**: `22.23.4` 以上の 22 系、`24.22.1` 以上の 24 系、または `26.12.1` 以上
- 画面撮影（`lim shot`）とブラウザ版の自動プレイテスト（`lim playtest`）を使う場合は Chromium（`npx playwright-core install chromium-headless-shell` または環境変数 `LIMINALIA_CHROMIUM`）が必要です。
- npm 版の `@liminalia/cli` には Studio の GUI クライアントは同梱されていません。GUI で編集する場合は [Liminalia Studio](https://liminalia.skyta.dev/download/) アプリで同じプロジェクトフォルダを開くか、下の「このリポジトリから動かす」手順を使ってください。

```bash
npm install -g @liminalia/cli
lim new my-game --title "わたしの物語"
cd my-game
lim dev              # 表示された URL をブラウザで開いてテストプレイ
lim check            # 全シナリオと素材参照のチェック
lim build browser    # ブラウザ版への書き出し
```

### 3. このリポジトリから動かす

リポジトリの開発には [`.nvmrc`](.nvmrc) の Node.js と [`package.json`](package.json) で指定した pnpm を使います。Corepack がない環境では `npm install -g pnpm@11.25.0` で導入し、以下の `corepack enable pnpm` は省略してください。

エンジン本体や Studio のソースコードを手元で動かす場合の手順です。

```bash
git clone https://github.com/skyt-a/Liminalia.git
cd Liminalia
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm run lim new ../my-game --title "わたしの物語"
pnpm run lim studio ../my-game   # ブラウザで Studio と開発サーバーを起動
pnpm run studio:desktop ../my-game  # デスクトップ版 Studio（Electron）を起動
```

---

## プロジェクト構成とシナリオ例

`lim new` で作成されるプロジェクトは、プレーンテキストの設定ファイルと `.lim` シナリオで構成されます。Studio 専用の一時データや履歴は `.liminalia/` に分離され、ゲーム本体のファイルを汚しません。

```text
my-game/
  liminalia.json     プロジェクト設定（ID、タイトル、画面サイズ、プラグイン、書き出し設定）
  cast.json          話者とキャラクター立ち絵（立ち絵セット、差分、枠と立ち位置）の定義
  scenario/*.lim     シナリオファイル（サブフォルダも可）
  assets/            素材（bgimage/ fgimage/ image/ bgm/ sound/ voice/ video/ others/）
  tests/*.limtest    シナリオの自動テストとセーブ互換フィクスチャ（任意）
  lang/*.json        多言語翻訳ファイル（任意）
```

### `.lim` シナリオの書き方

```lim
# start
@bgm quiet_night.wav volume=40
@bg library.webp time=800ms
　放課後の図書室は、いつもより静かだった。
@chara 栞 normal at=center
栞「こんにちは。この図書室ははじめてですか？」
@chara 栞 smile
栞「よかったら、一冊借りていきませんか」
@choice
  - 星の図鑑を借りる -> #stars
  - 古い童話集を借りる -> #tales
@end

# stars
@set game.book = "星の図鑑"
@chara 栞 surprised
栞「星の図鑑ですか。今夜は晴れるそうですよ」
@jump #ending
```

コマンドの一覧とパラメータは[コマンドリファレンス](https://liminalia.skyta.dev/reference/)および [docs/commands.md](docs/commands.md) を参照してください。`lim new` の既定テンプレートに含まれるサンプル素材（背景、立ち絵、BGM、効果音）は CC0 1.0 で提供されており、自由に差し替えや削除ができます（詳細は [NOTICE.md](NOTICE.md)）。

---

## コマンドライン（`lim`）

プロジェクトフォルダ内で実行する場合は `<プロジェクト>` 引数を省略できます。すべてのコマンドで `--lang en`（英語出力）と `--restricted`（プロジェクト内プラグインを読み込まない制限モード）を利用できます。

| 用途 | 主なコマンド |
|---|---|
| プロジェクト作成と開発 | `lim new`（新規作成、ひな形指定、他エンジンからの新規取り込み）、`lim dev`（プレイヤー開発サーバーと立ち絵調整画面）、`lim studio`（ブラウザ制作画面） |
| チェックとテスト | `lim check`（構文と素材参照の検証、`--fix` で一括修正）、`lim test`（`.limtest` とセーブ互換テスト）、`lim coverage`（網羅率と到達エンディング）、`lim overflow`（文字のはみ出しとルビ重なり検出）、`lim playtest`（Chromium での通し実行） |
| 調査と整形 | `lim query`（ラベル、変数、素材の定義と参照箇所）、`lim reach`（指定行やエンディングへの到達ルート探索）、`lim fmt`（コマンド行の整形）、`lim rename`（参照を含む一括名前変更）、`lim stats`（文字数と表記ゆれ集計） |
| 書き出しと配信 | `lim build`（各 OS / ブラウザ / モバイル向け書き出し）、`lim doctor`（ビルドに必要な外部ツールの診断）、`lim size`（容量内訳）、`lim unused`（未使用素材の候補）、`lim pack` / `lim patch` / `lim publish`（追加パック、差分パッチ、Steam 配信） |
| 翻訳、収録、拡張、AI | `lim i18n`（翻訳ファイルの同期と CSV / XLIFF 入出力）、`lim voice-script` / `lim voice-lock`（収録用の台本の出力とボイス番号固定）、`lim psd`（PSD / PSB 立ち絵取り込み）、`lim plugin`（プラグイン検索と作成）、`lim mcp`（AI アシスタント向け MCP サーバー） |

<details>
<summary><strong>すべての <code>lim</code> コマンド一覧（50 コマンド）を表示</strong></summary>

<!-- lim-commands -->
```bash
# プロジェクト作成と開発サーバー
lim new      <フォルダ> [--title "…"] [--id …] [--size 1920x1080] [--novel] [--no-title-screen] [--blank] [--ci] [--ai] [--lang en] [--template フォルダ] [--from URL]
lim dev      [プロジェクト] [--port 5180]
lim studio   [プロジェクト] [--port 5180]
lim version

# 構文チェック、テスト、ルート解析
lim check    [プロジェクト] [--json] [--lang en] [--github] [--strict] [--fix code,…]
lim explain  [コード] [--lang en]
lim query    [プロジェクト] <label|var|asset> [名前] [--json] [--lang en]
lim trace    [プロジェクト] <ファイル[#ラベル]> [--choose 1,0] [--set game.x=1] [--from-state save.json] [--max-pages N] [--json]
lim test     [プロジェクト] [--record-saves | --check-saves] [--json] [--github] [--lang en]
lim reach    [プロジェクト] <ファイル#ラベル | ファイル:行 | --ending 名前 | --endings> [--timeout 秒] [--json]
lim coverage [プロジェクト] [--runs 8] [--seeds 1] [--route-runs 8] [--min-lines 80] [--require-endings] [--github]
lim overflow [プロジェクト] [--language en] [--json] [--github]
lim regress  [プロジェクト] [--update]
lim playtest [プロジェクト] [--runs 3] [--rebuild] [--fast] [--shots]
lim profile  [プロジェクト] [--pages 30] [--lang en]
lim shot     [プロジェクト] [ファイル[#ラベル]] [--skip N] [--title] [--screen 画面] [--video]

# 編集補助、集計、校正、収録、多言語
lim fmt      [プロジェクト] [--check] [--indent 2|tab|keep]
lim rename   [プロジェクト] <label|file|variable|character|speaker|asset|macro> <古い名前> <新しい名前>
lim migrate  [プロジェクト] [--check] [--keep-behavior]
lim stats    [プロジェクト] [--lang en]
lim prose    [プロジェクト] <extract|apply> [ファイル]
lim script-export [プロジェクト] [--format text|html]
lim voice-lock [プロジェクト]
lim voice-script [プロジェクト] [--lang en]
lim i18n     [プロジェクト] <言語> [--export csv|xliff] [--import ファイル] [--stamp-ids]
lim psd      [プロジェクト] <ファイル.psd> <キャラクター名>
lim screens  [プロジェクト] <copy|diff|reset|js> <画面>
lim reference [プロジェクト] [--json] [--lang en]

# 他エンジンからのインポートと書き戻し
lim import       [プロジェクト] [--assets]
lim import-renpy [プロジェクト] <ファイル.rpy かフォルダ>
lim import-ink   [プロジェクト] <ファイル.ink>
lim import-yarn  [プロジェクト] <ファイル.yarn かフォルダ>
lim import-twine [プロジェクト] <ファイル.twee かフォルダ>
lim backport     [プロジェクト] --base <基準>

# 書き出し、配信、アップデート、保守
lim build    [プロジェクト] <browser|mac|windows|linux|android|ios|all> [--zip] [--dmg] [--aab] [--device] [--archive]
lim doctor   [プロジェクト] [--target android,ios]
lim size     [プロジェクト] [書き出し先]
lim unused   [プロジェクト] [--all]
lim clean    [プロジェクト] [--keep 2] [--dry-run]
lim crash    [プロジェクト] <記録.json>
lim pack     [プロジェクト] <パックのフォルダ> [--encrypt]
lim patch    [プロジェクト] --base <前の書き出し>
lim update-key [プロジェクト]
lim update-manifest [プロジェクト] --base-url <URL> [--pack パック] [--sign-key 鍵]
lim publish  [プロジェクト] <steam|itch>

# プラグインと AI アシスタント連携
lim plugin   <search|install|new> [引数]
lim mcp      [--root フォルダ]
lim ai-guide [プロジェクト] [--claude] [--check]
lim context  [プロジェクト] <ファイル:行 | ファイル#ラベル> [--json]
lim gate     [作業コピー] [--added ファイル:行] [--before 元のプロジェクト]
```

</details>

---

## 書き出し

Liminalia Studio の「書き出し」画面、または `lim build` コマンドから、1つのプロジェクトを複数のプラットフォームへ書き出せます。書き出し前にはシナリオと素材参照のチェックが自動で実行されます。

| 書き出し先 | コマンド例 | 出力形式と特徴 |
|---|---|---|
| **ブラウザ（Web / PWA）** | `lim build browser [--zip]` | 静的 Web サーバーや itch.io、GitHub Pages にそのまま配置できるフォルダと `.zip` |
| **macOS** | `lim build mac [--zip] [--dmg]` | Apple Silicon / Intel 対応の `.app`、`.zip`、`.dmg`（Developer ID 署名と公証に対応） |
| **Windows** | `lim build windows` | x64 / arm64 実行ファイル、`.zip`、NSIS インストーラー（Mac や Linux からも Wine 不要で生成可能） |
| **Linux** | `lim build linux` | x64 / arm64 実行ファイルと `.tar.gz` |
| **Android** | `lim build android [--aab]` | Android SDK から直接生成する `.apk` と Google Play 向けの `.aab`（Google Play Games 実績対応） |
| **iOS / iPadOS** | `lim build ios [--device \| --archive]` | WKWebView ベースの Xcode プロジェクト、実機転送、App Store 向け `.ipa`（Game Center 実績対応） |
| **Steam** | `lim publish steam` | SteamPipe によるアップロード、実績、統計、DLC パック、差分パッチに対応 |

素材の音声 / 画像圧縮（`build.browser.compress`、`build.desktop.compress`、`build.mobile`）、アセット暗号化、コード署名と公証、自動アップデート配信、各ストアへの提出手順は [docs/distribution.md](docs/distribution.md) と[対応環境ページ](https://liminalia.skyta.dev/platforms/)を参照してください。

### 遊べる環境

書き出したゲームの動作環境の下限は以下のとおりです。

- **ブラウザ版**: Chrome / Edge 99 以降、Safari 15.4 以降、Firefox 97 以降
- **デスクトップ版**: Electron 同梱ランタイム（macOS、Windows、Linux）
- **モバイル版**: iOS 15.4 以降、Android System WebView 99 以降

---

## プラグインと他エンジンからの移行

### プラグイン拡張

作品固有のカスタムコマンド、演出、ミニゲーム画面、システム画面の差し替え、Studio のパネル拡張は、`@liminalia/sdk` を使ったプラグインとして追加できます。

- **公式プラグインの導入**: Live2D、Spine、スマートフォン接続などの[公式プラグイン](https://liminalia.skyta.dev/plugins/)は、Studio のプラグイン画面または `lim plugin search` / `lim plugin install <ID>` で導入できます。
- **独自プラグインの作成**: `lim plugin new <名前> [--template minigame]` でひな形を生成できます。パッケージの `exports` に `./commands`（コマンド仕様と処理）、`./web`（描画と画面）、`./studio` / `./studio-server`（Studio 拡張）、`./import`（`.ks` 取り込み設定）を必要に応じて公開します。詳細は [docs/plugins.md](docs/plugins.md) と [`examples/stamp-plugin`](examples/stamp-plugin)、[`examples/training-plugin`](examples/training-plugin) を参照してください。

### 他エンジンからの移行

既存のシナリオと素材を `.lim` プロジェクトへ変換して取り込めます（[移行ガイド](https://liminalia.skyta.dev/migrate/)）。

- **TyranoScript / TyranoBuilder**: `lim new my-game --from-tyrano <フォルダ>` または `lim import`。標準の立ち絵コマンドや Tyrano Tatie の設定を `cast.json` と `@chara` に変換し、本文が `.ks` と一字一句一致するかを照合します。`.lim` 側の編集を `.ks` へ書き戻す `lim backport` にも対応しています（[docs/tyrano-import.md](docs/tyrano-import.md)、[docs/tyrano-backport.md](docs/tyrano-backport.md)）。
- **Ren'Py / Ink / Yarn Spinner / Twine**: `--from-renpy`、`--from-ink`、`--from-yarn`、`--from-twine`（または `lim import-*` と Studio のテキストインポート）で `.lim` に変換します（[docs/ink-yarn-import.md](docs/ink-yarn-import.md)）。

---

## モノレポ構成

このリポジトリはエンジン本体、制作ツール、CLI、VS Code 拡張機能、公式サイトを含むモノレポです。npm には [`@liminalia/cli`](https://www.npmjs.com/package/@liminalia/cli) と [`@liminalia/sdk`](https://www.npmjs.com/package/@liminalia/sdk) の2パッケージを公開しています。

### コアエンジンとプレイヤー

| ディレクトリ | パッケージ名 | 役割 |
|---|---|---|
| [`packages/lang`](packages/lang) | `@liminalia/lang` | `.lim` シナリオの構文解析、式評価、コマンドレジストリ、静的チェック |
| [`packages/runtime`](packages/runtime) | `@liminalia/runtime` | JSON 状態ベースのランタイム実行器と画面なしの `HeadlessHost` |
| [`packages/std`](packages/std) | `@liminalia/std` | 全プロジェクトに標準搭載される組み込みコマンド群（画像、レイヤー、フィルター、立ち絵移動、動画、画面効果） |
| [`packages/screens`](packages/screens) | `@liminalia/screens` | 標準システム画面（タイトル、セーブ / ロード、バックログ、コンフィグなど）のテンプレートと標準文言 |
| [`packages/web`](packages/web) | `@liminalia/web` | ブラウザプレイヤー（DOM、CSS、Web Audio）と開発用の立ち絵位置調整画面 |
| [`packages/desktop`](packages/desktop) | — | デスクトップ版ゲーム（Mac / Windows / Linux）の書き出し用 Electron ランタイム外枠 |

### 制作ツールとエディタ連携

| ディレクトリ | パッケージ名 | 役割 |
|---|---|---|
| [`packages/studio`](packages/studio) | `@liminalia/studio` | Liminalia Studio の制作画面クライアントと開発サーバー |
| [`packages/studio-desktop`](packages/studio-desktop) | `@liminalia/studio-desktop` | Mac / Windows 向けのデスクトップ制作アプリ（Electron） |
| [`packages/studio-mobile`](packages/studio-mobile) | `@liminalia/studio-mobile` | PC ブラウザでローカルフォルダを編集する PWA 版 Studio とスマートフォン接続画面 |
| [`packages/vscode`](packages/vscode) | `@liminalia/vscode` | VS Code / Open VSX 拡張機能と `.lim` 用の言語サーバー（LSP） |
| [`packages/editor`](packages/editor) | `@liminalia/editor` | Studio と VS Code 拡張機能が共有する名前変更、ここからテストプレイ、通信プロトコル |
| [`packages/agents`](packages/agents) | `@liminalia/agents` | ローカル AI エージェント（Claude Code、Codex、ACP、CLI）への作業コピー委譲と差分取り込み |

### CLI、プラグイン基盤、インポート

| ディレクトリ | パッケージ名 | 役割 |
|---|---|---|
| [`packages/cli`](packages/cli) | `@liminalia/cli` | `lim` コマンドラインツール本体と MCP サーバー |
| [`packages/sdk`](packages/sdk) | `@liminalia/sdk` | プラグイン作成用の公式 SDK（型定義と定義ヘルパー） |
| [`packages/plugin-host`](packages/plugin-host) | `@liminalia/plugin-host` | プラグインの読み込み、仕様生成、境界チェック |
| [`packages/project`](packages/project) | `@liminalia/project` | `liminalia.json` と `cast.json` の読み込み、JSON Schema 生成、プラグイン解決 |
| [`packages/ks-import`](packages/ks-import) | `@liminalia/ks-import` | TyranoScript（`.ks`）の字句解析、構造変換、本文照合 |
| [`packages/story-import`](packages/story-import) | `@liminalia/story-import` | Ren'Py（`.rpy`）、Ink（`.ink`）、Yarn Spinner（`.yarn`）、Twine（`.twee`）の `.lim` 変換 |

### サイト、テンプレート、サンプル

| ディレクトリ | 内容 |
|---|---|
| [`site/`](site) | [公式サイト](https://liminalia.skyta.dev/)（Astro、インタラクティブ案内ゲーム、ブラウザ体験版、チュートリアル、リファレンス） |
| [`templates/`](templates) | `lim new` が使用する日本語 / 英語プロジェクトと GitHub Actions CI のひな形 |
| [`examples/`](examples) | 短編サンプルプロジェクト（[`lighthouse`](examples/lighthouse)、[`lighthouse-en`](examples/lighthouse-en)）とプラグイン実装例（[`stamp-plugin`](examples/stamp-plugin)、[`training-plugin`](examples/training-plugin)） |
| [`scripts/`](scripts) | リント、公開パッケージの境界検査、npm パッケージ組み立て、リリース補助スクリプト |

---

## ドキュメント

### 公式サイトのガイド

- [はじめての方へ](https://liminalia.skyta.dev/start/) / [チュートリアル（全章）](https://liminalia.skyta.dev/tutorial/) / [ブラウザで試す](https://liminalia.skyta.dev/try/)
- [Liminalia Studio ガイド](https://liminalia.skyta.dev/guide/) / [やりたいこと別ガイド（How-to）](https://liminalia.skyta.dev/howto/)
- [コマンドと関数のリファレンス](https://liminalia.skyta.dev/reference/) / [用語集](https://liminalia.skyta.dev/glossary/) / [FAQ](https://liminalia.skyta.dev/faq/)
- [公式プラグイン一覧](https://liminalia.skyta.dev/plugins/) / [VS Code 拡張機能](https://liminalia.skyta.dev/vscode/) / [他エンジンからの移行](https://liminalia.skyta.dev/migrate/) / [作品紹介](https://liminalia.skyta.dev/showcase/)

### リポジトリ内の技術資料（`docs/`）

- **シナリオ仕様とコマンド**: [シナリオ形式 `.lim` v1](docs/design/format.md) / [形式の実装規則](docs/design/format-rules.md) / [組み込みと標準コマンド一覧](docs/commands.md) / [画面の文言規則](docs/design/wording.md)
- **プレイヤーと画面カスタマイズ**: [標準プレイヤーの仕様](docs/player.md) / [システム画面一覧と撮影](docs/screens.md) / [画面テンプレートの編集](docs/design/screen-templates.md)
- **デザイン**: [Studio の画面設計（英語）](DESIGN.md) / [公式サイトの画面設計（英語）](site/DESIGN.md)
- **制作ツールとエディタ**: [Liminalia Studio の仕組み](docs/studio.md) / [ブラウザ版 Studio とリモート接続](docs/studio-mobile.md) / [Studio での動画録画](docs/studio-record-video.md) / [立ち絵の位置調整画面](docs/cast-editor.md) / [VS Code 拡張機能](docs/vscode.md)
- **AI、CI、集計**: [MCP サーバー連携](docs/mcp.md) / [CI と自動テスト](docs/ci.md) / [文字数と表記ゆれの集計](docs/text-stats.md)
- **プラグインと外部ランタイム**: [プラグインの書き方](docs/plugins.md) / [Live2D と Spine 連携](docs/live2d-spine.md)
- **移行と書き戻し**: [TyranoScript のインポート](docs/tyrano-import.md) / [TyranoScript の挙動記録](docs/tyrano-semantics.md) / [`.ks` への書き戻し](docs/tyrano-backport.md) / [Ink、Yarn、Ren'Py、Twine のインポート](docs/ink-yarn-import.md)
- **配布とリリース管理**: [ゲームの配布、署名、ストア提出](docs/distribution.md) / [バージョニング](docs/versioning.md) / [リリース手順](docs/release.md) / [変更履歴](CHANGELOG.md)

---

## 開発

不具合報告、ドキュメント改善、機能提案の手順は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。Node.js のバージョンは [`.nvmrc`](.nvmrc) に合わせています。

```bash
pnpm install --frozen-lockfile
pnpm run typecheck      # TypeScript の型チェック
pnpm run lint           # Biome とエラー握りつぶし検査（差分のみは pnpm run lint:changed）
pnpm run public:check   # npm 公開パッケージと拡張機能の依存境界チェック
pnpm test               # 単体テストと結合テスト（Vitest）
```

公式サイト（[`site/`](site)）をローカルでビルドまたは検証する場合:

```bash
pnpm --dir site install --frozen-lockfile
pnpm --dir site run build
pnpm --dir site run check
```

デスクトップ版 Studio の起動とローカルパッケージ生成:

```bash
pnpm run studio:desktop examples/lighthouse
pnpm run studio:package mac --arch arm64 --no-install --no-archive
```

---

## ライセンス

- **エンジンと技術文書**: このリポジトリの自作コードとドキュメントは [MIT ライセンス](LICENSE) で提供しています。改変、商用利用、再配布が可能です。
- **書き出したゲーム**: 制作したゲームのシナリオや素材の権利は作者および各権利者に帰属します。ゲームのソースコード公開、ロイヤリティの支払い、スタッフロールへのエンジン名表記は不要です（書き出し時に生成される `THIRD_PARTY_LICENSES.txt`、デスクトップ版では Electron のライセンスファイルも同梱して配布してください）。
- **サンプル素材と公式ロゴ**: 指定されたテンプレートおよびサンプルの素材は CC0 1.0 です。公式ロゴ、ワードマーク、製品アイコンの扱いは [NOTICE.md](NOTICE.md) に従います。作品のクレジットに任意でロゴを表示する場合は[ロゴ利用ガイド](https://liminalia.skyta.dev/license/logo/)を参照してください。

<p>
  <a href="https://liminalia.skyta.dev/license/logo/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://liminalia.skyta.dev/brand/made-with-liminalia-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="https://liminalia.skyta.dev/brand/made-with-liminalia.png">
      <img alt="Made with Liminalia" src="https://liminalia.skyta.dev/brand/made-with-liminalia.png" width="122" height="40">
    </picture>
  </a>
</p>
