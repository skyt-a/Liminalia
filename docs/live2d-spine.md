# Live2D と Spine の立ち絵

Live2D Cubism のモデルと Spine の骨格を立ち絵として表示する機能。公式プラグイン `live2d` と `spine` が描画を担う。
どちらもモデルを動かすためのランタイム（Live2D の Cubism Core、Spine の spine-webgl）は同梱しない。ライセンス条件があるため、作者自身が条件に同意して入手し、プロジェクトフォルダへ配置する。

シナリオの書き方は通常の立ち絵と同じ（`@chara ユイ smile at=left`）。表示、非表示、立ち位置、`frame`、反転、話者強調、色調（`@tone`）、被写界深度、セーブとロード、スキップ、セーブデータのサムネイル、`lim shot` はエンジンの立ち絵と同様に機能する。

## 入れ方

1. 制作画面の「プラグイン」タブの「公式のプラグイン」で「Live2D」または「Spine」をインストールし、再起動する（`plugins/live2d` または `plugins/spine` にダウンロードされ、`liminalia.json` の `plugins` に追加される）
2. ランタイムを `assets/others/` に配置する（下の「Live2D」「Spine」）。未配置の間は差分の `image`（静止画）で表示され、`lim check` が配置方法を案内する
3. モデルファイルを `assets/characters/` に配置し、制作画面の「キャラクター」タブの「立ち絵の動き」で種類とファイルを選ぶ（`cast.json` のキャラクターの `model` に保存される）

差分の `image` は、立ち絵の位置やサイズの目安と、ゲームでモデルを読み込むまでの仮表示に使う。Studio の「キャラクター」タブでは、モデルを描画できる場合に差分の表情や動きから静止画を生成し、`.liminalia/model-thumbnails/` に保存して立ち絵と差分の一覧に表示する。モデルを読み込めないときは、Studio とゲームのどちらも差分の `image` を表示する。

モデルは差分の表示領域（`frame`。無ければ `image` のサイズ）に、縦横比を保って中央に収める。静止画はモデルのキャンバス（Live2D）または骨格の範囲（Spine）と同じ縦横比で書き出すと位置がそろう。はみ出した髪や腕が切れないよう、表示領域の上下左右に 15% ずつの余白を確保して描画する。

```json
"ユイ": {
  "model": { "type": "live2d", "src": "yui/yui.model3.json" },
  "appearances": {
    "default": {
      "variants": {
        "normal": { "image": "yui/normal.png" },
        "smile": { "image": "yui/smile.png" },
        "angry": { "image": "yui/angry.png", "model": { "type": "live2d", "expression": "f03", "motion": "Angry:1" } }
      }
    }
  }
}
```

キャラクターの `model` はすべての差分に適用される。差分に同じ `type` の `model` を書くと、キャラクターの `model` にその項目を上書きする（上の `angry` は同じモデルで表情とモーションのみを指定している）。差分に別の `type` の `model` を書けば、その差分だけ別の描画方式になる。

差分の表情、モーション、アニメーション、スキン、ループは、制作画面の「キャラクター」タブで差分を選んだときに表示される「立ち絵の動き」で、モデルファイルから読み込んだ名前から選択できる（Spine の `.skel` は名前を読み取れないため手入力する）。

## Live2D

### 配置するファイル

| ファイル | 配置先 | 入手先 |
|---|---|---|
| Cubism Core（`Core/live2dcubismcore.min.js`） | `assets/others/live2d/live2dcubismcore.min.js` | Live2D 公式サイトの Cubism SDK for Web（https://www.live2d.com/sdk/download/web/ ） |
| モデル（`.model3.json`、`.moc3`、テクスチャ、`.motion3.json`、`.exp3.json`、`.physics3.json`、`.pose3.json`） | `assets/characters/<キャラクター>/`（書き出したフォルダのまま） | Cubism Editor の「組み込み用ファイル書き出し」 |

Cubism SDK for Web の Framework（GitHub の CubismWebFramework）は使用しない。このプラグインは Core の値を読んで独自に更新と描画を行う。

### ライセンス条件（作者が確認して同意する内容）

