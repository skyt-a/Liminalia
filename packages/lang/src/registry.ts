import { PLAY_COMMANDS, soundFilterParam } from "./registry-play.ts";
import { CHOICE_EN, CORE_COMMANDS_EN, SHARED_PARAMS_EN, withCommandEnglish, withEnglish } from "./registry-en.ts";
import { ATMOSPHERE_PRESETS } from "./atmosphere.ts";
import { BUILTIN_TONES } from "./tone.ts";
import { SPRITE_FOCUS_MODES } from "./ui.ts";

/** @camera や @reset-camera の ease パラメータで指定できるイージング名一覧（@liminalia/web の EASINGS と同順）。 */
export const CAMERA_EASINGS = ["ease", "linear", "easeInSine", "easeOutSine", "easeInOutSine", "easeInQuad", "easeOutQuad", "easeInOutQuad", "easeInCubic", "easeOutCubic", "easeInOutCubic"] as const;

/**
 * シナリオコマンドの仕様定義。構文チェック、入力補完、リファレンス生成、ランタイム実行のすべてがこの定義を参照する。
 * プロジェクト固有のカスタムコマンド（章タイトル演出など）は、プラグインから同じ形式で追加できる（@liminalia/sdk）。
 */

export type ParamType =
  /**
   * 文字列パラメータ。
   * - suggest: Studio で選択候補として提示する値一覧（候補以外の自由入力も可）。
   * - translate: 多言語翻訳の対象種別。"text" は表示テキスト（翻訳ファイルの lines に出力され実行時に翻訳）、"name" は話者・対象名（speakers に出力され各コマンド実装側で翻訳）。
   * - data: プロジェクトデータ内のキー参照（file は paths.data 配下の JSON ファイル名、path はオブジェクトまたは配列へのドット区切りパスで、配列の場合は要素の id）。プラグイン側の検証で存在チェックを行い、Studio が補完候補を提示する（@liminalia/sdk の t.dataKey）。
   * - tone: 色調プリセット名（組み込みおよび liminalia.json の ui.tones）。Studio の補完候補にプロジェクト定義の ui.tones も追加される。
   * - nvlStyle: NVL スタイル名（liminalia.json の ui.nvlStyles）。構文チェックで定義の有無を検証する。
   */
  | { kind: "string"; suggest?: readonly string[]; translate?: "text" | "name"; data?: { file: string; path: string }; tone?: true; nvlStyle?: true }
  | { kind: "number"; min?: number; max?: number }
  | { kind: "int"; min?: number; max?: number }
  | { kind: "bool" }
  | { kind: "duration" }
  | { kind: "color" }
  | { kind: "enum"; values: readonly string[] }
  /**
   * アセットのファイルパス。folder はプロジェクト内の探索対象ディレクトリ。
   * cg が true の場合、liminalia.json の extra.cg または extra.cgAuto 配下の画像であれば表示時に自動で CG 解放される（@cg-unlock 不要）。
   */
  | { kind: "asset"; folder: string; cg?: boolean }
  /**
   * キャストに登録されたキャラクター名。
   * shown が true の場合、現在表示中の立ち絵を対象とするパラメータ（退場、移動、揺れ、フォーカスなど）であることを示し、
   * Studio の入力補完でその行の表示中キャラクターを優先表示する（他のキャストも候補に残り、構文チェックや実行時の挙動には影響しない）。
   */
  | { kind: "cast"; shown?: true }
  /** 同一コマンドの cast 型パラメータで指定されたキャラクターが持つ立ち絵セット名。 */
  | { kind: "appearance" }
  /** 同一コマンドのキャラクターおよび立ち絵セット（appearance パラメータ省略時はデフォルトの立ち絵セット）に含まれる差分名。 */
  | { kind: "variant" }
  /** 同一コマンドの立ち絵差分で使える立ち位置（レイアウト枠の positions 名）または "auto"。 */
  | { kind: "position" }
  /** ジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）。構文チェックで対象ファイルとラベルの存在を検証する。 */
  | { kind: "target" }
  /** 代入先の変数パス（`game.x` / `system.x` / `temp.x`）。コマンドの実行結果を受け取るパラメータで使用する。 */
  | { kind: "variable" }
  /** 条件式。必ず括弧付きの式 `(…)` で記述し、実行時に真偽値を評価する（@if と同様）。 */
  | { kind: "condition" };

export interface ParamSpec {
  type: ParamType;
  required?: boolean;
  /** デフォルト値。.lim シナリオ上のリテラル表記で記述する（例: "300ms", "true"）。 */
  default?: string;
  /** 指定されたパラメータがすべて記述されている場合に無効となる排他パラメータ（同時指定はエラーにして記法を一意に保つ）。 */
  redundantWith?: readonly string[];
  /** 必須パラメータだが、列挙されたいずれかのパラメータが指定されていれば省略できる（@bg の image と color のような択一指定用）。 */
  requiredUnless?: readonly string[];
  /**
   * 指定された名前の真偽値パラメータが有効な場合、デフォルト値と同じ値を明示しても意味を持つことを示す（省略時はプロジェクト設定のデフォルト値も考慮）。
   * パラメータの記述有無自体で挙動が変わるコマンド（@layer-text で overwrite 指定時に x=0 を明示する場合など）に使用し、
   * デフォルト値との重複診断（same-as-default）およびエクスポート時のデフォルト値省略比較（commandKey）の対象外にする。
   */
  significantIf?: string;
  /**
   * default がプロジェクト設定（liminalia.json の commandDefaults）で上書きされている場合は true。
   * standardDefault にはコマンド仕様本来のデフォルト値を保持する（元々デフォルト値がない場合は undefined）。applyCommandDefaults が設定する。
   */
  projectDefault?: true;
  standardDefault?: string;
  doc: string;
  /** 英語の説明文（未設定時は doc にフォールバック）。組み込みコマンドは registry-en.ts の定義から付与される。 */
  docEn?: string;
}

export interface CommandSpec {
  name: string;
  summary: string;
  /** 英語の概要文（未設定時は summary にフォールバック）。組み込みコマンドは registry-en.ts の定義から付与される。 */
  summaryEn?: string;
  /** 名前なしの位置指定パラメータ名リスト（記述順）。ここに含まれるパラメータは key=value 形式では記述できない。 */
  positional: readonly string[];
  /**
   * 位置指定パラメータを埋めた後に続く単一の名前なし値を受け取るパラメータ名（key=value 形式でも記述可）。
   * @mask 600ms の time など対象を取らないコマンドの時間指定に使われ、args.ts の normalizeBooleanArgs で名前付きに正規化される。
   */
  bare?: string;
  params: Readonly<Record<string, ParamSpec>>;
  example: string;
  /** 英語の使用例（キャラクター名や表示テキストを英語化したもの。未設定時は example にフォールバック）。組み込みコマンドは registry-en.ts から付与される。 */
  exampleEn?: string;
  /** @define で定義されたマクロかどうか（マクロ引数には target 型がないため、ジャンプ先も文字列として受け取る）。 */
  macro?: boolean;
  /** 本体内で @content を使用するブロックマクロかどうか（呼び出し時は @with でブロック内容を渡す）。 */
  block?: boolean;
  /**
   * 演出完了を待機してから次の行へ進むかどうか。wait パラメータが明示されていればその値が優先され、
   * wait パラメータを持つコマンドではそのデフォルト値と一致させる（省略時は待機しない）。
   * Studio の演出タイムライン表示とリファレンス生成で使用し、ランタイム実装との一致は runtime のテストで検証する。
   */
  waits?: boolean;
  /**
   * このコマンドでプレイが終了するかどうか（タイトル画面への遷移やゲーム終了など、後続の行へ進まないコマンド）。
   * Studio のストーリーマップでは、このコマンドで終わるシーンを終端として扱い、次のシーンへのエッジを引かない。
   */
  ends?: boolean;
  /** Studio のパーツパネル上のカテゴリ名（プラグイン追加コマンド用。組み込みコマンドは command-meta.ts で定義）。 */
  category?: string;
  /** 目的別検索用のキーワード一覧（プラグイン追加コマンド用。組み込みは command-meta.ts で定義）。パーツパネルの検索や AI ガイドが参照する。 */
  keywords?: readonly string[];
  /** 英語表示の Studio で検索する際の英語キーワード一覧。組み込みコマンドは registry-en.ts の定義から付与される。 */
  keywordsEn?: readonly string[];
}

