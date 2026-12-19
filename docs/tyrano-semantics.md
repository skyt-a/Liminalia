# TyranoScript の実際の挙動（.ks 変換器のための覚え書き）

`.ks` を `.lim` へ変換する際に意味を取り違えないよう、TyranoScript の実装上の挙動のうち仕様書から読み取りにくい点を記録したメモ。字句規則については、`packages/ks-import` が TyranoScript のパーサと完全一致することをテストで検証している。

Liminalia のランタイムではこれらの暗黙的な挙動をそのまま再現せず、変換器が意図を解釈して `.lim` の明示的な記法へ変換する。

## 字句

- 各行は前後の空白（全角空白を含む）を取り除いてから解釈する。行頭の `_` は単に除去される
- `/*` と `*/` は、行全体がちょうどその 2 文字だけのときにコメントの開始と終了になる。`/**` や ` */` はコメントにならない
- `[iscript]` 内でも、行頭の `;` `*` `#` `@` は `.ks` の構文として解釈される。JS のブロックコメント（` * doc` や `*/`）はラベル扱いになる
- `endscript` という文字列を含む行に到達すると、タグかどうかに関係なく script 状態が解除される
- パラメータ値は既定（`KeepSpaceInParameterValue=2`）で前後の空白を除去する。値が文字列 `undefined` のときに空文字になるのは `KeepSpaceInParameterValue=3` の場合のみ
- パラメータ値の中で `\` を書くと、エスケープ状態が直後の 1 文字だけでなく**次の終端文字まで続く**。`a="p\qr s" t="u"` は `a = 'pqr s" t='` と `'u"' = ""` として解釈される
- 閉じていないタグは、行末で閉じたものとして扱われる

## 実行

- `cond` は `1 == 結果` で判定する。`true`、`1`、`"1"` 以外（`2` や空でない文字列など）は偽になる
- `&式` と `%名前|既定値` は地の文以外のタグパラメータで展開される。地の文では展開されない
- `*` パラメータを持つタグは、現在のマクロパラメータ `mp` に自身のパラメータを**書き込んで**からパラメータとして使用する。そのため、マクロ内で `*` 付きタグを実行すると以降の `mp` が変化する
- マクロ呼び出しは、呼び出し前の `mp` を退避して `[endmacro]` で復元する。入れ子呼び出しでも退避される
- `[if]` の対応関係は行の並びで数えた深さで決まる。マクロ、`ignore`、`iscript` は入れ子を数えず、次に現れる終端タグと対応する
- `[jump]` は `storage` が現在のファイルと同じなら読み直さない。`target` 先頭の `*` は 1 つだけ除去する。未定義ラベルはエラーを出したうえで、`[jump]` の次のタグから続行する
- `[plugin name=X]` は `mp` を自身のパラメータに置き換えてから `../others/plugin/X/init.ks` を `[call]` する
- `[eval]` / `[iscript]` の例外は警告扱いとなり、実行は継続する
- 式は `f`（`stat.f`）、`sf`、`tf`、`mp` を変数として参照する非 strict の `eval` で評価される。宣言なしの代入はグローバルに漏れる

## 画面

- `[bg]` は新しい背景を `method` 名の CSS アニメーション（animate.css / magic.css）で表示し、完了後に古い背景を消去する。`crossfade` は `fadeIn` と同じ。`cross=true` のときだけ、古い背景も名前の `In` を `Out` に替えたアニメーションで同時に消去する。`Out` は `In` の逆向きではなく進む向きに抜ける（`fadeInUp` は下から入り、`fadeOutUp` は上へ抜ける）。`time` の既定は 3000 ミリ秒で、0 なら `wait` は `false` 扱いになる
- `[bg2]` は `[bg]` と同じ切り替えで、背景を `<img>` として `left` / `top` / `width` / `height` の位置とサイズに配置する（既定は画面全体）。`.lim` では `@bg-place` に変換し、位置とサイズは背景が切り替わるまで状態に保持する
- `[mask]` の `effect` は animate.css の `In` の名前、`[mask_off]` は `Out` の名前。`.lim` では `@mask` / `@mask-off` の `method` になる（`@bg` の `method` と同じ動作。`fadeIn` / `fadeOut` は `crossfade` と同じ）。`graphic`（画像で覆う指定）は変換しない

## 要素の動き

- `[anim]` は jQuery の `animate` を使う。`name` はクラス名（キャラクター名もクラスになる）で、`name` がある場合は `layer` を無視する。`layer` はレイヤー自体ではなく「そのレイヤーの子要素すべて」を動かす。`+=` / `-=` は現在値からの相対増減、`opacity` は 0〜255、`effect` は jQuery の easing 名（省略時は `swing`）、`time` の既定は 2000 ミリ秒。完了は待たない（待つのは `[wa]`）。同じ要素がすでに動作中なら、その動きを終了状態まで飛ばしてから次を開始する（`stop(true, true)`）
- `[wa]` は `[anim]`、`[kanim]`（`count=infinite` を除く）、`[xanim]`、`[quake2]` の完了を待つ
- `[stopanim]` は jQuery の `stop()` で、その場で停止して現在位置のまま残す
- **セーブ直前に、動作中の `[anim]` を終了状態まで飛ばす**（`.tyrano-anim` に対して `stop(true, true)`）。そのためロードすると動き終わった姿になる。`.lim` でも動かした結果を最終状態として保持し、ロード時はその姿で復元する。`@stop-anim` で途中停止した場合は、停止位置を描画側から受け取って状態に書き戻す
- `[keyframe]` 〜 `[endkeyframe]` は `[frame p=割合 …]` を名前ごとに収集する（`stat.map_keyframe`、セーブ対象）。`x` / `y` / `scale` / `rotate` などの変形は `transform` にまとめ、それ以外は CSS プロパティになる。`.lim` では `@keyframe 名前 frames="0% x=0; 50% x=40 rotate=15deg; 100% x=0"` の 1 行に変換する（インポート時は `[endkeyframe]` の位置に出力）
- `[kanim]` は jquery.a3d の CSS アニメーションを使う。
  - `time` 省略時は 4 秒（a3d の既定）。`easing` の既定は無く、不正値が入って CSS 既定の `ease` になる。`count=infinite` で繰り返す
  - `0%` のフレームが無ければ、前の `[kanim]` が終了した状態（変形と CSS）から継続する。各フレームは直前フレームの項目を引き継ぐ
  - `x` / `y` は `translate(x, y)` として変形の末尾に配置される（`scale(…) rotate(…) translate(…)` の順）。回転後の `x` は回転後の軸方向に動く
  - 終了時は最終状態を要素の `style` に書き込む（`fill-mode` が `forwards` の場合）
  - `count=infinite` のみ要素に `data-restore` が付き、ロード時に `[kanim]` を再実行する。繰り返さない `[kanim]` を動作中にセーブすると、同一起動中なら先頭から動き直し、再起動後は動く前の姿になる（不定）。`.lim` では繰り返さないものは最終状態、繰り返すものは状態に保持してロード時に先頭から再生する
- `[stop_kanim]` は繰り返しを止め、**`transform` を消去して元の姿に戻す**
- `[xanim]` は anime.js を使う。keyframe を使うか、パラメータに直接 CSS や変形を指定する。`time` の既定は 1000 ミリ秒、`reset=true`（既定）なら前の変形を消してから動かす。`mode=none` なら終了後に元の姿へ戻す。`svg` で SVG パスに沿った移動を指定できる（`.lim` では非対応）。`count=infinite` はロード時に再実行する
- `[stop_xanim]` はその場で停止する（`complete=true` なら終了状態まで飛ばす）。`.lim` の `@stop-kanim reset=false` はロード時と同じ画面になるよう、どちらでも最終状態で停止する

## 裏ページと切り替え

- `[backlay]` は表レイヤーを裏へコピーする。`page=back` のコマンドは裏を編集し、`[trans]` が裏を `method` の演出（`$.trans`、`[bg]` と同じ animate.css）で表へ切り替える。`layer` で対象レイヤーを選び、`children=true` なら全体を対象とする。`[trans]` は待たず、`[wt]` が完了を待つ。セーブには表と裏の両方が保存される
- Liminalia には裏ページが無いため、`.lim` では `@freeze`（現在の画面をコピーして上に重ね、本体を隠す）〜 `@transition`（コピーを背面に回し、本体を `method` の演出で表示する）へ変換する。`page=back` のコマンドは表に対するコマンドとして変換する（隠れているため見た目は TyranoScript と同じ）。主な違いは次のとおり。
  - 切り替え対象は画面全体（背景、立ち絵、前景）。`children=false` で一部レイヤーのみ切り替えた場合も全体が切り替わる（裏で変更していないレイヤーは見た目が変わらないため多くの場合は同じに見える）
  - 凍結中にセーブした場合、ロード時は変更後の画面になる（コピー画像はセーブに含めない）
  - `[backlay]` を 2 回続けると TyranoScript は裏の変更を破棄するが、`.lim` では状態が表の 1 つのみのため破棄されない

## 画面全体

- `[quake2]` は `#root_layer_game` と `#root_layer_system`（メッセージウィンドウやメニューも含む）を揺らす。1/60 秒ごとに向きを反転し、振幅は `easeOutQuad` で 0 まで減衰する。`hmax` の既定は 0、`vmax` は 200、`time` は 1000 ミリ秒。`copybase=true`（既定）なら base のコピーを背面に配置して揺れによる端の隙間を埋める。`skippable=true`（既定）ならスキップ中は揺らさない。`[wa]` で完了を待てる
- `[vibrate]` は `navigator.vibrate` を呼ぶ（ゲームパッドを最後に使用していればゲームパッドを振動させ、`power` はその強さ）。`count` を指定すると同じ長さの休止を挟んで `count` 回振動する（`[time, time, …]` を `2×count−1` 個）。`time` に `100,50,100` の配列形式も指定可能。完了は待たない。`.lim` ではスキップ中に振動させない
- `[camera]` / `[reset_camera]` の `layer` は `layer_camera`（既定。画面全体）またはレイヤー名（`base` / `0` / `1` …）。レイヤーを指定すると対象レイヤー（`.{layer}_fore`）のみを a3d で動かし、`stat.current_camera[layer]` に保持してロード時に復元する。変形順は `scale(zoom) rotate(rotate) translate(-x, y)` のため、ズームインしているほど同じ `x` でも大きく移動する。`.lim` では `@layer-camera` に変換する
- `[wait_camera]` はカメラ移動の完了を待つ
- `[bgcamera]`（端末カメラ映像の背景表示、QR コード読み取りジャンプ）は非対応。インポート時に TODO コメントとエラーを出力する

