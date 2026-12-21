# 既定のシステム画面

プラグインでシステム画面を差し替えていないときに使われる、エンジン標準のシステム画面（`packages/web/src/system/`）の仕様。プレイヤーから見た操作と各画面の挙動をまとめている。見た目は `default.css` の CSS 変数（`--lm-*`）、文言は `strings.ts`（英語は `strings-en.ts`）で定義されている。プロジェクトごとの見た目や操作は `liminalia.json` の `ui` で設定する（Studio の「ゲーム設定」タブでプレビューしながら編集可能）。

## 流れ

「クリックで開始」（タッチ端末は「タップで開始」、デスクトップ版は表示しない）→ タイトル → ゲーム本編。エンディング後はタイトルへ戻る。

タイトル画面のボタンは「はじめから」「つづきから」（オートセーブを含むセーブデータがある場合）「おまけ」（1 件以上解放済みの場合）「コンフィグ」「終了」（デスクトップ版と Android アプリのみ）。

## 操作

| 操作 | マウスとキーボード | タッチ | ゲームパッド |
|---|---|---|---|
| 送る | クリック、Enter、Space、ホイール下 | タップ | A |
| 一つ戻る、進め直す | PageUp、PageDown（戻った位置からはホイール下で進め直す） | 右スワイプ、左スワイプ | LB、LT |
| メニュー | 右クリック、Esc | 長押し、右上のメニューボタン | START、B |
| 画面を閉じる | 右クリック、Esc | 閉じるボタン | B |
| バックログ | ホイール上、B | 下スワイプ | Y |
| ウィンドウを消す | H、Delete、ホイールクリック、クイックメニューの「ウィンドウを消す」 | 上スワイプ | X |
| スキップ | Ctrl 長押し、Tab（トグル） | — | RB 長押し、L3（トグル） |
| オート | A | メニューから | RT |
| 選択肢を選ぶ | 1〜9（上から順に選択） | タップ | A |
| コンフィグ | C、クイックメニューの「コンフィグ」 | メニューから | SELECT |
| クイックセーブ／ロード | S / L | メニューから | 十字キー右、左（プレイ中のみ。ロードは確認あり） |
| 前の選択肢へ、次の選択肢へ | メニューから（キーは `ui.keys` で割り当て） | メニューから | — |
| ボタンを選ぶ | 矢印キー | — | 十字キー、左スティック |
| 開いている画面のスクロール | ホイール | スワイプ | 右スティック |
| フルスクリーン | Alt+Enter、F11（デスクトップ版）、コンフィグの「画面モード」 | コンフィグの「画面モード」 | — |
| ミュート | M（他操作に割り当て済みならそちらを優先） | コンフィグの「ミュート」 | R3 |

- **キー割り当ての優先順**: 既定キー（B、H、Delete、A、Tab、C など）は、コンフィグの「操作」や `ui.keys` で別操作に割り当てられていればそちらを優先する。既定キーを無効にするには `ui.keys` に空配列を指定する（例: `"skip": []`）。ホイールクリックは `ui.input.middleClick: "none"`、数字キー選択は `ui.input.numberKeys: false` で無効化できる
- **ゲームパッド**: ボタン名は標準配置（A が下、B が右）を基準とし、表示はコンフィグの「ボタンの表記」（自動、Xbox、PlayStation、Switch）で切り替えられる。自動は接続中のコントローラー名から判定する。RT は旧バージョンではミュートだった（コンフィグの「操作」で入れ替え可能）。Gamepad API の `mapping` が `standard` 以外のコントローラーを接続した場合は、初回に「コンフィグの「操作」で入れ替えてください」と通知する
- **文字入力（`@text-input`）**: `mode=number` は数字入力専用（全角数字は半角に変換）、`mode=password` は伏せ字、`pattern=`（正規表現）は全体一致するまで確定不可。タッチ端末ではオンスクリーンキーボードを避けてダイアログを上部に配置する。ゲームパッド接続時はダイアログ下にオンスクリーンキーボード（かな、カナ、英数。`mode=number` は数字のみ、英語作品は英数のみ）を表示し、十字キーと A で入力する（Steam のオンスクリーンキーボードが使えるデスクトップ版はそちらを優先）。ダイアログ表示中の十字キーはダイアログ内操作に限定され、クイックセーブなどは発火しない
- **オート、スキップ中の操作**: 送り操作で停止する。選択肢でも停止するが、コンフィグの「選択肢のあとのオート」「選択肢のあとのスキップ」を「続ける」にすれば選択後に再開する。ウィンドウを消している間は、どの操作もウィンドウ復帰のみ行う
- **オート、スキップ表示**: オートやスキップ中（Ctrl や RB の長押しを含む）は左上に小さく「オート」「スキップ」と表示する（システム画面やウィンドウ非表示中は出さない）。位置は `ui.indicator`（`top-left`、`top-right`、`bottom-left`、`bottom-right`、`hidden`）、色はクイックメニュー（`ui.menuBar.color`、`shadow`、テーマ）に従う。CSS は `.lm-indicator`（`data-state` が `auto` または `skip`）、独自実装はプラグインの `screens.indicator`（[plugins.md](plugins.md)）。クイックメニューを差し替えている場合は、`ui.indicator` または `screens.indicator` を明示しない限り表示しない
- **演出スキップ**: 背景切り替え、暗転、カメラ、`@wait` などの待機中に送り操作をすると、進行中の演出を末尾まで飛ばす（音声は止めない。[format.md](design/format.md) 5 章）。`ui.input.skipEffects: false` で無効化できる
- **フォーカス移動**: 矢印キーと十字キーは、開いている画面、タイトル、選択肢のボタンを方向順に移動する。コンフィグのスライダーは左右キーで値を調整する。プレイ中は矢印キーや十字キーの上下で HUD ボタン（`@hud-button`）を選び、Enter / A で決定、Esc / B で解除する
- **タッチ端末と縦持ち対応**: タッチ端末ではクイックメニューの代わりに右上のメニューボタンを表示する。タッチ端末や縦長作品では、図鑑、調べる画面、地図選択、通知の文字とボタンを拡大する（文字 12px 以上、ボタン 44px 以上。縦長作品の地図選択では詳細パネルを下に配置）。横長作品を縦持ちにした場合、表示幅が 560 CSS px 未満の端末（スマホ）では画面全体を覆って回転を促し、音声、動画、オート、選択肢タイマーを一時停止する。560px 以上の端末（タブレット）では上部バナーのみ表示し、「このまま遊ぶ」で閉じられる
- **横スワイプ**: 右スワイプで 1 ページ戻り、左スワイプで進め直す（選択肢表示中も可）。ブラウザの戻るジェスチャーと競合しないよう、画面左右の端から始めたスワイプは無視する。横スワイプを使う作品では `ui.input.swipeSide: "none"` で無効化できる
- **戻る操作**: Android アプリの戻るボタンやスワイプ、スマホブラウザの戻るは状況に応じて動作する。確認ダイアログ（`@dialog`）はキャンセル（`@text-input` は無視）、システム画面は閉じる、非表示ウィンドウは復帰、プレイ中はメニューを開く。タイトル画面では Android アプリなら終了確認を出し、ブラウザでは前ページへ戻る。スマホブラウザと PWA はゲーム離脱を防ぐため、操作時に履歴を 1 件積む。システム画面を差し替えている場合は `system.back()` で処理する（処理したら `true` を返す）
- **終了と外部リンク**: `@quit` は、アプリ終了不可の iOS アプリやブラウザではその旨を通知してタイトル画面へ戻る（Android アプリは終了）。タイトルとメニューの「終了」はデスクトップ版と Android アプリのみ表示し、確認ダイアログは現在の表示言語で出す。`@open-url`（`http`、`https`、`mailto` のみ）およびゲーム外への HTML リンクは、スマホアプリでは端末のブラウザで開く
- **スリープ抑止と振動**: オート中と `@movie` 再生中は画面スリープを抑止する（ブラウザは Screen Wake Lock、Android は `FLAG_KEEP_SCREEN_ON`、iOS は `isIdleTimerDisabled`）。`@vibrate` は Android でバイブレーション、iOS で触覚フィードバック（非対応の iPad 等は無視）、ブラウザでは Vibration API を呼び出し、接続中のゲームパッドも振動させる
- **次の選択肢へ**: 途中演出を省略し、ロードと同様に選択肢直前の状態を再構築してジャンプする。通過した本文はバックログに入り、CG や章の解放などスキップ通過時の処理も実行されるが、既読にはならない。先に画面なしで事前実行し、選択肢がなければ通知のみ行う。未読扱いはコンフィグのスキップ設定に従い、「既読のみ」なら最初の未読ページで停止する。`ui.nextChoice.readOnly: true` にすると、選択肢まで既読のときだけジャンプする
- **巻き戻し**: 確認なしで 1 ページずつ戻る。戻ったページの本文は一括表示され、直前に選択肢があればその選択肢へ戻る。戻った位置からは進め直しができ、同じルートを辿る限り継続できる（選択肢を選び直すと進め直し先は消える）。履歴は最新 100 ページまで保持し、セーブデータには最新 20 ページ分を差分保存する（旧バージョンのセーブには含まれない。容量不足時はこの履歴から優先的に削る）。既読、おまけ解放、設定は巻き戻さず、BGM は戻り先の状態に合わせる。`ui.rollback.fixChoices: true` で再選択を禁止、`ui.rollback.enabled: false` で機能自体を無効化、`ui.input.wheelUp: "rollback"` でホイール上を巻き戻しに割り当てられる。クイックメニューには明示したときのみ配置できる（`rollback`、`rollforward`）
- **次の未読へ**: 既読ページを飛ばして未読ページまたは選択肢で停止する（コンフィグが「すべて」でも未読で止まる）。事前実行し、最後まで既読なら通知のみ行う。クイックメニューとキーは明示時のみ有効（`next-unread`、`ui.keys.nextUnread`）
- **既読の選択肢**: ジャンプ先の最初のページ（先頭の `@jump` は 3 段まで追跡）が既読の選択肢は薄く表示する（`ui.choice.readColor` 指定時はその色）。シナリオから自動解析するため設定は不要
- **スクリーンショット**: メニューから実行できる（クイックメニューとキーは明示時のみ: `screenshot`、`ui.keys.screenshot`）。デスクトップ版はウィンドウ全体を撮影して写真フォルダの「<タイトル>」に保存、ブラウザ版はメッセージウィンドウとシステム画面を除いたゲーム画面を PNG ダウンロード、スマホアプリは同じ PNG を共有シートへ渡す（セーブのエクスポートも同様）
- **バックグラウンド時の動作**: ブラウザのタブ切替、ウィンドウ最小化、スマホのホーム復帰時は、オートセーブ後に音声、動画、テキスト読み上げ、オート、選択肢タイマーを一時停止し、復帰時に再開する（オートは待ち時間をリセット）。無効化する場合は `ui.screen.pauseInBackground: false`。デスクトップ版ではコンフィグの「サウンド」タブから「最小化したとき（`whenHidden`）」「前面にないとき（`whenUnfocused`）」の挙動を「一時停止」「ミュート」「再生を続ける」から選べる（既定は最小化時が一時停止、非前面時が再生継続）。ミュートまたは再生継続時は Electron の `backgroundThrottling` を解除し、描画とタイマーを止めない
- **画面スリープ抑止（デスクトップ版）**: オート中とループしない `@movie` 再生中は Electron の `powerSaveBlocker` でスリープを抑止する
- **ボイスを再生**: 現在のページのボイスを再再生する（V キー。メニューにはボイスがあるページのみ表示）。クイックメニュー配置は明示時のみ（`replay-voice`）、キーは `ui.keys.replayVoice`
- **本文をコピー**: Ctrl+C（Mac は ⌘+C）で、テキスト未選択時のみ現在のページの本文（話者付き）をコピーする（選択中ならブラウザ既定のコピー）。バックログ本文も選択コピー可能。キー変更は `ui.keys.copyText`
- **バックログ検索**: バックログ上部の検索ボックスで話者と本文を絞り込む（入力中の Esc は検索語をクリア）
- **前の選択肢へ**: 直前の選択肢から選び直す（確認あり、以降の進行状況は破棄）。履歴はプレイ中最新 50 件、セーブデータに最新 10 件を保存する（容量不足時は選択肢履歴から削る）
- **クイックメニューとプラグイン**: `ui.menuBar.items` に `prev-choice`、`next-choice` を追加でき、プラグインからは `system.perform("prev-choice")` などで呼び出せる