export type Registry = ReadonlyMap<string, CommandSpec>;

const duration = (doc: string, def: string): ParamSpec => ({ type: { kind: "duration" }, default: def, doc });
const flag = (doc: string, def: boolean): ParamSpec => ({ type: { kind: "bool" }, default: String(def), doc });
const volume: ParamSpec = { type: { kind: "int", min: 0, max: 100 }, default: "100", doc: "音量（0〜100）", docEn: SHARED_PARAMS_EN.volume };
const soundFilterParams = (what: string): Record<string, ParamSpec> => ({
  ...soundFilterParam(`${what}に掛ける音のフィルター`),
  "filter-fade": { type: { kind: "duration" }, default: "0ms", doc: "フィルターを掛けるのと外すのにかける時間（鳴っている同じ曲に掛け直すとき）" },
});

/** 画像切り替え時のトランジション方式一覧（@liminalia/web の transitions.ts と同順）。 */
const TRANSITION_METHODS = ["crossfade", "fadeIn", "fadeInLeft", "fadeInRight", "fadeInUp", "fadeInDown", "slideInLeft", "slideInRight", "slideInUp", "slideInDown", "puffIn", "vanishIn"];

// 組み込みルール画像一覧、ルールトランジション用パラメータ、スキップ可否パラメータの定義元は @liminalia/sdk
export { RULE_PARAMS, RULE_PATTERNS, SKIP_PARAM } from "@liminalia/sdk";
import { RULE_PARAMS, SKIP_PARAM } from "@liminalia/sdk";

const number = (doc: string, def?: string): ParamSpec => (def === undefined ? { type: { kind: "number" }, doc } : { type: { kind: "number" }, default: def, doc });

/** 立ち絵の登場・退場モーション一覧（fade はその場でフェード、left / right / top / bottom はその方向から出入り、zoom は縮小状態から拡大／縮小して退場）。 */
export const SPRITE_MOTIONS = ["fade", "left", "right", "top", "bottom", "zoom"] as const;
const MOTION_DISTANCE: ParamSpec = { type: { kind: "number", min: 0 }, default: "160", doc: "left・right・top・bottom で動く距離（px）", docEn: SHARED_PARAMS_EN.distance };