## 文字

- `[ptext]` は `<p>` をレイヤーに配置する。`face` / `color` 省略時は現在の文字設定を使い、`size` 省略時はサイズを指定しない。`time` を指定すると不透明度 0 からフェードインし、完了まで待つ。`zindex` は使われない（常に 999）。`overwrite=true` で同名の `name` がある場合、文字と、0 以外の `x` / `y`、空でない `color` / `size` のみを上書きする。`edge` は `4px 0xff0000, 2px 0xffffff` のように太さ付きで複数指定できる（`.lim` は最初の 1 つを採用）
- `[mtext]` は textillate を使う。1 文字ずつ animate.css の動き（`in_effect`）で表示し、`time`（既定 2000 ミリ秒）表示後に `out_effect` で消去する。`i` 文字目は `in_delay × i × in_delay_scale` だけ遅延する（out 側の scale は常に 1.5）。`fadeout=false` なら消さずに残す。`wait=true`（既定）なら消去完了まで（残す場合は表示完了まで）待つ
- TyranoBuilder の `tb_ptext_show` は、`anim=true` なら `[mtext]`、そうでなければ `[ptext]` を `layer=2` に配置するマクロ。`tb_ptext_hide` は `[freeimage layer=2]`

## 動画

- `[bgmovie]` は `<video>` を `z-index: 0` で `#tyrano_base` に配置する（base の上、前景レイヤーの下）。`time`（既定 300）で表示する。再生中に次の `[bgmovie]` が実行されると、現在の動画のループを止めて終了時に次へ切り替える。`stat.current_bgmovie` に保持され、ロード時は先頭から再生し直す
- `[wait_bgmovie]` はループを止めて終了まで待つ。`[stop_bgmovie]` は `time` で消去する（`wait` の既定は `true`）
- `[layermode_movie]` は合成モード付きの `<video>` を `[layermode]` と同じ場所に重ねる。`volume` 省略時は無音。`loop=false` なら再生終了後に消去される。ロード時は先頭から再生し直し（`time=10`）、`[free_layermode]` で消去される

