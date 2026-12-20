---
title: CI でシナリオを確認する
category: release
order: 10
summary: GitHub Actions で push や PR のたびに lim check、lim test、lim playtest を実行し、問題の行へ注釈を付ける
---

プロジェクトを GitHub で管理している場合、push や PR のたびにシナリオのチェック、シナリオテスト、書き出したゲームの自動テストプレイを実行できます。問題が見つかると、PR の差分画面で該当行に注釈が付きます。

## ワークフローのテンプレートを配置する

1. ワークフローのテンプレートを配置します。
   - **新規作成**：`lim new <フォルダ> --ci` を実行すると、`.github/workflows/liminalia-check.yml` とシナリオテストのテンプレートをまとめて配置できます。
   - **既存プロジェクトへの手動追加**：[公開テンプレート](https://github.com/skyt-a/Liminalia/tree/main/templates/ci)の [`liminalia-check.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-check.yml) をリポジトリの `.github/workflows/` にコピーします（英語の作品は [`en/liminalia-check.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/en/liminalia-check.yml)）。
   - 書き出し用の [`liminalia-export.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-export.yml) や公開用の [`liminalia-publish.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-publish.yml) も同じ公開テンプレートにあります。
2. エンジンは公開 npm パッケージ `@liminalia/cli` からインストールされます（`LIMINALIA_ENGINE_VERSION` でバージョンを固定しています）。特別な認証やトークンは不要です。
3. コミットして push します。

ワークフローは次の処理を順に実行します。

1. プロジェクト（Git LFS の素材を含む）を取得し、公開 npm から指定バージョン（`LIMINALIA_ENGINE_VERSION`）の `@liminalia/cli` をインストールする
2. `lim check . --github --strict`、`lim fmt . --check`、`lim coverage .` を実行する
3. `lim test . --github` で[シナリオのテスト](/howto/script-test/)（`tests/*.limtest`）を実行する
   - `tests/saves/` に記録済みのセーブデータがあれば、更新後のシナリオでロードできるかも合わせて検証する
   - 期待値と異なる場合、テストファイルの該当行に注釈が付く（テストファイルが無ければスキップする）
4. Chromium をインストールし、`lim playtest . --rebuild --runs 2` でブラウザ版を書き出して最後まで自動プレイする
   - 停止した場合は、その時点のスクリーンショットを成果物として保存する
   - 多言語プロジェクトでは `lim overflow . --github` を追加すると、各言語の枠あふれとルビ重なりも検査できる

## CI 向けのチェックの出し方

```bash
lim check --github --strict
```

![lim check --github --strict の出力。警告の行が ::warning の注釈でも出て、最後に ::error で失敗になる](/shots/h-ci-check.webp)

| オプション | 動作 |
|---|---|
| `--github` | 検出した問題を GitHub Actions の注釈（エラーは `::error`、警告は `::warning`、情報は `::notice`）としても出力する |
| `--strict` | 警告だけでも失敗扱いにする |

注釈にはファイル名と行番号が含まれ、PR の差分画面で該当行の横にエラーや警告が表示されます。修正案は注釈の 2 行目に出力されます。

`--strict` は CI 向けのオプションです。通常の書き出し（`lim build`）前のチェックでは、これまでどおりエラー時のみ停止します。

## すべての分岐を実行する

`lim coverage` は、すべてのファイルについて選択肢の選び方を変えながら実行し、本文のカバレッジを出力します。さらに「はじめから」ファイルをまたいで変数を引き継ぎながら実行し、到達したエンディングと未到達のエンディングを一覧表示します。

書き出したゲームを最後まで自動で進める `lim playtest` は[書き出したゲームを最後まで自動で進める](/howto/playtest/)をご覧ください。