システム画面を差し替えた場合でも、`bindPlayerInput`（[plugins.md](plugins.md)）を使えばタッチ、ゲームパッド、矢印キーの操作をそのまま引き継げる。

## 開発中の道具

いずれも開発サーバー専用で、書き出したゲームには含まれない。

- **変数の監視（F9 で表示切替）**: プレイ中に `game`、`temp`、`system` 変数を確認できる。名前での絞り込みや、☆ピン留めによる上部固定（ブラウザ保存）に対応。値をクリックすると JSON 形式でその場の値を書き換えられる（セーブには影響しない）
- **パフォーマンスの計測（F10 で表示切替）**: 左上にフレームレート（直近 1 秒）、50ms 超のロングフレーム数と最大時間、ロングタスク数（Long Tasks API 対応ブラウザ）、JS メモリ（Chromium の `performance.memory` 対応環境のみ）、DOM 要素数、読み込んだ素材数とサイズ、読み込みに時間のかかった素材を表示する。フレーム計測は表示中のみ行い、「リセット」で 0 に戻せる。素材数は Resource Timing 基準のため、毎回再検証する開発サーバーでは書き出し版より多く見えることがある
- **テストプレイの道具（Studio の「テストプレイ」と `lim dev`）**:
  - シナリオを編集すると、プレビュー上に「シナリオが変わりました」と「この場所から読み直す」を表示する。読み直すとバックログ、選択肢履歴、プレイ時間を保ったまま現在ページから再開する（⇧R でも実行可能。差し替え画面では `SystemController.reloadHere`、未実装なら `loadSave` を使用）
  - ⇧E または右上メニューの「このページをシナリオで開く」で、該当行を Studio で開く
  - 実行時エラー（存在しない画面、式エラーなど）は右上に「警告 N」と表示し、クリックした一覧から Studio の該当行へ移動できる（Studio のチェックにも「テストプレイで出たもの」として並ぶ）
  - M または右上メニューの「コメントを追加」で、現在ページへのコメントカードを開く（未解決数は右上に「コメント N」表示。[studio.md](studio.md) の「テストプレイの道具」）
  - テストプレイ中は ⇧R、⇧E、M がプロジェクトのキー割り当てより優先される（ミュートはコンフィグまたは別キーで操作）。`?autostart=1` では右上メニューと M を無効化する
- **`lim profile`**: 上記のパフォーマンス計測を Chromium で自動実行し、レポートを出力する

```bash
lim profile [プロジェクト] [ファイル[#ラベル]] [--pages 30] [--wait 500] [--choose 0,1] [--out フォルダ] [--json]
```

- 開始位置を省略すると `liminalia.json` の `entry` から開始する。ページ表示完了後 `--wait` ミリ秒待って計測し、次へ進む（途中クリック待ちも送り、同一ページの計測は統合）。選択肢は `--choose` の 0 始まり番号を順に選び、使い切ったら先頭を選ぶ
- `exports/profile`（`--out` で変更可）に `計測.md`（要約、低速素材、ページ別の FPS、メモリ、DOM 数、素材数）と `計測.json` を出力する。`--json` は JSON のみ出力
- Chromium は `lim shot` と共通（`LIMINALIA_CHROMIUM` または Playwright の chrome-headless-shell）
- Studio のチェックにある「パフォーマンスを計測」も同じ実装を共有している（`@liminalia/studio` の `server/profile.ts`。[studio.md](studio.md)）。Studio では先頭選択肢、待機 500ms 固定で、デスクトップ版はアプリ内の Electron を使うため Chromium 不要

横長プロジェクトで `ui.screen.portraitReader: true` を設定すると、縦持ち時に本文、選択肢、標準メニューを縦長レイアウトへ並べ替える。背景と立ち絵は横長座標のまま上部に表示し、向きを変えても現在ページを維持する。

## 画面

ゲーム画面は `liminalia.json` の `screen` の解像度で描画し（既定 1280×720）、ウィンドウに収まる倍率で拡大縮小する。背景、立ち絵、`@image` などの座標はこの `screen` 基準になる。

- **文字とウィンドウのスケール**: メッセージウィンドウ、選択肢、システム画面、および `ui` の px 値は基準解像度（横長 1280×720、縦長 720×1280）で定義されている。`screen` が基準と異なる場合は比率に応じてスケールされる（1920×1080 は 1.5 倍で 1280×720 と同じ見え方、1024×768 は 0.8 倍）
- **縦長プロジェクト（高さ > 幅の `screen`）**: ゲーム画面に `lm-portrait` クラスが付き、縦長向けの既定レイアウト（`packages/web/src/system/portrait.css`）が適用される（`ui` の明示値はそのまま有効）
  - メッセージウィンドウ: 左右余白 24px、下余白 64px（クイックメニュー分）、最小高さ 250px、本文 28px、名前 24px。NVL の余白も狭まる
  - 選択肢: 幅 600px、文字 26px。`ui.choice.width` が画面幅を超えても画面内に収め、テキストを折り返す
  - タイトル: タイトルとボタンを拡大し、ボタン幅 400px。横並び設定でも収まらなければ折り返す
  - セーブ、ロード: 1 列 8 スロット。画像はスロット高に合わせて切り抜き、サムネイルは画面比率で生成する（長辺 256px）
  - その他画面: コンフィグは項目名を操作の上に配置、バックログは話者を本文の上に配置、メニューは 2 列のまま押しやすい高さに調整、おまけの CG は 3 列で画面比率表示
  - 立ち位置: `cast.json` の `frame` 指定があればそれに従い、未指定時は下部で left / center / right の中心を幅 30%、50%、70% に配置する（`auto` は人数で等分）。立ち絵の高さは画面の 7 割程度が基準
  - カメラと切り替え効果: `@camera` の移動は背景の端が見えない範囲に収める（`@bg-place` で画面より大きい背景を置いている場合を除く）。`@quake` などの揺れ幅や `@bg` の `method` は記述どおり動作する