## 立ち絵（標準の chara_* タグ）

インポートでは、以下の挙動を `@chara` / `@chara-hide` / `@chara-hide-all` と `cast.json` へ変換する（`packages/ks-import/src/chara.ts` と `convert.ts`）。変換時点で静的に判別できない状態（別ファイルから遷移してきた際の表示状態など）は一般的なケースを仮定して変換し、意味が変わりうる箇所は診断に出力する。
`.lim` の `@chara` は、表示中のキャラクターについて省略された差分、立ち絵セット、位置、反転をそのまま維持する。そのため変換時は差分を常に明記し、立ち絵セット、位置、反転は「変換時点で追跡している値と一致すると判別できる場合」のみ省略する（ファイル先頭など表示状態が不明な箇所では明記し、位置不明かつ `pos_mode` が有効なら自動配置とみなす）。`[tatie]` のように省略すると既定値へ戻るタグでも、既定値へ戻す値を明示して書き出す。

### 定義

- `[chara_new]` はキャラクターを `name` で登録する。`storage` がそのまま表情 `default` の画像になる。`width` / `height` を指定すると、どの表情もそのサイズで表示する（片方のみなら元画像の縦横比を維持）。`reflect` は反転の初期値。`jname` を指定すると `jname` からも `name` を引けるようになる
- `[chara_face]` は登録済みキャラクターに表情を追加する。`storage` は `characters` からの相対パス
- 定義は実行時の状態（`stat.charas`）に入るため、どのファイルに記述してもよい。通常は本文以外のファイル（`system/` の定義用ファイルを `first.ks` から `[call]` する構成）に記述される