条件は変更される場合があるため、使用前に必ず Live2D 公式サイトで最新の条件を確認する。2026 年 11 月時点の確認内容は次のとおり。

- **ダウンロード時**: Live2D Proprietary Software License Agreement（Core）と Live2D Open Software License Agreement（Framework）の 2 つに同意する（https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_jp.html 、https://www.live2d.com/eula/live2d-open-software-license-agreement_jp.html ）
- **Core の配布時**: Core は、Core を使う主な機能を持つ作品（ゲーム）に組み込んだ形でのみ配布できる。改変せず、Live2D から受け取ったままの形で配布し、Live2D 以外のライセンスで公開しない。プレイヤーにも Core を保護する条項に同意してもらう必要があるため、ゲームの利用規約に含める（Proprietary Software License Agreement の 5.2）
- **出版許諾契約（SDK リリースライセンス）**: 直近年度の売上が 1,000 万円以上の事業者は、作品を公開する前（公開の 1 か月前まで）に Live2D と契約する。個人と売上 1,000 万円未満の事業者は不要（https://www.live2d.com/sdk/license/ ）
- **拡張性アプリケーション**: プレイヤーがモデルを追加して使える作品や、複数の作品を 1 つにまとめた作品は、規模にかかわらず Live2D の審査と別契約が必要（https://www.live2d.com/sdk/license/expandable/ ）。作者が組み込んだモデルだけを表示する作品にし、該当するか判断がつかない場合は Live2D に問い合わせる
- **サンプルモデル**: 公式サンプル（桃瀬ひより など）は、無償提供マテリアルの使用許諾契約とサンプルデータ利用規約に従う。個人と小規模事業者は作品に組み込んで配布できるが、著作権表示などの条件があり、素材そのものの再配布（公開リポジトリへの配置など）は不可
- **ほかのミドルウェアとの併用**: Live2D の契約には、Live2D と競合するミドルウェアとの併用に関する条項がある。1 つの作品で Live2D と Spine を併用する場合は、事前に Live2D に問い合わせる（https://www.live2d.jp/contact/ ）

Liminalia とこのプラグインは Core を含まない。Live2D の立ち絵を使う作品を作成して配布する作者自身が Core を入手し、上の条件に同意する必要がある。

### model の設定項目

| 項目 | 既定 | 内容 |
|---|---|---|
| `type` | | `"live2d"` |
| `src` | | `.model3.json`（`characters` からのパス）。必須 |
| `expression` | 差分と同名の表情 | この差分の表情（`.model3.json` の `Expressions` の `Name`）。`""` で表情なし |
| `motion` | 差分と同名のグループ | この差分で再生するモーション（`Motions` のグループ。`"グループ:番号"` で 1 つを指定。省略時はグループ内から選択）。`""` で再生しない |
| `idle` | `Idle` | 待機モーションのグループ。`""` で待機動作なし |
| `breath` | `true` | 呼吸と体のわずかな揺れ |
| `blink` | `true` | まばたき |
| `lipSync`、`eyeBlink` | `.model3.json` の `Groups` | 口パクとまばたきのパラメーター ID。`Groups` に無ければ `ParamMouthOpenY`、`ParamEyeLOpen`、`ParamEyeROpen` |
| `lipGain` | `1` | 口の開きに掛ける倍率 |
| `scale`、`x`、`y` | `1`、`0`、`0` | 表示領域内での倍率とオフセット（領域の幅と高さを 1 とした割合。右と下が正） |
| `core` | `live2d/live2dcubismcore.min.js` | Core ファイル（`others` からのパス） |