- **背景の焦点（`ui.backgroundFocus`）**: 背景切り抜き時に残す位置を「ファイル名 → `object-position` 値」で指定する（`"*"` はその他すべて。例: `{ "*": "62% 50%", "hill_night.webp": "30% 50%" }`）。未指定時は中央。比率差で切り抜きが発生するときのみ効く（タイトル背景 `ui.title.background` とサムネイルにも適用。1280×720 のサムネイルは切り抜きがないため変化しない）
- **縦長テンプレート**: `lim new --size 720x1280`（デスクトップ版の新規作成「720×1280」も同じ）では、サンプル立ち絵を画面高の 7 割程度で下揃えにし、サンプル背景に焦点を設定する

### 各システム画面の仕様

- **セーブ、ロード**: サムネイル、本文冒頭、章タイトル、プレイ時間付きのスロット一覧（旧バージョンのセーブには章タイトルとプレイ時間がない）
  - 章タイトルの決定順: プラグインの `slotChapter` → `ui.chapterNames`（`"ファイル#ラベル"` または `"ファイル"`、現在のラベル優先）→ `liminalia.json` の `chapters` の番号とタイトル → 最後に到達したおまけの章（`extra.chapters`）→ ファイル名
  - プレイ時間は新規開始またはロード時点からゲーム中のみ計測する（タイトル、回想、バックグラウンド中は停止）
  - クイックセーブはロード画面の「Q」タブに新着順で並ぶ。使用中スロットでは「メモ」（1 行）、「保護」（上書き、削除、移動先指定を禁止）、「コピー」「移動」（別ページへも可。保護状態は移動時のみ引き継ぐ）、「削除」を行える
- **オートセーブ**: ロード画面の先頭「A」タブに新着順で並ぶ（セーブ画面には非表示。操作は「削除」のみ）
  - スロット数は `ui.autosave.slots`（既定 3）で、上限超過時は古いものから上書きする。最新オートセーブと同じ再開位置なら同じスロットを上書きする
  - 保存契機: `@autosave`（次コマンドから再開）、終了とバックグラウンド移行時（クリック待ちや選択肢ならその時点、演出途中なら直近のページまたは選択肢の先頭から再開。タイトル、回想、Studio プレビューでは保存しない）、`ui.autosave.on` の条件（`choice`: 選択肢表示時、既定 true / `chapter`: 章切り替わり時 / `pages`: 指定ページ数ごと。巻き戻し後の選択肢や途中開始テストプレイでは保存しない）
  - 終了、バックグラウンド時のオートセーブは `ui.autosave.leave: false` で無効化できる（ロード画面を差し替えている場合は明示しない限り無効。差し替え画面では `system.autoSlots()` で取得可能）。`@autoload` は最新のオートセーブから再開する
  - モバイルアプリではバックグラウンド移行時にファイル書き込み完了を待つ（iOS は最大 2 秒）。バックグラウンド中にプロセスが落とされた場合は黒画面のままにせず再読み込みし、直前のオートセーブから復帰する（1 分間に 3 回クラッシュした場合は再読み込みしない。差し替え画面は `system.resumeLeft()` で対応）
- **バックログ**: 話者（キャラクター色付き）と本文（ルビ、装飾、改行、キャラクター別スタイル、プレイヤー選択フォントを反映）を表示する。ボイス付きページは再生ボタンで再生可能
  - 選んだ選択肢も記録する（話者「選択肢」、選択テキストはアクセントカラー、タイムアウト時の `default` も対象。`call=true` や画像ボタン、クリック領域は除外）。無効化は `ui.backlogChoices: false`
  - 最新 100 ページまでは「ここに戻る」で確認後に巻き戻せる（ロード直後はセーブに含まれる最新 20 ページまで）
- **コンフィグ**:
  - **テキストタブ**: テキスト速度、オートの待ち時間、スキップ対象（既読のみ／すべて）、スキップ速度（速い／最速、既定は最速）、選択肢後のオート、スキップ継続（既定は止める。「次の選択肢へ」「次の未読へ」のスキップは継続しない）、選択肢の制限時間（オフで `@choice timeout=` の時間切れとバーを無効化）、言語（多言語作品のみ）、テキスト速度プレビュー
  - **画面タブ**: ウィンドウの不透明度（背景色と画像のみ、文字は不透明）、文字サイズ（80〜200%。100% 超ではシステム画面を詰めレイアウトにし、タイトルボタンは 1.5 倍上限。`ui.screen.textScale: "message"` で本文と選択肢のみに限定可）、フォント（標準／明朝／ゴシック／丸ゴシック／UD）、画面の揺れ（標準／控えめ。控えめで `@quake`、`@chara-shake`、`{fx shake}` を抑止）、光の点滅（標準／控えめ。控えめで `@flash` を薄い単発フェードに変更。揺れと点滅は初期設定リセットでも維持）、既読文の色（オフ／オン。未設定時は `ui.text.readColor` に従う）、行間（標準／1.25 倍／1.5 倍）、文字の縁（標準／なし／影／縁取り）、画面モード（ウィンドウ／フルスクリーン、デスクトップ版は次回も保持）、テキスト読み上げ（ルビ読み対応、ボイス付き台詞は読まない、オートは読み上げ後に送る）、高コントラスト（OS 設定がオンなら初期有効）、デスクトップ版ウィンドウサイズ（標準と 0.5〜2 倍の収まる候補）、確認メッセージの省略（削除、読み込み、引き継ぎ、送信の確認は常に表示）、無操作カーソル非表示（3 秒）、色覚補正（1 型、2 型、3 型を画面全体に適用）、効果音の字幕（`ui.captions` と `@se caption=`）
  - **サウンドタブ**: 全体音量（BGM、効果音、ボイス、動画に乗算）とミュート（M キー、パッド R3 でも切替）、BGM、効果音、ボイス音量、話者別ボイス音量（既定は声を聞いたキャラのみ表示。`ui.settings.voiceSpeakers` を `all` で全員表示、`masked` で未聴キャラを「？？？」表示）、ページ送り時のボイス停止、ボイス再生中の BGM ダッキング（既定オン）
  - **操作タブ**: キー割り当て変更（`ui.keys` と既定に上書き）とゲームパッドボタン入れ替え（既存割当とスワップ）
  - **アクセシビリティと CSS 連携**: ページ表示完了後、一続きの文を不可視の `aria-live` 領域へ渡す（台詞は「ソウ「おはよう」」、括弧なしは「ソウ：…」、英語は「Sou: …」。`@describe` と `alt=` は本文前。[format.md](design/format.md) 7 章）。`@chapter-card`、`@chapter-end` もスキップ中でなければ番号とタイトルを読み上げに渡す。システム画面は `role="dialog"`、`aria-modal` で開き、Tab フォーカスを内部に閉じ込め、閉じたときに元のフォーカスへ戻す。プロジェクト CSS からは `--window-opacity`、`--text-scale`、`--lm-text-scale`、`--player-font`、および `lm-high-contrast`、`lm-text-large`、`lm-touch`（`--lm-touch`、`--lm-touch-target`）を参照できる
  - **エクスポートとインポート**: 下部ボタンからセーブデータ、既読、コンフィグ、システム変数を単一の `.json` でバックアップ、移行できる（別作品のファイルは拒否）
- **おまけ**: `liminalia.json` の `extra` で定義する（[format.md](design/format.md) 10 章）。見出し下にコンプリート率を表示し、プラグインからも `system.completion()` で取得可能
  - **CG**: 解放済み差分をクリックで送り閲覧する。`group`（未指定時は `chapter`）が 2 つ以上あるとタブ分けし、解放数と割合（「4 / 5（80%）」）を表示する。拡大ビューアでは題と `description` を下部に表示し、クリック / Enter / Space / A で次差分（末尾で閉じる）、←→ / 十字左右で前後 CG、↑↓ / 十字上下で前後差分、ホイールで連続送り、Ctrl+ホイール / ピンチ / + - / RT LT で最大 4 倍拡大（0 / X でリセット）、拡大中はドラッグ / ホイール / 右スティックで移動、横スワイプで前後 CG、Esc / 右クリック / B で閉じる
  - **回想、実績、エンディング**: 回想は再生後におまけへ戻る（再生中はセーブ不可）。実績のカウント型は「現在数 / 目標」を表示。エンディング（`extra.endings: true`）は到達済みのみタイトルとシーン名を表示し、記録があればそこから読み直せる
