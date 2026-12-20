# Studio とパッケージのリリース

開発、版の管理、組み立てたファイルと署名した更新情報の配布は [skyt-a/Liminalia](https://github.com/skyt-a/Liminalia) に一本化しています。SDK 用に別のリポジトリへソースを写したり、同じタグを二度送ったりする手順はありません。移行期間中は、旧配布先の [liminalia-releases](https://github.com/skyt-a/liminalia-releases) がアーカイブされるまで、0.15.0 以前の Studio 向けに `skyt-a/Liminalia` の ZIP を絶対 URL で指す `update.json` だけを自動更新の橋渡しとして公開します。

## 公開しない検証

[版の付け方](versioning.md) に沿って版をそろえます。Node.js の版は `.nvmrc` を参照してください。

```sh
pnpm install --frozen-lockfile
pnpm --dir site install --frozen-lockfile
pnpm run engine-version check
pnpm run typecheck
pnpm run lint
pnpm run public:check
pnpm test
node scripts/npm-pack.mjs --verify --publish-check
pnpm run studio:release --dry-run
pnpm run site:deploy --dry-run
```

- `studio:release` は Mac、Xcode コマンドラインツール、NSIS の `makensis` を使用します。CLI と SDK の tarball を空のフォルダで確認し、Mac 2種類と Windows のアプリ、VSIX、更新情報を組み立てます。検証時の更新情報の署名は毎回使い捨ての鍵を使います。検証用のパッケージを配布しないでください。アプリのインストールや Git の操作は行いません。
- `site:deploy` はブラウザ版とサイトを組み立て、リンクとメタデータを確認し、両方の Worker に Wrangler の `--dry-run` を実行します。`--site-only` または `--mobile-only` で片方に絞れます。
- 両コマンドは引数なしでも検証だけです。外部へのアップロードには `--publish` が必要です。ビルドのために依存やカタログを取得する通信は発生します。

## 配信先ごとの準備

|配信先|設定|
|---|---|
|GitHub Actions|正本のリリース用タグを保護し、承認者を設定できる場合は環境 `npm` と `extensions` に承認者を指定します。GitHub ホストのランナーを使います。|
|npm|`@liminalia/sdk` と `@liminalia/cli` の [Trusted Publisher](https://docs.npmjs.com/trusted-publishers/) にこのリポジトリ、`release.yml`、環境 `npm` を指定します。承認待ちへの提出だけを許可します。|
|VS Code Marketplace|publisher `liminalia` の [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) にこのリポジトリ、`release.yml` を登録します。環境名を指定する場合は `extensions` です。|
|Open VSX|公開用の `OVSX_PAT` を `extensions` のシークレットに設定します。|
|Mac の配布担当端末|`gh` で配布先への書き込み権限を確認します。既存の更新用 Ed25519 秘密鍵のパスを `LIMINALIA_STUDIO_UPDATE_SIGN_KEY` に指定します。指定しない場合は `~/.liminalia/update-keys/liminalia-studio.pem` を読みます。|
|サイト|Wrangler のデプロイ権限と独自ドメインの設定を確認します。サイトの所有確認に使う `analytics`、`indexNow`、`bing` の3項目を、リポジトリ外の `~/.config/liminalia/website.json` または `LIMINALIA_SITE_IDS` で指定した JSON に置きます。|

公開ツールは `pnpm-lock.yaml` で固定し、ビルドした成果物のハッシュを配信ジョブごとに確認します。Marketplace の OIDC と Open VSX のトークンは別のジョブで使います。Studio の配布用テンプレートは Git 管理下の通常ファイルに限定し、別 OS 向けに追加取得するネイティブ部品は解凍前にロックファイルの SHA-512 と照合します。

証明書、API キー、トークン、実際の所有確認用ファイルはリポジトリに保存しません。Mac の署名と公証には `LIMINALIA_MAC_SIGN_IDENTITY` と `LIMINALIA_NOTARY_PROFILE` など、Windows の署名には `LIMINALIA_WIN_SIGN_COMMAND` または `LIMINALIA_WIN_PFX` と `LIMINALIA_WIN_PFX_PASSWORD` を使えます。公開物の OS 署名と更新情報の署名は別です。公証または Windows 署名を欠く版はベータ版扱いになります。外部ライブラリの配布条件は [NOTICE.md](../NOTICE.md) と各提供元の規約で確認します。

## 公式サイトのダウンロード集計

初回だけ `site/` で `pnpm exec wrangler d1 create liminalia-downloads --update-config=false` を実行します。初回とテーブル変更時はデプロイの前に、同じ場所で `pnpm exec wrangler d1 migrations apply DOWNLOAD_STATS --env production --remote` を実行します。

リポジトリ直下で `pnpm --dir site run downloads` を実行すると、Cloudflare D1 の `download_daily` から日本時間の日付、配布バージョン、ページの言語ごとに新しい順に最大100行を表示します。閲覧には運営者の Cloudflare 認証が必要です。

- `views` はダウンロードページが表示された回数です。`clicked_views` はページを開いて最初にインストーラーのリンクを押した回数です。`ctr_pct` はその比率（%）です。
- `mac_arm64`、`mac_intel`、`windows` は同じページでの押し直しも含む各リンクのクリック数です。ダウンロードやインストールの完了は確認できません。
- 分ごとの内訳は D1 の `download_stats` に UTC で記録します。日付をまたぐ操作や通信の失敗で、閲覧とクリックの集計にずれが生じることがあります。WebDriver を使った自動操作は除外します。ブラウザの設定や自動巡回の影響で Cloudflare Web Analytics の閲覧数とは異なる場合があります。

## 公開するときの順序

1. 版をそろえたコミットを確認し、公開用の正本であることを確かめます。`pnpm run engine-version tag --dry-run` でタグを検査します。署名と配布権、利用条件や事前告知、各配信先の設定を確認してから次へ進みます。
2. 正本を Public にし、配信先と環境の設定を済ませます。`pnpm run engine-version tag` はローカルタグを作成します。対象のコミットを確認し、0.15.0 の場合は `git push origin v0.15.0` でタグを送ります。[release.yml](../.github/workflows/release.yml) が版番号を照合し、検査後に npm の承認待ち提出と拡張機能の公開を並行して進めます。通常のブランチへの push と PR からは公開しません。
3. npm への [承認待ち提出](https://docs.npmjs.com/staged-publishing/) 後、npmjs.com の Staged Packages で出所、版と内容を照合し、両方を承認します。Marketplace と Open VSX には同一の VSIX を使います。npm の承認前は新しい版を指定した作品の CI を配布しないでください。
4. タグのコミットをチェックアウトした変更のない Mac で `pnpm run studio:release --publish --review` を実行します。対話できる端末を使います。
   - npm の両パッケージを再取得し、手元で組み立てた内容と照合します。タグで検査済みの VSIX を GitHub Actions から取得するので、成果物の保持期間内に実施します。配布済みの版との重複や逆行、更新署名鍵の不一致、ファイル不足があれば停止します。
   - Studio のアップロード前に生成先を表示して停止します。配布用 ZIP を別の場所に展開し、起動と必要な機能を確認します。空のまま Enter を押すと中止します。ここで中止しても npm や拡張機能の公開は取り消されません。
   - 表示されたタグを入力すると、全ファイルの SHA-256 とコミットを再確認し、下書きにアップロードします。配布先のサイズと SHA-256 が一致すると最新版として公開します。**`--publish` だけで実行すると実機確認のための停止を省いて公開まで進みます。**
5. 更新情報、各 OS のインストールと旧版からの更新を確認します。同じコミットで `pnpm run site:deploy --publish` を実行します。最新の配布物と npm の公開を確認し、その版をダウンロードページと構造化データに反映して配信します。通常の開発用プレビューで表示する既配布版は `site/src/data/version.ts` に記録します。
6. 旧版のリンクや更新が切り替わったことを確認します。旧配布ファイルの公開停止や削除は別の判断です。この手順では旧版のファイルを削除しません。

## 途中で止まった場合

既に存在する版を上書きしません。npm の 409 は承認待ちの内容を確認し、未公開分だけを再実行します。下書きのアップロードが途中で止まった場合は、元のファイルと照合し、下書きの状態を確認します。公開済みの版を修正する場合は新しい版を作ってください。サイトの配信だけを再試行するときは Studio を再公開せず、該当する Worker の配信をやり直してください。
