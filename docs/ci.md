# CI でのチェック

プロジェクトのリポジトリで、push と PR のたびにシナリオを自動チェックする。新規作成であれば、`lim new <フォルダ> --ci` を実行するとチェック用テンプレート（`.github/workflows/liminalia-check.yml`）とシナリオテスト（`tests/start.limtest`）をまとめて配置できる。

手動でコピーする場合は、[公開テンプレート](https://github.com/skyt-a/Liminalia/tree/main/templates/ci)から用途に合うものを選ぶ。

- チェック用: [templates/ci/liminalia-check.yml](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-check.yml)
- 手動でのブラウザ版書き出し用: [templates/ci/liminalia-export.yml](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-export.yml)
- バージョンタグでの書き出しと GitHub Pages、itch.io への配布用: [templates/ci/liminalia-publish.yml](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-publish.yml)（[distribution.md](distribution.md) の「GitHub Pages」）

いずれも公開 npm パッケージ `@liminalia/cli` を `LIMINALIA_ENGINE_VERSION` で指定したバージョンに固定してインストールするため、エンジンの更新でプロジェクトの CI が突然失敗することはない。エンジンを更新するときは、このバージョンを書き換えて CI が通るか確認する。`lim new <フォルダ> --ci` で配置されるテンプレートには、実行した `lim` のバージョンが自動で設定される（[versioning.md](versioning.md)）。

シナリオテスト（`tests/start.limtest`）は、サンプルプロジェクトでは `--ci` 無しでも含まれる。白紙（`--blank`）や他ツールからのインポート（`--from-tyrano`、`--from-renpy`、`--from-ink`、`--from-yarn`、`--from-twine`）では、`--ci` 指定時に「はじめから終わりまで流れる」テストを配置する。日本語以外のプロジェクト（`--lang en` など）には英語テンプレート（[templates/ci/en/liminalia-check.yml](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/en/liminalia-check.yml)）を配置し、ステップ名が英語になるほか、`LIMINALIA_LANG: en` により `lim` の出力も英語になる。

## lim check の CI 向けの出し方

```bash
lim check [プロジェクト] --github           # 診断を GitHub Actions の注釈（::error、::warning、::notice）でも出力する
lim check [プロジェクト] --strict           # 警告も失敗にする（終了コード 1）
lim check [プロジェクト] --github --strict  # CI ではこの組み合わせを推奨
```

- 注釈の `file` はカレントディレクトリ（Actions ではリポジトリルート）からの相対パス。シナリオは `scenario/…/<名前>.lim`、ほかは `cast.json`、`lang/en.json` など。PR の差分画面で該当行に注釈が付く
- エラーは `::error`、警告は `::warning`、情報（不要な `@cg-unlock` など）は `::notice`。修正案（`hint`）は注釈本文の 2 行目に入る
- `--strict` で警告のみのときは、最後に `::error title=lim check::警告が N 件あります（--strict は警告も失敗にします）` を出力して失敗にする（`--lang en` なら `::error title=lim check::N warnings (--strict treats warnings as failures)`）
- `--json` と併用すると JSON の後ろに注釈が続く（JSON のみを解析する場合は `--github` を付けない）
- 書き出し（`lim build`）前のチェックは、従来どおりエラーのみで停止する（`--strict` は CI 用）

## ひな形でしていること

1. プロジェクトを取得し、公開 npm から `LIMINALIA_ENGINE_VERSION` で指定したバージョンの `@liminalia/cli` をインストールする。Git LFS の素材も取得する（`lfs: true`。LFS 管理の素材がポインタファイルのままチェックや書き出しに渡るのを防ぐため）
2. `liminalia-check.yml` と `liminalia-export.yml` では `ELECTRON_SKIP_BINARY_DOWNLOAD=1` を指定し、Electron 本体のダウンロードを省略する
3. `lim check . --github --strict`、`lim fmt . --check`、`lim coverage . --runs 4`、`lim test . --github`（シナリオテスト。`tests/` が無ければスキップ）を実行する
4. Chromium をインストールし、`lim playtest . --rebuild --runs 2` でブラウザ版を書き出して最後まで実行する。失敗時は停止箇所のスクリーンショット（`dist/playtest/`）を成果物として保存する

## 全分岐の網羅（lim coverage）

`lim coverage` は 2 通りの方法で実行する。

- **ファイルごと**: 全ファイルを先頭から選択肢の選び方を変えて `--runs` 回（既定 8）まで実行し、本文の網羅率と実行時診断を出力する
- **はじめから**: `liminalia.json` の `entry` からファイルをまたいで最後まで `--route-runs` 回（既定 8）まで実行する。前のファイルで設定した変数を引き継ぐため、前の章の選択で分岐する先も通る。プレイを終えるコマンド（`@title-screen ending=bad title="沈黙"` など）をエンディングとして扱い、到達したもの（`bad「沈黙」（start:40）` のように種類、名前、行）、未到達のもの、その他の終了箇所（ファイル末尾など）、種類ごとの到達数（`bad 1/2`）を出力する。ファイルをまたいだときだけ発生する診断があれば失敗にする
- **パックがある場合**: `packs/<id>/scenario` のシナリオもファイルごとに実行する（本体に全パックを重ね、対象パックを最後尾に配置。`--min-lines` の割合にも含める）。さらに、書き出しと同じく本体に全パックを重ねた状態ではじめから実行し、パック内のエンディングに到達するかを確認する（`--require-endings` にも計上。`--json` の `route.packs`）

どちらも未試行の分岐へ探索を広げる。実行済みの選択履歴を記録し、次の回では未選択の選択肢を優先し、次に浅い（先に出る）選択肢から未試行の番号を選び直す。場所や変数などが同じ状態の選択肢に到達した場合はその先の探索をまとめ、`visits()` で参照された訪問回数は区別する。
探索候補を試し終えれば早期終了し、試行回数、同じ選択肢の繰り返し、コマンド数のいずれかの上限に達したら打ち切りを表示する（`--json` では `files` の `complete` と `route.complete` が `false`）。到達状況は、指定された乱数シードと試行した選択順に対する結果となる。

未到達のエンディングには、到達条件（その行を囲む `@if` と、そのシーンへ遷移するエッジの条件）と条件の変数を設定する行を添え、`lim reach ファイル:行` で到達する選択順を探せることを示す。

CI 向けの判定オプションと出力形式は次のとおり。

| オプション | 動作 |
|---|---|
| `--min-lines 80` | ファイルごとに実行して到達した本文の割合（%）が 80 未満なら失敗にする |
| `--require-endings` | はじめから実行して未到達のエンディングがあれば失敗にする（指定しなければ未到達を出力するのみ） |
| `--json` | 結果を JSON で出力する（`ok`、`lines`、`files`、`diagnostics`、`route` の `missedEndings` と手がかりの `missedHints` など） |
| `--github` | 実行時診断と基準未達（`--min-lines` 不足、未到達エンディング）を GitHub Actions の注釈でも出力する |

## シナリオのテスト（lim test）

```bash
lim test [プロジェクト]                       # tests/ の下の .limtest をすべて実行する（tests/saves/ があればセーブ互換も検証）
lim test [プロジェクト] tests/route.limtest    # 指定したファイル（またはフォルダ）のみ
lim test [プロジェクト] --record-saves         # .limtest の通過ルートから tests/saves/ にセーブ互換フィクスチャを一括記録
lim test [プロジェクト] --check-saves          # 記録済みのセーブ互換フィクスチャのロード検証のみ実行
lim test [プロジェクト] --github --json        # 失敗をテストファイルの行の注釈に、結果を JSON で出力
```

- 選択順（`choose`）と期待値（`expect`）を書いたテストを、画面無しで実行して検証する。書き方は [format.md](design/format.md) の「シナリオのテスト」を参照
- 指定したファイルまたはフォルダはカレントディレクトリから探し、無ければプロジェクトフォルダから探す（プロジェクト外から `lim test my-game tests/route.limtest` と実行可能）。どちらにも無ければ終了コード 2 で停止する
- 期待値との不一致、実行時エラー、構文エラーがあれば失敗にする（終了コード 1）。パス未指定でテストが 0 件ならその旨を出力して成功とし、パス指定時に `.limtest` が 0 件なら失敗にする（終了コード 1）
- `--record-saves [フォルダ]` は通過した各 `.limtest` の「はじめから」、ファイルや章の切り替わり、選択肢、最終ページのセーブデータを `tests/saves/`（既定）へ記録する（`saves.protect: true` なら保護形式）。リポジトリにコミットしておくと、以後の `lim test`（または `--check-saves [フォルダ]`）でシナリオ編集・ファイル分割・`saves.migrations` 適用後も旧セーブがロードして再開できるかを CI で自動検証できる
- `--github` は失敗を `::error file=tests/….limtest,line=N,title=lim test::…`（セーブ互換の失敗は該当 `.json` ファイルへの `::error`）の注釈にする（PR の差分画面でテストの行に付く）
- 到達させたいシーンへの選択順は `lim reach` で探し、出力されたテスト記述をそのまま `tests/` に配置できる

## 多言語のはみ出しとルビ重なり検査（lim overflow）

```bash
lim overflow [プロジェクト] [場所]                        # 原文と liminalia.json の languages 全言語を検査する
lim overflow [プロジェクト] --lang en,zh-Hans --runs 3    # 検査する言語とルート数を指定
lim overflow [プロジェクト] --text-scale 130 --github     # 文字サイズ 130% での枠あふれを GitHub Actions 注釈で出力
```

- 開発サーバーと Chromium（Playwright）を起動し、指定した場所（省略時は `entry`）からページを進めながら、メッセージウィンドウ、名前欄、選択肢の枠からのはみ出し（縦横スクロール超過およびクリップ切れ）と、ルビ同士または前の行との矩形の重なりを実際のレイアウトで検査する
- `--lang` を省略すると原文言語と `liminalia.json` の `languages` に登録された全言語を順に検査する。翻訳後に長くなりやすい英語やドイツ語、文字サイズ拡大時（`--text-scale`、50〜200%）の崩れをまとめて検出できる
- `--runs`（既定 1）で選択肢の選び方を変えて複数ルートをたどり、`--max-pages`（既定 300）や `--choose` で範囲や選択順を指定できる。`--ruby-gap`（px、既定 -1）でルビ重なりの許容幅を調整できる
- はみ出しや重なり、実行時エラーが 1 件でも見つかれば終了コード 1 で終了する。`--github` でシナリオの該当行（`scenario/…/<名前>.lim`）に `::error` 注釈を付け、`--json` で機械可読な一覧（言語、種類、場所、要素サイズ、超過 px）を出力する

## 書き出したゲームを最後まで流す（lim playtest）

```bash
lim playtest [プロジェクト]                        # 一番新しいブラウザ版（<out>/browser/）を開いて実行する
lim playtest [プロジェクト] dist/browser/my_game --runs 3 --choose 1,0
lim playtest [プロジェクト] --rebuild --json      # 先にブラウザ版を書き出し（チェックは省く）、結果を JSON で
```

- 書き出したブラウザ版を手元のサーバー（127.0.0.1）で開き、Chromium（Playwright。`lim shot` と同じもの）で「はじめから」開始し、止まらずに送り続ける。暗号化したブラウザ版（`build.browser.encrypt`）も Service Worker 経由で実行できる
- 選択肢は `--choose` の番号を順に選び、使い切ったら k 通り目は同じ選択肢に戻るたびに k + 回数 番目を選ぶ（`--runs` で通り数を指定）
- 終了条件はプレイ完了またはタイトル画面への遷移（エンディング）。`--stuck` 秒（既定 20）の間ページも位置も進まなければ進行停止とみなし、その位置（`ファイル:行`）とスクリーンショット（`<out>/playtest/run-N.png`）を出力する。`--max-pages`（既定 5000）、`--timeout` 秒（既定 600）で打ち切る
- ページエラー、コンソールエラー、読み込み失敗ファイル（400 番台）を報告する。いずれか 1 つでも最後まで実行できないかエラーが発生したら終了コード 1 で終わる
- 自動テストとして実行するため、プレイヤーの操作を待つ画面と動画はコマンドの `autoplay`（[plugins.md](plugins.md) の「自動確認での進め方」）で進める。`@text-input` は `initial`、`@dialog` は OK のまま進み、`@open-screen` と `@archive` は開かず、`@movie` は（`skip=false` でも）再生しない。`@investigate` と、`ctx.pick` で行き先を選ぶプロジェクトのコマンドは、行き先の一覧が選択肢になり、ほかの選択肢と同じく `--choose` と `--runs` で選び方を変える
- `autoplay` の無いプロジェクトのコマンドが出す画面（ミニゲームなど）はクリック送りだけでは進まないため、停止箇所として検出される。そのコマンドに `autoplay` を実装する
- `--lang en` で結果メッセージを英語で出力する（`--json` の内容は変わらない）

```bash
lim playtest [プロジェクト] --fast --log --shots   # 待ち時間を短縮し、ページログと見た目が変わるたびのスクリーンショットを残す
lim playtest [プロジェクト] --avoid-ending        # 種類 bad と、名前が DEAD END や GAME OVER のエンディングにしか到達しない選択肢を避ける
lim playtest [プロジェクト] --avoid-ending bad,lost --avoid-choice 眠る,逃げる
```

- `--fast` は待ち時間（`setTimeout`）を 1/20 にし、回数の決まったアニメーション（CSS を含む）を 20 倍速にする。ループし続けるアニメーションはそのまま。実行時間は短くなるが読み込み待機時間も縮むため、停止箇所が出たら `--fast` を外して確認する
- `--log` はクリック待ちのページごとに 1 行の JSON を `<out>/playtest/run-N.jsonl` に出力する。記録される項目は位置（`at`、`ファイル:行`）、ページ番号（`n`）、名前欄（`name`）、本文（`text`）、ボイス（`voice`）、およびステージの状態（`stage`）。`stage` には背景（`bg`。CG 登録済みなら `cg: true`）、`@plane` の画像（`planes`）、画像レイヤーの画像（`images`）、立ち絵（`sprites`。キャラクター ID → `立ち絵セット/差分@立ち位置`）、BGM（`bgm`）、ループ効果音（`se`）、暗転（`mask`）が含まれる。選択肢は `kind: "choice"`（`options`、選んだ番号 `pick`、避けたもの `avoided`）、最終行は `kind: "end"`（結果と秒数）となり、`jq` などで後から追跡できる
- `--shots` は `--log` に加えて、背景、`@plane` の画像、画像、立ち絵（差分と立ち位置を含む）が変わったページと選択肢ごとに、有限アニメーションを終了させてから JPEG スクリーンショットを `<out>/playtest/run-N/` に保存する（ファイル名は `0001_ファイル_行.jpg`、選択肢は `_choice` 付き、ログの `shot` にファイル名を記録）。前回の `run-N/` と `run-N.jsonl` は削除してから書き込む。撮影分だけ時間がかかるため、長いプロジェクトでは `--timeout` も延ばす
- `--avoid-ending [種類,…]` は、選んだら指定した種類のエンディングにしか到達しない選択肢を、ほかに選択可能なものがある場合に避ける。
  - 種類はプレイを終えるコマンドの `ending=`（`@title-screen ending=bad` やプロジェクト独自の種別）で大文字小文字を区別しない。種類の文言（`BAD END`）も種類として解釈し、種類でない文字列はエンディング名（`title=`）の部分一致で判定する
  - 値を省くと、種類 `bad` と名前に `DEAD END`、`GAME OVER`、`デッドエンド`、`ゲームオーバー` を含むものを避ける（この 4 つは種類の文言ではないため、`lim migrate` 後は種類 `other` とその名前になる。プロジェクトが追加した種類も文言がこの名前なら避ける）
  - シナリオの原文で照合するため、翻訳済みプロジェクトでも言語によらず同じ対象を避ける。開始時に避けるエンディングとシーン（`ファイル#ラベル`）を一覧表示し、該当が無ければその旨を出力する。フローチャートで静的にたどるため、条件分岐の先に別の終わりがあるシーンは避けない（変数で決まる終わりは `--avoid-choice` を使う）
- `--avoid-choice 文,…` は、その文を含む選択肢を、ほかに選択可能なものがある場合に避ける
- どちらも `--choose` で指定した選択は上書きしない。プロジェクト設定（`liminalia.json` の `playtest`）にも指定でき、`--avoid-…` と併用できる。

```json
{ "playtest": { "avoidEndings": ["bad"], "avoidChoices": ["眠ってしまう"] } }
```

## 操作を指定してテストする

`lim playtest [プロジェクト] --recording feedback.json` で、テスト版のフィードバックに添付された操作記録を書き出したブラウザ版で再生できる。書き出し直す場合は `--rebuild` を付ける。各操作の前に画面、シナリオ位置、ページ数などを照合し、食い違った場合は最後に通過したステップ数、期待値、実際の値、スクリーンショットを返す。

プロジェクトで繰り返すテストは、同じ形式の JSON ファイルとして手動作成できる。`expect` の条件が揃ってから `action` を実行する。`action.type` は `key`、`click`、`wheel`、`role`、`expect` のいずれか。`role` は表示中の `data-role` を指定し、複数ある場合は 0 始まりの `index` で選ぶ。`click` と `wheel` の `x`、`y` はゲーム画面内の 0〜1 の相対座標。

```json
{
  "format": "liminalia-playtest",
  "version": 1,
  "project": "my_novel",
  "viewport": { "width": 1280, "height": 720 },
  "start": "chapter1",
  "autostart": true,
  "steps": [
    { "expect": { "pages": 1, "waiting": true }, "action": { "type": "key", "key": "Escape" } },
    { "expect": { "screen": "menu" }, "action": { "type": "role", "role": "save" } },
    { "expect": { "screen": "save" }, "action": { "type": "expect" } }
  ]
}
```

初回の状態は書き出したゲームの初期状態。以前のセーブデータや端末の個別設定が必要なら、書き出しにテスト用セーブデータを同梱するか、操作手順の最初に設定する。現在の操作記録はクリック、対応するキー、縦ホイール操作を対象とする。テキスト入力やゲームパッド操作が必要なテストは、プロジェクトのテスト環境で個別に確認する。

### 操作手順を連番画像と音声へ書き出す

```bash
lim playtest . --recording tests/preview.liminalia-playtest.json --frames dist/preview --fps 30
```

空の出力フォルダに `frames/000001.png` からの連番、`audio.wav`（48 kHz、ステレオ）、`render.json` を書き出す。Chromium の時計をコマごとに進め、Web Audio の音を同じ時計でミックスする。各 `steps` の `hold` にミリ秒を指定すると、その操作の直後にその長さだけ表示する。上限は 5 分。動画ファイルや外部プレイヤーを含むシーンは、次の節の録画を使う。

## 実際の速さで録画する（lim shot --video）

```bash
lim shot [プロジェクト] chapter1 --skip 10 --video clip.mp4              # 10 ページ目から 20 ページ、1 ページ 1.8 秒で送って録画する
lim shot [プロジェクト] chapter1#night --video --pages 40 --read 2500 --choose 1,北の道
lim shot [プロジェクト] start --video 録画 --split file --avoid-ending   # はじめから終わりまで、ファイルごとの mp4 に分けて録る
lim shot [プロジェクト] start --video 録画 --split file --resume         # 止まった所から続きを録る
lim shot [プロジェクト] start --video 録画 --split file --until chapter3  # chapter3 に着いたら止め、あとで --resume（--until は先の所に）で続ける
lim shot [プロジェクト] start --video 録画 --split file --redo 2         # 2 番目の区切り（002_….mp4）だけを録り直す
lim shot [プロジェクト] start --video 録画 --split file --auto           # プレイヤーがオートにしたときと同じ間合いで送る
```

- `lim shot` と同じく開発サーバーを内部で起動し、開始位置（`--skip N` は `lim trace` の `[N]`）のクリック待ちから録画する。演出と文字表示は実機と同じ速さで動き、本文を出し終えてから `--read` ミリ秒（既定 1800）待って送る。ボイスが鳴っていれば再生完了後に送る。`--pages`（既定 20。`all` で最後まで）ページを読み終えるか、プレイが終わったら停止する。`--split` か `--until` 指定時の `--pages` の既定は `all`
- `--auto` は、本文の送りをエンジンのオート機能（`@auto start`、メニューの「オート」と同じもの）に任せる。文字送りとボイスが終わってから、オートの待ち時間（`liminalia.json` の `ui.defaults.autoWait`、未指定なら 1500 ミリ秒）と 1 文字ごとの待ち時間（`ui.settings.autoPerChar`、既定 25 ミリ秒）を置いて送るため、プレイヤーがオートにしたときと同じ間合いと表示（オートインジケータ）になる。`--auto` と `--read` を併用した場合、本文送りは `--auto` に従い、`--read` は選択肢や選択画面を表示してから選ぶまでの時間にのみ使う（オートは選択肢で解除されるため、選択後のクリック待ちで入れ直す）。差し替えたシステム画面がオートを受け付けない場合は `--read` で送る
- 開始位置までは自動テストと同じく画面を出さずに進め（コマンドの `autoplay`）、録画開始後はプレイヤー画面のまま進める。`@movie` はスキップ可能なもの（`skip=true`、既読のもの）も飛ばさずに最後まで再生する。プレイヤーの操作を待つ画面（選択肢、`@investigate`、`@map-choice`、`@text-input`、`@dialog`、`@archive`、`@open-screen`、`@item-select`、プロジェクトプラグインの画面）は画面を表示したまま `--read` だけ待ってから選択する（プラグイン画面は描画側が選択対象を通知したときのみ。[plugins.md](plugins.md) の「録画での進め方」）。`@text-input` は `initial` のまま、`@dialog` は OK で進み、`@archive`、`@open-screen`、`@item-select` は閉じる
- 選び方は、`--choose` の番号（0 始まり）か文言の部分一致を順に使い、使い切ったら `lim playtest` の 1 通り目と同じく、同じ選択肢に戻るたびに次のもの（初回は選択可能な最初のもの、2 度目は 2 番目…）を選ぶ。`--avoid-ending [種類,…]` と `--avoid-choice 文,…`（`liminalia.json` の `playtest.avoidEndings` と `avoidChoices` も含む）は `lim playtest` と同じルールで機能する（`--choose` の指定は上書きしない）
- 音（BGM、効果音、ボイス、動画の音声）も収録する。エンジンの音声出力（全体音量の後）をページ内でキャプチャし、再生時刻に合わせて動画に合成する（映像とのずれは 1 コマ程度）。録画ブラウザの音は手元のスピーカーからは鳴らない。`--no-audio` で音声を除外できる
- コマと音声は ffmpeg にそのまま流して書き出す（一時フォルダにコマを溜めない）。書き出し中はフラグメント化された mp4 のため、途中で止まってもそこまでは再生できる。書き終えたら空き容量があれば 1 つにまとめた mp4（30fps、H.264。使えなければ MPEG-4。音声は AAC）へ再出力する。ffmpeg が無ければ、開始前にインストール方法を案内して停止する（終了コード 2）
- 開始前に、録画時間とファイルサイズの見積もり（フローチャートから開始位置以降に到達可能なシーンのページ数と文字数を算出。全分岐を通るものとして数えるため多めになる）とディスク空き容量を表示する。空き容量が見積もりと 512MB の合計に足りなければ開始しない（`--pages` や `--until` で範囲を絞るか空き容量を確保する）。録画中に空き容量が 512MB を切ったら、そこまでを書いて停止する
- `--split file` はファイルごと、`--split chapter` は章ごと（`liminalia.json` の `chapters`。章に属さないファイルはファイルごと）に、`出力フォルダ/<3 桁の番号>_<ファイルまたは章の id>.mp4` へ分割する（値を省いた `--video` は `video` フォルダ）。区切りは呼び出しやマクロの中ではないファイル本体の位置で判定する
- `--until ファイル[#ラベル]` は、その位置（ラベルならその行より後）に到達したら、そこは録画せずに停止する
- `--split` 指定時は、録画済み範囲と各区切りの先頭ページ、および区切り直前の待機状態（クリック待ちまたは選択画面）のセーブデータ（`temp` 変数を含む）を `出力フォルダ/liminalia-video.json` に記録する。
  - 途中で止まった場合（Ctrl+C、進行停止、空き容量不足）も録画済みの分は残り、`--resume` で未完了の区切りを録画し直して再開できる。録画開始直前に、録り直す区切りと元の進行記録を `resume-backup-…` フォルダへバックアップしてから削除する（バックアップを作れない場合は元のファイルを変更せず停止）。完了後にバックアップを削除し、途中で止まった場合はバックアップを残してパスを表示する
  - 区切り直前の待機状態から録画せずに進め、区切りに入った地点から録画するため、区切り先頭のシーン転換も連続録画時と同じに入る（選択の進み具合、ページ数、`temp` 変数も引き継ぐ）。録画開始の区切りと旧バージョンの記録は最初のページ（または選択画面）から録画し直すため、区切り先頭の演出は入らない。記録のあるフォルダに `--resume` 無しで録画しようとすると停止する（やり直す場合はフォルダを削除する）
- `--until` と `--pages` で止めた場合は、停止箇所の次のクリック待ち（または選択画面）まで録画せずに進めてセーブデータと `temp` 変数を取り、次の区切りとして記録する。`--resume` はそこから録画し、録画済みの区切りは録り直さない（区切り途中で止めた場合、続きは同じ名前の次の番号の mp4 になる）。続けるときは `--until` を先の位置へ変更するか外し、`--pages` は増やすか外す（同じままなら録画対象が無いとして停止する）。録画完了扱いになるのはプレイが終わったときのみ
- `--redo 番号` は、録画済みの区切りを 1 つだけ録り直し、次の区切りに入ったら停止する（区切り直前の待機状態があればそこから録画せずに進めて区切り先頭から、無ければ最初のページから）。ほかの区切りの mp4 と記録の完了状態、続きはそのまま残る。シナリオを修正したシーンだけを録り直すときに使う（`--resume` とは併用しない）
- `--stuck` 秒（既定 60）の間、ページ、位置、選択画面のいずれも変わらず、動画、ボイス、有限の演出も動いていなければ進行停止とみなして停止する（`@movie` 再生中はスキップ可能なものも長い演出中も停止扱いにしない）。停止箇所（`ファイル:行`）を出力する。プラグイン画面で止まるなら、その画面に「録画での進め方」を実装する
- 終了コードは、`--pages`、プレイ完了、`--until` で止まれば 0、進行停止、中断、空き容量不足、録画エラーなら 1
- `--line` を付けると、画面左上に実行中のシナリオ行（`ファイル.lim:行` とその行の記述）を表示する。表示するのは録画ページのみで、プレイヤー画面には出ない（開発時の右上の位置表示は録画時は隠す）
- サイズの目安は 1280×720 で 1 時間あたり 0.5〜1GB 程度（動きの多いシーンが続けば増える）。数十時間の作品は `--split` で分割し、空き容量を見ながら `--resume` で続ける
- 見積もり、経過、完了の出力は、録画言語（`--lang`、未指定ならプロジェクトの原文言語）が日本語でなければ英語で出力する