- **音楽室（`extra.music`）**: `{ file, title?, artist?, description? }` の配列。`@bgm` で一度再生した曲のみ選択可能。下部バーに曲情報、シークバー、再生 / 一時停止、前後曲、リピート（全曲、1 曲、なし）、シャッフルを備える。1 曲リピートは埋め込みループ位置で繰り返す
- **用語集（`extra.glossary`）**: `{ id, term, reading?, aliases?, description, group?, link? }` の配列。本文に `term` または `aliases` が出現すると解放通知を出し、点線下線を付ける（ルビ付きの語句は親文字で検出。クリック、キーボード、ゲームパッドの決定操作で説明を表示。`link: false` は下線なし）。`@glossary-unlock id` でも解放でき、おまけの「用語集」に読み順で並ぶ
- **図鑑（`data/archive.json`、[format.md](design/format.md) 10 章）**: メニューとおまけから開ける。区分タブ、項目一覧（未読は「新」バッジ）、画像と段階別本文、関連項目を表示する。プレイ中はそのプレイで開いた項目、おまけでは全セーブ共通の解放記録を表示し、新規解放時は画面端に通知する
- **調べる画面（`@investigate`、`data/investigation.json`）**: 背景上のスポットをクリックして調べる画面。視点タブ、調査済みマーク、マウスオーバー説明、「調べ終える」（`finish: "button"`）を持つ
- **章選択（`extra.chapters`）**: `{ id, title, target, synopsis?, thumb? }` の配列。`target` の先頭ページに初回到達すると解放、記録され、おまけの「章」から確認後に読み直せる
- **フローチャート（`extra.flowchart`）**: `true` または `{ "titles": { "ファイル#ラベル": "題" } }` で有効化（タイトル、メニューから開く）。シナリオから自動生成され、開始点、選択肢のジャンプ先、合流点でシーンを区切る（一本道やカスタムコマンドのジャンプ先は元シーンに統合）。既読シーンのみタイトル表示し、初回到達時点から確認後に読み直せる。上部に既読率とエンディング数、「エンディング」タブに到達一覧を表示する。多言語作品では本文と選択肢の翻訳を反映する（`titles` は設定文字列として翻訳）

既読、設定、システム変数（おまけの解放記録を含む）は全セーブ共通で保存される。

### セーブデータの保存先と仕様