- 差分を切り替えると、表情はフェード（`.exp3.json` の `FadeInTime`、`FadeOutTime`。無ければ 1 秒）で切り替わり、前の差分のモーションはフェードアウトして新しい差分のモーションを再生する。モーションの `Loop` が `true` なら次の差分切り替えまで繰り返す。スキップ中とロード時は補間せず即座に切り替える
- 口パクは、ボイスの音量（ボイスが無ければ文字表示中の開閉）を口のパラメーターに加算する。エンジンの口パク（差分の `lip`）と同じ値を使う
- 物理演算（`.physics3.json`）とポーズ（`.pose3.json`）は、ファイルがあれば適用する。モーションの `PartOpacity` と、`Model` の `EyeBlink`、`LipSync`、`Opacity` のカーブも読み込む
- 描画には WebGL（すべての Live2D 立ち絵で 1 つを共有）を使う。drawable の描画順、テクスチャ、乗算色とスクリーン色、通常、加算、乗算の合成、クリッピング（反転を含む）に対応する。Cubism 5.3 で追加された合成モード、オフスクリーン描画、モーションの音声とユーザーデータ、当たり判定には非対応（通常合成で描画する）

## Spine

### 配置するファイル

| ファイル | 配置先 | 入手先 |
|---|---|---|
| spine-webgl の IIFE 版（`dist/iife/spine-webgl.min.js`） | `assets/others/spine/spine-webgl.min.js` | npm の `@esotericsoftware/spine-webgl`（`npm install` 後の `node_modules/@esotericsoftware/spine-webgl/dist/iife/`）または GitHub の EsotericSoftware/spine-runtimes |
| 骨格（`.skel` または `.json`）、`.atlas`、テクスチャ | `assets/characters/<キャラクター>/` | Spine エディタからの書き出し |

骨格を書き出した Spine のバージョンと、ランタイムのバージョン（`4.2` など上位 2 桁）を一致させる。バージョンが異なると読み込めない。
ゲームはランタイムをプロジェクト内から読み込む（書き出したゲームは外部スクリプトを読み込まない）ため、CDN の URL ではなくローカルファイルを配置する。

### ライセンス条件（作者が確認して同意する内容）

条件は変更される場合があるため、使用前に必ず Esoteric Software 公式サイトで最新の条件を確認する。2026 年 11 月時点の確認内容は次のとおり。

- Spine ランタイムを組み込んだソフトウェアを作る人は、それぞれ Spine エディタのライセンスを保有する必要がある（Spine Runtimes License Agreement、Spine Editor License Agreement の Section 2。https://esotericsoftware.com/spine-runtimes-license 、https://esotericsoftware.com/spine-editor-license ）。エンジンにランタイムを同梱すると、Spine を使わない作者まで含めて全利用者にライセンスが必要になるため、Liminalia は同梱しない
- ランタイムを含めた作品を配布するときは、Spine Runtimes License の本文と著作権表示を同梱する（ゲームのライセンス画面や配布物の文書に含める）
- ゲームのプレイヤーにはライセンスは不要と読める（ライセンス保有者がランタイム入りの作品を配布できる。Spine Editor License Agreement の 2.2）
- spine-runtimes のサンプル骨格（spineboy など）は各 `license.txt` に従う（画像の商用利用は不可）。手元での動作確認には使えるが、配布作品には含めない

### model の設定項目

| 項目 | 既定 | 内容 |
|---|---|---|
| `type` | | `"spine"` |
| `src` | | 骨格（`.skel` または `.json`。`characters` からのパス）。必須 |
| `atlas` | `src` の拡張子を `.atlas` にしたもの | `.atlas`（`characters` からのパス）。テクスチャは `.atlas` と同じフォルダから読み込む |
| `animation` | 差分と同名のアニメーション | この差分で再生するアニメーション。`""` で再生しない |
| `loop` | `true` | 差分のアニメーションを繰り返すか（`false` なら 1 回再生して最後の姿勢で止める） |
| `skin` | 差分と同名のスキン | スキン。無ければ骨格の既定スキン |
| `idle` | `idle` | 待機アニメーション（常時再生）。`""` で無し |
| `mouth` | `mouth` | 口パクのアニメーション。口の開き（0〜1）を、そのアニメーションの開始から終了までの姿勢に割り当てる（開始を閉じた口、終了を大きく開いた口に作る） |
| `blink` | `blink` | まばたきのアニメーション。一定間隔で 1 回再生する。`""` で無し |
| `mix` | `0.2` | アニメーション切り替え時のブレンド秒数 |
| `scale`、`x`、`y` | `1`、`0`、`0` | 表示領域内での倍率とオフセット |
| `runtime` | `spine/spine-webgl.min.js` | ランタイムファイル（`others` からのパス） |