### 名前欄（`[chara_ptext]` と `#名前:表情`）

- `#X` は `[chara_ptext name=X]`、`#X:Y` は `[chara_ptext name=X face=Y]` と同じ
- `X` が `jname` なら、まず対応する `name` に読み替える。読み替えた `name` が登録済みであれば名前欄には**その `jname`**を表示する（`jname` が空なら名前欄も空）。未登録なら `X` をそのまま表示する。つまり `#ユイカ`（`name`）と `#ユイ`（`jname`）はどちらも名前欄が「ユイ」になる
- `face` がある場合は `[chara_mod name=… face=…]` を既定パラメータで実行する。`[chara_config talk_anim]` が `none` 以外なら、待たずに `time=0` で切り替える

### `[chara_show]`

- 既定は `time=1000`、`wait=true`。未登録のキャラクターや表情はエラーで停止する
- **すでに表示中なら何もしない**（`face` を指定しても表情は変わらない）。インポートでは `if-hidden=true` を付ける
- 表示する画像は `face` があればその表情、無ければ `storage`（このとき `storage` を「現在の表情」として記憶する）、どちらも無ければ記憶している「現在の表情」。`face` 指定で表示しても「現在の表情」は更新されない
- `reflect` を指定すると反転状態を記憶し直す。省略時は記憶している反転状態（`[chara_new]` の `reflect` または最後に変更した値）を使い、非表示にしても忘れない
- `width` / `height` を指定すると、そのキャラクターのサイズとして以降も適用される
- `zindex` は立ち絵要素の重なり順（既定 1）。同値なら後から出したものが手前になる。インポートでは `@chara` の `z=` に変換する（1 は省略。`.lim` の `z` の既定は 0 のため、`zindex=0` は `.lim` では既定立ち絵と同じ重なりになり、インポート時に警告 `chara-zindex` を出力する）
- **位置**: `[chara_config pos_mode]` が `true`（既定）かつ `left` が空なら自動配置する。`top` があれば上端を `top` に合わせ、無ければ下端を画面下端にそろえる。それ以外は `left` / `top` をそのまま使い、未指定の軸は 0 になる（値が `px` のみの不正な CSS になり、絶対配置の既定位置に残るため）