- **保存先**: ブラウザ版は IndexedDB（DB `liminalia`、ストア `saves`、キー `liminalia:<作品id>:<名前>`）。スマホアプリはキーごとの個別ファイル（Android はアプリ内 `saves/`、iOS は Application Support の `liminalia-saves/`。WKWebView の IndexedDB 消去を回避するため）。デスクトップ版は保存先フォルダのファイル。localStorage（約 5MB 上限）は使わない
- **互換移行とバックアップ**: 旧バージョンの Android（SharedPreferences）、iOS（IndexedDB）、ブラウザ（localStorage）のデータは初回起動時に一度だけ移行する。スマホアプリのセーブは端末バックアップ（iOS iCloud、Android Google バックアップは 25MB 制限のため `saves/` のみ）に含まれる。複数端末同期のクラウドセーブは非対応（Steam は Auto-Cloud を使用）
- **キャッシュと信頼性**: 起動時に当該作品（および `saves.carryFrom`）のデータを一括読み込みしてメモリ上で応答し、保存はバックグラウンドで IndexedDB に書き込む。書き込み完了前に閉じた分は localStorage の `liminalia-journal` に退避して次回起動時に反映し、複数タブ間でも更新を同期する。初回セーブ時に `navigator.storage.persist()` で永続化を要求する（Safari の 7 日自動削除対策として、重要なデータはコンフィグからエクスポートを推奨）。IndexedDB 不可環境では localStorage にフォールバックする
- **エラー処理と `.bak` 自動復旧**: 容量不足や書き込み失敗時は「セーブできませんでした」と通知する。デスクトップ版は一時ファイルへ書き出してから置き換える際に、直前の正常なデータ（JSON 構文と保護形式 `lm1:` のチェックサムが通るもの）を `.bak` として 1 世代保持し、電源断や同期競合で本体ファイルが空・破損していた場合は起動時に `.bak` から自動で復旧して `logs/` へ記録する。ロック中（`EPERM`、`EBUSY`）ならリトライ後に `logs/` へ記録し、終了、再起動前は書き込み完了を待つ。自動テストや撮影ツールからは `window.__liminalia.saves`（`entries`、`set`、`remove`、`clear`）と `flushSaves()` で参照できる
- **既読と保護、行ずれ耐性**: 既読は「現在ページの話者と本文 + 直前ページの話者と本文」のキーで記録するため、シナリオ編集で行番号やラベル名が変わっても崩れにくい（追加、変更ページとその直後のみ未読になる。旧行番号ベースのデータは読み込み時に移行）。`saves.protect: true` で改ざん防止形式にし、改ざんデータは無効扱いとする。ロード時はゲーム変数と一時変数を復元し、システム変数は最新プロフィール値を使う（変数名変更、ファイル分割、ラベル改名は `saves.migrations` で移行。[セーブの版](design/format.md#セーブバージョン)）。セーブには固定行 ID（`#line:ID`）、ラベル名、本文や選択肢から作った目印も持つため、更新で行がずれても一致ページを探し、本文を書き換えて一致が無い場合も同じラベル内（または `@if` の外）の近いページから安全に再開する（`save-relocated` で診断通知。`@call` やマクロ内の戻り先も同様に補正）

## 音

- **イントロ付きループ**: OGG（Vorbis、Opus）埋め込みの `LOOPSTART` と `LOOPLENGTH`（または `LOOPEND`、いずれもサンプル数）を読み取り、イントロ以降をループする。`@bgm` の `loop-start`、`loop-end` が優先。モバイル圧縮（`build.mobile.audio`）では AAC でタグが消え、Opus でサンプルレートが 48000 に変わるため、書き出し時に元ファイルから抽出した秒数を `project/audio-loops.json` へ保存し、埋め込みタグより優先して参照する（Opus には 48000 換算タグも書き込む）。Studio のループ設定は `@bgm` のミリ秒指定を使うため形式に依存しない
- **クロスフェード**: `@bgm 曲 crossfade=2s` は新曲を読み込んでからフェード切り替えする（読み込み中も旧曲を継続）
- **長い BGM のストリーミング再生**: 1MB 超の BGM は全展開せず `<audio>` でストリーミングし、Web Audio 経由で音量、定位、フェード、クロスフェード、ダッキングを適用する（4 分曲の全展開は約 90MB になるため）。ループ位置（先頭 256KB からタグ取得）、一時停止、セーブ、音楽室シークバーにも対応。ループ端は 10ms 間隔で監視するため、全展開より最大 10ms 程度の誤差が生じる。Range 非対応サーバーや自動再生制限時は全展開にフォールバックし、厳密なループが必要な場合は `ui.sound.streamBgm: false` で無効化できる
- **デコード済み音声キャッシュ**: 系統別に LRU 上限を持つ（BGM 48MB、効果音 32MB、ボイス 24MB。`@text-sound` は 16 種類まで）
- **定位、再生速度、一時停止**: `@bgm`、`@se` の `pan`（-100〜100）と `rate`（1 が等速、ピッチも連動）はセーブや一時停止後も保持する。`@pause-bgm` の停止位置はセーブ（`bgm.pausedAt`）に残り、ロード後の `@resume-bgm` で続きから再生できる（旧セーブと `@resume-se` は先頭から）
- **システムボイス（`ui.systemVoice`）**: `title`（タイトルコール）、`actions`（タイトルの `start`、`load`、`extra`、`flowchart`、`config`、`exit`、メニューの `save`、`load`、`auto`、`skip`、`backlog` など）、`confirm`（確認ダイアログ）に `voice` フォルダの候補を配列で指定する。候補はファイル名または `{ "file": …, "if": "system.cleared", "character": "A" }` で、`if` が真の候補からランダム再生する。`character` 指定時はコンフィグの「サウンド」に「システムボイス」（ランダム、キャラ別、オフ）が追加される。`volume`（0〜100）は全体倍率で、ボイス音量に従いシナリオボイスは止めない
- **システム効果音（`ui.sound.ui`）**: `hover`、`select`、`cancel`、`open`、`close`（押下音直後は鳴らさない）、`page`、`choice` に `sound` フォルダの音声を指定する（効果音音量で再生）。標準画面とプラグイン部品（`ui.button`、`ui.toggle`、`ui.choice`、`sound` 指定または `false` で無音化）で鳴り、カスタム画面からは `ui.playSound("open")` で呼び出せる
- **音量の試聴（`ui.settings.samples`）**: コンフィグで BGM、効果音、ボイスのスライダーを操作し終えると、`bgm`、`se`、`voice` に指定した音声を試聴再生する（全体音量は効果音サンプルを使用）。BGM 試聴は BGM 非再生中（タイトル等）のみ鳴り、コンフィグを閉じると止まる

環境音は `@se rain.wav bus=ambience channel=2 loop=true` のように鳴らすと、コンフィグの「環境音の音量」で効果音と別に調整できる。`ui.sound.mixes` に名前付きミックスを定義し、`@audio-mix indoors time=800ms` で切り替える。ミックス音量はコンフィグ音量に乗算され、セーブに記録される（`lowpass` は Hz、`volume` は 0〜100）。

```json
{ "ui": { "sound": { "mixes": { "indoors": { "ambience": { "volume": 35, "lowpass": 1400 } } } } } }
```

`@audio-mix none` で通常の音に戻せる。

## 読み込みと重さ

- **先読み**: ページ表示ごとに前方 40 コマンド分の背景、立ち絵、画像、音声、連番ボイスを先読みする（分岐は両側）。範囲内の `@jump`、`@call`、選択肢が別ファイルを指す場合はそのファイルと先頭 24 コマンド分の素材も先読みする（同一ファイルの範囲外ラベルも同様。1 ページあたり新規ジャンプ先 4 件上限、式指定の `@jump (game.next)` は対象外）。先読みファイルのエラーは実際にジャンプした時点で通知する
- **高解像度表示**: ゲーム座標 px でレイアウトし、画面に収まる倍率で拡大する際、にじみ防止のため左上を物理ピクセルに揃える（別解像度ディスプレイ移動時も再調整）。Canvas 描画（`@particles`、WebGL の `@effect`、揺れる立ち絵）は「拡大率 × `devicePixelRatio`」で描画する（パーティクルと WebGL は最大 2 倍、揺れる立ち絵は最大 3 倍、2048px 上限。シェーダーの `u_resolution` はゲーム画面 px のまま）。高解像度環境向けには画面サイズより大きい素材を用意する
- **オフラインと更新通知**: 書き出したブラウザ版は Service Worker でキャッシュされ、初回読み込み後はオフラインでも動作する（`build.browser.offline`。[distribution.md](distribution.md)）。プレイ中に新しいビルドが配置されると、上部に「新しいバージョンがあります」「読み直す」を表示する
- **起動と読み込み表示**: 起動時の軽量メタデータ（素材一覧、バージョン、パック一覧、キャラクター）は並列取得し、0.5 秒を超えると中央に細いプログレスバー（`index.html` の `#lm-boot`）を表示する。プレイ中に素材読み込みが 0.5 秒を超えると右下に読み込みアイコン（`.lm-busy`、プロジェクト CSS で変更可）を表示する（先読みでは出さない）
- **モバイル向け解像度縮小**: `build.mobile`、`build.browser.compress`、`build.desktop.compress` の `images.scale` に 0〜1 未満の倍率を指定すると、`images.scaleFolders`（既定 `backgrounds`、`characters`）を縮小書き出しする（WebP 再生成に `cwebp` が必要）。`project/assets-scale.json` に元サイズを記録し `<img>` の `srcset` / `sizes` で補うため、立ち絵配置、`@image`、顔ウィンドウ、サムネイルの見た目は変わらない。9スライス用画像（`image`）や CSS `url()` 画像は既定では縮小しない

```json
"build": { "mobile": { "images": { "quality": 80, "scale": 0.5 } } }
```

## 言語

多言語プロジェクト（`liminalia.json` の `languages`）ではコンフィグで言語を切り替えられる。未選択時はブラウザ、端末の言語に一致する言語、なければ原文言語で起動する。URL パラメータ `?lang=en` を付けると、設定を書き換えずにその回だけ指定言語で起動できる。システム画面の文言は日本語と英語を内蔵しており、他言語は翻訳ファイルの `ui` で上書きする（[format.md](design/format.md) 10 章）。言語切替時はスクリーンリーダー向けに `<html lang>` も更新する。

## ゲームの設定（liminalia.json の ui）

すべての項目は省略可能で、省略時は既定の見た目と操作になる。型定義は `@liminalia/lang` の `UiConfig`（`lim check` と Studio のチェックで検証）。長さはゲーム画面の px、色は CSS カラー。画像パスは `image`、背景は `backgrounds`、BGM は `bgm`、フォントは `others` フォルダからの相対パスで指定する。

| 項目 | 内容 |
|---|---|
| `fonts` | 読み込むフォント配列（`[{ "family": …, "file": …, "weight": … }]`、`others` 基準）。各項目の `font` から名前で参照する |
| `text` | 本文スタイル。`font`、`fontFile`、サイズ、色、行高、`weight`、`letterSpacing`、`topGap`、`shadow`、`stroke`、`decoration`（`none` / `shadow` / `edge`）と `decorationColor`、`readColor`、`align`（`left` / `center` / `right`）、組版（`rubySize`、`rubyGap`、`lineChars`、`lineBreak`、`hangingPunctuation`、`paragraphGap`）、引用符（`quotes`）、文字出現演出（`reveal`、`revealTime`）。詳細は下の補足を参照 |
| `message` | メッセージウィンドウの位置とサイズ（`x` `y` `width` `height`）、`padding`（数値または CSS 値）、背景色、画像、`imageSlice`（9スライス）、枠線色（`borderColor: "none"` で非表示）、角丸、`backdrop` と `backdropHeight`（ウィンドウ下の背景）。`scroll`（ウィンドウ内スクロール）、`vertical`（縦書き、`@vertical` でも切替可）、`keepText: true`（ページ送り直後のコマンドで前ページの本文を消さず残す。1 行だけなら `@bg keep-text=true`） |
| `name` | 名前欄の位置（メッセージウィンドウ左上基準）、サイズ、色、背景、画像、`imageSlice`、枠線色（`borderColor: "none"` で非表示）、`font`、`weight`、`letterSpacing`、`shadow`、`padding`、`lineHeight`、左縦罫線 `rule` |
| `face` | 顔ウィンドウ。話者の顔をメッセージウィンドウ内に表示し、本文をずらす。`show`（`always` / `offstage` / `explicit`、`@face` と `@face-off`）、`x` `y`（指定時は本文をずらさない）、`side`（`left` / `right`）、`width` `height`（既定 180）。画像は `cast.json` の `face`（[format.md](design/format.md) 10 章）。縦書き、NVL、吹き出し中は非表示 |
| `chara` | 立ち絵演出。話者強調 `focus`（`none` 既定 / `dim` / `lower` / `dim-lower` / `blur` / `dim-blur`）、`dim`（明度 0〜1、既定 0.6）、`lower`（下げ幅 px、既定 12）、話し始めの跳ね `jump`、`keepText: true`（`@chara wait=true` 待機中も前話者の本文を残す）。シナリオの `@chara-config` が優先（[format.md](design/format.md) 6 章） |
| `help` | 操作説明画面（メニューの「操作説明」と `@open-screen help`）。操作一覧は現在のキー、パッド割当から自動生成。`pages`（`[{ "title": …, "image": …, "text": … }]`）で独自タブ追加、`title: true` でタイトル画面にも表示 |
| `captions` | 効果音と BGM の字幕（コンフィグの「効果音の字幕」オン時に右上表示）。`sounds` は効果音ファイル名 → 字幕（`@se caption=` 優先）、`music: true` で BGM 切替時におまけ音楽室の曲名を表示 |
| `tones` | 立ち絵の色調（`@tone`）定義（名前 → `{ color, amount, saturation, brightness, contrast }`）。組み込み（`sepia`、`mono`、`night`、`evening`、`dark`、`plain`）と同名なら上書き。未定義名は `lim check` で警告 |
| `backgroundTones` | 背景連動の色調（`backgrounds` パス → 色調名。例: `{ "room_night.webp": "night" }`）。`@tone` 未指定の立ち絵へ自動適用し、`@bg` 切り替え時に同期遷移する。優先順は `@tone` > `@bg tone=` > `backgroundTones`（`@tone none` で背景色調へ復帰、`@tone plain` で無効化）。未存在の背景や色調名は `lim check` で通知 |
| `glyph` | クリック待ちアイコンの文字 `text` または画像 `image`、色、動き `motion`（`bounce` / `blink` / `breathe` / `none`）、`size`（本文倍率、既定 0.7）、`gap`（アイコン倍率、既定 0.3）、`shape`（`diamond` / `triangle` / `dot` / `bar`） |
| `choice` | 選択肢ボタンのスタイル。幅、`fixedWidth`、高さ `height`、`minHeight`、`y`、間隔、`padding`、`margin`、`font`、サイズ、`weight`、`letterSpacing`、`lineHeight`、`align`、色、背景（グラデーション可）、枠線色、`radius`、`blur`、`shadow`、画像と `imageSlice`、ホバー時（`hoverBackground`、`hoverColor`、`hoverBorderColor`、`hoverShadow`、ホバー画像）、装飾 `ornament`（`brackets` / `underline`）と `ornamentColor`、`backdrop`、`hideMessage`、配置 `position`（下を参照） |
| `chat` | チャット画面（`@chat-open`、`@chat`）の配色と形状。`dialogue: true` で通常の台詞も吹き出し表示にする（下の「チャットの画面」） |
| `system` | システム画面共通の見た目。`theme`（`dark` / `light`）、`accent`、`font`、`fg`、`screenBg`、`controlBg`、`border`、`radius`（px、既定 4）、`titleBg`（`title.background` が優先）、`titleButtonBg`、`titleShadow`、`preset`（Studio 選択テーマ名）。`images` は `screen`（`backgrounds` 基準）、`button`、`buttonHover`、`frame`（`image` 基準）、`buttonSlice`、`frameSlice`、`sliderThumb`。高コントラスト設定時はそちらを優先。`@dialog`、`@text-input`、`@notify`、トースト通知もここの配色に従う |
| `ending` | エンディング画面（`@title-screen ending=`）の見た目。`background`、`image`（`backgrounds` 基準）、`font`、`color`、`size`（既定 48）、`letterSpacing`、`kindColor`、`rule`（`none` で非表示）、`mark`（`below` 既定 / `above` / `none`）、`markColor`、`markSize`（既定 26）。未指定項目は `system` と本文フォントを継承（[screens.md](screens.md) の例） |
| `nvl` `nvlStyles` | NVL（`@nvl on`）の見た目と名前付きスタイル（`@nvl on style=`）。`background`、`image`（`image` 基準）、`padding`、`align`、`valign`、`font`、`color`、`size`、`lineHeight`、`fade`（ms）、`names`（[format.md](design/format.md) 4 章） |
| `chapter` | 章タイトル、章末画面（`@chapter-card`、`@chapter-end`）の見た目。`background`、`image`（コマンドの `image=` 優先）、`font`、`color`、`size`（既定 52。章末は 8/13、縦長は 10/13）、`letterSpacing`（既定 0.12em）、`accent`、`numberSize`（既定 22）、`subtitleColor`、`subtitleSize`（既定 18）、`rule`（`none` で非表示）、`endColor`、`endSize`（既定 44）。未指定項目は `system` と本文フォントを継承（[screens.md](screens.md) の例） |
| `title` | タイトル画面の `background`、`bgm`、`logo`、`showName`、`resume`（既定 false。true で「つづきから」が最新セーブを直接ロード）。`variants` は全セーブ共通変数の条件配列で、最初に一致した項目で上書きする（クリア後タイトル等）。`menu` はボタン配置（`align`、`direction`、`gap`、`width`） |
| `menuBar` | クイックメニュー設定。`items`（`prev-choice`、`next-choice`、`replay-voice`、`items`、`fullscreen`、`screen:<名前>` なども追加可）、`position`（`bottom-right` / `bottom-left` / `bottom-center` / `top-right` / `top-left` / `hidden`）、`x` `y`（px、`position` より優先）、`touchButton`、`hideWithWindow`（既定 true）、`images`、`activeImages`、`hoverImages`、`pressedImages`、`imageWidth`（絵のボタンの幅。高さは絵の縦横比）、`labels`、`color`、`shadow` |
| `indicator` | オート、スキップ表示の位置（`top-left` 既定 / `top-right` / `bottom-left` / `bottom-right` / `hidden`。クイックメニュー差し替え時は既定 `hidden`） |
| `cursor` | マウスカーソルの画像とホットスポット。`animated: true` で GIF / APNG をゲーム画面上に描画して追従させる |
| `tap` | タップエフェクトの `image`、`size`、`time`、効果音 `se`（`sound` 基準） |
| `screen` | `fullscreen: false`（フルスクリーン禁止）、`textScale`（`all` 既定 / `message` 本文と選択肢のみ）、`pauseScenario`（システム画面表示中のシナリオ進行停止、既定 true。選択肢タイマーは設定にかかわらず停止）、`pauseInBackground`（バックグラウンド時の一時停止、既定 true） |
| `input` | 入力設定。`rightClick`（`menu` / `hide`）、`wheelUp`（`backlog` / `rollback`）、`swipeSide`（`rollback` / `none`）、`middleClick`（`hide` / `none`）、`numberKeys`（false で数字選択を無効化）、`skipEffects`（false で演出スキップを無効化、コマンド単位は `skip=false`） |
| `saveSlots` | セーブスロット数（8 の倍数に切り上げ、8〜200、既定 48） |
| `autosave` | オートセーブ設定。`slots`（0〜10、既定 3、0 で無効）、`leave`（終了、バックグラウンド時保存、既定 true。ロード画面差し替え時は既定 false）、`on`（`choice` 既定 true、`chapter` 既定 false、`pages` 既定 0） |
| `chapterNames` | セーブスロットに表示する章タイトル（`"ファイル#ラベル"` または `"ファイル"` → タイトル） |
| `quickSave` | クイックセーブ設定。`slots`（1〜10、既定 3）。空きまたは最古スロットへ保存し、クイックロードは最新を読む（1 で単一上書き） |
| `backlog` | バックログ保持ページ数（10〜2000、既定 300） |
| `sound` | `movie`（動画音声に掛けるコンフィグ音量: `bgm` 既定 / `se` / `voice` / `none`、ミュートも適用）、`streamBgm`（false で長い BGM も全展開再生）、`ui`（システム効果音） |
| `backlogChoices` | 選んだ選択肢をバックログへ残すか（既定 true） |
| `defaults` | 初回起動時のコンフィグ初期値（テキスト速度、オート待ち、`master`、BGM、効果音、ボイス、未読スキップ、`autoAfterChoice`、`skipAfterChoice`、`windowOpacity`、`textScale`、`duckBgm`） |
| `css` | プロジェクト CSS の配列（例: `["ui/screens.css"]`）。下の「プロジェクトの CSS」を参照 |
| `keys` | キー割り当て（`advance`、`menu`、`backlog`、`hide`、`auto`、`skip`、`quickSave`、`quickLoad`、`save`、`load`、`config`、`rollback`、`rollforward`、`prevChoice`、`nextChoice`、`nextUnread`、`screenshot`、`mute`、`replayVoice`、`copyText` → `KeyboardEvent.key` 配列）。指定操作のみ上書きし、空配列で無効化 |

### `ui.text` の補足

- **フォント既定**: `font` 未指定時は、日本語、中国語、韓国語では和文明朝、他言語では欧文フォント（Iowan Old Style、Palatino、Georgia など）の後ろに和文明朝をフォールバックする。言語によらず和文明朝へ固定する場合は `"\"Hiragino Mincho ProN\", \"Yu Mincho\", serif"` のように指定する（システム画面も揃えるなら CSS の `:root` で `--font-fallback` を設定）
- **組版**: `rubySize`（親文字倍率、既定 0.45）、`rubyGap`（既定 0、負値で詰める、縦書きは右間）、`lineChars`（1 行文字数。縦書きフォントに縦書き字送り幅がない場合は `lim check` が警告）、`lineBreak`（`strict` / `normal` / `loose` / `anywhere` / `auto`。未指定時は日中で `strict`、他言語は `auto` でシステム画面や標準コマンド画面にも適用）、`hangingPunctuation`（Safari、iOS のみ）、`paragraphGap`（NVL 段落間、既定 0.5）
- **引用符（`quotes`）**: `keep`（既定）はそのまま表示、`strip` は台詞外側の 1 組の `「…」` `『…』` `“…”` `"…"` を除去する（`（…）` は残す。メッセージウィンドウ、NVL、バックログ、吹き出し、チャット画面に適用、言語別に設定可。[format.md](design/format.md) 4 章）
- **文字の出現（`reveal`、`revealTime`）**: `reveal` は `fade`（既定）、`none`（フェードなし）、`rise`（下から浮き上がる）。`revealTime` は 1 文字の表示時間（ms、未指定時は文字送り間隔上限で最大 120、先頭文字は即時表示）。プロジェクト CSS からは `--lm-reveal-animation`、`--lm-reveal-time`、`--lm-reveal-easing` で上書きできる（[plugins.md](plugins.md)）

**選択肢の配置（`ui.choice.position`）**: `avoid-faces`（既定。縦中央に置き、立ち絵の顔に重なるときだけ重ならない最短位置へずらす）、`center`（縦中央固定）、`top`、`bottom`（メッセージウィンドウ直上、非表示時は下）、`inline`（本文の流れに組み込むサウンドノベル式）から選ぶ。顔領域は `cast.json` の `face` を使い、未指定時は立ち絵の肌色と輪郭から推定する。`y` 指定時は `top` / `bottom` より `y` が優先され、`avoid-faces` は `y` からずらす（`x=` `y=` 指定ボタンやチャット画面の選択肢は動かさない）。

`inline` では行頭の ▶ で選択し、決定後は選択肢が本文の一部として残る（`@nvl on` 中は段落と同様に積まれロード後も復元、メッセージウィンドウ時は次ページで消去）。`x=` `y=`、`ornament`、`backdrop`、`hideMessage` には効かず、`screens.choice` や `ui.chat.dialogue` では通常表示のままになる。

```json
"ui": { "choice": { "position": "center" } }
```

見た目系設定（文字、メッセージウィンドウ、名前欄、クリック待ちアイコン、選択肢、カーソル）はプレイヤーが直接適用するため（`DomHost.setUi`）、システム画面を差し替えても有効。システム機能系設定は既定システム画面が参照し、差し替え画面からも `SystemEnv.project.ui` で読める。開発サーバーでは `ui` の変更がリロードなしで即時反映される。

### プロジェクトの CSS

`ui.css` に並べた CSS ファイルは、テーマやプラグインの CSS（`import` した CSS と `setup` で追加した `<style>`）のあとに記述順で読み込まれる。エンジンの CSS はカスケードレイヤー `liminalia` に収まっているため、プロジェクト CSS は詳細度を競わずに優先される。対象セレクタと変数は [screens.md](screens.md) を参照。

```json
"ui": { "css": ["ui/screens.css"] }
```

- **書き出しと開発サーバー**: ブラウザ版、デスクトップ版、スマホ版すべてに含まれ、`url()` や `@import` の参照ファイルも自動で同梱される（小さい画像はインライン化、その他は `engine/` へ）。開発サーバーでは保存や `ui.css` の増減がリロードなしで即時反映される
- **パスの制限とチェック**: `ui.css`、`url()`、`@import` にはプロジェクト内の相対パスまたは `data:` のみ記述できる。`http:` などの絶対 URL や `/` 始まりのパスは CSP で読めないため `lim check` でエラーになる（`ui-css-outside`）。ファイル欠損（`ui-css-missing`）、構文エラー（`ui-css-syntax`）、`url()` 参照切れ（`ui-css-asset`）も `lim check`、Studio、VS Code で検出する
- **Studio 連携**: Studio の「画面パーツとCSS」でパーツをクリックして編集すると、`ui.css` の先頭ファイル（未設定時は `ui/screens.css` を自動作成）へ書き込まれる（[studio.md](studio.md)）

### テーマ

Studio の「ゲーム設定」上部の「テーマを変更」から全体の見た目テーマを選べる（既定、和紙、夜、パステル、端末風、洋館、近未来、学園。縦長作品ではチャットも選択可）。「適用」を押すまで設定や素材は変わらない。AI からは MCP の `set_theme` で適用できる。

| 適用時の処理 | 対象 |
|---|---|
| 置き換える | `text` の見た目（フォント、サイズ、色、装飾など）、`message`、`name`、`glyph`、`choice`、`chat`（`me`、`title` 除く）、`system`、`ending`、`chapter`、`menuBar` の見た目（`images`、`activeImages`、`labels`、`color`、`shadow`）、`title.menu` |
| 残す | 操作と環境項目（`keys`、`defaults`、`saveSlots` など）、組版（`rubySize`、`lineChars`、`lineBreak` など）、`message.scroll`、`message.vertical`、`chat.me`、`chat.title`、クイックメニューの `items`、`position`、`x`、`y`、`touchButton`、`hideWithWindow`、タイトルの `background`、`bgm`、`logo`、テーマ未指定のフォントと `system.images` |
| コピーする | テーマの SVG 素材を `assets/images/themes/<id>/` へコピー |

適用後に各項目を個別に調整でき、変更後に別テーマへ切り替えると確認ダイアログが出る。Studio で別テーマを適用すると、旧プリセット由来の未使用素材のみごみ箱へ移動する（手動変更済み、参照中、独自テーマの素材は保持）。組み込みテーマは `packages/lang/src/themes/` に定義されている。

- **向き（`orientation`）**: `orientation: "portrait"` を指定したテーマは縦長専用になり、横長作品の一覧には出ない（縦長作品では先頭の「縦長専用」に分類）。MCP の `set_theme` や Studio の `POST /ui/theme` でも横長作品への適用は拒否される（`@liminalia/lang` の `themeFitsScreen`）
- **プロジェクト独自テーマ**: `themes/<id>/theme.json` に `{ "name": …, "nameEn": …, "orientation": …, "engines": { "liminalia": ">=2" }, "ui": { … } }` を置くと一覧に追加される（`themes/<id>/assets/` の素材は `assets/images/themes/<id>/` へコピー）。`engines.liminalia` のバージョン不一致は `lim check` と Studio で警告される（`theme-engine-version`）。値だけで表現できない画面や演出はプラグインの `themes`（[plugins.md](plugins.md)）に同じ `<id>` で登録する
- **現在の見た目をテーマ保存**: 「今の見た目をテーマとして保存」で `themes/<id>/theme.json` を作成できる（上の表の「置き換える」項目のみ保存し、`ui.system.preset` は変更しない。縦長作品では `orientation: "portrait"` を自動付与）。画像とフォント参照はプロジェクトの `assets/` を指すため、別プロジェクトへ持ち出す際は素材もコピーする。独自テーマはカード右上のボタンでごみ箱（`.liminalia/trash/`）へ移動でき、「元に戻す」で復元可能

### チャットの画面

`@chat-open`、`@chat`（[commands.md](commands.md)）の見た目は `ui.chat` で設定する。縦長専用のチャットテーマ（`packages/lang/src/themes/chat.ts`）では `dialogue: true` が設定される。

| 項目 | 内容 |
|---|---|
| `dialogue` | 通常の台詞、地の文、選択肢をフルスクリーンのチャット画面として表示する |
| `me`、`title` | 自分の話者名（吹き出しを右寄せ）とヘッダータイトル（未指定時はヘッダー非表示）。`@chat-open` の指定が優先、テーマ変更時も保持 |
| `size`、`font`、`color` | 文字サイズ（px、`@chat` は既定 16、`dialogue` は既定 26 でコンフィグの文字サイズも乗算）、フォント、文字色 |
| `background`、`image` | 画面背景（CSS `background`）と繰り返し背景画像（`image` 基準） |
| `headBackground`、`headColor` | ヘッダーの背景色と文字色 |
| `otherBackground`、`otherColor`、`meBackground`、`meColor` | 相手と自分の吹き出しの背景色、文字色 |
| `radius`、`tailRadius` | 吹き出しの角丸（既定 16）と話者側の角丸（既定 4） |
| `nameColor`、`noteColor` | 話者名の色と地の文の色 |
| `showName` | 相手の話者名表示（`always` 既定 / `first` 話者切替時のみ / `none`） |
| `showFace`、`faceSize` | 相手の吹き出し横に丸型アイコンを表示（直径既定 56）。`cast.json` の顔画像、なければ名前の先頭 1 文字 |
| `choiceBackground` | `dialogue` モード時の選択肢エリア背景（ボタンは `ui.choice`） |
| `typing` | 相手の吹き出し前に「…」を出す時間（ms、既定 0、チャットテーマは 420）。クリックでスキップ可。スキップ中、既読、巻き戻し、Studio プレビューでは省略 |

**通常台詞の吹き出し化（`dialogue`）**: シナリオの記述を変えずに、`名前「…」` を吹き出し（外側の `「」` `『』` は除去。欧文引用符は `ui.text.quotes: "strip"` 時のみ除去、`（…）` は保持）、地の文を中央の 1 行テキストとして積む（メッセージウィンドウは非表示）。

- ルビ、装飾、文中コマンド、`{click}`、文字送り、`@text-sound`、オート、スキップ、既読判定、用語集、ボイスはそのまま動作し、バックログには括弧付きの通常本文が残る
- 既読ページは `stage.extra` の `std.chat` に最新 60 件（`CHAT_KEEP`）まで積まれ、セーブ、巻き戻し、Studio プレビューで復元される
- 選択肢は下部エリアに並び、選択した文を自分の吹き出しとして積む（画像ボタンとクリック領域は積まない）
- `@nvl on`、`@vertical on`、`@balloon on` 中は通常ウィンドウへ一時復帰（履歴列は保持）。`@window hide` とウィンドウ非表示で隠れ（`@chat-open` 画面は `@window hide` でも維持）、`@clear` で列を消去、`@chat-close` で列を区切り、`@mask` は画面全体を覆う
- 吹き出しに `ui.text.readColor` は適用せず、既読行に `is-read` クラスを付与する。`ui.chat.dialogue` をオフにすると通常台詞由来の列は非表示になり、`@chat-open` は従来の端末枠表示に戻る

画像枠で `imageSlice`（1 数値または上、右、下、左の 4 数値）を指定すると、CSS `border-image` により角を歪めずに伸縮できる（SVG を縦横比の異なる枠へ伸ばす場合も `imageSlice` を指定する）。

## 素材とシナリオの暗号化（デスクトップ版）

`liminalia.json` の `build.encrypt` を `true` にすると（Studio の「プロジェクト設定」→「素材とシナリオを暗号化する」）、デスクトップ版の素材、シナリオ、データ、キャラクター、翻訳、フローチャート、および同梱パックを AES-256-CTR で暗号化し、読み込み時に復号する（音声や動画の範囲読み込みにも対応）。`asar` を展開しても直接は読めないが、鍵をアプリ内に同梱する構造上、解析を完全に防ぐことはできない（他エンジンと同様）。

- 暗号鍵はプロジェクトごとに 1 つ生成し、`.liminalia/encrypt-key` に保存する（全 OS 共通）。`lim patch` は旧ビルド内の鍵で復号比較し、差分パッチも同じ鍵で暗号化する
- ブラウザ版とスマホ版は対象外（クライアント側で配信されるため）
- 書き出し画面には現在の暗号化、セーブ保存先、保護の設定が表示され、クリックすると「プロジェクト設定」の該当項目が開く

## フォントのサブセット化

`liminalia.json` の `build.subsetFonts` に `{ "files": ["others/fonts/main.otf"], "text": "追加文字" }` を指定すると、書き出し時にプロジェクト内で使う文字だけを残してフォントを軽量化する（形式 `ttf`、`otf`、`woff`、`woff2` は維持）。ASCII、かな、全角英数記号は常に含め、シナリオ、データ、翻訳、`liminalia.json`、プラグインソース、標準システム文言、同梱パック（`packs/<id>/`）から文字を収集する。名前入力などで動的に登場する文字は `text` に追加する。

## 使っている素材だけを入れる

`lim build … --only-used` または `liminalia.json` の `"build": { "onlyUsed": true }`（Studio の書き出し設定「使っている素材だけを入れる」）を有効にすると、`lim unused` で未使用と判定された素材を書き出しから除外する。除外数、容量、ファイル名は書き出しログに出力される。

- **参照元の対象**: シナリオ、データ、`cast.json`、`liminalia.json`、プラグイン（外部フォルダや `node_modules` を含む）、プロジェクト CSS（`ui.css`）、画面テンプレート（`ui.templates` と `ui/screens/`）、パック、翻訳、立ち絵モデル（下書きやバックアップは対象外）
- **除外しない素材**: `voice/`、選択中テーマの素材、`@flipbook` 連番パターン（`slash_{nn}.png`）に一致する素材、式連結の一部（`"radio_" + n`）に一致する素材。また、式で素材を指定するコマンド（`@bg (game.place)`、`{@se (…)}`）や `folder=` を式指定するフォルダは丸ごと保持する
- **検証とパッチ**: 除外後に素材実在チェックとプラグインチェックを再実行し、問題が出る素材は戻す。プラグイン内で動的にパスを組み立てる素材は静的追跡できないため、書き出し後に `lim playtest` で読み込み漏れがないか確認する。`lim patch` を配布する場合は `--only-used` ではなく `build.onlyUsed` に記述する（パッチ生成時は設定ファイルのみ参照するため）

## Steam（デスクトップ版）

[Steam での配信](distribution.md)のみなら `build.steam.integration` を `false` にする。Auto-Cloud はゲーム内連携なしでも設定できる。実績の送信、在席表示、Steam Input などを使う場合は端末に Steam 連携を追加する。

- **クラウドセーブと複数端末マージ保護**: デスクトップ版のセーブ、既読、設定はキーごとのファイルとして保存する（旧バージョンの localStorage データは初回起動時に移行）。Steamworks Auto-Cloud のパターンは `*.json` のままで、保存先は次のとおり
  - 既定（OS 標準）: Windows は `WinAppDataRoaming` / `<タイトル>/saves`、Mac は `Mac Application Support` / `<タイトル>/saves`、Linux は `LinuxHome` / `.config/<タイトル>/saves`
  - `saves.location: "portable"`: Windows、Linux は `App Install Directory` / `savedata`（旧バージョン既定と互換）
  - 端末ごとに同期対象外の `.device-id` を自動採番し、共通ファイルに加えて端末別の `*.json`（既読とシステム変数のシャード）も書き出す。起動時と保存時に全端末分を単調和集合（既読、CG、回想、音楽室、図鑑、章、フローチャート、エンディング、用語集、購入記録は和集合、実績カウントは最大値）で統合するため、PC と Steam Deck など複数端末で交互に遊んだりオフラインプレイ後にクラウド同期したりしても、既読や解放記録が古い端末の状態へ巻き戻らない
- **在席表示（Rich Presence）**: `@presence "第一章 星を待つ丘"` で表示し、空文字で消去する。`extra.chapters` の章到達時に章タイトルを自動表示し、タイトル復帰で消去する。Steamworks のローカライズに `"#Status": "%status%"` を用意する
- **Steam Deck とゲームパッド**: `@text-input` は Steam Deck またはゲームパッド接続時に Steam のオンスクリーンキーボードを表示する（キャンセル時はゲーム内入力欄へ戻る）
- **ワークショップ、Steam Input、DLC**: `build.steam.workshop` で購読アイテムをパック読み込み、`build.steam.input` でアクションをゲームパッドやシステム操作へ紐づけ、`build.store.products` の `steam`（DLC App ID）で `@purchase` と `system.purchases` を利用できる。詳細設定は [distribution.md](distribution.md) を参照

## クラッシュレポート

書き出したゲームは未捕捉例外をバージョン、実行位置、環境情報とともに記録する。デスクトップ版では保存先の `logs/` に `crash-*.log`（最新 20 件保持）として保存し、メインプロセスの未捕捉例外、Promise 拒否、セーブ書き込み失敗（起動ごと 1 回）も記録する。

- レンダラープロセスが異常終了した場合は記録して再起動する。1 分間に 3 回異常終了した場合は再起動を止め、通知（再起動か終了を選択）の上、次回起動から GPU を無効化する（保存先の `gpu.json`。バージョン更新またはファイル削除で復帰）。ウィンドウ表示前に停止した場合は通知して終了する
- `liminalia.json` に `build.crashReport.url` を指定すると、次回起動時に確認の上、クラッシュレポート（`project`、`message`、`stack`、`at`、`version`、`userAgent`、`date`、`kind`、`source`、`step`、`trail`、`diagnostics`、`build`、`engine`、`platform`、`language`、`screen`）を JSON で POST する。ソースマップ（`build.sourcemap`）での位置復元は [distribution.md の「止まったときの記録とソースマップ」](distribution.md#止まったときの記録とソースマップ) を参照
- `build.analytics.url` を指定すると、初回起動時に統計送信の同意を確認し、コンフィグに「遊び方の統計を送信」を表示する（[distribution.md の「遊ばれ方の統計」](distribution.md#遊ばれ方の統計任意)）

## 注意書き、表現の切り替え、エディション

- **注意書き（`ui.contentWarning`: `{ title?, text, button?, always? }`）**: 起動時、タイトル前に表示する。同意後は次回以降非表示（本文変更時は再表示、`always: true` で毎回表示）。デスクトップ版は「終了」でアプリを閉じる
- **起動演出（`ui.splash`）**: 「クリックで開始」のあと、タイトル前に一度だけロゴと注意書きを表示する（プラグインの `splash` が優先）
  ```json
  "splash": {
    "logos": [{ "image": "brand/logo.png", "background": "#ffffff", "time": 2500 }],
    "notice": { "title": "はじめにお読みください", "blocks": [{ "label": "01 — FICTION", "text": "この物語はフィクションです。\n実在のものとは関係ありません。" }], "time": 6000, "auto": true },
    "skip": true,
    "fade": 600
  }
  ```
  `logos`（`image` フォルダの画像、背景色、表示時間）と `notice`（見出し、`label` と改行対応 `text` の配列、`background`、`color`、`time`、`auto: false` で入力待ち）を順に再生する。クリック、Enter、Space で次へ進む（`skip: false` でスキップ不可）、`fade` で背景色を残してフェードアウトする。CSS は `.lm-splash`、`.lm-splash-logo`、`.lm-splash-notice`、`.lm-splash-block`、`.lm-splash-text` で調整でき、Studio の「ゲーム設定」→「起動ロゴと注意書き」からフォーム編集も可能
- **表現フィルター（`ui.contentFilter`: `{ label?, default?, assets? }`）**: コンフィグの「画面」タブに切り替え項目を追加する。シナリオ側では `system.content_filter` で分岐し、`assets`（`"backgrounds/a.png": "a_safe.png"` など）で素材を差し替え、切り替え時に画面を再構築する
- **エディション（`build.variants` と `lim build … --variant 名前`）**: エディションごとに `forbid`（混入時にビルド停止）、`exclude`（除外）、`contentFilter: true`（表現フィルター固定）を設定でき、シナリオからは `system.variant` で参照できる。出力先はエディション別に分かれ、デスクトップ版 Studio の書き出し画面でもプラットフォーム下の「エディション」から選択できる（`build.variants` 定義時のみ表示。`packages/studio-desktop/src/pages/export.ts`）

## 体験版からの引き継ぎ

`liminalia.json` の `saves.carryFrom` に引き継ぎ元作品の id とタイトルを指定する（例: `{ "my_game_demo": "わたしの物語 体験版" }`）。

- 初回起動時に本編のセーブがなく、引き継ぎ元のセーブが見つかると、一度だけ引き継ぎ確認を表示する。ブラウザ版は同一オリジンの保存先、デスクトップ版は該当タイトルの保存先から読み込む（`saves.protect` 保護データも引き継ぎ可能）
- コンフィグの「セーブデータをインポート」でも、引き継ぎ元作品からエクスポートしたファイルを読み込める

## 追加の中身と修正（パック）

プロジェクトの `packs/<id>/` に `pack.json`（`id`、`title`、`version`、`requires`、`order`、`extra`）と `scenario/`、`data/`、`assets/<種類>/` を置くと、`lim build` が書き出し先の `packs/` に同梱する。後から配布する場合は `lim pack packs/<id>` で出力し、ゲームの `packs/`（デスクトップ版は `Resources/packs/`、Steam DLC デポなど）に配置する。

- 起動時に読み込み、同名のシナリオ、データ、素材は本体より優先（修正の上書き）、新規ファイルは追加する
- `extra`（CG、回想、音楽、実績、用語集、章）は本体一覧の末尾に追加し、フローチャートは `lim pack` が生成した統合版を使う
- シナリオからは `system.packs.<id>`（値はバージョン）で導入有無を判定できる（例: `@if (system.packs.dlc1)`）
- `requires` が本体バージョン（`liminalia.json` の `version`）と一致しないパックは読み込まない（開発サーバーでも読み込まない）
- デスクトップ版の読み込み優先順は、保存先の `packs/`（アップデート導入分）→ `Resources/packs/` → Steam ワークショップ購読分（`build.steam.workshop`）→ ビルド同梱分（同一 id は先勝ち）

## アップデート（デスクトップ版）

`liminalia.json` の `build.update.url` に `lim update-manifest` で生成したマニフェスト URL を設定すると、起動時（`checkOnStartup: false` で無効化）およびメニューの「アップデートを確認」（シナリオからは `@check-update`）で新しいパックや本体を確認する。

- 起動時チェックは非同期で実行し、タイトル画面で他画面が開いていないときに確認ダイアログを出す。拒否した更新は次回起動時に再通知しない（メニューからの手動確認では表示）
- **パック更新**: 承認後にダウンロードと sha256 検証を行い、保存先の `packs/<id>/` へ配置して再起動確認を出す（再起動前にオートセーブと書き込みを完了）
- **本体更新**: 対応 OS の配布物があればダウンロード、検証し、Windows インストーラーは起動して終了、Mac の zip と Linux の tar.gz は展開後に「新しいバージョンに入れ替えて、ゲームを起動し直します」と通知して入れ替え再起動する（入れ替え不可な場所や別形式はファイルを開く。配布物がなければダウンロードページを開く）
- 確認には標準の確認ダイアログ（差し替え時は `screens.confirm`、種類は `update` と `update-restart`）を使用する。マニフェスト形式は [distribution.md](distribution.md) を参照