export const CORE_COMMANDS: readonly CommandSpec[] = withEnglish<CommandSpec>([
  {
    name: "bg",
    summary: "背景を切り替える",
    positional: ["image"],
    params: {
      image: { type: { kind: "asset", folder: "backgrounds", cg: true }, requiredUnless: ["color"], doc: "背景画像（単色にするなら代わりに color を書く）" },
      color: { type: { kind: "color" }, redundantWith: ["image"], doc: "単色の背景の色。image の代わりに書く。画像を用意しなくてよく、セーブにも色のまま残る" },
      time: duration("切り替えにかける時間", "0ms"),
      method: { type: { kind: "enum", values: TRANSITION_METHODS }, default: "crossfade", doc: "切り替え方" },
      cross: flag("新旧の背景を重ねて切り替える", false),
      wait: flag("切り替え終わるまで次に進まない", true),
      "hide-window": flag("true なら、切り替えている time の間はメッセージウィンドウを非表示にし、次の本文を表示するときに再表示する。省けば表示したままで、一枚絵の差分を替えるときもメッセージウィンドウは残る", false),
      "keep-text": flag("true なら、クリックでページを送ってすぐこの行に来たとき、前のページの名前と本文を消さずに次の本文まで残す（一枚絵の差分を替える間も台詞を見せておく）。前の行で消えていれば戻らない。liminalia.json の ui.message.keepText で作品全体を以前の動きに戻せる", false),
      alt: { type: { kind: "string", translate: "text" }, doc: "絵の説明。画面には出さず、次の本文と一緒にスクリーンリーダーとテキスト読み上げに渡す" },
      grade: { type: { kind: "string", suggest: ["morning", "dusk", "night", "indoor", "rain", "memory", "none"] }, doc: "背景画像に掛ける色調。morning、dusk、night、indoor、rain、memory、none、または ui.backgroundGrades の名前" },
      tone: { type: { kind: "string", suggest: [...Object.keys(BUILTIN_TONES), "none"], tone: true }, doc: "この背景が出ている間、立ち絵に掛ける色調（@tone と同じ名前。none は掛けない）。省くと liminalia.json の ui.backgroundTones のもの。@tone で色調を決めた立ち絵は @tone の色調のまま" },
      ...RULE_PARAMS,
      skip: SKIP_PARAM,
    },
    example: "@bg room_night.jpg time=1s pattern=wipe-right",
    waits: true,
  },
  {
    name: "chara",
    summary: "立ち絵を表示する、または差し替える。表示中のキャラクターは、書かなかった差分、立ち絵セット、位置、反転を今のまま保つ（表示していなければ既定）",
    positional: ["who", "variant"],
    params: {
      who: { type: { kind: "cast" }, required: true, doc: "キャラクター ID" },
      variant: { type: { kind: "variant" }, doc: "差分（表情やポーズ）。省くと、表示中のキャラクターは今の差分、表示していなければ標準の差分（normal → default → 最初のもの）" },
      appearance: { type: { kind: "appearance" }, doc: "立ち絵セット（服装、時代、状態など）。省くと、表示中のキャラクターは今のもの、表示していなければ既定の立ち絵セット（defaultAppearance → default → 最初のもの）" },
      at: {
        type: { kind: "position" },
        redundantWith: ["x", "y"],
        doc: "立ち位置。差分のフレーム（frame）の positions の名前か auto。positions にない名前は center になる。auto の立ち絵どうしは横に等間隔で並ぶ。at、x、y をどれも省くと、表示中のキャラクターは今の位置、表示していなければ center",
      },
      x: number("左端の位置（px）。書くと at より優先する"),
      y: number("上端の位置（px）。書くと at より優先する"),
      width: number("幅（px）。省くと、表示中のキャラクターは今の大きさ、表示していなければ差分の大きさ"),
      height: number("高さ（px）。省くと、表示中のキャラクターは今の大きさ、表示していなければ差分の大きさ"),
      flip: { type: { kind: "bool" }, doc: "左右反転。省くと、表示中のキャラクターは今のまま、表示していなければ反転しない" },
      cross: flag("画像の差し替えで、新旧を重ねて切り替える。false なら新しい画像を表示し終えてから古い画像を消す", true),
      time: duration("表示や差し替えにかける時間", "0ms"),
      wait: flag("表示や差し替えが終わるまで次に進まない", false),
      "if-hidden": flag("表示していないときだけ表示する。表示中なら何もしない", false),
      enter: { type: { kind: "enum", values: SPRITE_MOTIONS }, default: "fade", doc: "表示していなかったキャラクターの出方。fade はその場で、left、right、top、bottom はその側から distance の距離を滑って、zoom は小さい姿から大きくなって、time の時間で出る" },
      distance: MOTION_DISTANCE,
      slide: flag("表示中のキャラクターの立ち位置が変わるとき、消してから出し直さずに、time の時間で新しい位置へ滑らせる", false),
      z: { type: { kind: "int" }, doc: "重なり順。大きいほど手前で、同じなら後から出したものが手前。省くと、表示中のキャラクターは今のまま、表示していなければ 0" },
      solo: flag("ほかのキャラクターの立ち絵を消してから出す（time の時間で入れ替える）。一人ずつ出す作品は commandDefaults の chara に書く", false),
      replace: { type: { kind: "string", suggest: ["left", "center", "right"] }, doc: "入れ替える相手。表示中の人物の名前か、その人物の立ち位置の名前で書く。立ち位置の名前は left、center、right、立ち絵の枠（frame）の positions の名前、autoLayout の positions に書いた名前、autoLayout の byCount で読み替えたあとの名前が使える（x、y で置いた人物は名前で書く）。left、center、right と autoLayout の positions の名前は、同じ名前の人物がいても立ち位置として読む。相手の位置と登場順を引き継ぎ、ほかの人物はそのまま残す" },
      "auto-layout": flag("位置を指定せず初めて出す人物を、登場順で左から自動配置する。人数が変わると立ち絵を一度消して並べ直す。作品全体で使うなら commandDefaults の chara に設定する。並べ方は liminalia.json の autoLayout と cast.json の side で変えられる", false),
      "auto-fade": duration("自動配置で並べ直す前に、表示中の立ち絵を消す時間。新しい配置の表示時間は time", "300ms"),
      clear: { type: { kind: "duration" }, doc: "表示する前に全員の立ち絵をこの時間で消す（本人も含む）。@chara-hide-all time=… の直後に @chara を書くのと同じ。表示の時間は time で指定する" },
      swap: {
        type: { kind: "enum", values: ["after", "cross"] },
        default: "after",
        doc: "行き先の立ち位置で、ほかのキャラクターの立ち絵がまだ消えていく途中のときの出し方。after は消え終わってから出し、二人が重ならない。立っているキャラクターを動かすときも、行き先に現すのは消え終わってから。cross は重ねて出す（旧バージョンの動作）。作品全体で替えるなら commandDefaults の chara に書く",
      },
      alt: { type: { kind: "string", translate: "text" }, doc: "絵の説明。画面には出さず、次の本文と一緒にスクリーンリーダーとテキスト読み上げに渡す" },
      skip: SKIP_PARAM,
    },
    example: "@chara ユイカ smile at=left time=300ms",
  },
  {
    name: "plane",
    summary: "奥行きのある背景の絵を重ねる（遠くの空、山、手前の草など）。@camera で動かすと、奥のものほど小さく動く。同じ名前は置き換え、@bg で外れる",
    positional: ["name", "image"],
    params: {
      name: { type: { kind: "string" }, required: true, doc: "名前（@plane-hide で外すため）" },
      image: { type: { kind: "asset", folder: "backgrounds" }, required: true, doc: "絵（backgrounds）。透明なところは後ろが見える" },
      depth: { type: { kind: "number", min: -1, max: 1 }, default: "0.5", doc: "奥行き。0 は立ち絵と同じに動き、1 に近いほど動かない。負の値は手前で、より大きく動く。奥のものほど後ろに重ねる" },
      front: flag("立ち絵より手前に置く", false),
      time: duration("出るまでの時間", "0ms"),
      wait: flag("出終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@plane sky sky.png depth=0.9",
  },
  {
    name: "plane-hide",
    summary: "@plane で重ねた絵を外す",
    positional: ["name"],
    params: {
      name: { type: { kind: "string" }, doc: "外す名前（省くとすべて）" },
      time: duration("消えるまでの時間", "0ms"),
      wait: flag("消え終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@plane-hide sky time=500ms",
  },
  {
    name: "atmosphere",
    summary: "場面の空気感を整える。背景の色調、立ち絵の環境色調、環境光のベール、周辺減光をまとめて切り替え、立ち絵と背景をなじませる。none で外す",
    positional: ["preset"],
    params: {
      preset: { type: { kind: "enum", values: ATMOSPHERE_PRESETS }, required: true, doc: "空気感の名前（cinema 映画調の減光と光 / morning 朝 / dusk 夕暮れ / night 夜 / indoor 室内灯 / rain 雨天 / memory 回想 / none 外す）" },
      vignette: { type: { kind: "number", min: 0, max: 100 }, doc: "周辺減光の強さ（0〜100。省くとプリセットの既定値）" },
      bloom: { type: { kind: "number", min: 0, max: 100 }, doc: "環境光のベールの強さ（0〜100。省くとプリセットの既定値）" },
      time: duration("変わるまでの時間", "0ms"),
      wait: flag("変わり終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@atmosphere dusk time=800ms",
  },
  {
    name: "dof",
    summary: "被写界深度。ピントを合わせるところを決め、ほかをぼかす。背景に合わせれば立ち絵と前景の画像を、立ち絵に合わせれば背景と前景の画像をぼかす。none で戻す",
    positional: ["on"],
    params: {
      on: { type: { kind: "enum", values: ["background", "sprites", "none"] }, default: "none", doc: "ピントを合わせるところ（background 背景 / sprites 立ち絵 / none ぼかさない）。who を書けば省ける" },
      who: { type: { kind: "cast", shown: true }, doc: "ピントを合わせるキャラクター（背景とほかの立ち絵をぼかす。ほかの立ち絵は半分の強さ）" },
      blur: { type: { kind: "number", min: 0 }, default: "6", doc: "ぼかしの強さ（px）" },
      time: duration("変わるまでの時間", "0ms"),
      wait: flag("変わり終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@dof sprites blur=8 time=600ms",
  },
  {
    name: "tone",
    summary: "立ち絵の色調を変える（時間帯や回想に合わせる）。キャラクターを書かなければ、これから出すものも含めてすべての立ち絵の色調を変える。背景の色調（@bg の tone=）より優先する。none で戻し、背景に色調があればその色調になる",
    positional: ["tone"],
    params: {
      tone: { type: { kind: "string", suggest: [...Object.keys(BUILTIN_TONES), "none"], tone: true }, required: true, doc: "色調（sepia セピア / mono 白黒 / night 夜 / evening 夕方 / dark 暗く / plain 色を変えない（背景の色調も掛けない）/ none 戻す と、liminalia.json の ui.tones で決めたもの）" },
      who: { type: { kind: "cast", shown: true }, doc: "キャラクター ID（省くとすべての立ち絵。人物ごとに変えた色調も外す）" },
      time: duration("変わるまでの時間", "0ms"),
      wait: flag("変わり終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@tone night time=1s",
  },
  {
    name: "chara-config",
    summary: "立ち絵の振る舞い（話しているキャラクターの目立たせ方、自動配置で並べ直す速さ）を設定する。書いた項目だけ変える",
    positional: [],
    params: {
      focus: {
        type: { kind: "enum", values: [...SPRITE_FOCUS_MODES] },
        doc: "話していないキャラクターの見せ方。dim は暗く、lower は少し下げる、dim-lower は暗くして下げる、blur はぼかす、dim-blur は暗くしてぼかす、none は変えない（地の文のときは誰も変えない）。書くまでは作品の設定（liminalia.json の ui.chara）",
      },
      dim: { type: { kind: "number", min: 0, max: 1 }, doc: "暗くするときの明るさ（0〜1。既定 0.6）" },
      lower: { type: { kind: "number", min: 0 }, doc: "下げるときの量（px。既定 12）" },
      jump: { type: { kind: "bool" }, doc: "話し始めたキャラクターを小さく跳ねさせる" },
      "move-time": { type: { kind: "duration" }, doc: "自動配置で並べ直すのにかける時間。省くと表示や消去にかける時間と同じ" },
      easing: { type: { kind: "enum", values: ["ease", "linear", "ease-in", "ease-out", "ease-in-out"] }, doc: "並べ直すときのイージング（既定 ease）" },
    },
    example: "@chara-config focus=dim-lower dim=0.7 jump=true",
  },
  {
    name: "chara-hide",
    summary: "立ち絵を消す",
    positional: ["who"],
    params: {
      who: { type: { kind: "cast", shown: true }, required: true, doc: "キャラクター ID" },
      time: duration("消えるまでの時間", "0ms"),
      exit: { type: { kind: "enum", values: SPRITE_MOTIONS }, default: "fade", doc: "消え方。fade はその場で、left、right、top、bottom はその側へ distance の距離を滑って、zoom は小さくなって、time の時間で消える" },
      distance: MOTION_DISTANCE,
      wait: flag("消え終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@chara-hide ユイカ time=300ms",
  },
  {
    name: "chara-hide-all",
    summary: "立ち絵をすべて消す",
    positional: [],
    bare: "time",
    params: {
      time: duration("消えるまでの時間。名前なしでも書ける（@chara-hide-all 300ms）", "0ms"),
      exit: { type: { kind: "enum", values: SPRITE_MOTIONS }, default: "fade", doc: "消え方（@chara-hide の exit と同じ）" },
      distance: MOTION_DISTANCE,
      wait: flag("消え終わるまで次に進まない", false),
      skip: SKIP_PARAM,
    },
    example: "@chara-hide-all time=500ms",
  },
  {
    name: "face",
    summary: "立ち絵を表示していないキャラクターの、顔ウィンドウの表情を決める。立ち絵を表示中のキャラクターは立ち絵の差分を使う。立ち絵を消したときは、消す前の差分を引き継ぐ",
    positional: ["who", "variant"],
    params: {
      who: { type: { kind: "cast" }, required: true, doc: "キャラクター ID" },
      variant: { type: { kind: "variant" }, doc: "差分（表情）。省くと標準の差分" },
      appearance: { type: { kind: "appearance" }, doc: "立ち絵セット。省くと既定の立ち絵セット" },
    },
    example: "@face ユイカ smile",
  },
  {
    name: "face-off",
    summary: "ui.face の show が explicit のとき、顔ウィンドウを消す。@face で出すまで出さない",
    positional: [],
    params: {},
    example: "@face-off",
  },
  {
    name: "bgm",
    summary: "BGM を鳴らす",
    positional: ["file"],
    params: {
      file: { type: { kind: "asset", folder: "bgm" }, required: true, doc: "音声ファイル" },
      volume,
      time: duration("フェードインにかける時間", "0ms"),
      loop: flag("繰り返す", true),
      crossfade: duration("今の BGM から重ねて替える時間（新しい曲を読み込んでから、今の曲を消しつつ新しい曲を入れる）", "0ms"),
      "loop-start": { type: { kind: "duration" }, doc: "ループの開始位置（イントロのあと）。省くと曲に埋め込まれた LOOPSTART、無ければ曲の先頭" },
      "loop-end": { type: { kind: "duration" }, doc: "ループの終わりの位置。省くと曲に埋め込まれた LOOPLENGTH から求め、無ければ曲の最後" },
      pan: { type: { kind: "int", min: -100, max: 100 }, default: "0", doc: "左右の定位（-100 で左、100 で右）" },
      rate: { type: { kind: "number", min: 0.1, max: 4 }, default: "1", doc: "再生速度（1 で等速。音の高さも変わる）" },
      ...soundFilterParams("BGM "),
    },
    example: "@bgm night_rain.ogg crossfade=2s loop-start=12.5s",
  },
  {
    name: "stop-bgm",
    summary: "BGM を止める",
    positional: [],
    bare: "time",
    params: { time: duration("フェードアウトにかける時間。名前なしでも書ける（@stop-bgm 600ms）", "0ms") },
    example: "@stop-bgm time=600ms",
  },
  {
    name: "audio-mix",
    summary: "場面の音量とローパスをまとめて切り替える",
    positional: ["name"],
    params: {
      name: { type: { kind: "string" }, required: true, doc: "ui.sound.mixes の名前。none で解除" },
      time: duration("音量の切り替え時間", "0ms"),
    },
    example: "@audio-mix indoors time=800ms",
  },
  {
    name: "se",
    summary: "効果音を鳴らす",
    positional: ["file"],
    params: {
      file: { type: { kind: "asset", folder: "se" }, required: true, doc: "音声ファイル" },
      channel: { type: { kind: "int", min: 0 }, default: "0", doc: "再生チャンネル。同じチャンネルの音は上書きされる" },
      bus: { type: { kind: "enum", values: ["se", "ambience"] }, doc: "音量の系統。ambience は環境音" },
      volume,
      time: duration("フェードインにかける時間", "0ms"),
      loop: flag("繰り返す", false),
      pan: { type: { kind: "int", min: -100, max: 100 }, default: "0", doc: "左右の定位（-100 で左、100 で右）" },
      rate: { type: { kind: "number", min: 0.1, max: 4 }, default: "1", doc: "再生速度（1 で等速。音の高さも変わる）" },
      caption: { type: { kind: "string", translate: "text" }, doc: "字幕。コンフィグで効果音の字幕をオンにした人に出す。省くと liminalia.json の ui.captions.sounds のもの" },
      ...soundFilterParams("効果音"),
    },
    example: "@se breakage/glass_crack.mp3 pan=-60",
  },
  {
    name: "stop-se",
    summary: "効果音を止める",
    positional: [],
    bare: "time",
    params: {
      channel: { type: { kind: "int", min: 0 }, default: "0", doc: "止めるチャンネル" },
      time: duration("フェードアウトにかける時間。名前なしでも書ける（@stop-se 1s）", "0ms"),
    },
    example: "@stop-se time=1s",
  },
  {
    name: "wait",
    summary: "指定した時間だけ待つ",
    positional: ["time"],
    params: { time: { type: { kind: "duration" }, required: true, doc: "待つ時間" }, skip: SKIP_PARAM },
    example: "@wait 1s",
    waits: true,
  },
  {
    name: "mask",
    summary: "画面を一色で覆う（暗転）",
    positional: [],
    bare: "time",
    params: {
      color: { type: { kind: "color" }, default: "#000000", doc: "覆う色" },
      time: duration("覆い終わるまでの時間。名前なしでも書ける（@mask 600ms）", "0ms"),
      method: { type: { kind: "enum", values: TRANSITION_METHODS }, default: "crossfade", doc: "覆うときの動き（@bg の method と同じ）" },
      "hide-window": flag("覆い終えたところでメッセージウィンドウを非表示にし、次の本文を表示するときに再表示する（明転のときに前の本文を見せない）。false なら表示したまま", true),
      ...RULE_PARAMS,
      skip: SKIP_PARAM,
    },
    example: "@mask time=1s",
    waits: true,
  },
  {
    name: "mask-off",
    summary: "画面の覆いを外す（明転）",
    positional: [],
    bare: "time",
    params: {
      time: duration("外し終わるまでの時間。名前なしでも書ける（@mask-off 600ms）", "0ms"),
      method: { type: { kind: "enum", values: TRANSITION_METHODS }, default: "crossfade", doc: "覆いの外し方（@bg の method の消えていく向きの動き）" },
      ...RULE_PARAMS,
      skip: SKIP_PARAM,
    },
    example: "@mask-off time=1s",
    waits: true,
  },
  {
    name: "scene-change",
    summary: "場面転換。暗転し、立ち絵をすべて消して背景を切り替えてから明転する（@mask、@chara-hide-all、@bg、@mask-off をこの順に一つの命令で行う）。暗転したところで BGM を止めたり替えたりもできる",
    positional: ["image"],
    params: {
      image: { type: { kind: "asset", folder: "backgrounds", cg: true }, doc: "背景画像。省くと背景はそのまま（立ち絵を消すだけ）" },
      "bg-color": { type: { kind: "color" }, redundantWith: ["image"], doc: "背景を単色にする（image の代わりに書く。@bg color= と同じ）" },
      time: { type: { kind: "duration" }, default: "1s", redundantWith: ["fade-out", "fade-in"], doc: "暗転と明転のそれぞれにかける時間" },
      "fade-out": { type: { kind: "duration" }, doc: "暗転（画面を覆う）にかける時間。省くと time" },
      "fade-in": { type: { kind: "duration" }, doc: "明転（覆いを外す）にかける時間。省くと time" },
      hold: duration("暗転したまま置く時間（背景を切り替えてから明転し始めるまで）", "0ms"),
      "hide-chara": flag("立ち絵を消す。false なら全員を残す（hide-who・hide-chara-at・hide-fade は使わない）", true),
      "hide-who": { type: { kind: "cast", shown: true }, doc: "消すキャラクター。省くと全員を消し、指定したときはほかの立ち絵を残す" },
      "hide-chara-at": { type: { kind: "enum", values: ["covered", "start", "fade-in", "end"] }, default: "covered", doc: "立ち絵を消し始めるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後" },
      "hide-at": { type: { kind: "enum", values: ["covered", "start", "fade-in", "end"] }, redundantWith: ["hide-chara-at"], doc: "旧名。hide-chara-at と同じ（両方は指定しない）" },
      "hide-fade": duration("立ち絵を消す時間。暗転・明転の時間とは別", "0ms"),
      "bg-at": { type: { kind: "enum", values: ["covered", "start", "fade-in", "end"] }, default: "covered", doc: "背景を切り替えるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後" },
      color: { type: { kind: "color" }, default: "#000000", doc: "暗転の色" },
      "stop-bgm": { ...flag("BGM を止める（タイミングは stop-bgm-at または bgm-at。既定は暗転した後）", false), redundantWith: ["bgm"] },
      "stop-bgm-at": { type: { kind: "enum", values: ["covered", "start", "fade-in", "end"] }, redundantWith: ["bgm-at"], doc: "stop-bgm=true で BGM を止め始めるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後" },
      bgm: { type: { kind: "asset", folder: "bgm" }, doc: "流す BGM（タイミングは bgm-at。既定は暗転した後）。今の BGM から替え、繰り返し流す。細かく決めるなら @bgm を別に書く" },
      "bgm-at": { type: { kind: "enum", values: ["covered", "start", "fade-in", "end"] }, default: "covered", doc: "bgm や stop-bgm を適用し始めるタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後" },
      "bgm-volume": { type: { kind: "int", min: 0, max: 100 }, default: "100", doc: "bgm で流す BGM の音量（0〜100）" },
      "bgm-fade": duration("止める BGM のフェードアウトと、流す BGM のフェードインにかける時間", "0ms"),
      "hide-window": flag("メッセージウィンドウを隠し、次の本文で再表示する。false なら表示したまま", true),
      "hide-window-at": { type: { kind: "enum", values: ["covered", "start", "fade-in", "end"] }, default: "start", doc: "メッセージ枠と操作ボタンを隠すタイミング。start は暗転と同時、covered は暗転した後、fade-in は明転開始時、end は明転後。hide-window=false なら使わない" },
      "keep-mask": flag("暗転したまま終える。true にすると明転せず暗転を残し、後ろに @particles などを挟んで @mask-off で明転できる（fade-in は使わない）", false),
      tone: { type: { kind: "string", suggest: [...Object.keys(BUILTIN_TONES), "none"], tone: true }, doc: "替えた背景が出ている間、立ち絵に掛ける色調（@bg の tone= と同じ）。省くと liminalia.json の ui.backgroundTones のもの" },
    },
    example: "@scene-change street_night.jpg time=1500ms",
    waits: true,
  },
  {
    name: "quake",
    summary: "画面を揺らす",
    positional: [],
    params: {
      time: duration("揺れの長さ", "300ms"),
      count: { type: { kind: "int", min: 1 }, default: "5", doc: "揺れる回数" },
      horizontal: { type: { kind: "number", min: 0 }, default: "0", doc: "横の揺れ幅（px）" },
      vertical: { type: { kind: "number", min: 0 }, default: "10", doc: "縦の揺れ幅（px）" },
      target: { type: { kind: "enum", values: ["screen", "background", "window"] }, default: "screen", doc: "揺らすもの（screen は背景と立ち絵と前景、background は背景だけ、window はメッセージウィンドウだけ）" },
      wait: flag("揺れ終わるまで次に進まない", true),
      skip: SKIP_PARAM,
    },
    example: "@quake time=300ms count=3 horizontal=10",
    waits: true,
  },
  {
    name: "camera",
    summary: "画面全体をズーム、移動、回転させる",
    positional: [],
    params: {
      zoom: number("倍率（1 で等倍）"),
      x: number("カメラの横位置（ゲーム画面の px）。正で右へ動き、画面の中身は左へ流れる。寄っているほど画面上では大きく流れる"),
      y: number("カメラの縦位置（ゲーム画面の px）。正で下へ動き、画面の中身は上へ流れる。寄っているほど画面上では大きく流れる"),
      rotate: number("回転の角度（度）"),
      "from-zoom": number("開始時の倍率。省略時は現在の値"),
      "from-x": number("開始時の横位置"),
      "from-y": number("開始時の縦位置"),
      "from-rotate": number("開始時の回転の角度"),
      time: duration("動きにかける時間", "1s"),
      ease: { type: { kind: "string", suggest: CAMERA_EASINGS }, default: "ease", doc: "イージング（ease / easeOutSine など）" },
      yoyo: flag("行って戻る。time の半分で書いた姿まで動き、残りの半分で元の姿へ戻る。カメラの状態は変えない", false),
      wait: flag("動き終わるまで次に進まない", true),
      skip: SKIP_PARAM,
    },
    example: "@camera zoom=1.08 y=-10 time=900ms ease=easeOutSine",
    waits: true,
  },
  {
    name: "reset-camera",
    summary: "カメラを元に戻す",
    positional: [],
    params: {
      time: duration("戻すのにかける時間", "1s"),
      ease: { type: { kind: "string", suggest: CAMERA_EASINGS }, default: "ease", doc: "イージング" },
      wait: flag("戻り終わるまで次に進まない", true),
      skip: SKIP_PARAM,
    },
    example: "@reset-camera time=400ms",
    waits: true,
  },
  {
    name: "window",
    summary: "メッセージウィンドウを表示、または非表示にする",
    positional: ["mode"],
    params: {
      mode: { type: { kind: "enum", values: ["show", "hide"] }, required: true, doc: "show / hide" },
      time: duration("切り替えにかける時間", "0ms"),
      skip: SKIP_PARAM,
    },
    example: "@window hide",
    waits: true,
  },
  {
    name: "window-image",
    summary: "メッセージウィンドウの背景の画像を替える。画像を省くと ui.message.image に戻す",
    positional: ["image"],
    params: { image: { type: { kind: "asset", folder: "images" }, doc: "背景の画像" } },
    example: "@window-image frames/night.png",
  },
  {
    name: "nvl",
    summary: "画面全体に文章を重ねて表示する NVL モードにする、またはメッセージウィンドウに戻す。切り替えると文字は消える。style= で liminalia.json の ui.nvlStyles の見た目にする",
    positional: ["mode"],
    params: {
      mode: { type: { kind: "enum", values: ["on", "off"] }, required: true, doc: "on（NVL モード）/ off（メッセージウィンドウ）" },
      style: { type: { kind: "string", nvlStyle: true }, doc: "ui.nvlStyles にある見た目の名前。手紙や文書の場面に使う。省くと ui.nvl の見た目" },
    },
    example: "@nvl on style=letter",
  },
  {
    name: "vertical",
    summary: "本文を縦書き（右から左へ行が進む）にする、または横書きに戻す。切り替えると文字は消える。メッセージウィンドウと NVL モードに効く。既定は liminalia.json の ui.message.vertical",
    positional: ["mode"],
    params: { mode: { type: { kind: "enum", values: ["on", "off"] }, required: true, doc: "on（縦書き）/ off（横書き）" } },
    example: "@vertical on",
  },
  {
    name: "balloon",
    summary: "吹き出し表示にする（話しているキャラクターの立ち絵の上に本文を表示する）、またはメッセージウィンドウに戻す。話者の立ち絵が表示されていない台詞は、x と y を書けばその位置の吹き出し、書かなければメッセージウィンドウに表示する",
    positional: ["mode"],
    params: {
      mode: { type: { kind: "enum", values: ["on", "off"] }, required: true, doc: "on（吹き出し）/ off（メッセージウィンドウ）" },
      width: { type: { kind: "number", min: 160 }, doc: "吹き出しの幅（px。既定 520）" },
      x: { type: { kind: "number" }, doc: "話者の立ち絵が表示されていないときの吹き出しの左端（px。y と一緒に書く）" },
      y: { type: { kind: "number" }, doc: "話者の立ち絵が表示されていないときの吹き出しの上端（px）" },
      tail: { type: { kind: "enum", values: ["auto", "down", "up", "none"] }, doc: "しっぽの向き。立ち絵のない吹き出しは down（auto も同じ）か up、立ち絵があれば立ち絵へ向ける。none はしっぽを付けない" },
      "tail-x": { type: { kind: "number", min: 0 }, doc: "しっぽの位置（吹き出しの左端からの px）。省くと立ち絵の中央（なければ吹き出しの中央）" },
    },
    example: "@balloon on x=80 y=120 tail=down tail-x=60",
  },
  {
    name: "text-sound",
    summary: "本文の文字を表示するときに音を鳴らす（話者ごとに変えられる）",
    positional: ["file"],
    params: {
      file: { type: { kind: "asset", folder: "se" }, required: true, doc: "鳴らす音（sound からのパス。短い音）" },
      who: { type: { kind: "string" }, doc: "話者の名前（本文の行の話者と同じ書き方）。省略すると、個別に設定していない話者と地の文のすべて" },
      volume,
      every: { type: { kind: "int", min: 1, max: 10 }, default: "2", doc: "何文字ごとに鳴らすか" },
    },
    example: "@text-sound pop.wav who=ユイカ every=2",
  },
  {
    name: "text-sound-off",
    summary: "文字を表示するときの音を止める",
    positional: ["who"],
    params: { who: { type: { kind: "string" }, doc: "話者の名前。省略するとすべて" } },
    example: "@text-sound-off",
  },
  {
    name: "name",
    summary:
      "話者の名前欄に出す名前（表示名）を替える。@name-off で戻すまで続く。口パク、話していない人物を暗くする処理、吹き出し、ボイス、名前の色は、元の話者のものを使う。一行だけ替えるなら 話者{name 表示名}「…」と書く",
    positional: ["who"],
    params: {
      who: { type: { kind: "string" }, required: true, doc: "話者の名前（本文の行の話者と同じ書き方）" },
      as: { type: { kind: "string" }, required: true, doc: "名前欄に出す名前。(式) で、プレイヤーが入力した名前などの変数も書ける。変数は @name を実行した時の値を使う" },
    },
    example: "@name ユイ as=？？？",
  },
  {
    name: "name-off",
    summary: "@name で替えた表示名を話者の名前に戻す",
    positional: ["who"],
    params: { who: { type: { kind: "string" }, doc: "話者の名前。省略するとすべて" } },
    example: "@name-off ユイ",
  },
  {
    name: "clear",
    summary: "メッセージウィンドウの文字を消す（NVL モードでは表示した文章をすべて消す）",
    positional: [],
    params: {},
    example: "@clear",
  },
  {
    name: "text-speed",
    summary: "テキスト速度を変える",
    positional: ["per-char"],
    params: { "per-char": { type: { kind: "duration" }, required: true, doc: "一文字あたりの時間" } },
    example: "@text-speed 30ms",
  },
  {
    name: "text-speed-reset",
    summary: "テキスト速度をコンフィグの値に戻す",
    positional: [],
    params: {},
    example: "@text-speed-reset",
  },
  {
    name: "cg-unlock",
    summary: "CG を解放し、おまけの CG で見られるようにする。表示はしない",
    positional: ["image"],
    params: {
      image: { type: { kind: "asset", folder: "backgrounds" }, required: true, doc: "CG の画像" },
      folder: { type: { kind: "enum", values: ["backgrounds", "characters"] }, default: "backgrounds", doc: "素材のフォルダ（extra.cg の folder に合わせる）" },
    },
    example: "@cg-unlock stills/ending_a.png",
  },
  {
    name: "wait-click",
    summary: "本文を表示せずにクリックを待つ",
    positional: [],
    params: {},
    example: "@wait-click",
  },
  {
    name: "stop",
    summary: "クリックでは進まない状態で止まる（ボタンや外部の操作を待つ）",
    positional: [],
    params: {},
    example: "@stop",
  },
  ...PLAY_COMMANDS,
], CORE_COMMANDS_EN);

/**
 * @choice 内の選択肢行（`- テキスト -> ジャンプ先 …`）でジャンプ先の後ろに指定できるオプション仕様。
 * if は表示条件（false の場合は選択肢を非表示）。それ以外は表示スタイル指定で、
 * image 指定時は画像ボタン、image なしで width と height を指定した場合は透明なクリック領域、
 * いずれも未指定の場合はテキストボタン（x, y で配置座標を指定可能）になる。
 */
export const CHOICE_OPTION: CommandSpec = withCommandEnglish<CommandSpec>({
  name: "choice",
  summary: "選択肢の行の条件と見た目",
  positional: [],
  params: {
    locked: { type: { kind: "condition" }, doc: "真なら押せない状態で表示する（条件を満たしていない選択肢を、隠さずに見せる）" },
    if: { type: { kind: "condition" }, doc: "表示する条件。偽ならこの選択肢を表示しない（すべて偽なら選択肢を表示せずに止まる）" },
    call: { type: { kind: "bool" }, doc: "ジャンプ先を呼び出し（@call）、@return でこの選択肢へ戻ってもう一度表示する（切り替えのボタンなど）" },
    image: { type: { kind: "asset", folder: "images" }, doc: "ボタンの画像" },
    hover: { type: { kind: "asset", folder: "images" }, doc: "マウスオーバー時の画像" },
    x: { type: { kind: "number" }, doc: "左上の横位置（px）" },
    y: { type: { kind: "number" }, doc: "左上の縦位置（px）" },
    width: { type: { kind: "number", min: 0 }, doc: "幅（px）。画像なら省略時は画像の大きさ" },
    height: { type: { kind: "number", min: 0 }, doc: "高さ（px）" },
    cursor: { type: { kind: "asset", folder: "images" }, doc: "上に乗せたときのマウスのカーソルの画像（調べる場所の虫眼鏡など。押す点は画像の真ん中）" },
    tip: { type: { kind: "string", translate: "text" }, doc: "上に乗せたときに出す短い説明（調べる場所の名前など）" },
  },
  example: "- 扉を調べる -> #door if=(game.has_key) image=button/door.png hover=button/door_on.png x=120 y=300",
}, CHOICE_EN.option);

/** @choice 開始行のパラメータ仕様（制限時間付き選択肢など）。 */
export const CHOICE_BLOCK: CommandSpec = withCommandEnglish<CommandSpec>({
  name: "choice",
  summary: "選択肢。選択肢の行を並べ、@end で閉じる",
  positional: [],
  params: {
    timeout: { type: { kind: "duration" }, doc: "制限時間。過ぎたら default の選択肢を選ぶ（default を省くと、選ばずに @end の後へ進む）。残り時間をバーで見せる。メニューやセーブなどの画面を開いている間は減らない" },
    default: { type: { kind: "int", min: 1 }, doc: "時間切れのときに選ぶ選択肢を、上から何番目かで書く。表示されていない、または押せない選択肢なら、選ばずに @end の後へ進む" },
  },
  example: "@choice timeout=10s default=2",
}, CHOICE_EN.block);

/**
 * すべてのコマンド行および @jump, @call, @set, @let, @return, @content に付与できる条件ガード `if=(式)`（TyranoScript の `cond=` 相当）。
 * false の場合はその行をスキップする。パーサーが該当行を @if ブロックで囲む AST に変換するため個別のコマンド仕様には含めず、入力補完とリファレンス生成がこの定義を参照する。
 */
export const GUARD_PARAM: ParamSpec = {
  type: { kind: "condition" },
  doc: "偽ならこの行を飛ばす（どの命令の行にも書ける。TyranoScript の cond=）",
  docEn: "If false, this line is skipped (any command line can have it; TyranoScript's cond=)",
};

export function createRegistry(...groups: readonly (readonly CommandSpec[])[]): Registry {
  const map = new Map<string, CommandSpec>();
  for (const spec of groups.flat()) map.set(spec.name, spec);
  return map;
}

/** 式内で呼び出せる組み込み関数と、受け取る引数の最小数・最大数。 */
export const FUNCTION_ARITY: Readonly<Record<string, readonly [min: number, max: number]>> = {
  // 乱数（プロジェクトの乱数シードに従う）
  random: [0, 1],
  randint: [2, 2],
  pick: [1, 1],
  shuffle: [1, 1],
  // 数値演算
  floor: [1, 1],
  ceil: [1, 1],
  round: [1, 2],
  min: [1, Infinity],
  max: [1, Infinity],
  abs: [1, 1],
  clamp: [3, 3],
  sum: [1, 1],
  // 文字列・配列操作
  len: [1, 1],
  includes: [2, 2],
  index: [2, 2],
  slice: [2, 3],
  replace: [3, 3],
  upper: [1, 1],
  lower: [1, 1],
  trim: [1, 1],
  split: [2, 2],
  join: [1, 2],
  pad: [2, 3],
  str: [1, 1],
  num: [1, 1],
  push: [2, 2],
  remove: [2, 2],
  sort: [1, 1],
  reverse: [1, 1],
  unique: [1, 1],
  keys: [1, 1],
  has: [2, 2],
  // バージョン比較（セーブデータ移行時に save.version と比較する用途など）
  version_before: [2, 2],
  // 現在日時（実行端末のローカル時刻）
  year: [0, 0],
  month: [0, 0],
  day: [0, 0],
  hour: [0, 0],
  minute: [0, 0],
  weekday: [0, 0],
  now: [0, 0],
  // 所持アイテム（liminalia.json の items）
  item: [1, 1],
  // 進行状況と実行環境（ランタイムが値を返す関数群: STORY_FUNCTIONS）
  visits: [1, 1],
  read: [1, 1],
  chosen: [1, 1],
  lang: [0, 0],
  platform: [0, 0],
  app: [0, 0],
  replaying: [0, 0],
  chapter: [0, 0],
  endings: [0, 1],
};

/** 式関数の呼び出しシグネチャ一覧（オーバーロードがある場合は複数記載）。リファレンスと入力補完に表示する。 */
export const FUNCTION_USAGE: Readonly<Record<string, readonly string[]>> = {
  random: ["random()", "random(n)"],
  randint: ["randint(a, b)"],
  pick: ["pick(配列)"],
  shuffle: ["shuffle(配列)"],
  floor: ["floor(x)"],
  ceil: ["ceil(x)"],
  round: ["round(x)", "round(x, 桁)"],
  min: ["min(a, b, …)"],
  max: ["max(a, b, …)"],
  abs: ["abs(x)"],
  clamp: ["clamp(x, 下限, 上限)"],
  sum: ["sum(配列)"],
  len: ["len(文字列か配列)"],
  includes: ["includes(文字列か配列, 値)"],
  index: ["index(文字列か配列, 値)"],
  slice: ["slice(文字列か配列, 始め)", "slice(文字列か配列, 始め, 終わり)"],
  replace: ["replace(文字列, 探す文字列, 置き換える文字列)"],
  upper: ["upper(文字列)"],
  lower: ["lower(文字列)"],
  trim: ["trim(文字列)"],
  split: ["split(文字列, 区切り)"],
  join: ["join(配列)", "join(配列, 区切り)"],
  pad: ["pad(値, 桁)", "pad(値, 桁, 埋める文字)"],
  str: ["str(値)"],
  num: ["num(値)"],
  push: ["push(配列, 値)"],
  remove: ["remove(配列, 値)"],
  sort: ["sort(配列)"],
  reverse: ["reverse(配列)"],
  unique: ["unique(配列)"],
  keys: ["keys(オブジェクト)"],
  has: ["has(オブジェクト, 名前)"],
  version_before: ['version_before(バージョン, "1.1.0")'],
  year: ["year()"],
  month: ["month()"],
  day: ["day()"],
  hour: ["hour()"],
  minute: ["minute()"],
  weekday: ["weekday()"],
  now: ["now()"],
  item: ['item("名前")'],
  visits: ['visits("#ラベル")', 'visits("ファイル#ラベル")', 'visits("ファイル")'],
  read: ['read("#ラベル")', 'read("ファイル#ラベル")', 'read("ファイル")'],
  chosen: ['chosen("選択肢の文")'],
  lang: ["lang()"],
  platform: ["platform()"],
  app: ["app()"],
  replaying: ["replaying()"],
  chapter: ["chapter()"],
  endings: ["endings()", 'endings("bad")'],
};

/** 式関数の説明文（リファレンスと入力補完に表示。シグネチャは FUNCTION_USAGE を参照）。 */
export const FUNCTION_DOCS: Readonly<Record<string, string>> = {
  random: "引数なしは 0 以上 1 未満の数、n を渡すと 0 以上 n 未満の整数",
  randint: "a 以上 b 以下の整数",
  pick: "配列から一つ選ぶ（空なら null）",
  shuffle: "並びを混ぜた新しい配列",
  floor: "切り捨て",
  ceil: "切り上げ",
  round: "四捨五入。桁を渡すと小数第何位までにする",
  min: "いちばん小さい数",
  max: "いちばん大きい数",
  abs: "絶対値",
  clamp: "下限と上限のあいだに収める",
  sum: "数の合計",
  len: "文字列の文字数、配列の長さ",
  includes: "値を含むか",
  index: "値が最初に出てくる位置（無ければ -1）",
  slice: "一部を取り出す（終わりの位置は含まない。省くと最後まで。負の数は後ろから数える）",
  replace: "すべて置き換える",
  upper: "英字を大文字に",
  lower: "英字を小文字に",
  trim: "前後の空白を取る",
  split: "区切りで分けた配列",
  join: "区切りでつないだ文字列（区切りを省くと空）",
  pad: "前を埋めて桁をそろえる（埋める文字を省くと 0）",
  str: "文字列にする",
  num: "数にする（数として読めなければ null）",
  push: "末尾に足した新しい配列",
  remove: "その値を除いた新しい配列",
  sort: "並べ替えた新しい配列（数は小さい順、文字列は辞書の順）",
  reverse: "逆にした新しい配列",
  unique: "重なりを除いた新しい配列",
  keys: "名前の配列",
  has: "その名前があるか",
  version_before: "バージョンが比較対象より前か（1.9.0 は 1.10.0 より前、1.1.0-beta は 1.1.0 より前。空文字はどのバージョンよりも前）。アップデートでセーブデータを移行するときに save.version と比べる",
  year: "今の年（遊んでいる端末の時計）",
  month: "今の月（1〜12）",
  day: "今日の日（1〜31）",
  hour: "今の時（0〜23）",
  minute: "今の分（0〜59）",
  weekday: "今日の曜日（0 が日曜、6 が土曜）",
  now: "今の時刻（1970 年からのミリ秒）",
  item: "持ち物の数（liminalia.json の items の名前。持っていなければ 0）",
  visits: "このプレイでそのラベル（ファイルだけならファイルの先頭）に入った回数。入った行の中では 1 から数える（はじめて入ったときは 1）。セーブに入る",
  read: "どのプレイでも、そのラベル（ファイルだけならファイルの先頭）に一度でも入ったか（既読。全セーブ共通）",
  chosen: "このプレイでその文の選択肢を選んだか（ルビは親文字で書く。訳ではなく原文）。セーブに入る",
  lang: "遊んでいる言語（liminalia.json の languages の一つ。ja、en など）",
  platform: "遊んでいる機種。pc（パソコン）か mobile（スマホ、タブレット）",
  app: "アプリ（デスクトップ版、スマホ版）で遊んでいるか。ブラウザなら false",
  replaying: "おまけの回想を再生しているか",
  chapter: "今のシナリオファイルの章（liminalia.json の chapters の id。どの章にも入らなければ空）",
  endings: "どのプレイでも、見たエンディングの数（全セーブ共通）。種類（bad など）を渡すとその種類だけ。同じエンディングは何度見ても一つ。今のプレイのエンディングは、プレイを終える命令（@title-screen）を動かしたときに数える",
};

/**
 * ランタイムが進行状況や実行環境を返す組み込み関数群。
 * TyranoScript の式には対応する機能がないため、インポート時は出力せず、エクスポート時は変換不可の式として診断を報告する。
 */
export const STORY_FUNCTIONS: ReadonlySet<string> = new Set(["visits", "read", "chosen", "lang", "platform", "app", "replaying", "chapter", "endings"]);

/** ジャンプ先（`#ラベル`、`ファイル`、`ファイル#ラベル`）を引数に取る式関数。構文チェックで対象ファイルとラベルの存在を検証する。 */
export const TARGET_FUNCTIONS: ReadonlySet<string> = new Set(["visits", "read"]);

/** 既読ラベル集合（式関数 read() 用）を保持する全セーブ共通のシステム変数キー。識別子に使えない文字を含むためプロジェクト変数と衝突しない。 */
export const READ_KEY = "@read";

/** 式内で呼び出せる組み込み関数名の集合。 */
export const CORE_FUNCTIONS: ReadonlySet<string> = new Set(Object.keys(FUNCTION_ARITY));

/**
 * プラグインのコマンド・描画 API バージョン（@liminalia/sdk の CommandPlugin、@liminalia/sdk/web の WebPlugin の apiVersion、
 * およびプラグインの package.json の liminalia.api / engines.liminalia が参照する値）。API を追加した際にインクリメントする。
 * テーマの theme.json やプロジェクト／テンプレートの liminalia.json の engines.liminalia の互換性判定にも使われるため、
 * テーマで設定可能な ui 項目やテンプレートが使用する設定項目を追加した際も更新する（古いエンジンで開くと lim check が theme-engine-version / engine-version を報告する）。
 * - 1: 初期 API
 * - 2: コマンド単位の validate、カスタム式関数（functions）、診断の自動修正案、t.variable / t.target / t.cast / t.condition / t.dataKey、defineState、
 *      画面 API の onClose と leave、ConfigScreenApi の defaults と reset、SaveLoadScreenApi の latestSlot / pageSize / chapterId、
 *      ExtraScreenApi の onKey と chapters、BacklogScreenApi の asset、fullscreen 操作、system.theme、screens.archive
 * - 3: 立ち絵パーツ（SpritePartContext）の name / appearance / skipping / reduceMotion / holdShot と update の第 2 引数、@liminalia/web の loadScript
 * - 4: コマンド定義の autoplay（ヘッドレス自動再生時の進行制御）、描画 ctx.offer（録画時の選択候補）と ctx.layers.hud、screens.ending（EndingScreenApi）、
 *      FlowchartScreenApi.endings の kind / label / title、プロジェクト設定の endingKinds（シナリオフォーマット v3 のエンディング種別）、
 *      screens.choice（ChoiceScreenApi）/ screens.name（NameScreenApi）/ screens.dialog（DialogScreenApi）/ screens.help / screens.items、@liminalia/web の systemText、
 *      テーマの ui.ending（エンディング画面スタイル）、UI 文言テーブルの archive / investigate / mapChoice / chapter
 * - 5: 描画 ctx.system.ask と ctx.system.announce、ctx.reduceShake と ctx.reduceFlash、常駐 UI 要素の data-lm-play-nav と data-lm-key、
 *      データスキーマの d.point、d.asset の also、d.string と d.text の translate、@liminalia/web の dataText、
 *      テーマの ui.chapter / ui.nvl / ui.nvlStyles、ui.settings の voiceSpeakers 等のコンフィグ項目
 * - 6: プロジェクトカスタム CSS（ui.css）、標準画面の HTML テンプレート（ui.templates, PlayerProject.templates）、画面スクリプト API（ScreenScriptApi）、
 *      @liminalia/web の loadScreenTemplates と DomHost.templateSource
 * - 7: cast パラメータ型の shown フラグ（@liminalia/sdk の t.cast({ shown: true })。表示中の立ち絵を対象とし、Studio の補完で優先表示する）
 * - 8: サブパスエクスポート @liminalia/sdk/std, /web, /studio, /studio-server, /import の追加と、@liminalia/sdk の argOrigin / textOrigins および描画型の公開
 *      （旧バージョンのエンジンにはこれらのサブパスが存在しないため、利用するプラグインは apiVersion 8 を指定する）
 */
// 定義元は @liminalia/sdk
export { PLUGIN_API_VERSION } from "@liminalia/sdk";

/** プラグインが登録したカスタム式関数マップ（プラグイン名 → 関数名 → 引数の最小・最大数）。@liminalia/sdk の combinePlugins から登録され、組み込み関数と同名のものは除外される。 */
const pluginFunctionArity = new Map<string, Map<string, readonly [min: number, max: number]>>();

/**
 * 指定プラグインが提供するカスタム式関数を登録・更新する（同プラグインの既存登録は置き換え、他プラグインの登録は維持する）。
 * 組み込み関数と名前が衝突する関数は登録せず、衝突した関数名の配列を返す。
 */
export function setPluginFunctions(plugin: string, arity: Readonly<Record<string, readonly [min: number, max: number]>>): string[] {
  const own = new Map<string, readonly [number, number]>();
  const clash: string[] = [];
  for (const [name, a] of Object.entries(arity)) {
    if (Object.hasOwn(FUNCTION_ARITY, name)) clash.push(name);
    else own.set(name, a);
  }
  pluginFunctionArity.delete(plugin);
  if (own.size > 0) pluginFunctionArity.set(plugin, own);
  return clash;
}

/** 式関数の引数の最小・最大数を返す（組み込み関数またはプラグイン追加関数。未定義なら undefined、プラグイン間で同名の場合は後勝ち）。 */
export function functionArity(name: string): readonly [min: number, max: number] | undefined {
  if (Object.hasOwn(FUNCTION_ARITY, name)) return FUNCTION_ARITY[name];
  let found: readonly [number, number] | undefined;
  for (const own of pluginFunctionArity.values()) found = own.get(name) ?? found;
  return found;
}

/** 式内で呼び出せる全関数名の集合を返す（組み込み関数とプラグイン追加関数の和集合）。 */
export function knownFunctions(): ReadonlySet<string> {
  return pluginFunctionArity.size === 0 ? CORE_FUNCTIONS : new Set([...CORE_FUNCTIONS, ...[...pluginFunctionArity.values()].flatMap((own) => [...own.keys()])]);
}

/** 引数の個数制約を人間向けの文字列（「1 つ」「0〜1 つ」「1 つ以上」）に整形する。 */
export function arityText([min, max]: readonly [number, number]): string {
  return max === Infinity ? `${min} つ以上` : min === max ? `${min} つ` : `${min}〜${max} つ`;
}

/**
 * @define マクロのパラメータ型名を ParamType に変換する。以下の組み込みコマンドと同等のバリデーション付き型も指定可能:
 * asset(フォルダ名)（例: asset(backgrounds)）、cast（キャラクター）、appearance（立ち絵セット）、variant（差分）、
 * position（立ち位置）、target（ジャンプ先）、enum(a|b|c)（列挙値）。
 */
export function paramTypeFromName(name: string): ParamType | null {
  switch (name) {
    case "string":
    case "bool":
    case "duration":
    case "color":
    case "variable":
    case "cast":
    case "appearance":
    case "variant":
    case "position":
    case "target":
      return { kind: name };
    case "number":
      return { kind: "number" };
    case "int":
      return { kind: "int" };
  }
  const asset = /^asset\(([a-z0-9_][a-z0-9_/-]*)\)$/.exec(name);
  if (asset) return { kind: "asset", folder: asset[1]! };
  const choices = /^enum\(([^()]*)\)$/.exec(name);
  if (choices) {
    const values = choices[1]!.split("|").map((v) => v.trim());
    return values.length > 0 && values.every((v) => /^[\p{L}\p{N}_.-]+$/u.test(v)) ? { kind: "enum", values } : null;
  }
  return null;
}

/** @define のパラメータで使用できる型名一覧（エラーメッセージ表示用）。 */
export const DEFINE_TYPE_NAMES = "string / number / int / bool / duration / color / variable / asset(フォルダ) / cast / appearance / variant / position / target / enum(a|b)";
