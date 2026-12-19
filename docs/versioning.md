# 版の付け方

Liminalia のバージョン（エンジンのバージョン）は単一の番号で管理し、次のすべてに同じ番号を使う。

- エンジンのパッケージ（`packages/*`）
- `lim --version`（`lim 0.2.0 (コミット) Node v22…`）
- デスクトップ版 Liminalia Studio の「このアプリについて」と、アプリ更新時の比較バージョン
- VS Code 拡張機能
- 書き出したゲームの記録（`project/build.json` の `engine` と、書き出し先の `build-history.jsonl`）

正本はリポジトリ直下の `package.json` の `version`。手動で書き換えずに、次のコマンドで変更する。

```bash
pnpm run engine-version                          # 現在のバージョン
pnpm run engine-version check                 # 一致しているか確認する（ずれていれば一覧を表示して終了コード 1）
pnpm run engine-version set 0.2.0             # バージョンを上げる
pnpm run engine-version set 0.2.0 --date 2026-12-01
pnpm run engine-version set 0.1.9 --force     # 現在より小さいバージョンへ下げる（--force が無ければ中止）
pnpm run engine-version tag                   # バージョンを上げてコミットした HEAD に v0.2.0 のタグを付ける（push はしない）
pnpm run engine-version tag <コミット>         # バージョンを上げたコミットに、あとからタグを付ける
pnpm run engine-version tag --dry-run         # 付けるタグとコミットを表示するだけ
```

`set` は以下を一括で更新する。

- 直下と `packages/*` の `package.json` の `version`。内部の `@liminalia/*` への依存は `workspace:*` で統一する。版番号だけを更新するときは `pnpm-lock.yaml` の変更は不要。npm 配布用のパッケージでは組み立て時に実際の版番号へ置き換える
- プロジェクトの CI テンプレート（`templates/ci` の `.yml`）が参照する `LIMINALIA_ENGINE_VERSION`
- [CHANGELOG.md](../CHANGELOG.md) の「未公開」見出しを「0.2.0（日付）」へ変更し、その上に空の「未公開」見出しを追加

日付は `--date` を省くとローカルの日付（UTC ではない）が使われる。「未公開」に何も書かれていなければ、バージョンを更新したうえでその旨を通知する。バージョンが一致していることは、テスト（`packages/cli/test/version.test.ts`）でも検証する。

## 番号の形

`主.副.修正`（`1.2.3`）の形式を使う。公開前のプレリリースは `1.2.0-beta.1` のように末尾へ付ける。

## いつ上げるか

バージョンは、外部へ配布する成果物を作るときに上げる（デスクトップ版 Studio のビルドと配布、タグの作成）。上げずにビルドすると、同じ番号で中身の異なる配布物ができてしまう。

1.0.0 より前（0.x の期間）の基準は次のとおり。

| 上げる箇所 | タイミング |
|---|---|
| 副（0.1.17 → 0.2.0） | プロジェクトに手直しが必要な変更。シナリオの書式バージョン（`SCRIPT_FORMAT`。`lim migrate` で移行）、プラグイン API のバージョン（`PLUGIN_API_VERSION`）、セーブ形式のバージョン（`SAVE_VERSION`）を上げたとき、または `liminalia.json` の設定の意味や既定の挙動を変えたとき |
| 修正（0.1.17 → 0.1.18） | それ以外。不具合の修正、既存プロジェクトの動作を変えない機能追加、デスクトップ版 Studio のみの変更 |

1.0.0 以降の基準は次のとおり。

| 上げる箇所 | タイミング |
|---|---|
| 主 | プロジェクトに手直しが必要な変更（上の表の「副」と同じ） |
| 副 | 既存プロジェクトがそのまま動く機能追加 |
| 修正 | 不具合の修正 |

シナリオの書式、プラグイン API、セーブ形式の 3 つのバージョンは、エンジンのバージョンとは別に管理する。エンジンのバージョンが上がっても、この 3 つが変わらなければ既存プロジェクトとセーブデータはそのまま使える（書式のバージョンは [format.md](design/format.md)、プラグイン API のバージョンは [plugins.md](plugins.md)）。

## 上げ方

1. `CHANGELOG.md` の「未公開」に変更内容を記録する。作者に関わる変更（シナリオ、`liminalia.json`、セーブ、プラグイン API、書き出したゲームの動作）を書き、手直しが必要な項目には行頭に「要対応」と書いて移行方法を添える
2. `pnpm run engine-version set 0.2.0` を実行する
3. 型チェックとテスト（`pnpm run engine-version check` を含む）を通し、`release: 0.2.0` としてコミットする
4. [配布の手順](release.md)に従って確認する。GitHub のリリースタグを送信すると配布用のジョブが始まるため、検証時は送信しない。

## 作品の版との違い

作品のバージョン（`liminalia.json` の `version`）は、作品の作者が付ける。書き出し時には、書き出したゲームの `project/build.json` と書き出し先の `build-history.jsonl` に、作品のバージョンと使用したエンジンのバージョンを記録する（[distribution.md](distribution.md) の「書き出しの記録」）。
セーブデータにも作品のバージョンが含まれ、式の `save.version` で参照できる（更新時に変数を付け替える書き方は [format.md](design/format.md) の「セーブバージョン」）。