- アニメーションのトラックは、0 が待機、1 が差分の動き、2 がまばたき、3 が口パク。差分を切り替えるとトラック 1 のアニメーションとスキンを切り替える。スキップ中はブレンドせず即座に切り替える
- 骨格の範囲は、書き出した骨格の `x`、`y`、`width`、`height`（無ければ初期姿勢の範囲）
- 乗算済みアルファで書き出したテクスチャ（`.atlas` の `pma: true`）はそのとおりに描画する
- Spine 4.x の spine-webgl API（`SkeletonRenderer`、`PolygonBatcher`、`Shader`、`Matrix4` など）を使う。4.2 以降の物理制約も更新する

## 書き出し

- ブラウザ版、デスクトップ版、スマホ版の書き出しでは、`assets/` の `.moc3`、`.json`、`.skel`、`.atlas`（立ち絵モデル）と `.js`（`others` に置くランタイム）もゲームに含める。素材の暗号化（`build.encrypt`、`build.browser.encrypt`）を有効にしても読み込める
- スマホ版などで画像を縮小すると（`build.mobile` などの `images`）、テクスチャも縮小される。Live2D と Spine はテクスチャ内の位置を割合で参照するため、縮小しても形状は崩れない（画質は低下する）
- 書き出したゲームの CSP（`build.csp`）はゲームと同じオリジンのスクリプトを許可するため、`others` に配置したランタイムはそのまま動作する。開発者ツールに CSP によるブロックのメッセージ（WebAssembly など）が出てランタイムが動かない場合は、`build.csp` の `script-src` に追加する（`{ "script-src": ["'wasm-unsafe-eval'"] }`）

## 確かめ

`lim check` と制作画面のチェックが次の診断を出力する（`./commands` の `check`）。

| 診断 | 内容 |
|---|---|
| `live2d-no-src`、`spine-no-src` | `model` に `src` が無い |
| `live2d-missing-model`、`spine-missing-file` | `src`（と Spine の `.atlas`）が `characters` に無い |
| `live2d-src-kind` | Live2D の `src` が `.model3.json` でない |
| `live2d-no-core`、`spine-no-runtime` | ランタイムが `others` に未配置（その間は静止画で表示） |

プラグインが未インストールの場合、`type` が `live2d` または `spine` の `model` があるのに該当プラグインが読み込まれておらず `liminalia.json` の `plugins` にも記載が無いと、エンジンのチェックが `model-plugin-missing`（警告）を検出する（プレイヤー画面では静止画で表示）。キャラクターと種類ごとに 1 件、該当キャラクターの行に出力される。`src` に関するエラーはプラグインをインストールした後に上の診断で検出され、`type` の綴りミス（`Live2D` など）も同じ診断で警告する。

プレイヤー画面では、読み込みに失敗したとき（ランタイム未配置、ファイル欠損、バージョン不一致）、開発者ツールに理由を出力して静止画のまま続行する。

プラグインのテスト（`plugins/*/test`）とブラウザテスト（`packages/web/test/e2e/model-plugins.test.ts`）では、本物のランタイムの代わりに同じインターフェースのモック（`test/fixtures`）を使う。本物のランタイムとモデルが手元にあれば、次の環境変数を付けて同じブラウザテストを実行することで、実物での読み込み、描画、差分切り替えを検証できる（未指定ならスキップ）。

```
LIMINALIA_E2E_BROWSER=1 \
LIMINALIA_LIVE2D_CORE=…/live2dcubismcore.min.js LIMINALIA_LIVE2D_MODEL=…/hiyori/hiyori.model3.json \
LIMINALIA_SPINE_RUNTIME=…/spine-webgl.min.js LIMINALIA_SPINE_SKELETON=…/spineboy-pro.skel \
npx vitest run packages/web/test/e2e/model-plugins.test.ts
```

`LIMINALIA_LIVE2D_MODEL` と `LIMINALIA_SPINE_SKELETON` はファイルのあるフォルダごとコピーする（Spine の `.atlas` は骨格と同名のもの）。どちらか片方のみでもよい。