### 自動配置（pos_mode）

- 並べる対象はその時点で表示中の立ち絵**すべて**（`left` / `top` で手動配置したものも含む）。表示順（DOM 順）の逆、つまり後から出したものほど左に配置する
- 立ち絵が N 人の場合、画面幅を `N + 1` で割って切り捨てた間隔で、左から 1 間隔目、2 間隔目…に中心を置く。左端は「中心 − 幅の半分（切り捨て）」。上下位置はそれぞれのまま維持する
- 再配置が行われるのは、自動配置で `[chara_show]` したときと、`[chara_hide]` で消去完了したとき（`pos_mode` が `true` かつ `[chara_hide]` の `pos_mode` も `true` のとき）のみ。`left` / `top` 指定の表示や `[chara_mod]` では再配置しない。そのため `left` / `top` で配置した立ち絵も、次の再配置時には並び順に含まれる
- `[chara_show]` は対象レイヤー内の立ち絵のみを数え、`[chara_hide]` は表レイヤーすべての立ち絵を数える
- アニメーションは、既存の立ち絵が `pos_change_time`（既定 600ms）で横移動し、新しい立ち絵が `time` でフェードインする。`[chara_config anim=false]` なら移動せず一度消してから出し直す

`.lim` の `at=auto` は状態のみから位置を決定するため、`auto` の立ち絵どうしのみを並べる（`x` / `y` や名前付き立ち位置の立ち絵は数えない）。自動配置の再配置時点で `left` / `top` 指定の立ち絵が表示中であると判別できる場合、インポート時に診断（`chara-position-mixed`）を出力する。

### `[chara_mod]`

- 既定は `cross=true`、`wait=true`。`time` 省略時は `[chara_config time]`（既定 600ms）。現在と同じ画像なら `time` は 0 になる
- 位置は変えない。`reflect` を指定すると反転状態を変更して記憶し直す
- `face` があればその表情の画像、無ければ `storage` の画像を使う。変更後の画像を「現在の表情」として記憶する
- 非表示のキャラクターに対して実行すると、画面は変えずに「現在の表情」と反転状態のみを記憶し直す（次に `face` なしで `[chara_show]` した際にその表情で表示される）
- `cross=false` では、新しい表情を重ねてフェードイン完了後に古い表情をフェードアウトする（同時クロスフェードしない）

### `[chara_hide]` / `[chara_hide_all]`

- 既定は `time=1000`、`wait=true`。`[chara_config memory]` が `false`（既定）なら、表示中の立ち絵を消した際に「現在の表情」を `default` へ戻す。反転状態は戻さない

### `[chara_config]`

- `pos_mode`（既定 `true`）、`time`（`[chara_mod]` の既定時間、既定 600）、`memory`（既定 `false`）、`effect` / `anim` / `pos_change_time`（自動配置のアニメーション）、`talk_focus` / `talk_anim`（話者強調や動作）などを、以降のすべてのタグに適用される設定として保持する。設定は実行順に効くためファイルをまたいで残る
- インポートでは、本文として変換しないファイル（`first.ks` を優先）の `[chara_config]` を全ファイルの初期値とし、本文ファイル内の `[chara_config]` はそのファイル内の該当位置以降に反映する

