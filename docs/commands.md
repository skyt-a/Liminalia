# コマンドリファレンス

`lim reference` がコマンドの仕様（組み込みのレジストリとプラグインのコマンドの表）とインポートの変換表から生成したもの。手で編集しない。
構文は [format.md](design/format.md)。名前なしのパラメータは名前付きでは書けず、既定値と同じ値は書かない。
台詞の行は、話者名のすぐ後に「 『 （ ( のどれか（`ユイ「おはよう」`）か、話者名の後ろに " か “（半角の空白を一つ挟んでもよい。`Yui "Good morning."`）で始まる。括弧と引用符は本文の一部で、ゲームには書いたまま出す。
「終わるまで次に進まない」コマンドは、演出（や画面、入力）が終わるまでシナリオが止まる（仕様の waits。Studio のタイムラインもこれで描く）。
どのコマンドの行にも、`@jump` `@call` `@set` `@let` `@return` にも `if=(式)` を書ける。偽ならその行を飛ばす（TyranoScript の `cond=`。`@bg room.jpg if=(game.night)`）。下の表には載せない。

## 組み込みのコマンド

### @achieve

実績を解除する。通知するのは、はじめて解除したときだけ。デスクトップ版は Steam、スマホ版は Game Center と Google Play Games の実績にも送る

```
@achieve first_star
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | 文字列 | 必須 | 実績の名前（liminalia.json の extra.achievements の id） |

### @achieve-progress

数を数える実績（liminalia.json の extra.achievements で goal を書いたもの）を進める。goal に届いたら解除し、@achieve と同じく知らせる。デスクトップ版とスマホ版は店の実績の進み具合にも送る

```
@achieve-progress read_all add=1
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | 文字列 | 必須 | 実績の名前（liminalia.json の extra.achievements の id。goal を書いたもの） |
| add | 整数 | `1` | 足す数（set を書いたら使わない） |
| set | 整数（0〜） |  | 数をこの値にする（今より小さければ変えない） |

### @atmosphere

場面の空気感を整える。背景の色調、立ち絵の環境色調、環境光のベール、周辺減光をまとめて切り替え、立ち絵と背景をなじませる。none で外す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@atmosphere dusk time=800ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| preset（名前なし、1 番目） | `none` / `cinema` / `morning` / `dusk` / `night` / `indoor` / `rain` / `memory` | 必須 | 空気感の名前（cinema 映画調の減光と光 / morning 朝 / dusk 夕暮れ / night 夜 / indoor 室内灯 / rain 雨天 / memory 回想 / none 外す） |
| vignette | 数値（0〜100） |  | 周辺減光の強さ（0〜100。省くとプリセットの既定値） |
| bloom | 数値（0〜100） |  | 環境光のベールの強さ（0〜100。省くとプリセットの既定値） |
| time | 時間 | `0ms` | 変わるまでの時間 |
| wait | 真偽値 | `false` | 変わり終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @audio-mix

場面の音量とローパスをまとめて切り替える

```
@audio-mix indoors time=800ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | ui.sound.mixes の名前。none で解除 |
| time | 時間 | `0ms` | 音量の切り替え時間 |

### @auto

オート（本文を自動で送る）を開始、または停止する

```
@auto start
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `start` / `stop` | 必須 | start / stop |

### @autoload

いちばん新しいオートセーブを読み込んで、そこから続ける（無ければ何もしない）

終わるまで次に進まない。

```
@autoload
```

### @autosave

オートセーブする。このセーブから再開すると、このコマンドの次から始まる。セーブはロード画面のオートセーブのページに入り、古いものから置き換える

終わるまで次に進まない。

```
@autosave
```

### @awake-game

@sleep-game で記録した状態に戻る（記録した状態がなければ何もしない）

```
@awake-game keep-variables=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| keep-variables | 真偽値 | `true` | ゲーム変数（game.）は今の値を残す |
| keep-bgm | 真偽値 | `true` | BGM は今鳴っているものを残す |

### @backlog

バックログに本文を残すかを切り替える

```
@backlog off
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `on` / `off` | 必須 | on（残す）/ off（残さない） |

### @backlog-add

バックログにテキストを追加する

```
@backlog-add "（扉の閉まる音）"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列（訳す） | 必須 | 追加するテキスト |
| join | 真偽値 | `false` | 直前のバックログの行につなげる |

### @balloon

吹き出し表示にする（話しているキャラクターの立ち絵の上に本文を表示する）、またはメッセージウィンドウに戻す。話者の立ち絵が表示されていない台詞は、x と y を書けばその位置の吹き出し、書かなければメッセージウィンドウに表示する

```
@balloon on x=80 y=120 tail=down tail-x=60
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `on` / `off` | 必須 | on（吹き出し）/ off（メッセージウィンドウ） |
| width | 数値（160〜） |  | 吹き出しの幅（px。既定 520） |
| x | 数値 |  | 話者の立ち絵が表示されていないときの吹き出しの左端（px。y と一緒に書く） |
| y | 数値 |  | 話者の立ち絵が表示されていないときの吹き出しの上端（px） |
| tail | `auto` / `down` / `up` / `none` |  | しっぽの向き。立ち絵のない吹き出しは down（auto も同じ）か up、立ち絵があれば立ち絵へ向ける。none はしっぽを付けない |
| tail-x | 数値（0〜） |  | しっぽの位置（吹き出しの左端からの px）。省くと立ち絵の中央（なければ吹き出しの中央） |

### @bg

背景を切り替える

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@bg room_night.jpg time=1s pattern=wipe-right
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 素材（backgrounds。おまけの CG の画像なら解放する） | color が無ければ必須 | 背景画像（単色にするなら代わりに color を書く） |
| color | 色 |  | 単色の背景の色。image の代わりに書く。画像を用意しなくてよく、セーブにも色のまま残る |
| time | 時間 | `0ms` | 切り替えにかける時間 |
| method | `crossfade` / `fadeIn` / `fadeInLeft` / `fadeInRight` / `fadeInUp` / `fadeInDown` / `slideInLeft` / `slideInRight` / `slideInUp` / `slideInDown` / `puffIn` / `vanishIn` | `crossfade` | 切り替え方 |
| cross | 真偽値 | `false` | 新旧の背景を重ねて切り替える |
| wait | 真偽値 | `true` | 切り替え終わるまで次に進まない |
| hide-window | 真偽値 | `false` | true なら、切り替えている time の間はメッセージウィンドウを非表示にし、次の本文を表示するときに再表示する。省けば表示したままで、一枚絵の差分を替えるときもメッセージウィンドウは残る |
| keep-text | 真偽値 | `false` | true なら、クリックでページを送ってすぐこの行に来たとき、前のページの名前と本文を消さずに次の本文まで残す（一枚絵の差分を替える間も台詞を見せておく）。前の行で消えていれば戻らない。liminalia.json の ui.message.keepText で作品全体を以前の動きに戻せる |
| alt | 文字列（訳す） |  | 絵の説明。画面には出さず、次の本文と一緒にスクリーンリーダーとテキスト読み上げに渡す |
| grade | 文字列 |  | 背景画像に掛ける色調。morning、dusk、night、indoor、rain、memory、none、または ui.backgroundGrades の名前 |
| tone | 文字列 |  | この背景が出ている間、立ち絵に掛ける色調（@tone と同じ名前。none は掛けない）。省くと liminalia.json の ui.backgroundTones のもの。@tone で色調を決めた立ち絵は @tone の色調のまま |
| rule | 素材（images） |  | ルール画像（白黒）。暗いところから先に切り替わる。method より優先する |
| pattern | `wipe-left` / `wipe-right` / `wipe-up` / `wipe-down` / `circle-in` / `circle-out` / `blinds` / `blinds-vertical` / `diamond` / `noise` |  | 組み込みのルール（rule を書かないとき。wipe-left、circle-out、blinds、noise など） |
| vague | 整数（0〜255） | `64` | ルールの境目のぼかし（0〜255。大きいほど柔らかい） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @bgm

BGM を鳴らす

```
@bgm night_rain.ogg crossfade=2s loop-start=12.5s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（bgm） | 必須 | 音声ファイル |
| volume | 整数（0〜100） | `100` | 音量（0〜100） |
| time | 時間 | `0ms` | フェードインにかける時間 |
| loop | 真偽値 | `true` | 繰り返す |
| crossfade | 時間 | `0ms` | 今の BGM から重ねて替える時間（新しい曲を読み込んでから、今の曲を消しつつ新しい曲を入れる） |
| loop-start | 時間 |  | ループの開始位置（イントロのあと）。省くと曲に埋め込まれた LOOPSTART、無ければ曲の先頭 |
| loop-end | 時間 |  | ループの終わりの位置。省くと曲に埋め込まれた LOOPLENGTH から求め、無ければ曲の最後 |
| pan | 整数（-100〜100） | `0` | 左右の定位（-100 で左、100 で右） |
| rate | 数値（0.1〜4） | `1` | 再生速度（1 で等速。音の高さも変わる） |
| filter | `none` / `muffled` / `phone` / `radio` / `hall` |  | BGM に掛ける音のフィルター（muffled こもった音、phone 電話越し、radio 無線、hall 広間の響き。none は掛けない） |
| filter-strength | 整数（0〜100） | `100` | フィルターの強さ（0〜100。元の音と混ぜる） |
| filter-fade | 時間 | `0ms` | フィルターを掛けるのと外すのにかける時間（鳴っている同じ曲に掛け直すとき） |

### @bgm-volume

鳴っている BGM の音量を変える

```
@bgm-volume 40 time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| volume（名前なし、1 番目） | 整数（0〜100） | 必須 | 音量（0〜100） |
| time | 時間 | `0ms` | 変えるのにかける時間 |

### @break-game

@sleep-game で記録した状態を破棄する

```
@break-game
```

### @camera

画面全体をズーム、移動、回転させる

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@camera zoom=1.08 y=-10 time=900ms ease=easeOutSine
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| zoom | 数値 |  | 倍率（1 で等倍） |
| x | 数値 |  | カメラの横位置（ゲーム画面の px）。正で右へ動き、画面の中身は左へ流れる。寄っているほど画面上では大きく流れる |
| y | 数値 |  | カメラの縦位置（ゲーム画面の px）。正で下へ動き、画面の中身は上へ流れる。寄っているほど画面上では大きく流れる |
| rotate | 数値 |  | 回転の角度（度） |
| from-zoom | 数値 |  | 開始時の倍率。省略時は現在の値 |
| from-x | 数値 |  | 開始時の横位置 |
| from-y | 数値 |  | 開始時の縦位置 |
| from-rotate | 数値 |  | 開始時の回転の角度 |
| time | 時間 | `1s` | 動きにかける時間 |
| ease | 文字列 | `ease` | イージング（ease / easeOutSine など） |
| yoyo | 真偽値 | `false` | 行って戻る。time の半分で書いた姿まで動き、残りの半分で元の姿へ戻る。カメラの状態は変えない |
| wait | 真偽値 | `true` | 動き終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @cg-unlock

CG を解放し、おまけの CG で見られるようにする。表示はしない

```
@cg-unlock stills/ending_a.png
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 素材（backgrounds） | 必須 | CG の画像 |
| folder | `backgrounds` / `characters` | `backgrounds` | 素材のフォルダ（extra.cg の folder に合わせる） |

### @chara

立ち絵を表示する、または差し替える。表示中のキャラクターは、書かなかった差分、立ち絵セット、位置、反転を今のまま保つ（表示していなければ既定）

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@chara ユイカ smile at=left time=300ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID |
| variant（名前なし、2 番目） | 差分名 |  | 差分（表情やポーズ）。省くと、表示中のキャラクターは今の差分、表示していなければ標準の差分（normal → default → 最初のもの） |
| appearance | 立ち絵セット名 |  | 立ち絵セット（服装、時代、状態など）。省くと、表示中のキャラクターは今のもの、表示していなければ既定の立ち絵セット（defaultAppearance → default → 最初のもの） |
| at | 立ち位置名 / `auto` |  | 立ち位置。差分のフレーム（frame）の positions の名前か auto。positions にない名前は center になる。auto の立ち絵どうしは横に等間隔で並ぶ。at、x、y をどれも省くと、表示中のキャラクターは今の位置、表示していなければ center |
| x | 数値 |  | 左端の位置（px）。書くと at より優先する |
| y | 数値 |  | 上端の位置（px）。書くと at より優先する |
| width | 数値 |  | 幅（px）。省くと、表示中のキャラクターは今の大きさ、表示していなければ差分の大きさ |
| height | 数値 |  | 高さ（px）。省くと、表示中のキャラクターは今の大きさ、表示していなければ差分の大きさ |
| flip | 真偽値 |  | 左右反転。省くと、表示中のキャラクターは今のまま、表示していなければ反転しない |
| cross | 真偽値 | `true` | 画像の差し替えで、新旧を重ねて切り替える。false なら新しい画像を表示し終えてから古い画像を消す |
| time | 時間 | `0ms` | 表示や差し替えにかける時間 |
| wait | 真偽値 | `false` | 表示や差し替えが終わるまで次に進まない |
| if-hidden | 真偽値 | `false` | 表示していないときだけ表示する。表示中なら何もしない |
| enter | `fade` / `left` / `right` / `top` / `bottom` / `zoom` | `fade` | 表示していなかったキャラクターの出方。fade はその場で、left、right、top、bottom はその側から distance の距離を滑って、zoom は小さい姿から大きくなって、time の時間で出る |
| distance | 数値（0〜） | `160` | left・right・top・bottom で動く距離（px） |
| slide | 真偽値 | `false` | 表示中のキャラクターの立ち位置が変わるとき、消してから出し直さずに、time の時間で新しい位置へ滑らせる |
| z | 整数 |  | 重なり順。大きいほど手前で、同じなら後から出したものが手前。省くと、表示中のキャラクターは今のまま、表示していなければ 0 |
| solo | 真偽値 | `false` | ほかのキャラクターの立ち絵を消してから出す（time の時間で入れ替える）。一人ずつ出す作品は commandDefaults の chara に書く |
| replace | 文字列 |  | 入れ替える相手。表示中の人物の名前か、その人物の立ち位置の名前で書く。立ち位置の名前は left、center、right、立ち絵の枠（frame）の positions の名前、autoLayout の positions に書いた名前、autoLayout の byCount で読み替えたあとの名前が使える（x、y で置いた人物は名前で書く）。left、center、right と autoLayout の positions の名前は、同じ名前の人物がいても立ち位置として読む。相手の位置と登場順を引き継ぎ、ほかの人物はそのまま残す |
| auto-layout | 真偽値 | `false` | 位置を指定せず初めて出す人物を、登場順で左から自動配置する。人数が変わると立ち絵を一度消して並べ直す。作品全体で使うなら commandDefaults の chara に設定する。並べ方は liminalia.json の autoLayout と cast.json の side で変えられる |
| auto-fade | 時間 | `300ms` | 自動配置で並べ直す前に、表示中の立ち絵を消す時間。新しい配置の表示時間は time |
| clear | 時間 |  | 表示する前に全員の立ち絵をこの時間で消す（本人も含む）。@chara-hide-all time=… の直後に @chara を書くのと同じ。表示の時間は time で指定する |
| swap | `after` / `cross` | `after` | 行き先の立ち位置で、ほかのキャラクターの立ち絵がまだ消えていく途中のときの出し方。after は消え終わってから出し、二人が重ならない。立っているキャラクターを動かすときも、行き先に現すのは消え終わってから。cross は重ねて出す（旧バージョンの動作）。作品全体で替えるなら commandDefaults の chara に書く |
| alt | 文字列（訳す） |  | 絵の説明。画面には出さず、次の本文と一緒にスクリーンリーダーとテキスト読み上げに渡す |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chara-config

立ち絵の振る舞い（話しているキャラクターの目立たせ方、自動配置で並べ直す速さ）を設定する。書いた項目だけ変える

```
@chara-config focus=dim-lower dim=0.7 jump=true
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| focus | `none` / `dim` / `blur` / `dim-blur` / `lower` / `dim-lower` |  | 話していないキャラクターの見せ方。dim は暗く、lower は少し下げる、dim-lower は暗くして下げる、blur はぼかす、dim-blur は暗くしてぼかす、none は変えない（地の文のときは誰も変えない）。書くまでは作品の設定（liminalia.json の ui.chara） |
| dim | 数値（0〜1） |  | 暗くするときの明るさ（0〜1。既定 0.6） |
| lower | 数値（0〜） |  | 下げるときの量（px。既定 12） |
| jump | 真偽値 |  | 話し始めたキャラクターを小さく跳ねさせる |
| move-time | 時間 |  | 自動配置で並べ直すのにかける時間。省くと表示や消去にかける時間と同じ |
| easing | `ease` / `linear` / `ease-in` / `ease-out` / `ease-in-out` |  | 並べ直すときのイージング（既定 ease） |

### @chara-hide

立ち絵を消す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@chara-hide ユイカ time=300ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID |
| time | 時間 | `0ms` | 消えるまでの時間 |
| exit | `fade` / `left` / `right` / `top` / `bottom` / `zoom` | `fade` | 消え方。fade はその場で、left、right、top、bottom はその側へ distance の距離を滑って、zoom は小さくなって、time の時間で消える |
| distance | 数値（0〜） | `160` | left・right・top・bottom で動く距離（px） |
| wait | 真偽値 | `false` | 消え終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chara-hide-all

立ち絵をすべて消す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@chara-hide-all time=500ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `0ms` | 消えるまでの時間。名前なしでも書ける（@chara-hide-all 300ms） |
| exit | `fade` / `left` / `right` / `top` / `bottom` / `zoom` | `fade` | 消え方（@chara-hide の exit と同じ） |
| distance | 数値（0〜） | `160` | left・right・top・bottom で動く距離（px） |
| wait | 真偽値 | `false` | 消え終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @check-update

デスクトップ版で liminalia.json に build.update があるとき、アップデートを確認し、あればプレイヤーに尋ねて更新する。ほかでは何もしない

終わるまで次に進まない。

```
@check-update
```

### @checkpoint

今の状態に名前を付けて記録する（@rollback でここへ戻れる）

```
@checkpoint before_boss
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前 |

### @clear

メッセージウィンドウの文字を消す（NVL モードでは表示した文章をすべて消す）

```
@clear
```

### @clear-checkpoint

@checkpoint で記録した状態を破棄する

```
@clear-checkpoint name=before_boss
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name | 文字列 |  | 破棄する名前。省略するとすべて |

### @clear-stack

@call の戻り先をすべて破棄する。サブルーチンの途中からタイトルへ戻るときなどに使う

```
@clear-stack
```

### @clear-vars

変数をまとめて削除する

```
@clear-vars temp
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| scope（名前なし、1 番目） | `game` / `system` / `temp` / `all` | 必須 | game / system / temp / all（三つとも） |

### @config

コンフィグのうち、書いた項目の値だけを変える

```
@config bgm-volume=80 text-speed=30ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| bgm-volume | 整数（0〜100） |  | BGM 全体の音量（0〜100） |
| se-volume | 整数（0〜100） |  | 効果音全体の音量（0〜100） |
| voice-volume | 整数（0〜100） |  | ボイス全体の音量（0〜100） |
| text-speed | 時間 |  | テキスト速度（一文字あたりの時間） |
| auto-wait | 時間 |  | オートの待ち時間（次のページへ進むまでの時間） |
| auto-click-stop | 真偽値 |  | オート中にクリックしたらオートを止める |

### @describe

読み上げのときだけ出す文。画面には出さず、次の本文と一緒にスクリーンリーダーとテキスト読み上げに渡す。絵や演出の説明に使う

```
@describe "夕暮れの教室。窓の外で雨が降っている"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列（訳す） | 必須 | 説明の文 |

### @dialog

確認のダイアログを表示し、答えるまで待つ

終わるまで次に進まない。

```
@dialog "タイトルに戻りますか？" type=confirm target=title
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列（訳す） | 必須 | 表示するテキスト |
| type | `alert` / `confirm` / `input` | `alert` | alert（OK だけ）/ confirm（OK とキャンセル）/ input（文字を入力する） |
| ok-label | 文字列（訳す） |  | OK ボタンのテキスト。省くと遊んでいる言語の文言（日本語は OK） |
| cancel-label | 文字列（訳す） |  | キャンセルボタンのテキスト。省くと遊んでいる言語の文言（日本語はキャンセル、英語は Cancel） |
| target | ジャンプ先 |  | OK のときのジャンプ先。省略すると次へ進む |
| cancel-target | ジャンプ先 |  | キャンセルのときのジャンプ先。省略すると次へ進む |
| variable | 変数 |  | input で入力した文字を入れる変数 |

### @dof

被写界深度。ピントを合わせるところを決め、ほかをぼかす。背景に合わせれば立ち絵と前景の画像を、立ち絵に合わせれば背景と前景の画像をぼかす。none で戻す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@dof sprites blur=8 time=600ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| on（名前なし、1 番目） | `background` / `sprites` / `none` | `none` | ピントを合わせるところ（background 背景 / sprites 立ち絵 / none ぼかさない）。who を書けば省ける |
| who | キャラクター ID |  | ピントを合わせるキャラクター（背景とほかの立ち絵をぼかす。ほかの立ち絵は半分の強さ） |
| blur | 数値（0〜） | `6` | ぼかしの強さ（px） |
| time | 時間 | `0ms` | 変わるまでの時間 |
| wait | 真偽値 | `false` | 変わり終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @face

立ち絵を表示していないキャラクターの、顔ウィンドウの表情を決める。立ち絵を表示中のキャラクターは立ち絵の差分を使う。立ち絵を消したときは、消す前の差分を引き継ぐ

```
@face ユイカ smile
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID |
| variant（名前なし、2 番目） | 差分名 |  | 差分（表情）。省くと標準の差分 |
| appearance | 立ち絵セット名 |  | 立ち絵セット。省くと既定の立ち絵セット |

### @face-off

ui.face の show が explicit のとき、顔ウィンドウを消す。@face で出すまで出さない

```
@face-off
```

### @fullscreen

フルスクリーンとウィンドウを切り替える

```
@fullscreen
```

### @glossary-unlock

用語集の用語を解放する（本文に出た用語は自動で解放する）

```
@glossary-unlock comet
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | 文字列 | 必須 | 用語の id（liminalia.json の extra.glossary の id） |

### @item-add

持ち物を足す。持ち物は liminalia.json の items に書いた名前で指す。式では item("名前") で数を読める

```
@item-add old_key
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| item（名前なし、1 番目） | 文字列 | 必須 | 持ち物の名前 |
| count | 整数（1〜） | `1` | 足す数 |
| notify | 真偽値 | `true` | 手に入れたことを画面の端に知らせる |

### @item-remove

持ち物を減らす（count を省くとすべて）

```
@item-remove old_key
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| item（名前なし、1 番目） | 文字列 | 必須 | 持ち物の名前 |
| count | 整数（1〜） |  | 減らす数（省くとすべて） |

### @item-select

持ち物の画面を出してプレイヤーに一つ選んでもらい、選んだ持ち物の名前を変数に入れる。選ばずにやめたときは空の文字を入れる。調べる場所で使う持ち物を選ばせるときに使う

終わるまで次に進まない。

```
@item-select temp.used
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| variable（名前なし、1 番目） | 変数 | 必須 | 選んだ持ち物の名前を入れる変数 |
| title | 文字列（訳す） |  | 画面の見出し（省くと「何を使う？」の標準の文言） |

### @mask

画面を一色で覆う（暗転）

終わるまで次に進まない。

```
@mask time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| color | 色 | `#000000` | 覆う色 |
| time | 時間 | `0ms` | 覆い終わるまでの時間。名前なしでも書ける（@mask 600ms） |
| method | `crossfade` / `fadeIn` / `fadeInLeft` / `fadeInRight` / `fadeInUp` / `fadeInDown` / `slideInLeft` / `slideInRight` / `slideInUp` / `slideInDown` / `puffIn` / `vanishIn` | `crossfade` | 覆うときの動き（@bg の method と同じ） |
| hide-window | 真偽値 | `true` | 覆い終えたところでメッセージウィンドウを非表示にし、次の本文を表示するときに再表示する（明転のときに前の本文を見せない）。false なら表示したまま |
| rule | 素材（images） |  | ルール画像（白黒）。暗いところから先に切り替わる。method より優先する |
| pattern | `wipe-left` / `wipe-right` / `wipe-up` / `wipe-down` / `circle-in` / `circle-out` / `blinds` / `blinds-vertical` / `diamond` / `noise` |  | 組み込みのルール（rule を書かないとき。wipe-left、circle-out、blinds、noise など） |
| vague | 整数（0〜255） | `64` | ルールの境目のぼかし（0〜255。大きいほど柔らかい） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @mask-off

画面の覆いを外す（明転）

終わるまで次に進まない。

```
@mask-off time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `0ms` | 外し終わるまでの時間。名前なしでも書ける（@mask-off 600ms） |
| method | `crossfade` / `fadeIn` / `fadeInLeft` / `fadeInRight` / `fadeInUp` / `fadeInDown` / `slideInLeft` / `slideInRight` / `slideInUp` / `slideInDown` / `puffIn` / `vanishIn` | `crossfade` | 覆いの外し方（@bg の method の消えていく向きの動き） |
| rule | 素材（images） |  | ルール画像（白黒）。暗いところから先に切り替わる。method より優先する |
| pattern | `wipe-left` / `wipe-right` / `wipe-up` / `wipe-down` / `circle-in` / `circle-out` / `blinds` / `blinds-vertical` / `diamond` / `noise` |  | 組み込みのルール（rule を書かないとき。wipe-left、circle-out、blinds、noise など） |
| vague | 整数（0〜255） | `64` | ルールの境目のぼかし（0〜255。大きいほど柔らかい） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @menu-button

メニューを開くボタンを表示、または非表示にする

```
@menu-button hide
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `show` / `hide` | 必須 | show / hide |

### @name

話者の名前欄に出す名前（表示名）を替える。@name-off で戻すまで続く。口パク、話していない人物を暗くする処理、吹き出し、ボイス、名前の色は、元の話者のものを使う。一行だけ替えるなら 話者{name 表示名}「…」と書く

```
@name ユイ as=？？？
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | 文字列 | 必須 | 話者の名前（本文の行の話者と同じ書き方） |
| as | 文字列 | 必須 | 名前欄に出す名前。(式) で、プレイヤーが入力した名前などの変数も書ける。変数は @name を実行した時の値を使う |

### @name-off

@name で替えた表示名を話者の名前に戻す

```
@name-off ユイ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | 文字列 |  | 話者の名前。省略するとすべて |

### @nvl

画面全体に文章を重ねて表示する NVL モードにする、またはメッセージウィンドウに戻す。切り替えると文字は消える。style= で liminalia.json の ui.nvlStyles の見た目にする

```
@nvl on style=letter
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `on` / `off` | 必須 | on（NVL モード）/ off（メッセージウィンドウ） |
| style | 文字列 |  | ui.nvlStyles にある見た目の名前。手紙や文書の場面に使う。省くと ui.nvl の見た目 |

### @open-screen

システム画面か作品の画面を開き、閉じるまで待つ

終わるまで次に進まない。

```
@open-screen save
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| screen（名前なし、1 番目） | 文字列 | 必須 | save（セーブ）/ load（ロード）/ log（バックログ）/ menu（メニュー）/ config（コンフィグ）/ extra（おまけ）/ items（持ち物）/ help（操作説明）/ flowchart（フローチャート）か、プラグインが system.defineScreen で登録した作品の画面の名前 |

### @open-url

ブラウザで URL を開く。開ける URL は http、https、mailto だけ。スマホのアプリでは端末のブラウザで開く

```
@open-url https://example.com/
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| url（名前なし、1 番目） | 文字列 | 必須 | 開く URL |

### @pause-bgm

BGM を一時停止する

```
@pause-bgm
```

### @pause-se

効果音を一時停止する

```
@pause-se channel=1
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| channel | 整数（0〜） |  | 止めるチャンネル。省略するとすべて |

### @peek

メッセージウィンドウを一時的に消し、クリックで元に戻す（本文は消さない）

終わるまで次に進まない。

```
@peek
```

### @plane

奥行きのある背景の絵を重ねる（遠くの空、山、手前の草など）。@camera で動かすと、奥のものほど小さく動く。同じ名前は置き換え、@bg で外れる

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@plane sky sky.png depth=0.9
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前（@plane-hide で外すため） |
| image（名前なし、2 番目） | 素材（backgrounds） | 必須 | 絵（backgrounds）。透明なところは後ろが見える |
| depth | 数値（-1〜1） | `0.5` | 奥行き。0 は立ち絵と同じに動き、1 に近いほど動かない。負の値は手前で、より大きく動く。奥のものほど後ろに重ねる |
| front | 真偽値 | `false` | 立ち絵より手前に置く |
| time | 時間 | `0ms` | 出るまでの時間 |
| wait | 真偽値 | `false` | 出終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @plane-hide

@plane で重ねた絵を外す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@plane-hide sky time=500ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 外す名前（省くとすべて） |
| time | 時間 | `0ms` | 消えるまでの時間 |
| wait | 真偽値 | `false` | 消え終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @presence

デスクトップ版で Steam に接続しているとき、プレイ中の状況を Steam のリッチプレゼンスに表示する。空の文字列を書くと表示を消す

```
@presence "第一章 星を待つ丘"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列（訳す） | 必須 | 表示するテキスト。Steamworks のリッチプレゼンスのローカライズに、"#Status" を "%status%" で用意しておく |

### @purchase

商品を買う（スマホ版のアプリ内課金、デスクトップ版の店の DLC など）。店の画面が閉じるまで待ち、買えたら system.purchases.<商品> が true になる

終わるまで次に進まない。

```
@purchase full
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| product（名前なし、1 番目） | 文字列 | 必須 | 商品の名前（liminalia.json の build.store.products のキー） |

### @quake

画面を揺らす

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@quake time=300ms count=3 horizontal=10
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `300ms` | 揺れの長さ |
| count | 整数（1〜） | `5` | 揺れる回数 |
| horizontal | 数値（0〜） | `0` | 横の揺れ幅（px） |
| vertical | 数値（0〜） | `10` | 縦の揺れ幅（px） |
| target | `screen` / `background` / `window` | `screen` | 揺らすもの（screen は背景と立ち絵と前景、background は背景だけ、window はメッセージウィンドウだけ） |
| wait | 真偽値 | `true` | 揺れ終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @quit

ゲームを終了する。iOS のアプリとブラウザはゲームの側から閉じられないので、閉じられないことを知らせてタイトル画面へ戻る

終わるまで次に進まない。

```
@quit ask=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| ask | 真偽値 | `true` | 終了する前に確認する |

### @replay-end

回想の再生をここで終えて、おまけへ戻る（回想の再生中でなければ何もしない）

```
@replay-end
```

### @replay-unlock

回想を解放し、おまけの回想で見られるようにする。再生はしない

```
@replay-unlock ending_a
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | 文字列 | 必須 | 回想の名前（liminalia.json の extra.replay の id） |

### @reset-camera

カメラを元に戻す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@reset-camera time=400ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `1s` | 戻すのにかける時間 |
| ease | 文字列 | `ease` | イージング |
| wait | 真偽値 | `true` | 戻り終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @restore-purchases

購入を復元する（機種変更したときなど）。持っている商品の system.purchases.<商品> が true になる

終わるまで次に進まない。

```
@restore-purchases
```

### @resume-bgm

一時停止した BGM を再開する

```
@resume-bgm
```

### @resume-se

一時停止した効果音を再開する

```
@resume-se channel=1
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| channel | 整数（0〜） |  | 再開するチャンネル。省略するとすべて |

### @rollback

@checkpoint で記録した状態に戻る

```
@rollback before_boss
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 戻る先の名前 |
| keep-variables | 真偽値 | `true` | ゲーム変数（game.）は今の値を残す |
| keep-bgm | 真偽値 | `false` | BGM は今鳴っているものを残す |

### @scene-change

場面転換。暗転し、立ち絵をすべて消して背景を切り替えてから明転する（@mask、@chara-hide-all、@bg、@mask-off をこの順に一つの命令で行う）。暗転したところで BGM を止めたり替えたりもできる

終わるまで次に進まない。

```
@scene-change street_night.jpg time=1500ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 素材（backgrounds。おまけの CG の画像なら解放する） |  | 背景画像。省くと背景はそのまま（立ち絵を消すだけ） |
| bg-color | 色 |  | 背景を単色にする（image の代わりに書く。@bg color= と同じ） |
| time | 時間 | `1s` | 暗転と明転のそれぞれにかける時間 |
| fade-out | 時間 |  | 暗転（画面を覆う）にかける時間。省くと time |
| fade-in | 時間 |  | 明転（覆いを外す）にかける時間。省くと time |
| hold | 時間 | `0ms` | 暗転したまま置く時間（背景を切り替えてから明転し始めるまで） |
| hide-chara | 真偽値 | `true` | 立ち絵を消す。false なら全員を残す（hide-who・hide-chara-at・hide-fade は使わない） |
| hide-who | キャラクター ID |  | 消すキャラクター。省くと全員を消し、指定したときはほかの立ち絵を残す |
| hide-chara-at | `covered` / `start` / `fade-in` / `end` | `covered` | 立ち絵を消し始めるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後 |
| hide-at | `covered` / `start` / `fade-in` / `end` |  | 旧名。hide-chara-at と同じ（両方は指定しない） |
| hide-fade | 時間 | `0ms` | 立ち絵を消す時間。暗転・明転の時間とは別 |
| bg-at | `covered` / `start` / `fade-in` / `end` | `covered` | 背景を切り替えるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後 |
| color | 色 | `#000000` | 暗転の色 |
| stop-bgm | 真偽値 | `false` | BGM を止める（タイミングは stop-bgm-at または bgm-at。既定は暗転した後） |
| stop-bgm-at | `covered` / `start` / `fade-in` / `end` |  | stop-bgm=true で BGM を止め始めるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後 |
| bgm | 素材（bgm） |  | 流す BGM（タイミングは bgm-at。既定は暗転した後）。今の BGM から替え、繰り返し流す。細かく決めるなら @bgm を別に書く |
| bgm-at | `covered` / `start` / `fade-in` / `end` | `covered` | bgm や stop-bgm を適用し始めるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後 |
| bgm-volume | 整数（0〜100） | `100` | bgm で流す BGM の音量（0〜100） |
| bgm-fade | 時間 | `0ms` | 止める BGM のフェードアウトと、流す BGM のフェードインにかける時間 |
| hide-window | 真偽値 | `true` | メッセージウィンドウを隠し、次の本文で再表示する。false なら表示したまま |
| hide-window-at | `covered` / `start` / `fade-in` / `end` | `start` | メッセージ枠と操作ボタンを隠すタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後。hide-window=false なら使わない |
| keep-mask | 真偽値 | `false` | 暗転したまま終える。true にすると明転せず暗転を残し、後ろに @particles などを挟んで @mask-off で明転できる（fade-in は使わない） |
| tone | 文字列 |  | 替えた背景が出ている間、立ち絵に掛ける色調（@bg の tone= と同じ）。省くと liminalia.json の ui.backgroundTones のもの |

### @se

効果音を鳴らす

```
@se breakage/glass_crack.mp3 pan=-60
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（se） | 必須 | 音声ファイル |
| channel | 整数（0〜） | `0` | 再生チャンネル。同じチャンネルの音は上書きされる |
| bus | `se` / `ambience` |  | 音量の系統。ambience は環境音 |
| volume | 整数（0〜100） | `100` | 音量（0〜100） |
| time | 時間 | `0ms` | フェードインにかける時間 |
| loop | 真偽値 | `false` | 繰り返す |
| pan | 整数（-100〜100） | `0` | 左右の定位（-100 で左、100 で右） |
| rate | 数値（0.1〜4） | `1` | 再生速度（1 で等速。音の高さも変わる） |
| caption | 文字列（訳す） |  | 字幕。コンフィグで効果音の字幕をオンにした人に出す。省くと liminalia.json の ui.captions.sounds のもの |
| filter | `none` / `muffled` / `phone` / `radio` / `hall` |  | 効果音に掛ける音のフィルター（muffled こもった音、phone 電話越し、radio 無線、hall 広間の響き。none は掛けない） |
| filter-strength | 整数（0〜100） | `100` | フィルターの強さ（0〜100。元の音と混ぜる） |
| filter-fade | 時間 | `0ms` | フィルターを掛けるのと外すのにかける時間（鳴っている同じ曲に掛け直すとき） |

### @se-volume

鳴っている効果音の音量を変える

```
@se-volume 50 channel=1
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| volume（名前なし、1 番目） | 整数（0〜100） | 必須 | 音量（0〜100） |
| channel | 整数（0〜） |  | 変えるチャンネル。省略するとすべて |
| time | 時間 | `0ms` | 変えるのにかける時間 |

### @shortcuts

キーとマウスのショートカット（セーブ、スキップ、メニューなど）を有効、または無効にする

```
@shortcuts off
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `on` / `off` | 必須 | on / off |

### @skip

スキップを開始、または停止する

```
@skip stop
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `start` / `stop` | 必須 | start / stop |

### @sleep-game

今の状態を記録して別のシーンへ移る。@awake-game を実行すると、このコマンドの次に戻る

```
@sleep-game extra#gallery
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| target（名前なし、1 番目） | ジャンプ先 | 必須 | ジャンプ先 |

### @stop

クリックでは進まない状態で止まる（ボタンや外部の操作を待つ）

```
@stop
```

### @stop-bgm

BGM を止める

```
@stop-bgm time=600ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `0ms` | フェードアウトにかける時間。名前なしでも書ける（@stop-bgm 600ms） |

### @stop-se

効果音を止める

```
@stop-se time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| channel | 整数（0〜） | `0` | 止めるチャンネル |
| time | 時間 | `0ms` | フェードアウトにかける時間。名前なしでも書ける（@stop-se 1s） |

### @stop-voice

鳴っているボイスを止める

```
@stop-voice
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `0ms` | フェードアウトにかける時間。名前なしでも書ける（@stop-voice 500ms） |

### @text-input

文字を入力してもらい、変数に入れる（決定するまで待つ）

終わるまで次に進まない。

```
@text-input game.name prompt="名前を入力してください" initial="ユイ" max=8 required=true
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| variable（名前なし、1 番目） | 変数 | 必須 | 入力した文字を入れる変数 |
| prompt | 文字列（訳す） |  | 入力欄の上に出す見出し（「名前を入力してください」など） |
| initial | 文字列（訳す） | `""` | 最初から入っている文字 |
| placeholder | 文字列（訳す） | `""` | 空のときに薄く表示する説明 |
| max | 整数（1〜） | `1000` | 入力できる文字数 |
| required | 真偽値 | `false` | 空のときと空白だけのときは決定できないようにする |
| mode | `text` / `number` / `password` | `text` | 入力の種類。number は数字のキーボードを出して数字だけを受け付け、password は打った文字を伏せる（暗証番号など） |
| pattern | 文字列 |  | 受け付ける形を正規表現で書く（[0-9]{4} など）。入力の全体が合わないあいだは決定できない |

### @text-sound

本文の文字を表示するときに音を鳴らす（話者ごとに変えられる）

```
@text-sound pop.wav who=ユイカ every=2
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（se） | 必須 | 鳴らす音（sound からのパス。短い音） |
| who | 文字列 |  | 話者の名前（本文の行の話者と同じ書き方）。省略すると、個別に設定していない話者と地の文のすべて |
| volume | 整数（0〜100） | `100` | 音量（0〜100） |
| every | 整数（1〜10） | `2` | 何文字ごとに鳴らすか |

### @text-sound-off

文字を表示するときの音を止める

```
@text-sound-off
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | 文字列 |  | 話者の名前。省略するとすべて |

### @text-speed

テキスト速度を変える

```
@text-speed 30ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| per-char（名前なし、1 番目） | 時間 | 必須 | 一文字あたりの時間 |

### @text-speed-reset

テキスト速度をコンフィグの値に戻す

```
@text-speed-reset
```

### @title-screen

プレイを終えてタイトル画面へ戻る（バッドエンドの後など）。ending にエンディングの種類を書くと、暗転して種類の文言（BAD END など）と title に書いた名前を出し、プレイヤーが押すのを待ってからタイトルへ戻る。このときは Studio のフローチャートにもエンディングとして出る

```
@title-screen ending=bad title="沈黙"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| ending | 文字列 |  | エンディングの種類。bad、normal、good、true、other（文言を持たず title だけを出す）と、liminalia.json の endingKinds で足した種類。画面に出す文言は種類で決まる（bad なら BAD END など） |
| title | 文字列（訳す） |  | このエンディングだけの名前（「沈黙」など）。種類の文言に添えて出す |
| text | 文字列（訳す） |  | 名前の下に出す終わりの表記（省くと「終」。英語で遊んでいれば The End） |
| card | 真偽値 | `true` | ending を書いたとき、エンディングの名前を出してからタイトルへ戻る。false ならすぐ戻る。作品全体で外すときは commandDefaults を使う |

### @tone

立ち絵の色調を変える（時間帯や回想に合わせる）。キャラクターを書かなければ、これから出すものも含めてすべての立ち絵の色調を変える。背景の色調（@bg の tone=）より優先する。none で戻し、背景に色調があればその色調になる

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@tone night time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| tone（名前なし、1 番目） | 文字列 | 必須 | 色調（sepia セピア / mono 白黒 / night 夜 / evening 夕方 / dark 暗く / plain 色を変えない（背景の色調も掛けない）/ none 戻す と、liminalia.json の ui.tones で決めたもの） |
| who | キャラクター ID |  | キャラクター ID（省くとすべての立ち絵。人物ごとに変えた色調も外す） |
| time | 時間 | `0ms` | 変わるまでの時間 |
| wait | 真偽値 | `false` | 変わり終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @vertical

本文を縦書き（右から左へ行が進む）にする、または横書きに戻す。切り替えると文字は消える。メッセージウィンドウと NVL モードに効く。既定は liminalia.json の ui.message.vertical

```
@vertical on
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `on` / `off` | 必須 | on（縦書き）/ off（横書き） |

### @voice

台詞のボイスを鳴らす。本文の行の前に書けば次の台詞で、本文の中に書けばその場で鳴らす

```
@voice yui/001.ogg
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（voice） | 必須 | 音声ファイル |
| volume | 整数（0〜100） | `100` | 音量（0〜100） |
| folder | `voice` / `se` | `voice` | 読み込むフォルダ（インポートしたプロジェクトで効果音のフォルダに置いたボイスなど） |
| caption | 文字列（訳す） |  | 字幕。本文に書いていない声（笑い声やため息、本文と違うことばなど）に付ける。コンフィグで効果音の字幕をオンにした人に出す |
| channel | 整数（1〜8） | `1` | ボイスのチャンネル。違うチャンネルのボイスは同時に鳴る（二人が同時に話す）。同じ台詞の前に話者の違う @voice を二つ書いても同時に鳴る |
| who | 文字列 |  | このボイスの話者（本文の行の話者と同じ書き方）。省くとその台詞の話者。口パクを動かすのと、名前欄に二人の名前を出すのに使う |
| filter | `none` / `muffled` / `phone` / `radio` / `hall` |  | このボイスに掛ける音のフィルター。省くと @voice-filter で掛けているもの（muffled こもった音、phone 電話越し、radio 無線、hall 広間の響き。none は掛けない） |
| filter-strength | 整数（0〜100） | `100` | フィルターの強さ（0〜100。元の音と混ぜる） |

### @voice-auto

話者の台詞ごとに、連番のボイスを自動で再生する。@voice を書いた台詞では @voice が優先される。pattern を書くと自動再生を設定し、書かなければ @voice-auto-off で止めた自動再生を番号を保ったまま再開する。who も省略すると、すべての話者を再開する

```
@voice-auto ユイ pattern="yui/{n:3}.ogg"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | 文字列 |  | 話者の名前（本文の行の話者と同じ書き方）。省略すると、設定してあるすべての話者を再開する |
| pattern | 文字列 |  | ファイル名のパターン。{n} が番号になる（{n:3} なら 3 桁にそろえる） |
| next | 整数（0〜） |  | 次に鳴らす番号。省くと、設定するときは 1、再開するときは止めたときの番号 |
| volume | 整数（0〜100） | `100` | 音量（0〜100）。設定するときだけ |
| folder | `voice` / `se` | `voice` | 読み込むフォルダ。設定するときだけ |
| start | 真偽値 | `true` | 設定してすぐ鳴らし始める。false なら設定だけして、@voice-auto で始める |

### @voice-auto-off

連番のボイスの自動再生を止める（番号は保ち、@voice-auto で再開できる）

```
@voice-auto-off ユイ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | 文字列 |  | 話者の名前。省略するとすべて |

### @voice-filter

ボイスに音のフィルターを掛け続ける（電話越し、無線、こもった声、広間の響き）。who を書くと話者ごとに掛け、none を書くと外す。鳴っているボイスにもすぐ掛かる

```
@voice-filter phone who=ミカ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| filter（名前なし、1 番目） | `none` / `muffled` / `phone` / `radio` / `hall` | 必須 | 掛けるフィルター（muffled こもった音、phone 電話越し、radio 無線、hall 広間の響き。none は掛けない） |
| filter-strength | 整数（0〜100） | `100` | フィルターの強さ（0〜100。元の音と混ぜる） |
| who | 文字列 |  | 話者の名前（本文の行の話者と同じ書き方）。省くとすべての話者 |
| time | 時間 | `0ms` | 鳴っているボイスにフィルターを掛けるときと外すときにかける時間 |

### @wait

指定した時間だけ待つ

終わるまで次に進まない。

```
@wait 1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time（名前なし、1 番目） | 時間 | 必須 | 待つ時間 |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @wait-bgm

BGM が鳴り終わるまで待つ（繰り返す BGM は待たない）

終わるまで次に進まない。

```
@wait-bgm
```

### @wait-click

本文を表示せずにクリックを待つ

```
@wait-click
```

### @wait-se

効果音が鳴り終わるまで待つ（繰り返す効果音は待たない）

終わるまで次に進まない。

```
@wait-se channel=0
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| channel | 整数（0〜） |  | 待つチャンネル。省略するとすべて |

### @wait-voice

ボイスが鳴り終わるまで待つ

終わるまで次に進まない。

```
@wait-voice
```

### @window

メッセージウィンドウを表示、または非表示にする

終わるまで次に進まない。

```
@window hide
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| mode（名前なし、1 番目） | `show` / `hide` | 必須 | show / hide |
| time | 時間 | `0ms` | 切り替えにかける時間 |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @window-image

メッセージウィンドウの背景の画像を替える。画像を省くと ui.message.image に戻す

```
@window-image frames/night.png
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 素材（images） |  | 背景の画像 |

### @window-title

ウィンドウ（タブ）のタイトルを変える

```
@window-title "第二章"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| title（名前なし、1 番目） | 文字列（訳す） | 必須 | タイトル |

### @choice の選択肢の行

選択肢の行の条件と見た目。`- 文 -> ジャンプ先` のあとに書く。

```
- 扉を調べる -> #door if=(game.has_key) image=button/door.png hover=button/door_on.png x=120 y=300
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| locked | 条件（式） |  | 真なら押せない状態で表示する（条件を満たしていない選択肢を、隠さずに見せる） |
| if | 条件（式） |  | 表示する条件。偽ならこの選択肢を表示しない（すべて偽なら選択肢を表示せずに止まる） |
| call | 真偽値 |  | ジャンプ先を呼び出し（@call）、@return でこの選択肢へ戻ってもう一度表示する（切り替えのボタンなど） |
| image | 素材（images） |  | ボタンの画像 |
| hover | 素材（images） |  | マウスオーバー時の画像 |
| x | 数値 |  | 左上の横位置（px） |
| y | 数値 |  | 左上の縦位置（px） |
| width | 数値（0〜） |  | 幅（px）。画像なら省略時は画像の大きさ |
| height | 数値（0〜） |  | 高さ（px） |
| cursor | 素材（images） |  | 上に乗せたときのマウスのカーソルの画像（調べる場所の虫眼鏡など。押す点は画像の真ん中） |
| tip | 文字列（訳す） |  | 上に乗せたときに出す短い説明（調べる場所の名前など） |

インポート元の .ks のタグ: `[glink]` `[link]` `[button]` `[clickable]`（`cond=` は `if=`）

### @choice の行

選択肢。選択肢の行を並べ、@end で閉じる。

```
@choice timeout=10s default=2
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| timeout | 時間 |  | 制限時間。過ぎたら default の選択肢を選ぶ（default を省くと、選ばずに @end の後へ進む）。残り時間をバーで見せる。メニューやセーブなどの画面を開いている間は減らない |
| default | 整数（1〜） |  | 時間切れのときに選ぶ選択肢を、上から何番目かで書く。表示されていない、または押せない選択肢なら、選ばずに @end の後へ進む |


## 標準のコマンド（@liminalia/std）

### @anim

名前かレイヤーで選んだものの位置、大きさ、不透明度、文字色をアニメーションさせる。終わりは @wait-anim で待てる

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@anim ユイカ left-by=200 opacity=128 time=800ms ease=easeOutQuad
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 動かす対象の名前（キャラクター ID、@image や @layer-text の name）。layer とどちらか一方だけ書く |
| layer | `fg0` / `fg1` / `fg2` |  | 動かすレイヤー（中のものすべて。fg0 は立ち絵も含む）。name とどちらか一方だけ書く |
| left | 数値 |  | 左端（px） |
| top | 数値 |  | 上端（px） |
| width | 数値 |  | 幅（px） |
| height | 数値 |  | 高さ（px） |
| left-by | 数値 |  | 左端を今の値から増減する（px） |
| top-by | 数値 |  | 上端を今の値から増減する（px） |
| width-by | 数値 |  | 幅を今の値から増減する（px） |
| height-by | 数値 |  | 高さを今の値から増減する（px） |
| opacity | 整数 |  | 不透明度（0〜255） |
| color | 色 |  | 文字の色（@layer-text の文字） |
| time | 時間 | `2s` | 動かすのにかける時間 |
| ease | 文字列 | `swing` | イージング（jQuery の easing 名） |
| wait | 真偽値 | `false` | 動き終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[anim]`

### @archive

図鑑の画面を開き、閉じるまで待つ。項目の名前を書くと、その項目を開いて出す

終わるまで次に進まない。

```
@archive red_eye
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | 文字列 |  | 最初に出す項目の名前（省くと一覧） |

### @archive-unlock

図鑑の項目か、その段を開く。条件の式（if）で開く項目なら書かなくてよい

```
@archive-unlock red_eye section=lens
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | 文字列 | 必須 | 項目の名前（data/archive.json の entries の id） |
| section | 文字列 |  | 段の名前（sections の id か番号）。省くと項目だけを開く |
| notify | 真偽値 | `true` | 開いたことを画面の端に知らせる |

### @bg-movie

動画を背景（背景画像の上、立ち絵の下）で再生する。再生中に次の動画を指定すると、今の動画が終わってから切り替わる

```
@bg-movie rain_loop.webm mute=true
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（video） | 必須 | 動画 |
| volume | 整数 | `100` | 音量（0〜100。コンフィグの BGM の音量と全体の音量を掛ける。ui.sound.movie で替えられる） |
| loop | 真偽値 | `true` | 繰り返す |
| mute | 真偽値 | `false` | ミュートする |
| time | 時間 | `300ms` | 表示にかける時間 |

インポート元の .ks のタグ: `[bgmovie]`

### @bg-place

背景を、位置と大きさを決めて切り替える（画面より大きい背景をあとで @anim で動かすときなど）

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@bg-place wide_street.jpg width=1920 height=720 time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 素材（backgrounds。おまけの CG の画像なら解放する） | 必須 | 背景画像 |
| left | 数値 | `0` | 左端（px） |
| top | 数値 | `0` | 上端（px） |
| width | 数値 |  | 幅（px）。省略時は画面の幅 |
| height | 数値 |  | 高さ（px）。省略時は画面の高さ |
| time | 時間 | `0ms` | 切り替えにかける時間 |
| method | `crossfade` / `fadeIn` / `fadeInLeft` / `fadeInRight` / `fadeInUp` / `fadeInDown` / `slideInLeft` / `slideInRight` / `slideInUp` / `slideInDown` / `puffIn` / `vanishIn` | `crossfade` | 切り替え方 |
| cross | 真偽値 | `false` | 新旧の背景を重ねて切り替える |
| wait | 真偽値 | `true` | 切り替え終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[bg2]`

### @blend

画面全体に色か画像を合成モードで重ねる（メッセージウィンドウの下）。@blend-off で消すまで残る

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@blend name=memory graphic=effects/vignette.png mode=normal time=500ms wait=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name | 文字列 |  | 名前（@blend-off で個別に消すのに使う） |
| graphic | 素材（images） |  | 重ねる画像（folder の中のパス。原寸で敷き詰める） |
| folder | `characters` / `images` / `backgrounds` | `images` | 素材のフォルダ |
| color | 色 |  | 重ねる色 |
| mode | `normal` / `multiply` / `screen` / `overlay` / `darken` / `lighten` / `color-dodge` / `color-burn` / `hard-light` / `soft-light` / `difference` / `exclusion` / `hue` / `saturation` / `color` / `luminosity` / `plus-lighter` | `multiply` | 合成モード（CSS の mix-blend-mode） |
| opacity | 整数 | `255` | 不透明度（0〜255） |
| time | 時間 | `500ms` | 表示にかける時間 |
| wait | 真偽値 | `true` | 表示し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[layermode]`

### @blend-movie

動画を画面全体に合成モードで重ねる（メッセージウィンドウの下）。@blend-off で消す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@blend-movie effects/dust.webm name=dust mode=screen
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（video） | 必須 | 動画 |
| name | 文字列 |  | 名前（@blend-off で個別に消すのに使う） |
| mode | `normal` / `multiply` / `screen` / `overlay` / `darken` / `lighten` / `color-dodge` / `color-burn` / `hard-light` / `soft-light` / `difference` / `exclusion` / `hue` / `saturation` / `color` / `luminosity` / `plus-lighter` | `multiply` | 合成モード（CSS の mix-blend-mode） |
| opacity | 整数 | `255` | 不透明度（0〜255） |
| volume | 整数 | `0` | 音量（0〜100。既定は無音。コンフィグの BGM の音量と全体の音量を掛ける） |
| loop | 真偽値 | `true` | 繰り返す（false なら再生し終えたら消える） |
| speed | 数値 | `1` | 再生の速さ（1 で等速） |
| fit | 真偽値 | `true` | 画面を覆う大きさに広げる（false なら高さを画面に合わせる） |
| left | 数値 |  | 左端（px） |
| top | 数値 |  | 上端（px） |
| width | 数値 |  | 幅（px） |
| height | 数値 |  | 高さ（px） |
| time | 時間 | `500ms` | 表示にかける時間 |
| wait | 真偽値 | `false` | 表示し終わるまで（loop=false なら再生し終わるまで）次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[layermode_movie]`

### @blend-off

@blend で重ねたものを消す。name を省くとすべて消す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@blend-off name=memory time=400ms wait=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name | 文字列 |  | 消す名前（省略時はすべて） |
| time | 時間 | `500ms` | 消すのにかける時間 |
| wait | 真偽値 | `true` | 消し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[free_layermode]`

### @blink

瞼の瞬き（上下から閉じ、少しのあいだ閉じたままにしてから開く）。目を覚ます・気を失うなどの見た目の演出

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@blink count=2 close=90ms hold=80ms open=220ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| count | 整数 | `1` | 回数 |
| close | 時間 | `140ms` | 閉じる時間 |
| hold | 時間 | `160ms` | 閉じている時間 |
| open | 時間 | `300ms` | 開く時間 |
| gap | 時間 | `260ms` | 次の瞬きまでのあいだ |
| soft | 整数 | `0` | 瞼の縁のぼかし（px） |
| color | 色 | `#000000` | 瞼の色 |
| layer | `fx` / `overlay` | `overlay` | 置く層（fx はメッセージ枠の下、overlay はメッセージ枠も覆う） |
| wait | 真偽値 | `true` | 開き終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @burst

衝撃のギザギザ（爆発の吹き出しの形）を弾けるように出して消す。text= で擬音（ドン、バン）を載せられる

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@burst x=900 y=260 text=ドン！ size=300
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| x | 数値 |  | 中心の横の位置（px。省くと画面の中央） |
| y | 数値 |  | 中心の縦の位置（px。省くと画面の中央） |
| size | 数値 | `360` | 大きさ（px） |
| spikes | 整数 | `14` | とげの数 |
| color | 色 | `#ffffff` | 塗りの色 |
| edge | 色 | `#000000` | 縁の色 |
| text | 文字列（訳す） |  | 載せる擬音（ドン、バン など） |
| text-color | 色 | `#000000` | 擬音の色 |
| rotate | 数値 | `-8` | 傾き（度） |
| time | 時間 | `500ms` | 出しておく時間（弾けてから消え始めるまで） |
| layer | `fx` / `overlay` | `overlay` | 置く層（fx はメッセージ枠の下、overlay はメッセージ枠も覆う） |
| wait | 真偽値 | `false` | 消えるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chapter-card

章の扉として、番号、題、副題を画面いっぱいに出し、しばらく置いて消す。省いたものは今の章（liminalia.json の chapters）から出す。leave=mask なら暗転を残す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@chapter-card leave=mask
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| number | 文字列（訳す） |  | 章の番号の表記（第一章、EPISODE 01 など）。省くと今の章の number |
| title | 文字列（訳す） |  | 題。省くと今の章の title |
| subtitle | 文字列（訳す） |  | 副題や英題。省くと今の章の subtitle |
| image | 素材（backgrounds。おまけの CG の画像なら解放する） |  | 後ろに敷く絵（省くとテーマの地の色。CG なら解放する） |
| time | 時間 | `2500ms` | 出しておく時間（出し終えてから消し始めるまで） |
| fade | 時間 | `800ms` | 出す時間と消す時間 |
| leave | `none` / `mask` | `none` | 終わったあと（mask は黒で覆ったまま次へ進み、次の @mask-off で開く。none は元の画面に戻す） |
| wait | 真偽値 | `true` | 消し終わるまで次に進まない（false なら待たず、暗転も残さない） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chapter-end

章末の演出として、章の番号と題に終わりの表記を添えて出し、暗転して終える。省いたものは今の章から出す。既定で暗転を残し、次の @mask-off で開く

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@chapter-end
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| number | 文字列（訳す） |  | 章の番号の表記（第一章、EPISODE 01 など）。省くと今の章の number |
| title | 文字列（訳す） |  | 題。省くと今の章の title |
| subtitle | 文字列（訳す） |  | 副題や英題。省くと今の章の subtitle |
| image | 素材（backgrounds。おまけの CG の画像なら解放する） |  | 後ろに敷く絵（省くとテーマの地の色。CG なら解放する） |
| text | 文字列（訳す） |  | 終わりの表記（省くと「完」。英語で遊んでいれば End） |
| time | 時間 | `3s` | 出しておく時間 |
| fade | 時間 | `1s` | 出す時間と消す時間 |
| leave | `none` / `mask` | `mask` | 終わったあと（mask は黒で覆ったまま次へ進み、次の @mask-off で開く。none は元の画面に戻す） |
| wait | 真偽値 | `true` | 終わるまで次に進まない（false なら待たず、暗転も残さない） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chara-act

立ち絵に芝居の所作をさせる（うなずく、首を振る、びくっとする、跳ねる、ため息、一礼などの反応、一歩踏み込む・引く・かがむなどの残る姿勢、震え・息づかいの繰り返し）。台詞の途中（{@chara-act …}）でも使える

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@chara-act ユイ nod
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID（出ている立ち絵を動かす） |
| act（名前なし、2 番目） | `nod` / `nod-deep` / `head-shake` / `flinch` / `hop` / `tremble` / `sigh` / `stagger` / `bow` / `tilt` / `step-in` / `step-back` / `slide-left` / `slide-right` / `crouch` / `shiver` / `breathe` | 必須 | 所作の種類。反応: nod（うなずく）、nod-deep（深くうなずく）、head-shake（首を振る）、flinch（びくっとする）、hop（跳ねる）、tremble（震える）、sigh（ため息）、stagger（よろめく）、bow（一礼）、tilt（かしげる）。残る姿勢: step-in（踏み込む）、step-back（引く）、slide-left（左へ寄る）、slide-right（右へ寄る）、crouch（かがむ）。繰り返し: shiver（震え続ける）、breathe（息づかい） |
| strength | 数値 | `1` | 動きの大きさの倍率（1 が標準、0.5 で控えめ、1.5 で大きめ） |
| time | 時間 |  | 1 回の動きにかける時間（省くと所作ごとの標準の時間） |
| count | 整数 | `1` | 反応を繰り返す回数（nod や hop を 2 回続けるときなど。姿勢と繰り返しでは使わない） |
| wait | 真偽値 | `false` | 動き終わるまで次に進まない（shiver・breathe では待たない） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chara-act-off

@chara-act で付けた姿勢や繰り返す所作を元に戻す（人物を省くとすべての立ち絵）

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@chara-act-off ユイ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID |  | キャラクター ID（省くとすべての立ち絵） |
| only | `all` / `pose` / `loop` | `all` | 戻す対象（pose は姿勢だけ、loop は繰り返す所作だけ、all はすべて） |
| time | 時間 | `260ms` | 姿勢を元に戻す時間 |
| wait | 真偽値 | `false` | 姿勢が戻り終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @chara-move

表示中の立ち絵の位置と大きさを変える（次に @chara するまで）

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@chara-move ユイカ time=260ms anim=true left=362 top=39 width=544 height=967 ease=easeOutQuad wait=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID |
| time | 時間 | `600ms` | 動かすのにかける時間 |
| anim | 真偽値 | `false` | 滑らかに動かす（false なら一度消えて現れる） |
| left | 数値 |  | 左端（px） |
| top | 数値 |  | 上端（px） |
| width | 数値 |  | 幅（px） |
| height | 数値 |  | 高さ（px） |
| ease | 文字列 | `swing` | イージング（jQuery の easing 名） |
| wait | 真偽値 | `true` | 動き終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[chara_move]`

### @chara-shake

立ち絵を揺らす（TyranoBuilder のキャラクター揺らし）。終わりを待たない

```
@chara-shake ユイカ count=1 swing=20
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID |
| direction | `x` / `y` | `y` | 揺らす向き |
| count | 整数 | `5` | 回数 |
| swing | 数値 | 必須 | 振れ幅（px） |
| time | 時間 | `500ms` | 一回にかける時間 |

インポート元の .ks のタグ: `[tb_chara_shake]`

### @chat

チャットに吹き出しを追加し、クリックを待つ（バックログにも残す）

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@chat ユイ text="いまどこ？"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| speaker（名前なし、1 番目） | 文字列（名前。訳す） | 必須 | 話者 |
| text | 文字列（訳す） | `` | テキスト |
| image | 素材（images） |  | 画像（スタンプや写真） |
| wait | 真偽値 | `true` | クリックを待つ |

### @chat-close

チャットアプリ風の画面を閉じる

```
@chat-close
```

### @chat-open

チャットアプリ風の画面を開く。@chat で吹き出しを追加し、@chat-close で閉じる。ui.chat.dialogue の作品では舞台いっぱいに開き、ふだんの台詞も同じ列に積む

```
@chat-open ユイ me=ソウ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| title（名前なし、1 番目） | 文字列（訳す） | `` | 画面の上に表示する名前（相手の名前やグループ名など）。省略時は ui.chat.title |
| me | 文字列（名前。訳す） | `` | 自分の名前（この話者の吹き出しを右に表示する）。省略時は ui.chat.me |
| clear | 真偽値 | `true` | 前の吹き出しを消して開く |

### @cutin

枠付きの画像を差し込み、しばらく置いて引く（手がかり・持ち物・顔のアップなど）。stay=true なら @cutin-hide まで残し、セーブにも残る

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@cutin props/key.png from=left time=1.5s rotate=-3
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 素材（images） | 必須 | 差し込む画像 |
| x | 数値 |  | 中心の横の位置（px。省くと画面の中央） |
| y | 数値 |  | 中心の縦の位置（px。省くと画面の中央） |
| width | 数値 |  | 画像の幅（px。省くと画像の大きさ。height だけなら縦横比から） |
| height | 数値 |  | 画像の高さ（px） |
| max-width | 数値 |  | 大きさの上限の幅（px。枠と余白を含む。width と height を省いたとき、画像を縦横比のまま縮めて収める） |
| max-height | 数値 |  | 大きさの上限の高さ（px。枠と余白を含む） |
| padding | 整数 | `0` | 画像と枠のあいだの余白（px。枠の色で埋まる） |
| frame | 色 | `#ffffff` | 枠の色 |
| border | 整数 | `8` | 枠の太さ（px。0 で枠なし） |
| from | `right` / `left` / `top` / `bottom` / `none` | `right` | 差し込む向き（none はその場で浮かび上がる） |
| rotate | 数値 | `0` | 傾き（度） |
| in | 時間 | `250ms` | 差し込む時間 |
| time | 時間 | `1.2s` | 置いておく時間（stay=true では使わない） |
| out | 時間 | `250ms` | 引く時間（stay=true では @cutin-hide の既定） |
| stay | 真偽値 | `false` | 差し込んだまま残す（@cutin-hide で引く。セーブに残り、ロードで出し直す） |
| name | 文字列 |  | 名前（stay=true のとき、@cutin-hide で引くのに使う。同じ名前で出し直すと前のものと入れ替わる） |
| layer | `images` / `fx` / `hud` / `overlay` |  | 置く層（images はカメラの内側の前景、fx は画面効果の層でメッセージ枠の下、hud はメッセージ枠の上で暗転の下、overlay はメッセージ枠と暗転の上）。省くと、stay=true は hud（暗転しきっている間と章の扉の間は隠れる）、そうでなければ overlay |
| hide-window | 真偽値 | `false` | 出しているあいだメッセージ枠を隠す（stay=true では差し込むあいだだけ） |
| wait | 真偽値 | `true` | 引き終わるまで次に進まない（stay=true では差し込み終わるまで） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @cutin-hide

@cutin stay=true で残したカットインを引く（名前を省くとすべて）

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@cutin-hide key time=300ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 引く名前（@cutin の name。省くとすべて） |
| time | 時間 |  | 引く時間。省くと出したときの out |
| hide-window | 真偽値 | `false` | 引くあいだメッセージ枠を隠す |
| wait | 真偽値 | `true` | 引き終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @effect

画面効果をかける（wave 揺らぎ / glitch 映像の乱れ / chromatic 色ずれ / noise 粒子 / vignette 周辺を暗く / scanlines 走査線 / radial-blur 回転のぼかし / zoom-blur ズームのぼかし / mosaic モザイク / ripple 波紋 / shader 作品のシェーダー）。@effect-off で解除する

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@effect zoom-blur strength=20 x=50 y=40
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| type（名前なし、1 番目） | `wave` / `glitch` / `chromatic` / `noise` / `vignette` / `scanlines` / `radial-blur` / `zoom-blur` / `mosaic` / `ripple` / `shader` | 必須 | 種類（wave 揺らぎ / glitch 映像の乱れ / chromatic 色ずれ / noise 粒子 / vignette 周辺を暗く / scanlines 走査線 / radial-blur 回転のぼかし / zoom-blur ズームのぼかし / mosaic モザイク / ripple 波紋 / shader 作品のシェーダー） |
| name | 文字列 |  | 名前（@effect-off で個別に解除するのに使う。同じ名前は置き換える）。省略時は種類の名前 |
| layer | `screen` / `base` / `fg0` / `fg1` / `fg2` | `screen` | かける場所（noise、vignette、scanlines は画面全体だけ。screen は画面全体） |
| strength | 数値 |  | 強さ（wave、glitch、chromatic、mosaic、ripple は px、noise、vignette、scanlines、zoom-blur は %、radial-blur は回す角度。shader はシェーダーの u_strength。省略時は種類ごとの既定） |
| speed | 数値 | `1` | 動きの速さの倍率（0 で止める） |
| color | 色 |  | 色（vignette と scanlines。省略時は黒） |
| x | 数値 | `50` | 中心の横の位置（radial-blur、zoom-blur、ripple、shader。左端からの %） |
| y | 数値 | `50` | 中心の縦の位置（左上からの %） |
| file | 素材（others） |  | 作品のシェーダー（shader。GLSL ES 1.0 のフラグメントシェーダー） |
| values | 文字列 |  | シェーダーに渡す値（「glow=0.5 tint=0.2」。uniform float で受け取る） |
| mask | 文字列 |  | かける範囲。"radial x y 幅 高さ" か "radial x y 幅 高さ ぼかし" で書く。x・y は楕円の中心、幅と高さは楕円の大きさ、ぼかしは縁をぼかす長さで、どれも px。radial-out にすると楕円の外側にかける。省くと全体。wave、glitch、chromatic は範囲を決められず全体にかかる |
| fade | 時間 | `0ms` | かけ始めるときに、強さを 0 から上げていく時間 |
| time | 時間 |  | この時間だけかけたら外れる（一回きりの演出。状態に残さない）。省くと @effect-off まで |
| wait | 真偽値 | `false` | fade= か time= のとき、かけ終わるまで（time= なら外れるまで）次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @effect-off

@effect でかけた画面効果を解除する

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@effect-off glitch fade=500ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 解除する名前（省略するとすべて） |
| fade | 時間 | `0ms` | 外すときに、強さを 0 まで下げていく時間 |
| wait | 真偽値 | `false` | 外し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @emote

立ち絵に漫符を付ける（汗、怒り、驚き、疑問、ハート、きらめき、音符、作品の画像）。立ち絵と一緒に動き、表情を替えても残り、立ち絵を消すと消える。time= ならその時間だけ出して消す

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@emote ユイ sweat at=head-right
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID | 必須 | キャラクター ID（出ている立ち絵に付ける） |
| type（名前なし、2 番目） | `sweat` / `anger` / `surprise` / `question` / `heart` / `sparkle` / `music` / `image` | 必須 | 漫符の種類（sweat 汗、anger 怒り、surprise 驚き、question 疑問、heart ハート、sparkle きらめき、music 音符、image は image= の画像） |
| at | `auto` / `head` / `head-left` / `head-right` / `face` | `auto` | 置き場所（head は頭の上、head-left と head-right は頭の横、face は顔。auto は種類ごとの決まった所。左右は画面から見た向き） |
| x | 数値 | `0` | 置き場所からの横のずれ（px） |
| y | 数値 | `0` | 置き場所からの縦のずれ（px） |
| size | 数値 |  | 大きさ（px。省くと頭の大きさから決める） |
| color | 色 |  | 色（省くと種類ごとの色） |
| image | 素材（images） |  | 作品の画像（type=image のとき） |
| time | 時間 |  | この時間だけ出して消す（一回きりの演出。状態に残さない）。省くと @emote-off か立ち絵を消すまで |
| wait | 真偽値 | `false` | time= のとき、消えるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @emote-off

@emote で付けた漫符を外す（人物を省くとすべて）

```
@emote-off ユイ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| who（名前なし、1 番目） | キャラクター ID |  | キャラクター ID（省くとすべての立ち絵） |

### @filter

レイヤーに CSS のフィルタをかける（前のフィルタは置き換える）。@filter-off で解除するまで残る

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@filter grayscale=100 time=600ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| layer | `all` / `base` / `fg0` / `fg1` / `fg2` | `all` | かけるレイヤー（all は base と fg0〜fg2 のそれぞれ） |
| grayscale | 数値 |  | 白黒（%） |
| sepia | 数値 |  | セピア（%） |
| saturate | 数値 |  | 彩度（%） |
| hue | 数値 |  | 色相の回転（度） |
| invert | 数値 |  | 色の反転（%） |
| opacity | 数値 |  | 不透明度（%） |
| brightness | 数値 |  | 明るさ（%） |
| contrast | 数値 |  | コントラスト（%） |
| blur | 数値 |  | ぼかし（px） |
| mask | 文字列 |  | かける範囲。"radial x y 幅 高さ" か "radial x y 幅 高さ ぼかし" で書く。x・y は楕円の中心、幅と高さは楕円の大きさ、ぼかしは縁をぼかす長さで、どれも px。radial-out にすると楕円の外側にかける。省くと全体。範囲を決めると、その範囲の中で、base は背景に、fg0 は背景と立ち絵に、fg1・fg2・all は前景まですべてにかかる |
| time | 時間 | `0ms` | 前のフィルタから切り替えるのにかける時間 |
| wait | 真偽値 | `false` | 切り替え終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[filter]` `[tb_filter_grayscale]` `[tb_filter_sepia]` `[tb_filter_invert]` `[tb_filter_opacity]` `[tb_filter_blur]`

### @filter-off

@filter でかけたフィルタを解除する

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@filter-off time=600ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| layer | `all` / `base` / `fg0` / `fg1` / `fg2` | `all` | 解除するレイヤー（all はすべて） |
| time | 時間 | `0ms` | 外すのにかける時間 |
| wait | 真偽値 | `false` | 外し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[free_filter]` `[tb_free_filter]`

### @flash

反転のコマ（白・黒・色の一瞬のコマか、画面の色の反転）を挟む。「光の点滅」を「控えめ」にしていれば、点滅させずに薄い幕を一度かける

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@flash invert count=2 time=50ms hitstop=120ms zoom=1.03
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| type（名前なし、1 番目） | `white` / `black` / `color` / `invert` | `white` | コマの種類（white 白・black 黒・color は color の色・invert は画面の色を反転） |
| color | 色 | `#ffffff` | 色（type=color のとき） |
| count | 整数 | `1` | 回数 |
| time | 時間 | `60ms` | 一コマを出しておく時間 |
| gap | 時間 | `60ms` | コマとコマのあいだ |
| fade | 時間 | `120ms` | 最後のコマが消えるまでの時間 |
| hitstop | 時間 | `0ms` | ヒットストップ（コマを出したところで画面の動きを止めておく時間。止めるのは立ち絵の揺れ、アニメーション、画面効果） |
| zoom | 数値 | `1` | ヒットストップのあいだ画面を寄せる倍率（1 で寄せない。1.03 くらいが目安） |
| layer | `fx` / `overlay` | `overlay` | 置く層（fx はメッセージ枠の下、overlay はメッセージ枠も覆う） |
| wait | 真偽値 | `true` | 終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @flipbook

連番の画像をコマ送りで流す（斬撃・爆発・光の筋など）。コマごとの時間は time か durations、data で書ける。流し終えたら消える

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@flipbook effects/slash/slash_{nn}.png frames=8 durations=32,28,28,32,42,52,66,90 blend=screen
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| image（名前なし、1 番目） | 文字列 |  | 連番の画像のパス（folder の中。{n} がコマの番号、{nn} は 2 桁、{nnn} は 3 桁で、1 から数える）。data を書けば省ける |
| folder | `images` / `characters` / `backgrounds` | `images` | 画像のフォルダ |
| frames | 整数 |  | コマの数（image に {n} があるとき） |
| time | 時間 | `80ms` | 一コマの時間（durations が無いとき） |
| durations | 文字列 |  | コマごとの時間（ミリ秒をカンマで並べる。「32,28,28,32」。足りないコマは最後の値） |
| data | 文字列 |  | コマの並びを書いたデータ（data フォルダの JSON の名前と鍵。「flipbooks#slash」。中身は { image, frames, durations, folder }） |
| loop | 整数 | `1` | 流す回数（0 なら @flipbook-off で止めるまで繰り返す。そのときは待たない） |
| name | 文字列 |  | 名前（loop=0 のとき、@flipbook-off で止めるのに使う。同じ名前で流し直すと前のものを止める） |
| speed | 数値 | `1` | 速さの倍率 |
| layer | `images` / `fx` / `overlay` | `fx` | 置く層（images はカメラの内側の前景、fx は画面効果の層でメッセージ枠の下、overlay はメッセージ枠の上） |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| width | 数値 |  | 幅（px。省くと画面の幅） |
| height | 数値 |  | 高さ（px。省くと画面の高さ） |
| opacity | 数値 | `1` | 不透明度（0〜1） |
| blend | 文字列 | `normal` | 重ね方（CSS の mix-blend-mode） |
| reflect | 真偽値 | `false` | 左右に反転する |
| wait | 真偽値 | `true` | 流し終えるまで次に進まない（loop=0 では待たない） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @flipbook-off

@flipbook loop=0 で繰り返しているコマ送りを止める（名前を省くとすべて）

```
@flipbook-off rain time=300ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 止める名前（@flipbook の name。省略するとすべて） |
| time | 時間 | `0ms` | 消えるまでの時間 |

### @free-image

レイヤーに置いたものをすべて消す（name を書けばその名前の画像だけ）。base なら背景を消す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@free-image fg1 name=map time=500ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| layer（名前なし、1 番目） | `base` / `fg0` / `fg1` / `fg2` | 必須 | 消すレイヤー（base / fg0〜fg2） |
| name | 文字列 |  | この名前（@image の name）の画像だけを消す。省くとレイヤーのものをすべて |
| time | 時間 | `0ms` | 消すのにかける時間 |
| wait | 真偽値 | `true` | 消し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[freeimage]` `[freelayer]` `[tb_image_hide]` `[tb_clear_images]` `[tb_ptext_hide]`

### @freeze

今の画面（背景、立ち絵、前景）を静止させて表示したまま、その下で組み替えられるようにする。@transition で切り替える

```
@freeze
```

インポート元の .ks のタグ: `[backlay]`

### @html

JS なしの HTML（カード・表・押して飛ぶボタンなど）を前景レイヤーに置く。@html の行と @end の行のあいだに HTML を書く。@html-hide で消すまで残る

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@html notice x=100 y=80 width=600 time=300ms wait=true
<div class="card">今日は {= game.day} 日目</div>
<button data-jump="#market">市場へ</button>
@end
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 名前（@html-hide で消すときや、@anim で動かすときに使う。同じ名前の @html は置き換える） |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| width | 数値 |  | 幅（px）。省略時は中身の幅 |
| height | 数値 |  | 高さ（px）。省略時は中身の高さ |
| layer | `fg0` / `fg1` / `fg2` | `fg2` | 置くレイヤー（fg0〜fg2） |
| time | 時間 | `0ms` | 表示にかける時間 |
| wait | 真偽値 | `false` | 押して飛ぶ要素（data-jump）が押されるまで次に進まず、押されたらそこへ飛ぶ（選択肢と同じ） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @html-hide

@html で置いた HTML を消す（名前を省くと @html で置いたものをすべて）

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@html-hide notice time=300ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 消す @html の名前。省くとすべて |
| time | 時間 | `0ms` | 消すのにかける時間 |
| wait | 真偽値 | `true` | 消し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @hud-button

遊んでいるあいだ出したままにするボタンを置く。押すと call= の場面を呼び、戻ったら読んでいたページ（選択肢を出していれば選択肢）を出し直す。@hud-button-off で外すまで残り、セーブにも残る

```
@hud-button notebook image=ui/notebook.png x=1180 y=20 call=#open_notebook key=n show-if=(game.has_notebook)
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前（@hud-button-off、@hud-text-off で外すのに使う。同じ名前で書き直すと置き換える） |
| call | ジャンプ先 | 必須 | 押したときに呼ぶ場面（#ラベル、ファイル#ラベル）。@return か次のラベルで戻る |
| image | 素材（images） |  | ボタンの画像（省くと label の文字のボタン） |
| hover | 素材（images） |  | マウスを載せたときの画像 |
| label | 文字列（訳す） |  | ボタンの文字（image を省いたとき。読み上げにも使う） |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| width | 数値 |  | 幅（px。省くと画像か文字の大きさ） |
| height | 数値 |  | 高さ（px） |
| key | 文字列 |  | 押すキー（m、F1 など。英字の大文字と小文字は同じ）。遊んでいる最中と選択肢を出している間に効き、ほかの操作の既定のキーより先に効く |
| show-if | 条件（式） |  | 出す条件（式）。偽のあいだは出さない。変数が変わるたびに見直す |

### @hud-button-off

@hud-button で置いたボタンを外す（名前を省くとすべて）

```
@hud-button-off notebook
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 外す名前（省くとすべて） |

### @hud-text

遊んでいるあいだ出したままにする文字を置く。{= 式} で変数の値を埋め、変数が変わるたびに描き直す（日付、場所、好感度など）。@hud-text-off で外すまで残り、セーブにも残る

```
@hud-text day text="{= game.day} 日目" x=40 y=24 size=28
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前（@hud-button-off、@hud-text-off で外すのに使う。同じ名前で書き直すと置き換える） |
| text | 文字列（訳す） | 必須 | 出す文字（{= 式} で変数の値を埋める。"{= game.day} 日目" など） |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| width | 数値 |  | 幅（px。align で揃える幅。省くと文字の幅） |
| size | 数値 |  | 文字の大きさ（px。省くとメッセージ枠の文字と同じ） |
| color | 色 |  | 文字の色（省くとメッセージ枠の文字と同じ） |
| align | `left` / `center` / `right` | `left` | 揃え（width を書いたとき） |
| show-if | 条件（式） |  | 出す条件（式）。偽のあいだは出さない。変数が変わるたびに見直す |

### @hud-text-off

@hud-text で置いた文字を外す（名前を省くとすべて）

```
@hud-text-off day
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 外す名前（省くとすべて） |

### @image

前景レイヤーに画像を置く（図版など）。@free-image で消すまで残る

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@image maps/town.png folder=image zindex=9 time=500ms width=1280 height=720
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（characters） | 必須 | 画像（folder の中のパス） |
| layer | `fg0` / `fg1` / `fg2` | `fg1` | 置くレイヤー（fg0〜fg2。fg0 は立ち絵の層で、zindex と @chara の z が同じ順序の中に入る） |
| folder | `characters` / `images` / `backgrounds` | `characters` | 素材のフォルダ |
| name | 文字列 |  | 名前（@free-image name= でこの画像だけを消すときに使う） |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| width | 数値 |  | 幅（px）。省略時は画像の大きさ |
| height | 数値 |  | 高さ（px）。省略時は画像の大きさ |
| sx | 数値 |  | 切り出す範囲の左端（px。一枚の絵に並べた素材の一部だけを出す） |
| sy | 数値 |  | 切り出す範囲の上端（px） |
| sw | 数値 |  | 切り出す範囲の幅（px。書くと sx・sy・sh とあわせて切り出す） |
| sh | 数値 |  | 切り出す範囲の高さ（px） |
| zindex | 整数 | `1` | レイヤーの中での重なり順 |
| time | 時間 | `0ms` | 表示にかける時間 |
| wait | 真偽値 | `true` | 表示し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |
| flip | 真偽値 | `false` | 左右反転 |
| depth | `front` / `back` | `front` | レイヤーの中で前に追加するか後ろに追加するか |
| alt | 文字列（訳す） |  | 絵の説明（画面には出さず、スクリーンリーダーとテキスト読み上げに次の本文と一緒に渡す） |

インポート元の .ks のタグ: `[image]` `[tb_image_show]`

### @investigate

調べる場所。背景の上の場所を選ばせ、その場面を呼ぶ（場面は次のラベルで @return なしに戻る）。必須の場所を調べ終えたら done へ進む。視点の顔の札、初めて入る視点の場面、二度目からの場面（temp.first_visit）、調べ足りないまま終える飛び先も書ける。場所は data/investigation.json

終わるまで次に進まない。

```
@investigate room
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | investigation.json の places の名前 | 必須 | 調べる場所の名前（data/investigation.json の places の名前） |
| view | 文字列 |  | 最初の視点（views の id）。省くと views の最初の視点。場面から戻ったときは、最後に見ていた視点 |
| opening | 真偽値 | `true` | 初めて入ったときに扉の題（opening）を出す |

### @investigate-reset

調べる場所の調べた印と、入った視点の印を消す（もう一度はじめから調べさせる）。完了のフラグは消さない

```
@investigate-reset room
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | investigation.json の places の名前 | 必須 | 調べる場所の名前 |

### @kanim

@keyframe で定義したアニメーションで、名前かレイヤーで選んだものを動かす（変形や CSS のプロパティ）

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@kanim ユイカ keyframe=sway time=600ms count=2
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 動かす対象の名前（キャラクター ID、@image や @layer-text の name）。layer とどちらか一方だけ書く |
| layer | `fg0` / `fg1` / `fg2` |  | 動かすレイヤー（中のものすべて。fg0 は立ち絵も含む）。name とどちらか一方だけ書く |
| keyframe | 文字列 | 必須 | @keyframe の名前 |
| time | 時間 | `1s` | 1 回のアニメーションにかける時間 |
| easing | 文字列 | `ease` | キーフレームの間のイージング（CSS の timing-function か jQuery の easing 名） |
| count | 整数 | `1` | 繰り返す回数 |
| loop | 真偽値 | `false` | 止めるまで繰り返す（count は使わない。@stop-kanim で止める） |
| delay | 時間 | `0ms` | 動き始めるまでの時間 |
| direction | `normal` / `reverse` / `alternate` / `alternate-reverse` | `normal` | 向き（CSS の animation-direction） |
| keep | 真偽値 | `true` | 動き終わったあと最後の状態のままにする（false なら元の状態に戻る） |
| reset | 真偽値 | `false` | 前の @kanim の変形を消してから動かす（false なら前の状態から続ける） |
| wait | 真偽値 | `false` | 動き終わるまで次に進まない（loop=true では待たない） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[kanim]` `[xanim]`

### @keyframe

@kanim で使うアニメーションに名前を付けて定義する。キーフレームは「割合% 項目=値 …」を ; で区切って一行に並べる

```
@keyframe sway frames="0% rotate=0; 50% rotate=8 x=12; 100% rotate=0"
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | アニメーションの名前 |
| frames | 文字列 | 必須 | キーフレーム（例: "0% x=0 ease=easeOutQuad; 50% x=40 rotate=15deg opacity=0.5; 100% x=0"）。変形は x、y（px）、scale、scale-x、scale-y、rotate、rotate-x、rotate-y、rotate-z、skew、skew-x、skew-y、perspective、区間ごとのイージングは ease（または easing）、ほかは CSS のプロパティ |

インポート元の .ks のタグ: `[keyframe]` `[frame]` `[endkeyframe]`

### @layer

前景レイヤーの表示、不透明度、位置を変える。メッセージウィンドウの表示、非表示は @window で書く

```
@layer fg2 visible=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| layer（名前なし、1 番目） | `fg0` / `fg1` / `fg2` / `message1` | 必須 | レイヤー（fg0〜fg2。message1 は吹き出し用の 2 つ目のメッセージウィンドウで、Liminalia にはないので何もしない） |
| visible | 真偽値 |  | 表示するか（省略時は変えない） |
| opacity | 整数 |  | 不透明度（0〜255。省略時は変えない） |
| left | 数値 |  | 横へのずれ（px。省略時は変えない） |
| top | 数値 |  | 縦へのずれ（px。省略時は変えない） |

インポート元の .ks のタグ: `[layopt]`

### @layer-camera

一つのレイヤーだけをズーム、移動、回転させる（画面全体は @camera）

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@layer-camera base zoom=1.2 x=80 time=2s wait=false
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| layer（名前なし、1 番目） | `base` / `fg0` / `fg1` / `fg2` | 必須 | 動かすレイヤー（base / fg0〜fg2） |
| zoom | 数値 |  | 倍率（1 で等倍） |
| x | 数値 |  | カメラの横位置（px）。正で右へ動き、レイヤーの中身は左へ流れる |
| y | 数値 |  | カメラの縦位置（px）。正で下へ動き、レイヤーの中身は上へ流れる |
| rotate | 数値 |  | 回転の角度（度） |
| from-zoom | 数値 |  | 開始時の倍率。省略時は現在の値 |
| from-x | 数値 |  | 開始時の横位置 |
| from-y | 数値 |  | 開始時の縦位置 |
| from-rotate | 数値 |  | 開始時の回転の角度 |
| time | 時間 | `1s` | 動きにかける時間 |
| ease | 文字列 | `ease` | イージング（ease / easeOutSine など） |
| wait | 真偽値 | `true` | 動き終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[camera]`

### @layer-text

前景レイヤーに文字を置く（章題や場所の表示など）。@free-image で消すまで残る

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@layer-text "第一章　雨の駅" x=80 y=300 size=48 name=chapter time=600ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列（訳す） | 必須 | 文字 |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| layer | `fg0` / `fg1` / `fg2` | `fg0` | 置くレイヤー（fg0〜fg2） |
| name | 文字列 |  | 名前（@anim で動かすときや、@layer-text overwrite=true で書き換えるときに使う） |
| size | 数値 | `26` | 文字サイズ（px） |
| color | 色 | `#ffffff` | 文字の色 |
| face | 文字列 |  | フォント（CSS の font-family） |
| bold | 真偽値 | `false` | 太字 |
| italic | 真偽値 | `false` | 斜体 |
| align | `left` / `center` / `right` | `left` | 文字揃え（width を書いたとき） |
| width | 数値 |  | 幅（px）。省略時は文字の長さ |
| vertical | 真偽値 | `false` | 縦書き |
| edge | 色 |  | 縁取りの色 |
| edge-width | 数値 | `1` | 縁取りの太さ（px） |
| shadow | 色 |  | 影の色 |
| time | 時間 | `0ms` | 表示にかける時間 |
| wait | 真偽値 | `true` | 表示し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |
| overwrite | 真偽値 | `false` | 同じ name の文字があれば、新しく置かずに文字、位置、色、大きさを書き換える |

インポート元の .ks のタグ: `[ptext]` `[tb_ptext_show]`

### @light

画面上に光源を置く

```
@light lamp x=280 y=350 radius=230 color=#f5c087
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前。同じ名前を指定すると置き換える |
| x | 数値 | 必須 | 左からの位置（px） |
| y | 数値 | 必須 | 上からの位置（px） |
| radius | 数値 | `180` | 光が届く半径（px） |
| color | 色 |  | 光の色。省略すると光が当たる場所だけを明るくする |
| opacity | 整数 | `100` | 光の強さ（0〜100） |

### @lighting

画面の明かりの外を暗くする

```
@lighting 75
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| darkness（名前なし、1 番目） | 整数 | 必須 | 明かりの外の暗さ（0〜100） |

### @lighting-off

明かり、影、反射を解除する

```
@lighting-off lamp
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 解除する名前。省略すると暗さも含めてすべて解除する |

### @map-choice

地図で行き先を選ばせる。地点を押すと説明の欄に名前、絵、説明を出し、「ここに決める」で選ぶ。選んだ地点の id を result の変数に入れ、地点の飛び先へ飛ぶ（無ければ次の行へ）。地図は data/investigation.json の maps

終わるまで次に進まない。

```
@map-choice town result=temp.where
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| id（名前なし、1 番目） | investigation.json の maps の名前 | 必須 | 地図の名前（data/investigation.json の maps の名前） |
| result | 変数 |  | 選んだ地点の id を入れる変数（temp.where など） |

### @motion-text

文字を一文字ずつアニメーションを付けて表示し、しばらく表示してから一文字ずつ消す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@motion-text "そして、朝が来た" x=200 y=320 size=40 in=fadeInUp time=1500ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列（訳す） | 必須 | 文字 |
| x | 数値 | `0` | 左端（px） |
| y | 数値 | `0` | 上端（px） |
| layer | `fg0` / `fg1` / `fg2` | `fg0` | 置くレイヤー（fg0〜fg2） |
| name | 文字列 |  | 名前（@anim で動かすときや、@layer-text overwrite=true で書き換えるときに使う） |
| size | 数値 | `26` | 文字サイズ（px） |
| color | 色 | `#ffffff` | 文字の色 |
| face | 文字列 |  | フォント（CSS の font-family） |
| bold | 真偽値 | `false` | 太字 |
| italic | 真偽値 | `false` | 斜体 |
| align | `left` / `center` / `right` | `left` | 文字揃え（width を書いたとき） |
| width | 数値 |  | 幅（px）。省略時は文字の長さ |
| vertical | 真偽値 | `false` | 縦書き |
| edge | 色 |  | 縁取りの色 |
| edge-width | 数値 | `1` | 縁取りの太さ（px） |
| shadow | 色 |  | 影の色 |
| time | 時間 | `2s` | 表示し終わってから消し始めるまでの時間 |
| stay | 真偽値 | `false` | 消さずに残す（@free-image で消すまで残る） |
| in | `fadeIn` / `fadeInLeft` / `fadeInRight` / `fadeInUp` / `fadeInDown` / `slideInLeft` / `slideInRight` / `slideInUp` / `slideInDown` / `puffIn` / `vanishIn` | `fadeIn` | 表示するときの効果 |
| in-delay | 時間 | `50ms` | 一文字ごとにずらす時間（in-scale を掛ける） |
| in-scale | 数値 | `1.5` | in-delay に掛ける倍率 |
| in-sync | 真偽値 | `false` | すべての文字を同時に表示する |
| in-shuffle | 真偽値 | `false` | 表示する順をばらばらにする |
| in-reverse | 真偽値 | `false` | 後ろの文字から表示する |
| out | `fadeOut` / `fadeOutLeft` / `fadeOutRight` / `fadeOutUp` / `fadeOutDown` / `slideOutLeft` / `slideOutRight` / `slideOutUp` / `slideOutDown` / `puffOut` / `vanishOut` | `fadeOut` | 消すときの効果 |
| out-delay | 時間 | `50ms` | 一文字ごとにずらす時間（1.5 倍する） |
| out-sync | 真偽値 | `false` | すべての文字を同時に消す |
| out-shuffle | 真偽値 | `false` | 消す順をばらばらにする |
| out-reverse | 真偽値 | `false` | 後ろの文字から消す |
| wait | 真偽値 | `true` | 消し終わるまで（stay=true なら表示し終わるまで）次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[mtext]`

### @movie

動画を全画面で再生し、終わるまで待つ

終わるまで次に進まない。

```
@movie opening.mp4 skip=true subtitles=opening.vtt
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file（名前なし、1 番目） | 素材（video） | 必須 | 動画 |
| volume | 整数 | `100` | 音量（0〜100。コンフィグの BGM の音量と全体の音量を掛ける。ui.sound.movie で替えられる） |
| skip | 真偽値 | `false` | クリック（決定キー、タップ）とスキップで飛ばせる。false にした動画はスキップ中も流す |
| skip-seen | 真偽値 | `true` | 一度最後まで見た動画は、skip=false でもクリックとスキップで飛ばせる（既読と同じ考え。作品全体で外すなら commandDefaults の movie に false を書く） |
| mute | 真偽値 | `false` | ミュートする |
| time | 時間 | `0ms` | フェードインにかける時間 |
| menu | 真偽値 | `false` | 再生中もクイックメニューを表示する |
| subtitles | 素材（video） |  | 字幕（WebVTT の .vtt。歌詞や訳など。動画の下に重ねて出す） |

インポート元の .ks のタグ: `[movie]`

### @notify

通知を出す（右上に積み上げる。同じ文が出ていれば一つにまとめ、全画面の演出の間は出すのを待つ）。終わりを待たない。when=scene-break なら場面の切れ目まで待って出す

```
@notify 手帳に新しい頁が加わった kind=success when=scene-break
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| text（名前なし、1 番目） | 文字列 | 必須 | 通知の文 |
| kind | 文字列 | `info` | 種類（見た目を分ける。info・success・warning・error か、作品の CSS で決めた名前） |
| title | 文字列 |  | 見出し |
| time | 時間 | `3s` | 出しておく時間 |
| delay | 時間 | `0ms` | 出すまでの時間 |
| se | 素材（se） |  | 出すときに鳴らす効果音 |
| max | 整数 | `3` | 同時に積む上限（超えたら古いものから下げる） |
| key | 文字列 |  | 重なりを一つにする鍵（省くと文。同じ鍵の通知は出し直して時間を延ばす） |
| when | `now` / `scene-break` | `now` | 出す時機。now はすぐ出す。scene-break は場面の切れ目（@scene-change、別の背景の @bg、@mask、@jump と選択肢でほかのファイルへ移る）を過ぎたあと、次の本文か選択肢の前に出す。出すのを待っている間にセーブとロードをしても消えない |

### @particles

雨、雪、桜、光の粒、ちりを降らせる（画像を降らせることもできる）。@particles-off で止める

```
@particles snow wind=20 layer=front
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| preset（名前なし、1 番目） | `rain` / `snow` / `sakura` / `sparkle` / `dust` | 必須 | 種類（rain 雨 / snow 雪 / sakura 桜 / sparkle 光の粒 / dust ちり） |
| name | 文字列 |  | 名前（@particles-off で個別に止めるのに使う。同じ名前は置き換える）。省略時は種類の名前 |
| image | 素材（images） |  | 降らせる画像（省略時は種類ごとの形） |
| count | 整数 |  | 数（省略時は種類ごとの既定） |
| speed | 数値 | `1` | 速さの倍率 |
| wind | 数値 |  | 横風（px/秒。正で右へ流れる。省略時は種類ごとの既定） |
| size | 数値 | `1` | 大きさの倍率 |
| color | 色 |  | 色（省略時は種類ごとの既定） |
| opacity | 整数 | `100` | 不透明度（0〜100） |
| layer | `back` / `front` / `fx` | `fx` | 置く場所（back 背景と立ち絵の間 / front 立ち絵の前 / fx 画面全体） |
| time | 時間 | `500ms` | フェードインにかける時間 |

### @particles-off

パーティクルを止める

```
@particles-off snow time=2s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 止める名前（省略するとすべて） |
| time | 時間 | `500ms` | 消えるまでの時間 |

### @quake-decay

メッセージウィンドウも含めた画面全体を、だんだん弱まるように揺らす

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@quake-decay time=800ms vertical=40
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `1s` | 揺れの長さ |
| horizontal | 数値 | `0` | 横の揺れ幅（px。揺れ始め） |
| vertical | 数値 | `200` | 縦の揺れ幅（px。揺れ始め） |
| fill-edges | 真偽値 | `true` | 揺れて空いた画面の端を背景の複製で埋める |
| wait | 真偽値 | `true` | 揺れ終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[quake2]`

### @reflection

指定した範囲に立ち絵を反転して映す

```
@reflection pond x=200 y=470 width=800 height=210
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前。同じ名前を指定すると置き換える |
| x | 数値 | 必須 | 左からの位置（px） |
| y | 数値 | 必須 | 上からの位置（px） |
| axis | `horizontal` / `vertical` | `horizontal` | 反射面の向き。horizontal は水面、vertical は縦の鏡 |
| width | 数値 | 必須 | 反射する範囲の幅（px） |
| height | 数値 | 必須 | 反射する範囲の高さ（px） |
| opacity | 整数 | `45` | 反射の不透明度（0〜100） |

### @reset-layer-camera

@layer-camera で動かしたレイヤーを元に戻す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@reset-layer-camera base time=400ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| layer（名前なし、1 番目） | `base` / `fg0` / `fg1` / `fg2` | 必須 | 動かすレイヤー（base / fg0〜fg2） |
| time | 時間 | `1s` | 戻すのにかける時間 |
| ease | 文字列 | `ease` | イージング |
| wait | 真偽値 | `true` | 戻り終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[reset_camera]`

### @shadow

接地する影を置く

```
@shadow chair x=640 y=560 width=190 height=48
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 名前。同じ名前を指定すると置き換える |
| x | 数値 | 必須 | 左からの位置（px） |
| y | 数値 | 必須 | 上からの位置（px） |
| width | 数値 | `160` | 影の幅（px） |
| height | 数値 | `48` | 影の高さ（px） |
| opacity | 整数 | `45` | 影の濃さ（0〜100） |

### @speedlines

集中線（中心へ向かう線）か流線（一方向へ流れる線）をしばらく出す。勢い、驚き、走る、迫る場面に使う

終わるのを待たずに次に進む（`wait=true` で終わるまで待つ）。

```
@speedlines focus x=640 y=300 time=700ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| type（名前なし、1 番目） | `focus` / `flow` | `focus` | 線の種類（focus は中心へ向かう集中線、flow は一方向へ流れる流線） |
| dir | `left` / `right` / `up` / `down` | `left` | 流線の流れる向き（flow のとき） |
| x | 数値 |  | 集中線の中心の横の位置（px。省くと画面の中央） |
| y | 数値 |  | 集中線の中心の縦の位置（px。省くと画面の中央） |
| inner | 数値 | `0.35` | 集中線の真ん中の、線の無い所の大きさ（画面の小さいほうの辺に対する割合。0〜0.9） |
| density | 数値 | `0.5` | 線の多さ（0〜1） |
| color | 色 | `#000000` | 線の色 |
| opacity | 数値 | `0.8` | 不透明度（0〜1） |
| time | 時間 | `800ms` | 出しておく時間（出入りを含む） |
| layer | `fx` / `overlay` | `fx` | 置く層（fx はメッセージ枠の下、overlay はメッセージ枠も覆う） |
| wait | 真偽値 | `false` | 消えるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @staff-roll

スタッフロール（下から上へ流れる文字）を出し、流し終えるまで待つ。@staff-roll の行と @end の行のあいだに中身を書くか、file= で data の JSON を指す

終わるまで次に進まない。

```
@staff-roll time=90s bg=#000000
# シナリオ
ユイ

# 音楽
レン
@end
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| file | 文字列 |  | 中身の JSON（data フォルダからのパス。拡張子を省くと .json。文字列の配列で、@end までの中身と同じ書き方）。書けば @end は要らない |
| time | 時間 | `60s` | 流し終えるまでの時間 |
| bg | 色 |  | 後ろに敷く色（#000000cc などで透かせる。省くと敷かない） |
| fade | 時間 | `1s` | 出し始めと流し終えたあとのフェードにかける時間 |
| leave | `none` / `mask` | `none` | 終わったあと（mask は黒で覆ったまま次へ進み、次の @mask-off で開く。none は元の画面に戻す） |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

### @stop-anim

@anim のアニメーションをその場で止める（止めた位置のまま残る）

終わるまで次に進まない。

```
@stop-anim ユイカ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 | 必須 | 止める対象の名前 |

インポート元の .ks のタグ: `[stopanim]`

### @stop-bg-movie

@bg-movie の動画を消す

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@stop-bg-movie time=1s
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `300ms` | 消すのにかける時間。名前なしでも書ける（@stop-bg-movie 1s） |
| wait | 真偽値 | `true` | 消し終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[stop_bgmovie]`

### @stop-kanim

@kanim のアニメーションを止める。途中なら最後の状態にする

```
@stop-kanim ユイカ
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| name（名前なし、1 番目） | 文字列 |  | 止める対象の名前（キャラクター ID、@image や @layer-text の name）。layer とどちらか一方だけ書く |
| layer | `fg0` / `fg1` / `fg2` |  | 止めるレイヤー（中のものすべて。fg0 は立ち絵も含む）。name とどちらか一方だけ書く |
| reset | 真偽値 | `true` | @kanim で変えた変形も消して元の状態に戻す |

インポート元の .ks のタグ: `[stop_kanim]` `[stop_xanim]`

### @transition

@freeze で止めた画面から、組み替えたあとの画面へ切り替える

終わるまで次に進まない（`wait=false` で待たずに進む）。

```
@transition method=fadeInLeft time=800ms
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| method | `crossfade` / `fadeIn` / `fadeInLeft` / `fadeInRight` / `fadeInUp` / `fadeInDown` / `slideInLeft` / `slideInRight` / `slideInUp` / `slideInDown` / `puffIn` / `vanishIn` | `crossfade` | 切り替え方（@bg の method と同じ動き） |
| time | 時間 | `1500ms` | 切り替えにかける時間 |
| rule | 素材（images） |  | ルール画像（白黒）。暗いところから先に切り替わる。method より優先する |
| pattern | `wipe-left` / `wipe-right` / `wipe-up` / `wipe-down` / `circle-in` / `circle-out` / `blinds` / `blinds-vertical` / `diamond` / `noise` |  | 組み込みのルール（rule を書かないとき。wipe-left、circle-out、blinds、noise など） |
| vague | 整数（0〜255） | `64` | ルールの境目のぼかし（0〜255。大きいほど柔らかい） |
| wait | 真偽値 | `true` | 切り替え終わるまで次に進まない |
| skip | 真偽値 | `true` | クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる） |

インポート元の .ks のタグ: `[trans]`

### @vibrate

端末を振動させる。対象はスマホのアプリと、Vibration API に対応したブラウザ（iOS のアプリは触覚）で、つないでいるゲームパッドも振動させる。対応しなければ何もしない。終わりを待たない

```
@vibrate time=200ms count=3
```

| パラメータ | 型 | 既定値 | 説明 |
|---|---|---|---|
| time | 時間 | `500ms` | 一回の振動の長さ |
| count | 整数 | `1` | 回数（振動と同じ長さの休みを挟む） |

インポート元の .ks のタグ: `[vibrate]`

### @vibrate-stop

端末の振動を止める

```
@vibrate-stop
```

インポート元の .ks のタグ: `[vibrate_stop]`

### @wait-anim

@anim、@kanim（ループを除く）、@quake-decay のアニメーションがすべて終わるまで待つ

終わるまで次に進まない。

```
@wait-anim
```

インポート元の .ks のタグ: `[wa]`

### @wait-bg-movie

@bg-movie の動画の繰り返しをやめ、最後まで再生し終わるのを待つ

終わるまで次に進まない。

```
@wait-bg-movie
```

インポート元の .ks のタグ: `[wait_bgmovie]`

### @wait-camera

@camera と @layer-camera の動きが終わるまで待つ

終わるまで次に進まない。

```
@wait-camera
```

インポート元の .ks のタグ: `[wait_camera]`

### @wait-transition

@transition の切り替えが終わるまで待つ

終わるまで次に進まない。

```
@wait-transition
```

インポート元の .ks のタグ: `[wt]`

### インポートしない .ks のタグ

| タグ | 理由 |
|---|---|
| `[bgcamera]` | 端末のカメラの映像を背景にする機能は扱いません（カメラの許可が要り、画面が端末に依存するため） |
| `[stop_bgcamera]` | 端末のカメラの映像を背景にする機能（[bgcamera]）は扱いません |
| `[qr_config]` | カメラで QR コードを読む機能（[bgcamera]）は扱いません |
| `[qr_define]` | カメラで QR コードを読んで飛ぶ機能（[bgcamera]）は扱いません。分岐は @choice などで書いてください |


## 式の関数

このほかに、作品の `@function 名前(引数, …) = 式` で作った関数を呼べる（[format.md](design/format.md) の「式の関数（`@function`）」）。

| 書き方 | 説明 |
|---|---|
| `random()`<br>`random(n)` | 引数なしは 0 以上 1 未満の数、n を渡すと 0 以上 n 未満の整数 |
| `randint(a, b)` | a 以上 b 以下の整数 |
| `pick(配列)` | 配列から一つ選ぶ（空なら null） |
| `shuffle(配列)` | 並びを混ぜた新しい配列 |
| `floor(x)` | 切り捨て |
| `ceil(x)` | 切り上げ |
| `round(x)`<br>`round(x, 桁)` | 四捨五入。桁を渡すと小数第何位までにする |
| `min(a, b, …)` | いちばん小さい数 |
| `max(a, b, …)` | いちばん大きい数 |
| `abs(x)` | 絶対値 |
| `clamp(x, 下限, 上限)` | 下限と上限のあいだに収める |
| `sum(配列)` | 数の合計 |
| `len(文字列か配列)` | 文字列の文字数、配列の長さ |
| `includes(文字列か配列, 値)` | 値を含むか |
| `index(文字列か配列, 値)` | 値が最初に出てくる位置（無ければ -1） |
| `slice(文字列か配列, 始め)`<br>`slice(文字列か配列, 始め, 終わり)` | 一部を取り出す（終わりの位置は含まない。省くと最後まで。負の数は後ろから数える） |
| `replace(文字列, 探す文字列, 置き換える文字列)` | すべて置き換える |
| `upper(文字列)` | 英字を大文字に |
| `lower(文字列)` | 英字を小文字に |
| `trim(文字列)` | 前後の空白を取る |
| `split(文字列, 区切り)` | 区切りで分けた配列 |
| `join(配列)`<br>`join(配列, 区切り)` | 区切りでつないだ文字列（区切りを省くと空） |
| `pad(値, 桁)`<br>`pad(値, 桁, 埋める文字)` | 前を埋めて桁をそろえる（埋める文字を省くと 0） |
| `str(値)` | 文字列にする |
| `num(値)` | 数にする（数として読めなければ null） |
| `push(配列, 値)` | 末尾に足した新しい配列 |
| `remove(配列, 値)` | その値を除いた新しい配列 |
| `sort(配列)` | 並べ替えた新しい配列（数は小さい順、文字列は辞書の順） |
| `reverse(配列)` | 逆にした新しい配列 |
| `unique(配列)` | 重なりを除いた新しい配列 |
| `keys(オブジェクト)` | 名前の配列 |
| `has(オブジェクト, 名前)` | その名前があるか |
| `version_before(バージョン, "1.1.0")` | バージョンが比較対象より前か（1.9.0 は 1.10.0 より前、1.1.0-beta は 1.1.0 より前。空文字はどのバージョンよりも前）。アップデートでセーブデータを移行するときに save.version と比べる |
| `year()` | 今の年（遊んでいる端末の時計） |
| `month()` | 今の月（1〜12） |
| `day()` | 今日の日（1〜31） |
| `hour()` | 今の時（0〜23） |
| `minute()` | 今の分（0〜59） |
| `weekday()` | 今日の曜日（0 が日曜、6 が土曜） |
| `now()` | 今の時刻（1970 年からのミリ秒） |
| `item("名前")` | 持ち物の数（liminalia.json の items の名前。持っていなければ 0） |
| `visits("#ラベル")`<br>`visits("ファイル#ラベル")`<br>`visits("ファイル")` | このプレイでそのラベル（ファイルだけならファイルの先頭）に入った回数。入った行の中では 1 から数える（はじめて入ったときは 1）。セーブに入る |
| `read("#ラベル")`<br>`read("ファイル#ラベル")`<br>`read("ファイル")` | どのプレイでも、そのラベル（ファイルだけならファイルの先頭）に一度でも入ったか（既読。全セーブ共通） |
| `chosen("選択肢の文")` | このプレイでその文の選択肢を選んだか（ルビは親文字で書く。訳ではなく原文）。セーブに入る |
| `lang()` | 遊んでいる言語（liminalia.json の languages の一つ。ja、en など） |
| `platform()` | 遊んでいる機種。pc（パソコン）か mobile（スマホ、タブレット） |
| `app()` | アプリ（デスクトップ版、スマホ版）で遊んでいるか。ブラウザなら false |
| `replaying()` | おまけの回想を再生しているか |
| `chapter()` | 今のシナリオファイルの章（liminalia.json の chapters の id。どの章にも入らなければ空） |
| `endings()`<br>`endings("bad")` | どのプレイでも、見たエンディングの数（全セーブ共通）。種類（bad など）を渡すとその種類だけ。同じエンディングは何度見ても一つ。今のプレイのエンディングは、プレイを終える命令（@title-screen）を動かしたときに数える |
