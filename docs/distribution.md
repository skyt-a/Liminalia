# 配布とアップデート

商業ノベルゲームとして販売する際に必要となる、書き出し後の配布やアップデートの仕組みをまとめる。いずれも `liminalia.json` の `build` と環境変数で設定し、未指定の項目はこれまでどおりの動作で書き出す。秘密鍵やパスワードは環境変数で渡し、`liminalia.json` には環境変数名のみを記載する。
制作アプリ自体の署名と更新については「[制作アプリ（Liminalia Studio）の配布](#制作アプリliminalia-studioの配布)」を参照。

書き出しに必要なツールがそろっているかは、`lim doctor [プロジェクト] [--target mac,windows,linux,android,ios,steam,update]` で一括確認できる。対象は Node、Chromium、Electron、ffmpeg、cwebp、Developer ID と公証の認証情報、makensis、osslsigncode、Android SDK、JDK、bundletool、リリース署名鍵、Xcode、署名チーム、App Store Connect API キー、steamcmd とデポ、更新署名用の秘密鍵、暗号化キーなど。プロジェクト設定で使用するものと `--target` で指定したターゲットに必要なものが不足していれば「×」とインストール手順を表示し、終了コード 1 で終了する。自動インストールや鍵生成は行わない。

## コード署名と公証

### Mac（Developer ID と公証）

`build.mac.signIdentity`（環境変数 `LIMINALIA_MAC_SIGN_IDENTITY` が優先）にキーチェーン内の署名証明書名または SHA-1 を指定すると、アプリの内部（ヘルパーアプリ、フレームワーク、ネイティブライブラリ）から順に、hardened runtime、entitlements、タイムスタンプを付与して署名する（`@electron/osx-sign`）。未指定または `-` の場合は、従来どおりアドホック署名（ローカルの Mac でのみ動作）となる。

```json
"build": { "mac": { "signIdentity": "Developer ID Application: Example Inc. (ABCDE12345)", "notaryProfile": "liminalia-notary" } }
```

- entitlements を省略すると、Electron に必要な権限（JIT とその実行メモリ）を自動生成する。Steam 連携版では Valve が署名した Steam ライブラリを読み込むため、ライブラリ検証も無効化する。独自の plist を使う場合は `build.mac.entitlements` にパスを指定する
- 公証は認証情報が設定されていれば自動で実行する（`build.mac.notarize: false` または `LIMINALIA_NOTARIZE=0` で署名のみにできる）。認証情報は次のいずれかを使う
  - キーチェーンプロファイル（推奨）: `build.mac.notaryProfile` または `LIMINALIA_NOTARY_PROFILE`（`xcrun notarytool store-credentials <名前>` で作成）
  - App Store Connect API キー: `LIMINALIA_NOTARY_KEY`（`.p8` のパス）、`LIMINALIA_NOTARY_KEY_ID`、`LIMINALIA_NOTARY_ISSUER`
  - Apple ID: `LIMINALIA_NOTARY_APPLE_ID`、`LIMINALIA_NOTARY_PASSWORD`（アプリ用パスワード）、`LIMINALIA_NOTARY_TEAM_ID`
- 公証ではアプリを zip 化して `xcrun notarytool submit --wait` で送信し、通過後に `xcrun stapler staple` でチケットを付与し、`spctl` で Gatekeeper の通過を検証する。失敗した場合は `notarytool log` の理由を表示して中断する（処理には数分かかる）
- 署名と公証は macOS 上でのみ実行できる。証明書がキーチェーンに見つからなければ、ビルド前に中断する

### Windows（Authenticode）

`build.windows.sign` に証明書（PFX）とパスワードの環境変数、または外部の署名コマンドを指定する。実行ファイルとインストーラー（`build.windows.installer`）の両方に署名する。

```json
"build": { "windows": { "sign": { "pfx": "certs/code-signing.pfx", "passwordEnv": "LIMINALIA_WIN_PFX_PASSWORD" } } }
```

- PFX による署名は、Windows では `signtool`（Windows SDK）、macOS と Linux では `osslsigncode`（`brew install osslsigncode`、`apt install osslsigncode`）を使う。RFC 3161 タイムスタンプは `timestampUrl`（既定 `http://timestamp.digicert.com`）で指定する。パスワードはコマンド引数に出さない。Windows では Windows PowerShell の標準入力で受け取り、PFX 内の中間証明書も含めて専用の一時ユーザー証明書ストアに読み込む。秘密鍵付きの証明書は署名用の 1 枚だけにする。SignTool にはその拇印を渡す。成功時も失敗時も秘密鍵を削除してストアを解除する。プロセスの強制終了時は後処理が実行されないことがある。macOS と Linux では本人のみ読み取り可能な一時ファイル経由で渡す
- 環境変数 `LIMINALIA_WIN_PFX`（PFX のパス）と `LIMINALIA_WIN_SIGN_COMMAND` は `liminalia.json` より優先される。ツールのパスは `LIMINALIA_OSSLSIGNCODE` と `LIMINALIA_SIGNTOOL` で指定できる
- 2023 年以降、OV や EV の証明書はハードウェア（トークンやクラウド HSM）に鍵を保管するため、PFX で渡せないことが多い。その場合は外部の署名コマンドを使い、`{file}` を署名対象ファイルのパスに置き換えて実行する。以下は Azure Trusted Signing を macOS や Linux から [jsign](https://ebourg.github.io/jsign/) で呼び出す例。
  ```json
  "build": { "windows": { "sign": { "command": ["jsign", "--storetype", "TRUSTEDSIGNING", "--keystore", "weu.codesigning.azure.net", "--alias", "account/profile", "--tsaurl", "http://timestamp.acs.microsoft.com", "{file}"] } } }
  ```
  アクセストークンなどの秘密情報は jsign の仕様に従って渡す。コマンドはシェルを介さず実行するため、`$VAR` のような環境変数展開は行われない。秘密情報は `liminalia.json` に書かず、外部コマンドが環境変数やファイルから直接読み込む構成にする
- ツール（`osslsigncode`、`signtool`）や証明書、パスワードが不足している場合は、理由とインストール手順を表示してビルド前に中断する。`ifMissing: "skip"` を指定すると、警告のみを出して署名なしで書き出す（手元でのテストビルド向け）

## Windows のインストーラー

`build.windows.installer` を `true`（またはオブジェクト設定）にすると、`lim build windows` がフォルダと zip に加えて `<名前>_<バージョン>_Setup.exe` を生成する。NSIS の `makensis` を使用し、署名設定があればインストーラーにも署名する。

```json
"build": { "windows": { "installer": { "perMachine": false, "desktopShortcut": true, "languages": ["ja", "en"] } } }
```

- インストーラーの UI は日本語と英語に対応し、Windows の表示言語に合わせて選択される（`languages` で絞り込み可能）。インストール先の選択や、完了画面での起動とデスクトップショートカット作成を選べる
- スタートメニューにショートカットを作成し、「アプリと機能」にアンインストーラーを登録する。アンインストール時はインストールしたファイルのみを削除し、インストール先にプレイヤーが配置したファイルやセーブデータは残す。旧バージョンがすでに存在する場合は、旧アンインストーラーを実行してから新しいバージョンをインストールする
- 既定は現在のユーザーのみを対象とし（`%LOCALAPPDATA%\Programs\<名前>`、管理者権限不要）、`perMachine: true` にすると全ユーザー向け（Program Files、管理者権限が必要）になる
- ビルドには `makensis` が必要。macOS は `brew install makensis`、Linux は `apt install nsis`、Windows は https://nsis.sourceforge.io/Download から導入し、必要に応じて `LIMINALIA_MAKENSIS` でパスを指定する。見つからない場合はインストール手順を表示してビルド前に中断する（`LIMINALIA_INSTALLER=0` でインストーラー生成を省略できる）
- アンインストーラー（`Uninstall.exe`）はインストール実行時に生成されるため、コード署名は付かない

## アイコン

`build.icon` に 1024px の PNG を指定すると、Mac 版（`.icns`）、Windows 版（`.ico`、`build.winIcon` で `.ico` を直接指定することも可能）、Linux 版（`.desktop` 用アイコン）、ブラウザ版（ホーム画面用アイコン）、スマホ版のアイコンを自動生成する。テンプレート（`lim new`）には仮のアイコン `icon.png` が含まれている。

- `build.icon` が未設定、ファイルが存在しない、またはテンプレートの仮アイコンのままの場合、デスクトップ版の書き出し時に警告を出す（未設定時は Mac 版が Electron の既定アイコン、Windows 版と Linux 版はアイコンなしになる）
- Steam 連携版（`build.steam`）では、警告ではなくエラーとしてビルドを中断する

## 配る形（zip と dmg）

Windows 版は既定でフォルダと zip を生成する（`LIMINALIA_ZIP=0` で省略可能）。Mac 版とブラウザ版は指定したときのみ zip や dmg を生成する。

```json
"build": { "mac": { "zip": true, "dmg": true }, "browser": { "zip": true } }
```

```bash
lim build mac,browser --zip --dmg   # その書き出しだけ作る（--zip は Mac 版とブラウザ版の zip、--dmg は Mac 版の dmg）
```

| 設定 | 出力物 |
|---|---|
| `build.mac.zip` | アプリの隣に `<名前>.zip` を生成する。`ditto -c -k --sequesterRsrc --keepParent` を使い、フレームワーク内のシンボリックリンク、実行権限、署名を保持する（Finder の「圧縮」と同じ形式で、macOS での展開が前提） |
| `build.mac.dmg` | アプリの隣に `<名前>.dmg` を生成する。`hdiutil` でアプリと `/Applications` へのシンボリックリンク `Applications` を同梱し、ドラッグでインストールできる形式にする。ボリューム名には出力ファイル名を使う |
| `build.browser.zip` | `<out>/browser/<id>.zip` を生成する。書き出しフォルダの中身をそのまま圧縮して `index.html` をルートに配置するため、itch.io の HTML5 ゲームとしてそのままアップロードできる |

- 設定の優先順位は、`lim build` の `--zip` や `--dmg` オプション、環境変数 `LIMINALIA_ZIP` と `LIMINALIA_DMG`（`1` または `0`）、`liminalia.json` の順
- 公証を行う場合は、staple 済みのアプリをパッケージ化する（dmg 自体には署名せず、内部のアプリが staple 済みとなる）。起動検証よりも前に、クリーンな状態のアプリをパッケージ化する
- dmg は macOS でのみ作成できる（ほかの OS で `build.mac.dmg` が有効な場合はビルド前に中断する）
- サードパーティ製ライブラリのライセンス文書も同梱される。すべてのターゲットでゲーム内に `THIRD_PARTY_LICENSES.txt`（Liminalia の実行部分と Vite の読み込み処理の著作権表示と許諾文）を含め、ブラウザ版はフォルダと zip のルートに配置する。デスクトップ版は Electron の `LICENSE` および `LICENSES.chromium.html` と並べ、Windows 版と Linux 版はアプリフォルダ内、Mac 版はアプリの隣に配置し、Mac の zip と dmg にもアプリと同梱する。手動でパッケージ化し直す場合も、この 3 ファイルを含める
- `lim build` はビルド開始前に必要なディスク空き容量を見積もり、不足していれば中断する。見積もり対象は Electron 本体、`assets.asar`、暗号化素材のコピー、zip、dmg、インストーラーなど。同一ディスク内の素材コピーはクローン扱いで容量をほぼ消費しないため除外し、実データを書き込む asar、暗号化、アーカイブ類を合算する。一時フォルダが別ディスクにある場合は、作業容量をそちらの空き容量と比較する
- 制作アプリの書き出し画面でも、Mac やブラウザを選択すると「配る形」が表示される。変更内容は即座に `liminalia.json` に保存され、`lim build` と設定を共有する

### 配布サイズ（エンジンバンドル、言語ファイル、Mac の CPU）

- 書き出すエンジンバンドル（`engine/*.js`）からは、コマンドの説明文（要約、パラメータ説明、例、検索キーワードとその英語）を除外する。これらは制作画面、VS Code、`lim reference` が参照するもので、プレイヤー側では使わない。バンドルサイズは書き出しの進捗（「エンジンとプラグイン」）および `lim size` で確認できる。エンジンリポジトリでは、テンプレート作品のバンドルが gzip 後 230 KB を超えるとテスト（`packages/cli/test/engine-bundle.test.ts`）が失敗する
- Electron の言語ファイル（Windows と Linux の `locales/*.pak`、Mac の `*.lproj`）は、作品の対応言語（`languages`）と英語のみを含める（中国語は簡体字と繁体字の両方）。OS 言語のファイルが無い場合、Electron のメニューや確認ダイアログは英語表示になる。ほかの言語を残す場合は `build.desktop.locales` に配列で指定し（例: `["fr", "ko"]`）、`"all"` で全言語を残せる
- Mac 版は既定で universal（Apple Silicon と Intel の両対応）として書き出す。プレイヤーが自身の Mac の CPU を意識せず単一ファイルで導入でき、Intel Mac も macOS 26 までサポートされるため既定値は変えていない。アーキテクチャごとに分けると Electron 本体が片方分になり、サイズは約半分になる（テンプレート作品では universal がアプリ 493 MB、zip 222 MB なのに対し、arm64 単体はアプリ 257 MB、zip 118 MB）。`build.mac.arch`（`"universal"`、`"arm64"`、`"x64"`）または環境変数 `LIMINALIA_MAC_ARCH`（優先）で単一アーキテクチャに絞れる
- Windows 版と Linux 版の CPU は既定で x64。`build.windows.arch`（`"x64"`、`"arm64"`、`"ia32"`）と `build.linux.arch`（`"x64"`、`"arm64"`）、または環境変数 `LIMINALIA_WINDOWS_ARCH` と `LIMINALIA_LINUX_ARCH`（優先）で変更できる
- 環境変数 `LIMINALIA_ARCH` は、ターゲット別の環境変数が未設定の場合に全ターゲットへ適用される（Mac 用の `universal` は Windows と Linux では無視される）。ターゲットに非対応の値を指定した場合はビルド前に中断する（例: `LIMINALIA_ARCH=ia32 lim build mac,windows` は Mac で中断されるため、ターゲットごとに異なる指定をする場合はターゲット別の環境変数を使う）

```json
"build": { "mac": { "arch": "arm64" }, "windows": { "arch": "ia32" }, "linux": { "arch": "arm64" } }
```

```bash
LIMINALIA_MAC_ARCH=arm64 lim build mac --zip   # Apple Silicon 用
LIMINALIA_MAC_ARCH=x64 lim build mac --zip     # Intel 用
LIMINALIA_MAC_ARCH=arm64 LIMINALIA_WINDOWS_ARCH=ia32 lim build mac,windows   # 一度の書き出しで先ごとに
```

### Linux 版

Linux 版は既定でフォルダと `<名前>.tar.gz` を生成する（`LIMINALIA_ZIP=0` で省略可能）。`tar.gz` は書き出し処理側で直接生成し、所有者を root（0）、パーミッションをディレクトリと実行ファイルは 755、その他は 644 に統一する。作成者の UID やユーザー名は含めず、Windows 上で書き出しても実行権限が付与される。

| ファイル | 内容 |
|---|---|
| `<実行ファイル>.sh` | 起動スクリプト。Chromium の sandbox が使えない環境（Ubuntu 24.04 以降は AppArmor でユーザー名前空間を制限しており、展開しただけでは `chrome-sandbox` が root の setuid にならない）では `--no-sandbox` を付けて起動する。`LIMINALIA_SANDBOX=1` で付与を無効化、`0` で常に付与する |
| `<id>.desktop` | アプリケーションメニュー用の定義ファイル。展開先フォルダから起動スクリプトを参照できるよう、起動時にスクリプト自身が現在の絶対パスへ `Exec` と `Icon` を書き換える。一度起動したあと `~/.local/share/applications/` へコピーするとメニューに表示される |
| `icon.png` | `build.icon`（PNG）のコピー。`.desktop` 用アイコンとして使われる |

- 実行ファイル（`build.executableName`、未設定時はプロジェクト ID）を直接起動してもよい（sandbox が有効な環境なら同様に動作する）
- Steam で配信する場合は、起動オプションに起動用 `.sh` スクリプトを指定する

## デスクトップ版の Electron の Fuses

デスクトップ版（Mac、Windows、Linux）は、ビルド後かつ署名の前に Electron の Fuses（実行ファイルに埋め込む機能フラグ）を変更する。標準状態の Electron では、`ELECTRON_RUN_AS_NODE` による Node としての起動、`NODE_OPTIONS` によるコード注入、`--inspect` による内部デバッグ（暗号化キーの抽出を含む）が可能になってしまうためである。

| Fuse | 既定 | 意味 |
|---|---|---|
| `RunAsNode` | 無効 | `ELECTRON_RUN_AS_NODE=1` でゲームの実行ファイルを Node として起動できなくする |
| `EnableNodeOptionsEnvironmentVariable` | 無効 | `NODE_OPTIONS` を読み込まない |
| `EnableNodeCliInspectArguments` | 無効 | `--inspect` などのデバッグ引数を受け付けない |
| `OnlyLoadAppFromAsar` | asar 有効時に有効 | `resources/app.asar` のみを読み込み、`resources/app` フォルダの配置による差し替えを防ぐ |
| `EnableEmbeddedAsarIntegrityValidation` | asar 有効時、Mac と Windows で有効 | `app.asar` と `assets.asar` のファイル一覧が改ざんされていれば起動しない |

- asar の完全性検証では、ビルド時に `app.asar` のハッシュを埋め込み（Mac は `Info.plist` の `ElectronAsarIntegrity` と Electron Framework 内、Windows は実行ファイルのリソース）、後から追加する `assets.asar` も同じ一覧へ登録する。一覧にない asar が含まれていると起動しないためである。未対応バージョンの Electron などで追加できなかった場合は警告を出し、完全性検証を無効にして書き出す
- Linux 版の Electron は asar の完全性検証に対応していないため、Linux 版では有効にしない
- `build.asar` が `false`（または `LIMINALIA_ASAR=0`）の場合、asar 関連の 2 項目は無効にする
- 個別に変更する場合は `build.desktop.fuses` に Fuse 名と `true` または `false` を指定する。`build.desktop.fuses` 自体を `false` にすると Fuses を一切変更しない

```json
"build": { "desktop": { "fuses": { "EnableEmbeddedAsarIntegrityValidation": false } } }
```

埋め込まれた値は `npx @electron/fuses read --app <アプリ>`（Mac は `.app`、Windows は `.exe`、Linux は実行ファイル）で確認できる。
制作アプリ（Liminalia Studio）でも `NODE_OPTIONS` は無効化している。一方、`RunAsNode` は AI アシスタントがアプリの実行ファイルで MCP サーバーを起動するため、`--inspect` はビルド済みアプリを検証する Playwright が接続するため、それぞれ有効のまま残している。

## 書き出したページ（CSP、題、ホーム画面の絵）

ブラウザ版とデスクトップ版の `index.html` には Content Security Policy（`<meta http-equiv="Content-Security-Policy">`）を挿入する。ゲーム内で読み込むリソースを同一オリジンに限定し、外部スクリプトやインラインスクリプトの実行を防ぐ。

| ディレクティブ | 既定 |
|---|---|
| `script-src` | エンジンファイルと、書き出し時に `index.html` へ挿入する Service Worker 登録スクリプトのハッシュ |
| `style-src` | `'self' 'unsafe-inline'`（エンジンが要素へインラインスタイルを設定するため） |
| `img-src`、`media-src`、`font-src`、`connect-src` | `'self' data: blob:`（セーブ用サムネイルや合成した立ち絵など）。`connect-src` には `build.crashReport.url`、`build.analytics.url`、テスト版では `build.feedback.url` の送信先も追加する |
| `object-src`、`frame-src`、`worker-src`、`manifest-src`、`base-uri` | `'self'`（`worker-src` は `blob:` も許可） |
| `form-action` | `'none'` |

外部 API や動画埋め込み、WebAssembly などを使うプラグインを導入する場合は、`build.csp` でディレクティブごとに許可先を追加する。個別ディレクティブに `false` を指定するとその項目を除外でき、`build.csp` 全体を `false` にすると CSP を出力しない。

```json
"build": { "csp": { "connect-src": ["https://api.example.com"], "frame-src": ["https://www.youtube.com"], "script-src": ["'wasm-unsafe-eval'"] } }
```

- ページタイトル（`<title>`）には作品の `title`、説明（`<meta name="description">` とホーム画面用マニフェストの説明）には `liminalia.json` の `description` を設定する。SNS 共有用の Open Graph（`og:title`、`og:description`）にも同じ値が入る（画像は公開先の絶対 URL が必要なため出力しない）
- ページの言語（`<html lang>` とマニフェストの `lang`）には原文の言語（`languages` の先頭、未設定なら `ja`）を設定する
- ホーム画面用アイコンは `build.icon`（PNG）から自動生成する（192px、512px、円形トリミング対応の maskable 512px、iPhone 向けの `apple-touch-icon` 180px）
- 拡大を禁止する指定（`user-scalable=no`）は付与しない。ゲーム画面側は CSS の `touch-action` でダブルタップやピンチによる拡大を抑えているため、操作感は変わらない

## テスト版（遊びながら指摘を残す）

テスターや依頼主へ渡すビルドに、プレイしながら該当シーンへ指摘を残せる機能を追加する。製品版の書き出しには含まれない（無効時は関連コードごとエンジンバンドルから除外される）。

```bash
lim build [プロジェクト] browser --feedback     # テスト版（Mac 版などでも同じ）
```

```json
"build": {
  "feedback": { "url": "https://example.com/feedback" },
  "variants": { "test": { "feedback": true } }
}
```

- テスト版を有効にするには、`lim build --feedback`、制作アプリの書き出し画面にある「テスト版」、または `feedback: true` を設定したエディション（`--variant test`）のいずれかを使う
- テスト版は製品版とは別の出力先に書き出す。ブラウザ版は `<out>/browser/<id>-test`（エディション指定時は `<id>-<名前>-test`）、デスクトップ版とスマホ版はファイル名に `_test` を付ける（例: `<out>/windows/<名前>_test_<日時>/`）。Windows のインストーラーも製品版とは別アプリとして登録され、`project/build.json` と `build-history.jsonl` に `feedback: true` が記録される
- テスト版では、シナリオやキャラクターから参照されているのに未作成の画像と音声を仮素材に置き換えて書き出す。画像は「MISSING」と素材名を描画したプレースホルダー（サイズは開発サーバーと同じく、背景は画面サイズ、立ち絵は人型、通常画像は 16:9）、音声は無音となる。これにより、素材がそろう前からシナリオを通しで読める。動画など他種別の不足素材や、大文字小文字のみ異なるファイル名はテスト版でもエラーで中断する。製品版では従来どおり不足素材があれば中断する
- `lim publish itch`、`lim publish steam`、`lim update-manifest`、`lim patch` は、アップロード対象または比較元がテスト版の場合に誤公開を防ぐため中断する。意図して扱う場合は `--allow-test` を付ける
- テスト版のゲームでは、画面左上の「指摘」ボタンまたは F8 キーを押すと、現在のページのスクリーンショットを撮影して指摘入力画面を開く。記録にはシナリオのファイル名と行番号、ページキー（行の増減があっても同じページを特定する識別子）、スクリーンショット、投稿者名（端末に記憶）、時刻、バージョン、エディションが含まれる
- `build.feedback.url` を設定していれば、指摘を JSON（`kind: "liminalia-feedback"`）で POST 送信する（受信側サーバーは `build.crashReport` と同様に自前で用意する）。未設定の場合は `<プロジェクト ID>-<日時>.liminalia-feedback.json` として保存して共有する（スマホ版は共有シートが開く）
- 受け取った指摘は、Studio のコメント画面にある「指摘を取り込む…」から該当シナリオ行のコメントとして取り込める（`docs/studio.md` の「コメント」を参照）。サーバー側で受信した JSON も同じ形式のファイルにすれば取り込める

スクリーンショットは指摘画面上でドラッグして範囲を囲める。操作記録がある場合は「操作記録を添付」を選ぶと、クリックなどの手順も添えられる（既定はオフ）。Studio のコメントから操作を再現して到達画面を確認でき、CLI でも `lim playtest --recording` で再現できる。

## 止まったときの記録とソースマップ

書き出したゲームは、未捕捉の例外を 1 件記録する（[player.md の「クラッシュレポート」](player.md#クラッシュレポート)）。`build.crashReport.url` を設定すると、次回起動時にプレイヤーへ送信許可を確認したうえで JSON を POST する（受信側サーバーは自前で用意する）。許可後は応答を待たずに起動を続け、送信は 5 秒で打ち切る。記録には以下の項目が含まれる。

| 項目 | 内容 |
|---|---|
| `message`、`stack`、`kind` | エラーメッセージとスタックトレース。`kind` は `error`（未捕捉の例外）または `rejection`（未処理の Promise 拒否） |
| `source` | 例外が発生したコード位置（書き出したバンドルの `engine/….js:行:桁`、`error` のみ） |
| `at`、`step` | 最後に表示したページ（`ファイル:行`）と実行中コマンドの位置（ページ途中のコマンドで停止した場合） |
| `trail`、`diagnostics` | 停止前に表示した直近 10 ページと、実行時の診断ログ（直近 10 件、`ファイル:行 [code] メッセージ`） |
| `version`、`build`、`engine`、`platform`、`language`、`screen`、`userAgent`、`date` | 作品のバージョン、書き出し日時、エンジンバージョン（`project/build.json` の `engine`）、実行環境（`browser`、`desktop`、`ios`、`android`）、言語、画面サイズ、ブラウザ、発生日時 |

`stack` と `source` の位置は圧縮済みバンドル上の座標のため、元のソースコード位置へ復元するにはソースマップを使う。生成方法は `build.sourcemap` で指定する（既定は生成しない）。

```json
"build": { "sourcemap": "separate" }
```

- `"separate"`: 配布物には含めず、出力先の `sourcemaps/<プロジェクト ID>-<書き出し日時>/` へ退避する。日時がクラッシュレポートの `build` と一致するため、対応するソースマップを特定して `lim crash` で復元できる。ビルドごとに増えるため、ベース名ごとに新しい方から `build.keepSourcemaps`（未設定時は `build.keep`）件だけ残して古いものを削除する（下の「書き出しの片付け」）。公開済みバージョンの解析用に長期保管する場合は、`build.keepSourcemaps` を増やすか `0`（削除しない）にするか、`dist` の外へコピーしておく
- `"include"`: 配布物へ直接同梱する。プレイヤー側の開発者ツールから元のソースコードや作品のプラグインコードも参照できるため、公開前に方針を検討する

環境変数 `LIMINALIA_BUILD_SOURCEMAP=1` を設定した場合も `"include"` と同様に同梱される（バンドル内訳の調査向け）。

受け取ったクラッシュレポートを `lim crash` へ渡すと、レポート内の `build` 日時から対応する退避ソースマップを選び、`source` と `stack` を元のファイル名と行番号へ復元してシナリオ位置（`at`、`step`、`trail`、`diagnostics`）と並べて表示する。ソースマップを別フォルダへ退避している場合は `--maps` でパスを指定する。

```bash
lim crash crash.json             # 結果を JSON で出すなら --json
lim crash crash.json --maps ~/maps/game-2026-11-08T01-02-03-004Z
```

一致するソースマップが見つからない、または位置を 1 か所も復元できない場合は終了コード 1 を返す（シナリオ位置は出力される）。AI アシスタントからは MCP の `read_crash_report` で同じ情報を参照できる。

## 遊ばれ方の統計（任意）

どの選択肢がどれだけ選ばれたか、どこで離脱されたかを把握したい場合は、`build.analytics.url` に送信先 URL を指定する。未設定なら何も送信しない（既定）。

```json
"build": { "analytics": { "url": "https://example.com/analytics" } }
```

- 書き出したゲームの初回起動時に、プレイヤーへ送信許可を確認する。「はい」を選んだ後のプレイ統計だけを記録・送信する。オフにすると未送信の統計を破棄し、オンに戻しても以前の記録は送らない。設定はコンフィグの「遊び方の統計を送信」からいつでも変更でき、回答はその端末に保存される。開発サーバー、制作画面のプレビュー、自動テスト（`lim playtest` など）では確認も送信も行わない
- 送信対象は、選んだ選択肢（選択肢の行、選んだ番号、選択肢の総数、ジャンプ先）と、画面を閉じたときやバックグラウンドへ移行したときに表示していた最後のページのみ。本文（プレイヤーの入力名を含みうる）、変数、セーブデータ、端末や個人を識別する ID は送信しない。起動ごとに生成するセッション ID（`session`）で一連のイベントをまとめる
- 選択肢を 20 件選ぶごと、および画面を閉じるかバックグラウンドへ移行するタイミングでまとめて POST する。本文は JSON 形式だが、ブラウザのプリフライトリクエストを避けるため `Content-Type` は `text/plain` を使う

```json
{
  "project": "my_game", "version": "1.0.0", "session": "3f1c…", "platform": "browser", "language": "",
  "events": [
    { "type": "choice", "at": "chapter1:120", "option": 1, "options": 3, "target": "chapter1#north", "time": 640 },
    { "type": "leave", "at": "chapter2:48", "time": 1830 }
  ]
}
```

選択肢の割合は同じ `at` の `choice` を `option` ごとに集計し、離脱地点は `session` ごとの最後の `leave` を集計する（プレイを継続したユーザーは次の起動で別の `session` になる）。受信側サーバーは作者が用意し、ストアへの申告や作品のプライバシーポリシーに記載する（下の「ストアへの申告」）。

## 書き出しの片付け

Mac 版、Windows 版、Linux 版、iOS 版は `<out>/<ターゲット>/<名前>_<日時>/`、Android 版は `<out>/android/<名前>_<日時>.apk` として出力されるため、ビルドを重ねると古い出力が溜まっていく。

```bash
lim clean [プロジェクト] --keep 2 --dry-run   # 削除するものと大きさを出すだけ
lim clean [プロジェクト] --keep 2             # 名前ごとに新しい 2 件を残して削除する（--target mac,windows で先を絞る）
lim clean [プロジェクト] --target sourcemaps   # ソースマップのバックアップ（build.sourcemap が "separate"）だけを片付ける
```

```json
"build": { "keep": 5, "keepSourcemaps": 20 }
```

- `lim build` を実行するたびに、出力先の古いビルドを `build.keep`（環境変数 `LIMINALIA_KEEP` が優先）件だけ残して削除する。省略時は 3 件残し、`0` を指定すると削除しない（公開済みビルドをパッチの比較元として残す場合は `dist` 外へコピーするか `0` にする）。`lim clean` で `--keep` を省略した場合もこの設定値を使う（未設定または `0` なら 1 件）
- 件数は日時より前のベース名ごとに集計する（`--variant` のエディションや、Android の `.apk` と `.aab` も別々に数える）。日時形式でない名前のフォルダ、毎回上書きされるブラウザ版、`patches/`、`update/` は対象外
- 制作アプリの書き出し画面からの実行も `lim build` と同じ処理を通るため、`build.keep` が適用される
- 退避したソースマップ（`<out>/sourcemaps/<名前>-<日時>/`）も、書き出しのたびにベース名ごとに新しい方から `build.keepSourcemaps` 件を残して削除する（省略時は `build.keep` と同数、`0` で削除しない）。`lim clean` で `--keep` を省略した場合はこの値（未設定または `0` なら `build.keep`）で整理する

## 書き出しの記録（作品の版とエンジンの版）

書き出しを実行すると、作品のバージョンと使用したエンジンバージョンを、ゲーム内と出力先ディレクトリの両方に記録する。古いビルドを片付けても履歴は残る。

| 保存先 | 内容 |
|---|---|
| 書き出したゲームの `project/build.json` | `id`、`version`（`liminalia.json` の `version` または環境変数 `LIMINALIA_VERSION`、未設定時は空）、`engine`（エンジンバージョン）、`variant`、`feedback`（テスト版のみ `true`）、`date`。ブラウザ版、デスクトップ版、スマホ版のすべてに含まれる |
| 出力先の `build-history.jsonl` | 書き出しのたびに 1 行の JSON を追記する。項目は `date`、`id`、`version`（未設定時は書き出しに使った `1.0.0`）、`engine`、`targets`、`variant`、`feedback`（テスト版のみ `true`）、`outputs`（出力先からの相対パス） |

- エンジンバージョンは `lim --version` と同じ番号になる（[versioning.md](versioning.md)）。書き出しの最後に「作品のバージョン 1.2.0、エンジンのバージョン 0.2.0」のように表示される
- エンジンバージョンはコード本体（`engine/*.js` や `index.html`）には埋め込まない。そのため、バージョン番号を上げただけでは本体差分が生じず、`lim patch` でパッチを作成できる
- `lim patch` が比較用に一時生成するビルドは履歴に記録しない

## 素材とシナリオの暗号化

```json
"build": { "encrypt": true, "browser": { "encrypt": true } }
```

| 設定 | 暗号化対象 | 復号場所 | 暗号化キーの保存先 |
|---|---|---|---|
| `build.encrypt` | デスクトップ版の素材（`assets.asar` 内）、シナリオ、データ、翻訳、キャラクター、フローチャート、同梱パック | アプリ（`main.cjs` が `liminalia://` で返すとき） | `.liminalia/encrypt-key` |
| `build.browser.encrypt` | ブラウザ版の素材、作品データ、同梱パック | Service Worker（`lm-sw.js`、`index.html` が登録してからエンジンを読み込む） | `.liminalia/encrypt-key-browser` |
| `lim pack`（`--encrypt desktop`、`browser`、`off`） | パック内のシナリオ、データ、翻訳、キャラクター、素材（`pack.json` は平文のまま） | 導入先のゲーム | 上記のいずれか |

- フォーマットは、マジックナンバー `LMEN`、IV 16 バイト、AES-256-CTR の暗号文という構成。マジックナンバーの無いファイルは平文として読み込むため、暗号化していないパックも混在できる
- IV は暗号化キー、ファイルの相対パス、コンテンツハッシュから HMAC で決定する。内容が変わらないファイルは毎回同じ暗号文になるため、Steam や itch.io（butler）の差分アップロードでは変更ファイルのみが転送される。復号側はファイル先頭の IV を読むため、過去ビルドの暗号化データもそのまま読み込める
- `lim pack` は既定で、`build.encrypt` が有効ならデスクトップ版のキー、`build.browser.encrypt` のみ有効ならブラウザ版のキーを使い、どちらも無効なら暗号化しない。`lim update-manifest --pack packs/<id>` がプロジェクト内のパックをその場で書き出す場合も、`build.encrypt` が有効ならデスクトップ版のキーで暗号化する
- 暗号化キーはプロジェクトごとに 1 つ生成され、全 OS のビルドで共通利用する。`.liminalia/` はバージョン管理から除外されている（テンプレートの `.gitignore`）。キーを紛失すると、すでに配布した本体向けのパックを `lim pack` で作れなくなる（`lim patch` は旧ビルド内のキーを使うため生成可能）。他の秘密情報と同様にバックアップしておくこと
- 書き出したゲームには復号用キーを同梱するため、この機能で防げるのは配布物から素材やシナリオを直接抜き出す行為までとなる。閲覧や再配布そのものを制限する仕組みは別途必要になる
- ブラウザ版のキーは公開ページから誰でも参照できるため、デスクトップ版のキーが漏れないよう別々のキーを割り当てている
- ブラウザ版は Service Worker を必要とするため、`https://`（itch.io など）または `http://localhost` でのみ動作する（`file://` では開けない）。Service Worker が利用できない環境では理由を画面に表示する。音声や動画のレンジリクエストには、復号済みデータから該当範囲を切り出して返す
- スマホ版（Android、iOS）は暗号化に対応していない

> [!NOTE]
> 暗号化キーは配布するゲーム内に含まれる（デスクトップ版は `game.json`、ブラウザ版は `lm-sw.js`）。フォルダを開いただけで素材を直接閲覧されたり他ツールに読み込まれたりするのを防ぐ用途であり、解析の手間をかける相手には突破される。DRM や著作権保護の代替にはならない。

### ブラウザ版をオフラインで遊ぶ

ブラウザ版は一度開いたあとオフラインでも遊べるよう、Service Worker（`lm-sw.js`、暗号化と共通ファイル）でエンジン、シナリオ、データをキャッシュする（`build.browser.offline`、既定 `true`）。素材は使用時にキャッシュし、`"all"` を指定すると初回読み込み時にすべての素材をキャッシュする（大容量作品では通信量に注意）。プラグインやテーマが読み込む Web フォント（エンジンと共に出力される `.woff2`、`.woff`、`.ttf`、`.otf` は文字セットごとの分割ファイルで、大きな作品では 1,000 個を超える）は初回には取得せず、使用時にキャッシュする（素材フォルダ内のフォントは通常素材と同じ扱い）。`false` を指定すると Service Worker を登録しない。

- 暗号化しないビルドでは、ページ読み込み完了後に Service Worker を登録するため、`file://` や HTTP 環境でも従来どおり動作する（`localhost` では登録する）。暗号化ビルドでは Service Worker を登録してからエンジンを読み込み、暗号化ファイルは暗号化状態のままキャッシュして返却時に復号する
- HTML ページはネットワーク優先で取得し、3 秒以内に応答がなければキャッシュを使う。ファイル名にコンテンツハッシュが付く資産（`engine/` や `?v=` 付き素材）と `project/`（シナリオ、データ）はキャッシュ優先で読み込み、キャッシュはビルド単位で管理されるためエンジンとシナリオの不整合が起きない
- プレイ中に新しいビルドを公開すると、新しい Service Worker は待機状態になり、開いているページは旧ビルドのエンジンとシナリオのまま進行する。画面上部に「新しいバージョンがあります。読み直すと反映されます」と「読み直す」ボタンが表示され、クリックするとオートセーブ後に新しいビルドへ切り替えて再読み込みする（タブを閉じて開き直しても切り替わり、同じ作品の古いキャッシュはその際に削除される）。更新の有無は `project/build.json` の書き出し日時で判定し、起動 30 秒後、タブ復帰時、10 分ごとに確認する。Service Worker を使わないビルド（`offline: false` かつ非暗号化）と暗号化のみのビルドでは、通知を出して再読み込みを促すだけとなり、再読み込みまでの間に読み込むシナリオは新しいビルドのものになる
- 音声と動画のレンジリクエスト（長い BGM のストリーミング再生など）はキャッシュから切り出して返す。未キャッシュ素材のレンジリクエストはネットワークから直接取得しつつ、バックグラウンドで全体をキャッシュする
- `lim patch` が比較用に一時生成するビルドには Service Worker を含めない

## アップデート（Steam 以外で売るデスクトップ版）

Steam ではクライアント側で更新が配信されるが、自社サイトや BOOTH などで販売する場合は、ゲーム自身が新しいバージョンの有無を確認する仕組みを使う。

1. 配布ファイルとマニフェストを生成する
   ```bash
   lim update-manifest --base-url https://example.com/game/updates/ --pack packs/patch1 --notes-file notes.json
   lim update-manifest --base-url https://example.com/game/updates/ --app windows=dist/windows/…/Game_1.1.0_Setup.exe,mac=dist/Game-mac.zip --page https://example.com/game
   ```
   `dist/update/` に `update.json` と配布ファイル（パックの `<id>-<バージョン>.zip`、本体ファイルのコピー）が生成される。これらを `--base-url` の配信先へアップロードする
2. `liminalia.json` に `"build": { "update": { "url": "https://example.com/game/updates/update.json" } }` を設定して書き出す（環境変数 `LIMINALIA_UPDATE_URL` が優先、`off` を指定すると無効）

ゲーム側の挙動（確認ダイアログや画面表示）については [player.md の「アップデート」](player.md) を参照。

- パック（`--pack`）: プロジェクト内の `packs/<id>/`（`lim pack` と同じ処理で書き出される）、`lim pack` 出力フォルダ、またはその zip を指定する。新旧比較に `pack.json` の `version` を使うため必須。対象本体バージョン（`requires`）は `pack.json` の `requires`、未設定時は現在の `version` を使う
- 本体（`--app`）: OS（`windows`、`mac`、`linux`）ごとのインストーラーや zip を指定する（Mac 版の zip と dmg は上の「配る形」で作成可能）。`--page` には対象 OS のファイルがない場合に開くダウンロードページの URL を指定する。バージョンには `liminalia.json` の `version`（`--version` で上書き可能）を使う
- リリースノートは `--notes "…"` または `--notes-file`（プレーンテキスト、または `{"ja": "…", "en": "…"}` 形式の JSON）で指定し、プレイヤーの言語に合わせて表示する
- `dist/update/update.json` がすでに存在する場合、今回指定しなかった旧バージョン本体向けのパックも引き継がれるため、古い本体を使っているプレイヤーにも修正を配信できる。引き継がない場合は `--fresh` を付ける
- Steam 連携版では既定で無効（`build.update.steam: true` で有効化可能）。書き出し時の自動検証ではアップデート確認を実行しない

マニフェストの JSON 形式は以下のとおり。

```json
{
  "format": "liminalia-update", "formatVersion": 1,
  "app": { "version": "1.1.0", "page": "https://example.com/game", "notes": { "ja": "…", "en": "…" },
           "files": { "windows": { "url": "Game_1.1.0_Setup.exe", "sha256": "…", "size": 123 } } },
  "packs": [ { "id": "patch1", "version": "1.0.1", "requires": "1.0.0", "title": "修正 1", "url": "patch1-1.0.1.zip", "sha256": "…", "size": 456 } ]
}
```

- URL はマニフェストからの相対パスも指定できる。プロトコルは https のみ許可し、ローカル検証用に `http://localhost` のみ例外として受け付ける。`sha256` は必須で、ダウンロードしたファイルと一致しなければ適用しない
- パックは保存先の `packs/<id>/` へ配置する（Mac のアプリバンドル内や Windows の Program Files は署名や権限の関係で書き換えられないため）。一時名で展開してから差し替えるため、途中で中断しても旧バージョンが残る。zip 内は直下または単一フォルダ直下に `pack.json` を配置し、その `id` がマニフェストと一致している必要がある
- 本体の更新では、Windows の `.exe` や `.msi` をダウンロードして起動し、ゲームを終了する（インストーラー側で旧バージョンを削除して上書きインストールする）
- Mac の `.zip`（`build.mac.zip` または `lim build mac --zip` で作成）と Linux の `.tar.gz`（`lim build linux` で作成）は、ゲーム自身が差し替え処理を行う（`packages/desktop/app-swap.cjs`、制作アプリの更新と共通のフロー）。
  1. ファイルをダウンロードして `sha256` を検証し、アプリ（Linux はゲームフォルダ）の隣にある `.<名前>.update/` へ展開する
  2. 同一ゲームの指定バージョンかを検証する。Mac では `CFBundleIdentifier`、`CFBundleShortVersionString`、`codesign --verify --deep --strict` を確認し、現行アプリが Developer ID 署名なら同一 Team の署名のみ許可する。Linux では実行ファイル名と `resources/app.asar` 内 `package.json` の `name` と `version` を検証する
  3. オートセーブと保存処理を完了してゲームを終了し、シェルスクリプトで新旧を差し替えて再起動する。スクリプトは旧バージョンを残したまま、新バージョンの起動完了マーカーを最大 120 秒待機する。マーカーが作成されれば旧バージョンを削除し、作成されなければ新バージョンを停止して旧バージョンへロールバックする（ログは一時フォルダの `liminalia-update-<id>/` に残る）。新バージョンはタイトル画面（タイトル画面がない作品ではゲーム画面）が表示されたタイミングでマーカーを作成する
  4. Linux はフォルダごと差し替えるため、旧フォルダにのみ存在するファイル（`saves.location` が `"portable"` の場合の `savedata` や、プレイヤーが追加した `resources/packs` など）を新フォルダへ移行する（ロールバック時は元へ戻す）。新バージョンは現行プロセスと同じ起動引数（`--no-sandbox` など）で起動する。Mac のアプリ横に配置されるセーブデータ（`<タイトル> savedata`）はアプリ外のため触れない
- 書き込み権限のない場所に配置されている場合、Gatekeeper の App Translocation で動作している場合、または対応外フォーマット（Mac の `.dmg` など）の場合は、自動差し替えを行わずダウンロード済みファイルを開く。ファイルがなくページ URL のみの場合はダウンロードページを開く

### マニフェストの署名（Ed25519）

配信サーバーや通信経路が改ざんされても偽のマニフェストで不正なファイルを導入させないよう、公開の更新 URL には Ed25519 署名とゲームに埋め込む公開鍵が必要。公開鍵を省けるのはローカルの HTTP 検証だけ。

1. 鍵ペアを生成する（初回のみ）
   ```bash
   lim update-key            # 秘密鍵を ~/.liminalia/update-keys/<プロジェクトの id>.pem に作り、公開鍵を出す（--out で置き場を替える）
   ```
2. 出力された公開鍵を `liminalia.json` へ記載して書き出す。公開鍵を埋め込んだゲームは、署名検証を通過したマニフェストのみを受け付ける
   ```json
   "build": { "update": { "url": "https://example.com/game/updates/update.json", "publicKey": "lim update-key が出した公開鍵（base64 の 32 バイト）" } }
   ```
3. マニフェスト生成時に秘密鍵を指定する（`--sign-key` または環境変数 `LIMINALIA_UPDATE_SIGN_KEY`）
   ```bash
   lim update-manifest --base-url https://example.com/game/updates/ --pack packs/patch1 --sign-key ~/.liminalia/update-keys/my_game.pem
   ```

- 署名はマニフェスト内の `"signature": { "alg": "ed25519", "value": "…" }` に格納する。`signature` を除いたオブジェクトをキー名順に正規化した JSON（`packages/desktop/update.cjs` の `canonicalJson`）に対して署名するため、空白やキー順が変わっても検証を通るが、値が 1 文字でも変われば失敗する
- `build.update.publicKey` が設定されているのに秘密鍵が渡されない場合や、秘密鍵と公開鍵がペアになっていない場合は、`lim update-manifest` がエラーで中断する
- 秘密鍵はプロジェクトフォルダやバージョン管理に含めない（`lim update-key` は本人のみ読み取り可能な権限で作成する）。CI で署名する場合は、秘密鍵を CI のシークレットに登録し、ファイルへ書き出してから `LIMINALIA_UPDATE_SIGN_KEY` へ渡す
- 鍵をローテーションする場合は、旧公開鍵と新公開鍵を配列で並べたビルド（`"publicKey": ["前", "新"]`）を旧鍵署名のマニフェストで配信し、行き渡ったあとに新鍵での署名へ切り替える。秘密鍵を紛失すると、その公開鍵を埋め込んだゲームへ新しいマニフェストを適用できなくなる（手動での再インストールが必要）
- パックや本体ファイルの整合性は従来どおり `sha256` で検証し、Ed25519 署名はマニフェスト全体に対して 1 つ付与する

## 制作アプリ（Liminalia Studio）の配布

ここまでは書き出したゲームの配布方法である。制作アプリ（`packages/studio-desktop`）も共通の署名モジュール（`packages/cli/src/sign`）と更新フォーマット（`liminalia-update`、`packages/desktop/update.cjs`）を採用している。設定は `liminalia.json` ではなく `pnpm run studio:package` の環境変数で渡す。不足や不正値があればビルド前に中断し、未指定時は従来どおり（Mac はアドホック署名、Windows は署名なし、更新確認なし）でパッケージ化する。

### 署名と公証

| 環境変数 | 意味 |
|---|---|
| `LIMINALIA_MAC_SIGN_IDENTITY` | Developer ID 証明書名または SHA-1。キーチェーンに見つからなければ中断する。`-` または空でアドホック署名 |
| `LIMINALIA_NOTARY_PROFILE` など | 公証の認証情報。上の「Mac（Developer ID と公証）」と同様に `LIMINALIA_NOTARY_KEY` `_KEY_ID` `_ISSUER`、`LIMINALIA_NOTARY_APPLE_ID` `_PASSWORD` `_TEAM_ID` を指定する。未指定なら署名のみ |
| `LIMINALIA_NOTARIZE=0` | 認証情報があっても公証をスキップする |
| `LIMINALIA_WIN_PFX`、`LIMINALIA_WIN_PFX_PASSWORD` | Windows の PFX 証明書とパスワード（macOS では `osslsigncode`、Windows では `signtool` で署名） |
| `LIMINALIA_WIN_SIGN_COMMAND` | Windows 用の外部署名コマンド（`{file}` が `Liminalia Studio.exe` に置き換わる） |

```bash
LIMINALIA_MAC_SIGN_IDENTITY="Developer ID Application: Example Inc. (ABCDE12345)" LIMINALIA_NOTARY_PROFILE=liminalia-notary \
  pnpm run studio:package mac
```

- Mac 版は `@electron/osx-sign` で内部から順に hardened runtime、entitlements、タイムスタンプを付与して署名する。制作アプリは多数の画像やフォントを含むため、署名対象を実行ファイルとネイティブライブラリ（Mach-O）に絞っている。また、プロジェクト側のプラグインコードを読み込むため、entitlements でライブラリ検証を無効化している
- 公証を通過したあと staple を行ってから zip と dmg を生成する（dmg 自体には署名せず、内部のアプリが staple 済みとなる）。公証に失敗した場合は中断する
- 公証済みアプリには `package.json` の `liminaliaStudio.notarized` を設定し、ヘルプから「Mac で初めて開くとき」の案内を非表示にする。Windows 版も署名済み（`codeSigned`）であれば「Windows で初めて開くとき」を出さない
- Windows 版では `Liminalia Studio.exe` のみに署名する（同梱の `esbuild.exe` などは子プロセスとして実行するのみのため署名しない）

### Windows のインストーラー

`pnpm run studio:package windows` は、フォルダと zip に加えて `Liminalia-Studio-<版>-windows-x64-Setup.exe` を生成する。ゲーム書き出しと同じ NSIS モジュール（`packages/cli/src/installer/nsis.ts`）を使い、`makensis` が見つからない場合はインストーラーを生成せず導入手順を表示する（`LIMINALIA_INSTALLER=0` で省略可能）。

- 現在のユーザーのみを対象にインストールする（`%LOCALAPPDATA%\Programs\Liminalia Studio`）。管理者権限が不要なため、アプリの自動更新で差し替え処理を実行できる。UI は日本語と英語に対応し、スタートメニューとデスクトップのショートカット、「アプリと機能」のアンインストーラー（レジストリキーは `LiminaliaStudio`）を登録する。署名設定があればインストーラーにも署名する
- アプリ更新時はフォルダ丸ごと差し替えるため、差し替え処理（`app-update.ts` の `WINDOWS_SWAP_SCRIPT`）が `Uninstall.exe` を新バージョンへコピーする。アンインストール時はインストール済みファイルに加え、Electron とアプリ関連ディレクトリ（`resources`、`locales` など）を削除する（インストール先外には触れない）
- macOS 上でも `brew install makensis` で生成できる。macOS と Linux の `makensis` はロケールが UTF-8 でないと日本語入りスクリプトを処理できないため、`LC_ALL` に UTF-8 を設定して実行する（ゲーム書き出しも同じ）
- 起動、サイレントインストール、アンインストール（`/S`）の動作は `.github/workflows/studio-windows.yml` が `windows-latest` で検証し、`Setup.exe` をアーティファクト（`studio-windows-setup`、保持期間 7 日）として保存する。実行タイミングは `packages/studio-desktop` やインストーラー関連、依存関係が変更された main への push と PR、週次スケジュール、および手動実行。ローカルの Windows で生成する場合は `pnpm install --frozen-lockfile` のあと `pnpm run studio:package windows` を実行する（NSIS は https://nsis.sourceforge.io/Download または `choco install nsis`）

### アプリの更新

起動直後、およびメニューの「更新を確認…」（Mac はアプリメニュー、Windows はヘルプ）から配信先の `update.json` を読み込む。新しいバージョンが見つかると小さなウィンドウでバージョンと変更点を表示し、実行を選ぶと以下の手順で更新する。

1. zip を `userData/updates/` へダウンロードし、SHA-256 とファイルサイズを検証する（不一致なら破棄して中断）
2. アプリの隣にある `.liminalia-studio-update/` へ展開し、同一アプリの指定バージョンかを検証する。Mac 版では加えて `codesign --verify --deep --strict` を実行し、現行アプリが Developer ID 署名なら同一 Team の署名のみ許可する
3. 開いているプロジェクトウィンドウを通常手順で閉じる（保存待ちを完了する。ユーザーが閉じる操作をキャンセルした場合は更新も中止する）
4. 差し替えスクリプト（Mac は `sh`、Windows は PowerShell。`userData/updates/swap.*`、ログは `swap.log`）をバックグラウンドで起動してアプリを終了する。スクリプトはアプリ終了を待って旧アプリを退避し、新アプリを配置して起動する。途中で失敗した場合は旧アプリを元の場所へ戻して起動する
5. スクリプトは旧アプリを削除せず、新アプリの起動完了マーカー（`userData/updates/started`）を最大 60 秒待機する。マーカーが作成されれば旧アプリを削除し、作成されなければ新アプリを停止して旧アプリへロールバックして起動する
6. 起動したアプリは直前の差し替え結果を確認して後処理を行う（新バージョンであればマーカーを作成する）。差し替えできなかった場合や旧バージョンへ戻した場合は、現在のバージョンとダウンロード済みファイルの場所を通知する

署名や公証のないビルドでも動作させるため、`electron-updater` や Squirrel は使用していない。以下の条件に該当する場合は自動差し替えを行わない。

- 書き込み権限のない場所（読み取り専用ボリューム、Gatekeeper の App Translocation、Program Files など）に配置されている場合は、ダウンロード先の URL を案内する
- Windows 版は exe フォルダごと差し替えるため、直下にアプリと無関係な項目（Electron 構成ファイルと新 zip 直下のどちらにも含まれないファイルやフォルダ）が 1 つでもあれば、理由とダウンロード先を表示して差し替えを見送る
- 書き出し処理中は更新を開始しない。ダウンロード完了後に書き出しが始まった場合も、プロジェクトを閉じる前に中断して通知する（ダウンロード済みファイルは次回再利用する）

#### 配信物を作る

リポジトリが非公開で GitHub Releases を匿名取得できないため、配信先 URL はパッケージ化時に埋め込む。未設定の場合は更新確認を行わず、メニューにも項目を表示しない。CI でビルドする場合は変数 `LIMINALIA_STUDIO_UPDATE_URL` で渡す（下の「リリースの CI」）。

```bash
# 1. 配信先を埋めてパッケージにする（環境変数か、packages/studio-desktop/package.json の "liminaliaStudio": { "updateUrl": "…" }。環境変数が先）
LIMINALIA_STUDIO_UPDATE_URL=https://example.com/studio/update.json pnpm run studio:package all

# 2. update.json と zip を out/<版>/update/ に用意する（--notes か --notes-file。文字列か { "ja": "…", "en": "…" } の JSON）
pnpm run studio:update-manifest --notes-file notes.json

# 3. out/<版>/update/ の中身を配信先に置く
```

- フォーマットはゲームと同じ `liminalia-update`。Mac 版は CPU アーキテクチャごとに分けて配信するため、`app.files` に `mac-arm64` と `mac-x64` キーを追加する（`--universal` でビルドした場合は `mac`）。Windows 版は `windows`。制作アプリは CPU キーを優先して参照し、なければ OS キーへフォールバックする（ゲーム側は従来どおり `mac` を参照する）
- zip の URL は `update.json` からの相対パスで記述する（`studio:update-manifest` の既定。絶対 URL でも同じ検証ルールを適用する）
- 通信は https のみ許可し、ローカル検証用に `http://127.0.0.1` のみ例外とする（ゲーム側より厳しく、`localhost` は許可しない）。リダイレクトは自動追従せず、各ホップで同じ制約を検証する（最大 5 回）
- マニフェストの署名はゲームと同じ仕組みを使う（上の「マニフェストの署名」）。`lim update-key --out <ファイル>` で鍵ペアを作成し、`LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY=<公開鍵>` を指定して `studio:package` を実行すると、署名検証を通過した `update.json` のみを受け付ける。`studio:update-manifest` では `LIMINALIA_STUDIO_UPDATE_SIGN_KEY=<秘密鍵.pem>`（およびペア検証用の `LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY`）で署名する
- `app.files` に対象 OS のファイルがなく `app.page` がある場合は、更新画面からダウンロードページを開く動作になる

パッケージ化した実物での統合検証は `pnpm exec tsx packages/studio-desktop/scripts/update-check.ts [--shots フォルダ] [--keep]`（macOS 専用）で行う。旧バージョンと新バージョンのアプリを `out/` に生成して `127.0.0.1` で配信し、リダイレクト制限、ハッシュ不一致、読み取り専用ボリューム、書き出し中のブロック、終了キャンセル、差し替え再起動、および起動時クラッシュからの自動ロールバックまでを一通り検証する。

### 問題報告の受付先

制作アプリの「ヘルプ → 問題を報告…」は、発生した事象、アプリのバージョンと OS、直前に開いていたプロジェクト設定の抜粋、ログ末尾を 1 つのレポートにまとめる。送信前に内容を表示して添付項目を選択でき、ホームディレクトリは `~` へ置換される。ログ内の既知の認証情報などは行単位で伏せる。機密情報が残っていないかプレビューでも確認すること。既定の報告先は Liminalia の GitHub Issues（`skyt-a/Liminalia`）。パッケージ化時に `LIMINALIA_STUDIO_REPORT_URL`（または `packages/studio-desktop/package.json` の `"liminaliaStudio": { "reportUrl": "…" }`）で別の HTTPS URL を指定できる。旧設定の `{title}` と `{body}` は空にする。

```bash
LIMINALIA_STUDIO_REPORT_URL='https://github.com/<持ち主>/<リポジトリ>/issues/new' pnpm run studio:package
```

件名・本文は URL へ渡さない。「コピーして GitHub を開く」を選ぶとプレビューと同じ本文をクリップボードへコピーしてブラウザを開く。報告先で件名を入力し、本文を貼り付ける。GitHub 上で投稿を確定すると公開 Issue となる。

### 未検証の項目

実際の Developer ID 証明書での署名と公証、公証済みアプリの自動更新（`/Applications` 配置時の macOS「アプリの管理」権限の挙動を含む）、Windows 実機での差し替えは開発用 Mac では検証できない。Windows の起動と PowerShell による差し替え処理は `.github/workflows/studio-windows.yml`（制作アプリ関連ファイルに変更があった週の週次実行および手動実行）で `windows-latest` 上にて実行する。ゲームの書き出し（Mac、Windows、Linux、Android）と Mac 版の起動検証は `.github/workflows/platform-builds.yml` の手動実行で確認する。

## パッチ（前の書き出しとの差分）

`lim patch [プロジェクト] --base <前の書き出し>`（制作画面の書き出し画面にある「パッチを作る…」も同じ）は、過去のビルド（ブラウザ版、デスクトップ版フォルダ、Mac アプリ、またはその zip）と現在のプロジェクトを比較し、変更されたファイルのみを含むパック（パッチ）を生成する。

- 比較対象は書き出しの中身（シナリオ、データ、キャラクター、翻訳、素材）。現在のプロジェクトを一時領域へブラウザ版として書き出して比較する。パックではキャラクター（`cast.json`）や翻訳（`lang/`）も差し替えられる
- 本体（プレイヤーのコードや `liminalia.json` の `ui`、`extra`、`items` などの設定）に変更がある場合は中断する。エンジン更新や本体設定の変更時は本体ごと再配布する。`--force`（書き出し画面では再度実行）を指定すると、コンテンツ差分のみでパッチを作成する
- バージョン（`version`）はコード本体へ埋め込まず `project/build.json` に記録するため、バージョンを上げてもパッチを作成できる。パックの `requires` には旧ビルドのバージョン（該当バージョンの本体にのみ適用）、`order` には作成時刻が設定される（後から作成したパッチが優先）
- 削除したファイルはパッチでは削除できないため、本体側に残る（該当ファイルは一覧で表示される）
- 旧ビルドが暗号化されている場合（`build.encrypt`、`build.browser.encrypt`）は、旧ビルド内の暗号化キー（アプリの `game.json`、ブラウザ版の `lm-sw.js`）で復号して比較し、パッチも同じキーで暗号化する
- 出力する zip 形式は旧ビルドに合わせる（Windows 版なら Windows 用、ブラウザ版ならブラウザ用。Mac 版はパックフォルダのみ出力する）
- 旧ビルドがテスト版（`lim build --feedback`）の場合は中断する。テスト版向けのパッチを作成する場合は `--allow-test` を付ける

`dist/patches/` に生成されるファイルは以下のとおり。

| 生成物 | 配布方法 |
|---|---|
| `<id>/` | `lim update-manifest --pack dist/patches/<id>` でデスクトップ版の自動アップデートから配信する（Mac 版はアプリ内部を書き換えると署名が壊れるため、この方式を使う） |
| `<id>-windows.zip`、`<id>-linux.zip`（旧ビルドが Windows 版または Linux 版のとき） | ゲームフォルダへ展開して上書きする（`resources/packs/<id>/` に配置される） |
| `<id>-browser.zip`（旧ビルドがブラウザ版のとき） | ブラウザ版の公開ディレクトリへ展開して上書きする（`packs/<id>/` と追加された `packs/index.json`） |

## ストアに出す

各ストア向けの書き出しとアップロード方法のまとめ。

| 配布先 | 主なコマンド | 出力 / 送信形式 | 必要な外部ツール |
|---|---|---|---|
| Google Play | `lim build android --aab` | `.aab`（Android App Bundle） | Android SDK、bundletool |
| App Store | `lim build ios --archive` | `.xcarchive` / `.ipa` | Xcode（macOS） |
| Steam | `lim publish steam` | SteamPipe デポ | steamcmd |
| itch.io | `lim publish itch` | チャンネル別ビルド | butler |
| GitHub Pages | `lim build browser` | 静的ファイル一式 | GitHub Actions（任意） |

### Google Play（Android App Bundle）

Google Play は APK ではなく Android App Bundle（`.aab`）を受け付ける。`lim build android --aab`（または `build.androidAab: true`、環境変数 `LIMINALIA_AAB`）で、APK の隣に `<名前>_<日時>.aab` を出力する。

`liminalia.json` で以下のように設定する。

```json
{
  "build": {
    "bundleId": "com.example.game",
    "android": {
      "keystore": "/安全な場所/upload.jks",
      "alias": "upload",
      "storePasswordEnv": "LIMINALIA_ANDROID_STORE_PASSWORD"
    }
  }
}
```

以下のコマンドでビルドする。

```bash
brew install bundletool          # 一度だけ（ほかの OS は下の「bundletool の置き場」）
LIMINALIA_ANDROID_STORE_PASSWORD=… lim build android --aab
```

- targetSdk: `build.android.targetSdk` で指定する（既定は Google Play が求める下限の `36`、Android 16 相当）。ビルドには対応バージョンの SDK Platform（Android Studio の SDK Manager または `sdkmanager "platforms;android-36"`）が必要。未導入ならビルドを中断し、`lim doctor` でも案内する。実機確認用に低いバージョンを指定して APK を出力することは可能だが、下限未満での `--aab` はエラーになる
- 署名鍵（アップロード鍵）: APK と同じ `build.android` を使う（Play App Signing のアップロード鍵）。`keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000` で作成し、プロジェクト外に保管する。`build.android` が未設定だと開発用鍵で署名されるため、Google Play へ提出できない
- ビルド番号: `build.buildNumber`（環境変数 `LIMINALIA_BUILD_NUMBER` が優先）を提出のたびに増やす。省略時は `version` から自動算出する（`1.2.3` → `10203`）。マイナーバージョンやパッチバージョンが 100 以上だと衝突するため、その場合は明示指定が必要
- bundletool の検索順: 環境変数 `LIMINALIA_BUNDLETOOL`（`bundletool-all-<バージョン>.jar` またはコマンド）→ PATH の `bundletool` → `~/.liminalia/tools/bundletool*.jar` の順に探す。JAR は https://github.com/google/bundletool/releases から取得できる
- ビルド方式: Gradle は使わず、`aapt2 link --proto-format` でリソースを再リンクしてモジュール構成を組み、`bundletool build-bundle`、`jarsigner`、`bundletool validate` を順に実行する

> [!NOTE]
> Play Console へのアップロード（アプリ作成と内部テストトラックへの `.aab` 提出）は手動で行う。提出前に実機で検証する場合は `bundletool build-apks --bundle=….aab --output=….apks --local-testing` と `bundletool install-apks --apks=….apks` を使える。

### App Store（Archive と書き出し）

以下のコマンドで Archive 作成と書き出し、またはアップロードを実行する。

```bash
# Archive を作り、App Store 向けの .ipa に書き出す（--export app-store が既定）
lim build ios --archive

# 登録した端末に配る（TestFlight を使わないとき。development は開発用）
lim build ios --archive --export ad-hoc

# 書き出さずに App Store Connect へ直接アップロード（TestFlight に反映）
LIMINALIA_ASC_KEY=~/keys/AuthKey_XXXX.p8 \
LIMINALIA_ASC_KEY_ID=XXXX \
LIMINALIA_ASC_ISSUER=… \
  lim build ios --archive --upload
```

`<out>/ios/<名前>_<日時>/` に Xcode プロジェクト、`App.xcarchive`、`export/App.ipa`、`export/ExportOptions.plist` が出力される。

- 開発チーム: `build.ios.team` → `LIMINALIA_IOS_TEAM` → キーチェーンの「Apple Development」証明書のチームの順に解決する。App Store と ad-hoc 書き出しには有料の Apple Developer Program 登録チームが必要（無料チームは development のみ）
- 証明書とプロビジョニング: ローカルでは Xcode の Settings → Accounts に追加したアカウントで自動署名する。CI などでは App Store Connect API キー（上の環境変数、または公証用の `LIMINALIA_NOTARY_KEY` など）を渡す
- バージョンとビルド番号: `version`（`CFBundleShortVersionString`）と `build.buildNumber`（`CFBundleVersion`、環境変数 `LIMINALIA_BUILD_NUMBER` が優先）を使う。提出のたびにビルド番号を上げる
- ビルド処理: `xcodebuild archive`（`-scheme App -destination generic/platform=iOS -allowProvisioningUpdates`）と `xcodebuild -exportArchive` を実行する。`ExportOptions.plist` の `method` は Xcode 15.3 以降の名称（`app-store-connect`、`release-testing`、`debugging`）に自動で合わせる

> [!NOTE]
> `--upload` を使わない場合は、Mac App Store の Transporter アプリに `App.ipa` を入れてアップロードする。その後のアプリ情報、スクリーンショット登録、審査提出は App Store Connect で行う。

### Steam（SteamPipe）

Steam で配信するだけなら、ゲーム内の Steamworks API 連携は不要。次の例では `liminalia.json` の `build.steam.integration` を `false` にし、App ID とデポの照合を残して配信する。Steam Auto-Cloud も管理画面で設定できる。Steam 向けのアイコンの確認、テスト版の誤送信防止、自己更新の扱いは連携の有無にかかわらず共通。

```json
{
  "build": {
    "steam": {
      "appId": 1234560,
      "integration": false,
      "depots": {
        "windows": 1234561,
        "mac": 1234562,
        "linux": 1234563
      }
    }
  }
}
```

以下のコマンドでビルドおよびアップロードを行う。

```bash
# Steam 配信用に書き出す
lim build mac,windows,linux

# VDF の生成と実行コマンドの確認のみ
lim publish steam --dry-run

# steamcmd でアップロード（パスワードと Steam Guard は steamcmd が尋ねる）
lim publish steam --login my_steam_builder

# アップロード後、指定ブランチ（例: beta）へ公開
lim publish steam --login my_steam_builder --branch beta --desc "1.2.0 体験会"
```

ゲーム内で実績、ステータス表示、DLC、Steam Input、ワークショップなどを使う場合は、Steam パートナーが `lim plugin install steam` または Studio の書き出し画面からこの端末に連携を追加し、`integration` を `true` にする。従来の作品のため省略時も有効。未導入なら必要な操作を表示して中止し、連携を自動で無効にはしない。新たに Studio で App ID を入力した作品は配信のみから始める。

この操作で npm から `steamworks.js` 0.4.0 のアーカイブを取得し、SHA-512 を照合して `~/.liminalia/tools/steam/` に保存する。手元の同じファイルを使うには `lim plugin install steam /path/to/steamworks.js-0.4.0.tgz`。CI では `LIMINALIA_STEAMWORKS_ARCHIVE` に検証対象のファイルを指定してもよい。書き出しはインストール済みのファイルを使い、対象 OS の実行用ファイルとライセンスを展開する。開発用の .lib は配布しない。Steamworks SDK のファイルには Valve との契約が適用される。配布する前に対象を確認する。

`--steam off` は Steam 向けでない書き出し。SteamPipe 用の App ID も外れるため、配信用には使わない。

- デポ ID: Steamworks の「SteamPipe → デポ」で OS ごとに作成し、`build.steam.depots` へ設定する（記載した OS のみアップロード対象）。体験版など別 App ID へ上げる場合は `--app-id` と `--depot windows=…,mac=…` を使い、`lim build --steam demo` の出力を `--build` で渡す
- アップロード対象: 省略時は `<out>/<OS>/` の最新ビルドを使う（`--build windows=フォルダ,…` で指定可能）。`game.json` を検証し、Steam 非対応ビルド、別 App ID のビルド、テスト版（`--feedback`）は安全のため中断する（テスト版を上げる場合は `--allow-test`）
- 除外ファイルと出力先: `<out>/steam/` に VDF を生成し、ログは `<out>/steam/output/` に残す。確認用スクリーンショット（`verify-title.png`）や zip、dmg、tar.gz は自動で除外する
- ブランチ公開: `--branch` を省略するとアップロードのみ行う（`default` ブランチは steamcmd から直接公開できないためエラーになる）。`--preview` でアップロードせずにファイル一覧だけ確認できる
- steamcmd の検索順: 環境変数 `LIMINALIA_STEAMCMD` → PATH の `steamcmd` / `steamcmd.sh` → `~/Steam/steamcmd.sh` の順に探す（Steamworks SDK の `tools/ContentBuilder/builder_*/` にあるものも使用可能）

> [!TIP]
> ログインは `steamcmd` 側で行い、`lim` 自体はパスワードを受け取らない。App の「ビルドの編集」権限だけを付けたアップロード専用アカウントを用意して使うことを推奨する。

### itch.io（butler）

`liminalia.json` で以下のように設定する。

```json
{
  "build": {
    "itch": {
      "target": "my-name/my-game",
      "channels": {
        "browser": "html5"
      }
    }
  }
}
```

以下のコマンドでビルドおよびアップロードを行う。

```bash
# Steam 非連携で書き出す
lim build browser,windows,mac,linux --steam off

# 対象と butler コマンドの確認のみ
lim publish itch --dry-run

# 書き出し済みビルドをすべてアップロード
lim publish itch

# 対象とバージョンを指定してアップロード
lim publish itch browser,windows --userversion 1.0.1
```

- ターゲット: `build.itch.target` にゲームページの URL（`https://my-name.itch.io/my-game`）の `ユーザー名/ゲーム名` を記載する（`--target` で上書き可能）
- チャンネルとバージョン: 既定チャンネルは `html5`（ブラウザ版）、`windows`、`mac`、`linux`（`build.itch.channels` または `--channel windows=win-beta` で変更可能）。バージョンには `version`（または `--userversion` / `LIMINALIA_VERSION`）を使う
- アップロード対象: 省略時はブラウザ版は `<out>/browser/<id>`、ほかは `<out>/<OS>/` の最新ビルドを使う（`--build browser=フォルダ,…` で指定可能）。確認用スクリーンショットや zip、dmg、tar.gz は除外し、Steam 連携版やテスト版（`--feedback`）は中断する（テスト版は `--allow-test` で許可）
- butler の準備: https://itchio.itch.io/butler から導入して PATH へ配置し（環境変数 `LIMINALIA_BUTLER` でも指定可能）、`butler login` でログインする。CI では `BUTLER_API_KEY` を設定する

> [!NOTE]
> ブラウザ版を初回アップロードしたあと、itch.io の編集画面で「This file will be played in the browser」を選び、画面サイズ（`screen` の大きさ）を設定する。暗号化したブラウザ版（`build.browser.encrypt`）も https 環境のためそのまま動作し、butler は差分のみ転送する。

### GitHub Pages

ブラウザ版の書き出しフォルダ（`<out>/browser/<id>`）は、そのまま静的サイトとして公開できる。`index.html` から相対パスで読み込むため、`https://<ユーザー>.github.io/<リポジトリ>/` 配下でも動作し、オフラインキャッシュ（Service Worker）や暗号化も有効になる。

- 手動公開: 書き出したフォルダの中身を、Pages 公開ブランチ（`gh-pages` など）のルートへ配置する
- GitHub Actions による自動公開: テンプレート [templates/ci/liminalia-publish.yml](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-publish.yml) を `.github/workflows/` へ配置し、リポジトリの Settings → Pages の Source を「GitHub Actions」にする。バージョンタグ（`v1.0.0` など）を push すると、ブラウザ版、Windows 版、Linux 版を書き出して Pages へ公開し、Secrets に `BUTLER_API_KEY` があれば itch.io へもアップロードする
- エンジンバージョンの固定: テンプレートの `LIMINALIA_ENGINE_VERSION` に `@liminalia/cli` のバージョンを固定しておき、更新時は明示的に書き換えて検証する（[versioning.md](versioning.md)）
- タグとバージョンの照合: タグで起動した際は、タグ名と `liminalia.json` の `version`（例: `v1.0.1` と `1.0.1`）が一致するか検証し、不一致なら公開を中断する

## ストアへの申告

ストアへ提出する際のデータ申告についてまとめる。Liminalia エンジンは、作者が送信先を設定した項目以外は一切通信しない。送信対象は次の 3 つのみで、いずれもプレイヤーの同意または入力に基づいて送信し、端末や個人を識別する ID を付与せず、広告やトラッキングにも使用しない。

| 作品の設定 | 送信内容 | タイミング |
|---|---|---|
| `build.crashReport.url` | クラッシュレポート（上の「止まったときの記録とソースマップ」） | 異常終了後の次回起動時、プレイヤーが「はい」と回答したとき |
| `build.analytics.url` | 遊ばれ方の統計（上の「遊ばれ方の統計」） | プレイヤーが送信に同意したあと |
| `build.feedback.url` | テスト版の指摘（テスト版のみ） | テスターが入力して送信したとき |

このほか通信が発生するのは、デスクトップ版の更新確認（`build.update.url`）、各ストアの標準機能（実績、課金、クラウドセーブ。各ストアの規約に従う）、および作品プラグインが独自に行う通信である。プラグインが外部送信を行う場合は、その内容も作者側で申告する。Android 版と iOS 版の書き出し時には「ストアへの申告: 集める情報 …」のサマリーが出力される。

### プライバシーポリシー

Google Play と App Store では作品のプライバシーポリシー URL の登録が必須となる。上の表で有効にしている項目、送信先（作者のサーバー）、保持期間、問い合わせ先を記載する。いずれも無効であれば「情報を収集しない」と記載できる。Liminalia 側へは一切送信されない（サイトの[プライバシーポリシー](https://liminalia.skyta.dev/privacy/)）。

### Google Play（データ セーフティ）

Play Console の「アプリのコンテンツ → データ セーフティ」で以下のように回答する。

| 使用する機能 | 回答内容 |
|---|---|
| すべて無効 | 「データを収集または共有しない」 |
| `build.crashReport.url` | 収集する: 「アプリの情報とパフォーマンス → クラッシュログ」と「診断」。共有しない、任意（プレイヤーが選択）、目的は「アプリの機能」、転送時に暗号化（https の送信先を使用） |
| `build.analytics.url` | 収集する: 「アプリのアクティビティ → アプリの操作」。共有しない、任意、目的は「分析」 |

いずれもプレイヤーに紐付けない（アカウントや端末 ID を付与しない）。削除リクエストには受信側サーバーで対応できる体制を整えておく。

### App Store（App のプライバシーと PrivacyInfo.xcprivacy）

App Store Connect の「App のプライバシー」でも、Google Play と同様に有効な機能に合わせて回答する。クラッシュレポートは「診断 → クラッシュデータ」、統計は「使用状況データ → 製品の操作」を選び、いずれも「ユーザに関連付けない」「トラッキングに使用しない」とする。

書き出した iOS 版にはプライバシーマニフェスト `PrivacyInfo.xcprivacy` を自動生成して同梱する（`mobile/privacy.ts`）。`NSPrivacyTracking` は `false`（トラッキングドメインなし）とし、収集データには上の表で有効な項目のみを「個人に紐付けない、トラッキングに使わない収集」として記載する。使用理由の申告が必要な API（UserDefaults やファイルタイムスタンプなど）は iOS アプリ本体では使用していないため記載しない。プラグインが独自に通信する場合や自前のマニフェストを使う場合は、`build.ios.privacyManifest` にパスを指定する。

```json
"build": { "ios": { "privacyManifest": "store/PrivacyInfo.xcprivacy" } }
```

### 年齢区分（IARC）

Google Play や Microsoft Store などでは IARC の質問票で年齢区分を決定する（Steam ではストアページの「成人向けの内容」で申告する）。回答の大半は作品内容（暴力、性的表現、言葉遣い、恐怖、薬物、賭博）に基づくため作者が判断する。エンジン仕様に関わる質問への回答は以下のとおり。

| 質問 | 回答 |
|---|---|
| プレイヤー同士がやり取りできるか、ユーザー作成コンテンツを共有できるか | いいえ（作品プラグインで追加した場合を除く） |
| 位置情報を共有するか | いいえ |
| デジタル商品を購入できるか | `build.store.products` を使う場合は、はい |
| 制限のないインターネットへアクセスできるか | いいえ（`@open-url` は端末の外部ブラウザで開く） |

表現を控えめにしたエディション（`build.variants` の `contentFilter`）を別途リリースする場合は、そのエディションの内容に基づいて回答する。

### Steam Deck

Steamworks の「Steam Deck の互換性」審査で確認される項目と、エンジンの対応状況は以下のとおり。

| 確認項目 | エンジンの対応 |
|---|---|
| ゲームパッドのみで操作できるか | テキスト送り、選択肢、システム画面、セーブ、ロードまでゲームパッドで完結できる（`build.steam.input` で Steam Input にも対応可能） |
| 文字入力 | `@text-input` で Steam のオンスクリーンキーボードを表示する（[player.md の「Steam」](player.md)） |
| 1280×800 で判読できる文字サイズ | アスペクト比を維持して拡大表示する（16:9 作品は上下に帯）。本文と選択肢が 1280×800 で小さすぎないか作品の文字サイズで確認する（プレイヤー側もコンフィグから文字サイズを上げられる） |
| 起動ランチャー、外部アカウント | なし |
| 実行方式 | Linux 版（`lim build linux`）または Windows 版を Proton で動作させる。実機での検証を推奨 |

ゲーム画面上の操作ガイド（ボタン名称）は接続中のゲームパッドに合わせて切り替わり、コンフィグからも手動変更できる。

## ストアとアプリ内課金

### 商品定義とシナリオからの使い方

`build.store.products` に、購入可能な商品（ゲーム内 ID → 各ストアの商品 ID）を定義する。現在は買い切り型の非消耗アイテム（製品版アンロック、追加シナリオなど）のみ対応し、消耗型アイテムやサブスクリプションは扱わない。

```json
"build": { "store": { "products": {
  "full": { "ios": "com.example.game.full", "android": "full_unlock", "steam": 1234560, "gog": "1207666" }
} } }
```

```
@if (!system.purchases.full)
  @purchase full
@end
@if (system.purchases.full)
  @jump chapter2
@end
```

- `@purchase <商品>` で購入フローを開始し、ストア画面が閉じるまで待機する。購入完了すると `system.purchases.<商品>` が `true` になり、全セーブ共通のシステム変数として即座に保存される。結果（「購入しました」「購入をキャンセルしました」「購入の手続き中です」など）はプレイヤーへ簡潔に表示する
- `@restore-purchases` で購入履歴を復元する（機種変更時など。iOS 審査では復元ボタンの設置が必須）
- 起動時とフォアグラウンド復帰時（ストアページから戻った際など）に所有状態をストアへ再照会する。オフライン等で接続できない場合は前回確認時の状態を使う
- ストア非対応の環境（ブラウザ版、ストア連携なしのビルド）では「この環境では購入できません」と表示し、処理を行わない

### iOS（StoreKit 2）

商品定義に `ios` が含まれていれば、`lim build ios` が StoreKit 2 連携コードをアプリへ組み込む。App Store Connect で同じ Product ID の非消耗型アイテムを作成する。

- 所有権の判定には `Transaction.currentEntitlements`（返金済みを除外）を使い、署名検証を通過した取引のみ購入済みとして扱う。復元は `AppStore.sync()` を呼び出す
- 承認待ち（ファミリー共有の「承認と購入のリクエスト」など）の場合は「手続き中」と表示し、承認完了後の次回照会時に反映する
- ローカル検証では Xcode で StoreKit Configuration File を作成し、スキームの Run → Options → StoreKit Configuration に指定する

### Android（Google Play Billing）

Google Play のアプリ内課金には Play Billing Library（AAR）が必要となる。Liminalia の書き出しは Gradle を使わないため、AAR を自前で用意して `build.store.android.libraries` に指定する（未設定の場合は警告を出して課金なしでビルドする）。

```json
"build": { "store": { "android": { "libraries": ["libs/billing-8.0.0.aar"] } } }
```

- AAR は Google Maven（`com.android.billingclient:billing`）から取得し、依存する AAR と JAR もすべて列挙する（Maven の pom の dependencies を確認するか、Android Studio プロジェクトで `./gradlew :app:dependencies` を実行する）。Play Billing Library 7 と 8 のどちらでもビルドできる
- AAR 内の `classes.jar` と `libs/*.jar` を組み込み、`AndroidManifest.xml` へ権限（`com.android.vending.BILLING`）、queries、activity、meta-data を追加する。AAR のリソース（`res/`）は組み込まないため、リソースに依存するライブラリは動作しない場合がある
- 購入済みアイテムは承認（acknowledge）処理を行う（未承認だと 3 日で自動返金される）。Google Play は購入履歴がアカウントに紐付くため、復元は所有アイテムの再照会と同一処理になる
- Play Console で同じ商品 ID のアプリ内アイテムを作成する。課金の検証は Google Play ストア経由でインストールしたアプリ（内部テストトラックなど）でのみ行える

### スマホの実績（Game Center、Google Play Games）

`@achieve` と `@achieve-progress`（`liminalia.json` の `extra.achievements`、段階的な実績は `goal` を指定）を、デスクトップ版の Steam と同様に iOS 版では Game Center、Android 版では Google Play Games Services v2 へ送信する。オフライン時やサインイン前に解除した実績はローカルへ記録しておき、サインイン完了後に送信する。起動のたびに解除済み実績と進捗を再送する（重複はストア側で無視される）。

```json
"build": {
  "gameCenter": { "achievements": { "first_star": "com.example.game.first_star" } },
  "playGames": {
    "appId": "1234567890",
    "achievements": { "first_star": "CgkIxxxxxxxxEAIQAQ", "read_all": "CgkIxxxxxxxxEAIQAg" },
    "libraries": ["libs/play-services-games-v2-21.0.0.aar", "libs/play-services-base-18.5.0.aar", "libs/play-services-basement-18.4.0.aar", "libs/play-services-tasks-18.2.0.aar"]
  }
}
```

**iOS（Game Center）**

- `build.gameCenter` を設定すると、`lim build ios` が GameKit 連携処理と Game Center の entitlements（`App/App.entitlements`）を組み込む。`achievements` にはゲーム内実績名と Game Center 実績 ID の対応を書く（省略時はゲーム内実績名をそのまま ID として使う）
- 解除は達成率 100%、段階実績は「現在値 / goal」の割合で送信する（達成率は下がらない）。起動時にサインインを試み、未サインインなら Game Center のサインイン画面を表示する
- 手動で行う設定: App Store Connect でアプリの Game Center を有効化して同一 ID の実績を作成し、Apple Developer の App ID でも Game Center 機能を有効にする（Xcode の自動署名ならチーム署名時に反映される）。シミュレータでも Game Center にサインインすれば動作確認できる

**Android（Google Play Games Services v2）**

- `build.playGames` を設定すると、`lim build android` が Play Games 連携処理と `AndroidManifest.xml` の `com.google.android.gms.games.APP_ID`（値はリソースの `game_services_project_id`）を組み込む。Gradle を使わないため、ライブラリ（AAR）を自前で用意して `libraries` に指定する（Google Maven の `com.google.android.gms:play-services-games-v2` とその pom 依存をすべて列挙。Android Studio の `./gradlew :app:dependencies` で確認可能）
- ライブラリのリソース（`res/`）もリンクし、ライブラリ用の `R` を生成する（`play-services-basement` の `google_play_services_version` などを参照するため）。課金ライブラリ（`build.store.android.libraries`）と重複するファイルは 1 度だけ組み込む
- `achievements` にはゲーム内実績名と Play Console 実績 ID の対応を書く（記載した実績のみ送信対象）。解除は `unlock`、段階実績は `setSteps(現在値)` で送信するため、Play Console 側で段階的実績として作成し、ステップ数を `goal` と一致させる
- 起動時の自動サインイン完了を待機する（サインイン画面は強制表示せず、Play Games 設定で未サインインのユーザーには送信しない）
- 手動で行う設定: Play Console で Play Games サービスを構成し（プロジェクト ID が `appId`）、OAuth 同意画面とアプリ署名鍵の SHA-1 を登録した Android 認証情報を作成したうえで実績を公開する。テスターアカウントを登録し、Google Play ストア経由でインストールしたアプリ（内部テストトラックなど）で検証する

### Steam の DLC

商品定義に `steam`（DLC の App ID）があれば、Steam 連携デスクトップ版で所有状態を `isDlcInstalled` により確認する。`@purchase` は Steam オーバーレイで DLC のストアページを開き、購入完了の有無はゲーム復帰時に再照会する。DLC コンテンツ本体はパック（`Resources/packs/` へ配置するデポ）として配信できる。

### Steam ワークショップ

`build.steam.workshop: true` を設定すると、Steam 連携デスクトップ版がワークショップで購読中のインストール済みアイテムをパックとして読み込む（`steamworks.js` の `workshop.getSubscribedItems` と `installInfo` を使用）。

- アイテムの中身は `lim pack` で書き出したパックフォルダ（直下または単一フォルダ直下に `pack.json` を配置）。ID には `pack.json` の `id`（英数字、`_`、`-`）を使い、無効な場合は `workshop-<アイテム ID>` を割り当てる。同じ ID の公式パック（保存先の `packs/`、`Resources/packs/`）が存在する場合は公式パックを優先する
- 未ダウンロードの購読アイテムはダウンロードを要求し、次回起動時から読み込む。`requires`（対応本体バージョン）が一致しないアイテムは読み込まない
- アイテムの作成とアップロードには Steam 側のツール（Steamworks の SteamCMD やプロジェクト独自のアップローダー）を使う。Liminalia は読み込みのみに対応する
- ワークショップアイテムは作者以外のユーザーも作成できるため、パック内のコンテンツ（シナリオ、データ、素材）のみを読み込み、プラグインコードは一切実行しない

### Steam Input

`build.steam.input` で Steam Input のアクションをゲーム操作へ割り当てられる。アクション定義（Game Action File）は Steamworks 管理画面の Steam Input へアップロードする。

```json
"build": { "steam": { "appId": 123456, "input": { "actionSet": "InGameControls", "actions": {
  "confirm": "a", "cancel": "b", "menu": "start", "hide_window": "x", "backlog": "y", "skip_hold": "rb", "auto_toggle": "auto", "quick_save": "quick-save"
} } } }
```

- 割り当てられる操作は、ゲームパッドボタン（`a`、`b`、`x`、`y`、`lb`、`rb`、`lt`、`rt`、`select`、`start`、`up`、`down`、`left`、`right`、`advance` は `a`、`back` は `b`）とシステム画面操作（`auto`、`skip`、`quick-save`、`quick-load`、`save`、`load`、`rollback`、`rollforward`、`prev-choice`、`next-choice`、`next-unread`、`backlog`、`config`、`flowchart`、`screenshot`、`hide`、`menu`、`title`）
- ボタン操作は標準ゲームパッドと同じ挙動（`a` は決定と送り、`b` は戻る、`start` はメニュー、`rb` は押下中スキップ）となり、押下と解放の両イベントをゲームへ渡す。システム画面操作は押下時に実行する
- `actionSet` 省略時の既定値は `InGameControls`。ゲーム中は単一のアクションセットを継続使用する

### ほかのストア（GOG Galaxy、Epic Games Store）

GOG Galaxy と Epic Online Services には公式の Node.js ライブラリが存在しないため、プロジェクトのプラグインからストア連携モジュールを組み込む。Steam 非連携の書き出しで `build.store.desktop.module` に CommonJS ファイルを指定すると、そのファイルを含むフォルダごとアプリの `store/` へ同梱され、起動時に読み込まれる。ネイティブライブラリ（`.node`、`.dll`、`.dylib`）も同じフォルダへ配置すれば asar の外へ展開される。

```json
"build": { "store": { "desktop": { "module": "plugins/gog-store/store.cjs", "options": { "clientId": "…" } } } }
```

```js
// plugins/gog-store/store.cjs（デスクトップ版のメインプロセスで動く）
module.exports = {
  name: "gog", // build.store.products の、このストアの ID の鍵
  create(ctx) {
    // ctx.game（title、version）、ctx.options（build.store.desktop.options）、ctx.log、ctx.dir（このファイルのフォルダ）
    const galaxy = require("./galaxy-binding.node"); // 例: 自分で用意した GOG Galaxy SDK のバインディング
    galaxy.init(ctx.options.clientId);
    return {
      achievement(id) { galaxy.unlockAchievement(id); },            // @achieve
      presence(text) { galaxy.setRichPresence("status", text); },     // @presence（空なら消す）
      async owned(ids) { return ids.filter((id) => galaxy.isDlcInstalled(id)); },
      async buy(id) { galaxy.openStorePage(id); return "opened"; },  // "purchased" | "pending" | "cancelled" | "failed" | "opened"
      async restore(ids) { return this.owned(ids); },
      checkLicense() { return galaxy.isLoggedOn(); },                 // false なら知らせて終了する
      shutdown() { galaxy.shutdown(); },
    };
  },
};
```

- 各メソッドはすべて省略可能（未実装のものは呼ばれない）。上記のほか、`gamepadText(o)`（オンスクリーンキーボード）、`isDeck()`、`packs()`（ストア配信の追加コンテンツフォルダ）、`licenseMessage`（`checkLicense` が `false` の際に表示する文言）も実装できる。モジュールの読み込み失敗時や `create` が例外を投げた場合は、ストア機能を無効にしてゲームを続行する
- Steam 連携ビルド（`build.steam`）では Steam の標準実装が使われる

### DLsite、DMM GAMES など

DLsite や DMM GAMES では、提出ファイルをストア側でパッケージ化するか、ストア配布ツールで実行ファイルをラップする方式が採られており、ゲームから直接呼び出す SDK は公開されていない。そのため、以下のフック機構のみを用意している。

- `build.windows.wrap`: 書き出した実行ファイルをラップする外部コマンド（`{file}` が実行ファイルパスに置き換わり、署名の前に実行する。環境変数 `LIMINALIA_WIN_WRAP_COMMAND` が優先）
- ストアモジュールの `checkLicense()`: 起動時のライセンス確認処理を差し込む
- ラップ後は実行ファイルの内容が変わるため、署名（`build.windows.sign`）とインストーラー生成はその後に実行する。ストア側でラップを行う場合は、未署名のまま提出すべきか各ストアの案内に従う