## 立ち絵プラグイン Tyrano Tatie（`[tatie]`）

tatie（MIT、github.com/skyt-a/tyrano-tatie）は、立ち絵の差分ごとの画像、サイズ、位置を `settings.js` にまとめ、`[tatie]` 1 つで表示や差し替えを行うプラグイン。Liminalia の立ち絵機構（キャラクター、`@chara`、描画）はこれと同じ構造を採用している。
`plugin/tatie/main.js` と VS Code 拡張（`settingsParser.js`、`extension.js` の診断）で確認した挙動は次のとおり。

### 設定

- `data/others/plugin/tatie/settings.js` が `window.TYRANO_TATIE_SETTINGS = {…}` を定義する。`characters` 配下が「キャラクター → `defaultAppearance` と `appearances`（立ち絵セット → `label`、`variants`）→ 差分（`storage`、`cacheKey`、`frame`）」の階層になっている
- 旧形式（キャラクターに `appearances` が無く `variants` を直接定義する形式）は、`defaultAppearance`（無ければ `default`）という名前の 1 つの立ち絵セットとして読み込む
- 立ち絵セットは「指定 → `defaultAppearance` → `default` → 最初のもの」の順で存在するものを採用する。**存在しない立ち絵セットを指定してもエラーにならず、黙ってこの順で選び直す**（VS Code 拡張の診断ではエラー）
- フレーム（`frame`）の不足値は使用時に補完される。幅や高さが数値でなければ 632×843、`left` `center` `right` の立ち位置が無ければ `(0, 0)`。立ち位置は `positions[指定]`、無ければ `center` を使う
- `cacheKey` があれば画像 URL に付与してキャッシュを回避する
- TyranoScript のキャラクター機構の上に構築されているため、`[chara_new]` の定義も必要（無ければエラー）

### `[tatie]`

- パラメータの既定値: `position=center`、`time=500`、`wait=false`、`mode=mod`、`show_only=false`、`cross=true`、**`reflect=false`**（反転は省略すると毎回解除される）、`layer=0`、`page=fore`。`name` と `variant` は必須
- `mode=show`（または `show_only=true`）は、表示中であれば何もしない。非表示なら `mode=mod` でも新規表示（フェードイン）になる
- 表示中の差し替えは、現在の画像とフレーム（位置とサイズ。0.5px 未満の差は同一とみなす）の比較結果により 4 パターンに分かれる。
  - **画像もフレームも同じ**: 即座に反転などだけを適用する
  - **画像が同じでフレームが違う**: 時間の半分（切り捨て）でフェードアウトし、フレームを切り替えて残り時間でフェードインする（`[chara_move]` の `anim=false` と同じ）
  - **フレームが同じで画像が違う**: 画像のみ重ねて切り替える（`[chara_mod]` と同じ）。`cross=false` なら新しい画像を出し切ってから古い画像を消す
  - **両方違う**: 立ち絵全体のコピーを残し、コピーを消しながら新しい姿を表示する
- 連続で呼ばれた場合は古い切り替えの残り（途中の画像やコピー）を破棄し、古い切り替えの続きをキャンセルする（呼び出しごとに番号を進めて比較する）
- 表示した立ち絵は通常の立ち絵（`tyrano_chara`）になるため、`[chara_hide]` で消去でき、`pos_mode` の再配置対象にもなる。`[chara_mod]` は tatie のフレームを維持したまま画像だけを差し替える

`.lim` では `mode=show` が `@chara … if-hidden=true`、立ち絵セットが `appearance=`、立ち位置が `at=` になる。存在しない立ち絵セットや立ち位置は `.lim` の構文チェックでエラーになるため、インポート時は tatie と同じフォールバックを行って既定値へ直し、診断で通知する（`tatie-fallback`）。`[chara_mod]` で tatie 立ち絵の画像を差し替える箇所は、`.lim` では新しい差分のフレームへ切り替わるため通知する（`chara-mod-on-tatie`）。

- `[camera]` の変形は `scale → rotate → translate` の順（jquery.a3d が `x`、`y` を末尾の `translate` にまとめる）。そのため `x`、`y` はシーン座標系となり、ズームインしているほど画面上では大きく移動する。`wait=true` のときは動き終わってからさらに 300 ミリ秒待って次へ進む（`.lim` の `@camera` はこの 300 ミリ秒を待たない）

## マクロ

- `[macro]` は実行時に「名前 →（定義ファイル, 位置）」を登録するのみで、本体は読み飛ばす。登録はグローバルで 1 つのため、定義後はどのファイルからでも呼べる。`first.ks` から `[call]` する `system/` 配下のファイルや、`[plugin]` が `[call]` する `init.ks` で定義するのが一般的。同名で再定義すると後に実行された方で上書きされる
- タグ実行時は組み込みタグが優先され、マクロは参照されない。組み込みタグと同名のマクロは呼ばれない
- マクロ呼び出しでは、パラメータ（`&式` と `%名前` を展開したもの）を `mp` に設定して定義ファイルの定義位置へ移動して実行する。本体は定義ファイル内で動くため、ファイル省略の `[jump target=*x]` はマクロを定義したファイルのラベルへ飛ぶ。`[endmacro]` で呼び出し元の次へ戻り、`mp` を 1 つ外側の呼び出しのものへ戻す
- パラメータ値はすべて文字列。省略されたパラメータは `mp` に存在せず、`%名前` は `|` 以降の既定値（無ければ空文字列）になる。明示的に渡したパラメータは空文字列でもそのまま使われ、既定値にはならない。`KeepSpaceInParameterValue` が 3 でなければ、名前と既定値の前後の空白を除去する
- タグのパラメータに空文字列を渡しても、タグ自身の既定値には戻らずパラメータ表を上書きする
- `[erasemacro]` はマクロ登録を削除するのみ
- `[plugin name=X]` は自身のパラメータを `mp` に設定してから `data/others/plugin/X/init.ks`（`storage` で別ファイル指定可）を `[call]` する。`init.ks` 内では `%名前` と `mp.名前` で `[plugin]` のパラメータを参照できる

## 本文

- `[ruby text=よみ]` は直後の 1 文字のみにルビを付ける（2 文字以上の語には 1 文字ずつ `[ruby]` を書く）
- `[emb exp=式]` は式の評価結果を本文として出力し、バックログにも連結する
- `[font]` で変更したスタイルは `[resetfont]` までページ（`[p]`）をまたいで維持される。`[er]`、`[ct]`、`[cm]` でも `[resetfont]` される。`[deffont]` は `[resetfont]` 時の戻り先（既定スタイル）を変更する
- `[er]` は現在のメッセージウィンドウの文字を消去する。`[ct]` はすべてのメッセージウィンドウの文字を消去し、操作対象を `message0` の表に戻す
- `[mark]` 〜 `[endmark]` は文字の背景にマーカーを引く（`size` はマーカー高さの割合）
- `[nowait]` 〜 `[endnowait]` は文字を瞬間表示する。`[delay]` の速度とは独立した切り替えのため、`[endnowait]` 後は `[delay]` の速度に戻る
- `[hidemessage]` はメッセージウィンドウを隠し、クリックで元に戻す（本文は消去しない）
- TyranoBuilder の `[lr]` は `[l][r]` のマクロ

## 選択肢と入力

- `[link]` 〜 `[endlink]` のテキストはクリック可能になり、クリックすると `target` / `storage` へジャンプする。通常は `[s]` で停止して選ばせる。1 つ選ぶとほかの `[link]` も選択不可になる（`once=false` でない限り）
- `[button]` は `fix=false`（既定）かつ `role` 無しなら選択肢と同じ扱いで、`[s]` で停止中のみクリックでき、`exp` を実行してジャンプする。`x`、`y` 省略時は `[locate]` の位置を使う。`fix=true` は常時表示（fix レイヤー）のボタンとなり、クリックで `[call]` する（`[call]` 実行中はクリック不可）。`role` を指定するとシステム機能（`save`、`load`、`menu`、`skip`、`auto`、`backlog`、`title`、`fullscreen`、`quicksave`、`quickload`、`window`、`sleepgame`）になり、`fix=true` として扱われる
- `[clickable]` は透明な（着色も可能な）矩形領域で、クリックすると `[cm]` してからジャンプする。座標省略時は `[locate]` の位置を使う
- `[edit name=f.x]` は入力フィールドを配置するだけで、`[commit]` で全入力フィールドの値を `name の変数 = '値'` として代入する。確定は別途配置したボタン（`[glink]` など）と `[s]` で待つ
- `[dialog]` は `type=alert`（OK のみ）/ `confirm`（OK とキャンセル）/ `input`（テキスト入力。値は `name` の変数へ、既定は `tf.dialog_value`）。OK なら `storage` / `target`、キャンセルなら `storage_cancel` / `target_cancel` へジャンプし、ジャンプ先が無ければ次へ進む

## 音

- `[fadeoutbgm]` は `fadeout=true` の `[stopbgm]`、`[fadeinse]` は `fadein=true` で効果音を再生する。どちらも `time` が 100 以下なら 100ms に切り上げる
- `[xchgbgm]` は再生中の BGM を `time` でフェードアウトしながら、新しい BGM を `time` でフェードインする。スキップ中または `time=0` なら即座に切り替える
- `[pausebgm]` `[pausese]` は再生位置で一時停止し、`[resumebgm]` `[resumese]` は続きから再開する。`buf` 省略時はすべて対象
- `[changevol]` は再生中音声の音量を変更する（`target=bgm` / `se`、`buf` 省略時はすべて、`time` で変化時間）
- `[bgmopt]` / `[seopt]` の `volume` はコンフィグ音量（全体に掛かり `sf` に保存）、`tag_volume` は再生中音声の音量
- `[wbgm]` `[wse]` は再生中の BGM や効果音の終了を待つ

## システム画面

- `[showsave]` はセーブ画面を閉じるまで待つ。`[showload]` `[showlog]` `[showmenu]` も同様に画面を開く
- `[showmenubutton]` `[hidemenubutton]` はメニューボタンの表示を切り替え、状態はセーブに含まれる
- `[start_keyconfig]` `[stop_keyconfig]` はキーとマウスのショートカットを有効または無効にする
- `[nolog]` 〜 `[endnolog]` の本文はバックログに記録しない。`[pushlog]` はバックログにテキストを追加する（`join=true` なら直前項目に連結）
- `[autosave]` はオートセーブスロットに保存し、`[autoload]` はそれを読み込む
- `[configdelay]` `[autoconfig]` はコンフィグのテキスト速度とオートの待ち時間を変更する（`sf` に保存）
- `[title]` はウィンドウのタイトル、`[web]` は URL を外部ブラウザで開く。`[close]` は `ask=true`（既定）なら確認ダイアログを出してから閉じる

## 状態

- `[clearvar]` は `f`、`sf`、`tf` をすべて削除する。`exp` を指定するとその変数のみを `delete` する。`[clearsysvar]` は `sf` のみ削除する
- `[clearstack]` は `if`、`call`、`macro` のスタックを空にする（`stack` で 1 種類のみ指定可）
- `[sleepgame]` は現在の状態をセーブと同じ形式で保存し、`storage` / `target` へジャンプする。`[awakegame]` はそれを読み込んで復帰する。`variable_over=true`（既定）なら `f` の現在値を維持し、`sound_opt_over=true`（既定）なら音量設定を維持し、`bgm_over=true`（既定）なら再生中の BGM を維持する。保存状態が無ければ何もしない。`[breakgame]` は保存状態を破棄する
- `[checkpoint name]` は現在の状態を名前付きで保存し、`[rollback checkpoint=name]` でそこへ戻る（`variable_over=true`、`bgm_over=false` が既定）。該当する名前が無ければエラーを出して次へ進む
