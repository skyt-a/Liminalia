/**
 * コマンドリファレンスの「この例を再生」で動かすデモ用ゲームプロジェクトを生成・ビルドするスクリプト（prepare.mjs で reference.json を生成した後に実行）。
 *
 * - ref-demo/: 自動生成されるデモ用プロジェクト（実行のたびに再生成されるため手動編集しないこと）。アセットと cast.json は templates/default を流用する。
 *   scenario/ref.lim に各コマンドの使用例（reference.json の example）をコマンド名のラベル（`# <name>`）付きで並べる。
 *   各サンプルの実行前に背景・立ち絵などの初期ステージを構築して少し待機し、サンプル実行後は `@stop` で停止させる。
 * - public/play-ref/: `lim build browser` によるブラウザ向けビルド出力。リファレンスページからは
 *   `/play-ref/index.html?start=ref%23<command>&autostart=1` で起動する。
 * - src/data/ref-demo.json: 再生可能なコマンド一覧、非対応コマンドとその理由、パラメータ切り替え UI（「組み立てて再生」）の定義を出力する。
 *   `lim check` を通過しなかったサンプル（failed）や警告（warnings）も記録し、scripts/check-ref-demo.ts の検査対象にする。
 * - ref-demo/plugins/ref-run/: ページ側から渡された変更後のコマンド行を受け取り、リロードなしで即座に再実行する Web プラグイン（scripts/ref-demo-run.js）。
 *
 * サンプルコードがテンプレートに存在しないアセットやキャラクター名を参照している場合は RENAME テーブルで置換する。
 * 置換不能なコマンドや視覚・聴覚上の変化がないコマンド（SKIP）、および置換後に `lim check` エラーとなるサンプルは再生ボタンを出さない。
 *
 * 英語版リファレンス（/en/reference/）向けには scenario/ref-en.lim に英語サンプル（exampleEn、無ければ example）を出力し、
 * 前後のテキストとキャラクター定義（Akari / Sou）も英語化する。日本語テキストが残る未翻訳サンプルは英語版では再生対象外とする。
 *
 *   node site/scripts/prepare-ref-demo.mjs
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { diagnostics as check } from "./prepare-project.mjs";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const lim = join(repo, "packages/cli/bin/lim.mjs");
const template = join(repo, "templates/default");
const root = join(site, "ref-demo");
const ID = "ref_demo";
const FILE = "ref";
const FILE_EN = "ref-en";

// ---- サンプルコード内の識別子置換 ----

/** サンプル内のキャラクター名・アセットパス → デモプロジェクト内の実在名への置換ペア（先頭から順に適用）。 */
const RENAME = [
  ["ユイカ", "アカリ"],
  ["ユイ", "アカリ"],
  ["room_night.jpg", "hill_night.webp"],
  ["street_night.jpg", "hill_night.webp"],
  ["wide_street.jpg", "hill_night.webp"],
  ["sky.png", "hill_night.webp"],
  ["night_rain.ogg", "quiet_night.wav"],
  ["breakage/glass_crack.mp3", "chime.wav"],
  ["maps/town.png", "hill_morning.webp"],
  ["folder=image", "folder=images"],
  ["props/key.png", "photo.webp"],
  // @hud-button のサンプル用: ボタン画像パスと呼び出し先ラベルをデモプロジェクト内の定義に合わせる
  ["image=ui/notebook.png x=1180", "image=photo.webp x=1040 width=200"],
  ["#open_notebook", "#notebook"],
];
/** 英語サンプル用の置換ペア。@dialog の target=title は英語シナリオ（title-en.lim）へ向ける。 */
const RENAME_EN = [
  ["Yuika", "Akari"],
  ...RENAME.slice(2),
  ["target=title", "target=title-en"],
];
const renameWith = (table) => (line) => table.reduce((s, [from, to]) => s.replaceAll(from, to), line);
const rename = renameWith(RENAME);
const renameEn = renameWith(RENAME_EN);
const hasJapanese = (s) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(s);

// ---- 初期ステージ構築 ----

const BG = "@bg hill_dusk.webp";
const BGM = ["@bgm quiet_night.wav", "@wait 2s"];
const LOOP_SE = ["@se gust.wav loop=true channel=1", "@wait 1500ms"];
const KEYFRAME = '@keyframe sway frames="0% rotate=0; 50% rotate=8 x=12; 100% rotate=0"';
const PICTURE = (layer, name) => `@image hill_morning.webp folder=images layer=${layer}${name ? ` name=${name}` : ""} x=320 y=120 width=640 height=360`;
/**
 * 言語ごとの初期ステージ構築コマンドとサンプル用テキスト（「星を待つ丘」テンプレートより。英語文言はトップページのスクリーンショット用翻訳と共通）。
 * A と O はキャラクター ID。
 */
function stageOf(lang) {
  if (lang === "en") {
    const A = "Akari";
    const O = "Sou";
    return {
      A,
      O,
      STAGE: [BG, `@chara ${A} normal at=center`],
      PAIR: [BG, `@chara ${A} normal at=left`, `@chara ${O} normal at=right`],
      NARRATION: ["At the top of the slope stands a small observatory.", "It's an old observatory with a round roof that no one in town uses anymore.", "Tonight, they say, a once-in-a-century meteor shower is coming."],
      AKARI: [`${A} "Made it! Was this hill always this long?"`, `${A} "Then may I wait here until it starts?"`],
      SOU: `${O} "…A visitor. That's rare."`,
      day3: "Day 3",
      dayText: "Day {= game.day}",
      notebook: "Notebook",
      arrived: "I'm here",
      where: "Where are you?",
      as: "???",
    };
  }
  const A = "アカリ";
  const O = "ソウ";
  return {
    A,
    O,
    STAGE: [BG, `@chara ${A} normal at=center`],
    PAIR: [BG, `@chara ${A} normal at=left`, `@chara ${O} normal at=right`],
    NARRATION: ["　坂をのぼりきった先に、小さな天文台がある。", "　丸い屋根の、町のだれも使わなくなった古い天文台だ。", "　今夜は百年に一度の流星群が来るらしい。"],
    AKARI: [`${A}「着いた……っ。この坂、こんなに長かったっけ」`, `${A}「じゃあ、それまでここで待たせてもらってもいいですか」`],
    SOU: `${O}「……お客さんか。めずらしいな」`,
    day3: "今日は 3 日目",
    dayText: "{= game.day} 日目",
    notebook: "手帳",
    arrived: "着いたよ",
    where: "いまどこ？",
    as: "？？？",
  };
}
/** 本文を表示したままクリック待ちせず次のコマンドへ進める行を返す。 */
const shown = (line) => `${line}{noclick}`;

/**
 * コマンドごとのデモ再生仕様。
 * - before / after: サンプル実行前後のセットアップ・後続行（未指定コマンドは標準 STAGE の後にサンプルを実行）
 * - pause: before とサンプル行の間に挟む待機時間（false で待機なし、既定は 800ms）
 * - keep: RENAME による名前置換を行わない場合に true
 * - skip: 再生デモを非表示にする理由文字列
 * - add: サンプルのコマンド行末尾に補うパラメータ（選択肢の効果を視覚化するために width 等が必要な場合）
 * - omit / drop: 「組み立てて再生」UI から除外するパラメータ名 / 選択肢値（この初期ステージでは見た目が変わらないものや専用アセットが必要なもの）
 * - assume: スキーマ上の既定値が未定義のパラメータに対する初期選択値
 * 各サンプルの画面変化と選択肢の有効性は scripts/check-ref-demo.ts で自動検証する。
 */
const specOf = (S) => ({
  // 背景と立ち絵
  // pattern を使う例では method と cross は効かない。切り替え前に本文を出して hide-window の違いを見せる。
  bg: { before: [...S.STAGE, shown(S.NARRATION[0])], omit: ["method", "cross", "keep-text"] },
  // 初登場の立ち絵には差分切り替え演出（swap）が効かないため除外する
  chara: { before: [BG], omit: ["swap"], assume: { flip: "false" } },
  // 被写界深度がかかっていない初期ステージでは on=none を選んでも変化しない
  dof: { drop: { on: ["none"] } },
  "plane-hide": { before: [...S.STAGE, "@plane sky hill_night.webp depth=0.9"] },
  // easing は自動配置で並べ直すときだけ効く
  "chara-config": { before: S.PAIR, pause: false, after: [S.AKARI[0], S.SOU], omit: ["easing"] },
  "chara-hide-all": { before: S.PAIR },
  face: { before: [BG, S.AKARI[0]], pause: false, after: [S.AKARI[1]] },
  "face-off": { before: [BG, `@face ${S.A} smile`, S.AKARI[0]], pause: false, after: [S.AKARI[1]] },
  // 暗転や背景重ね置きでは method=fadeIn が既定の crossfade と同じ見た目になるため選択肢から除外する
  mask: { drop: { method: ["fadeIn"] } },
  "mask-off": { before: [...S.STAGE, "@mask"], drop: { method: ["fadeIn"] } },
  "bg-place": { drop: { method: ["fadeIn"] } },
  // hide-at は立ち絵とウィンドウを一括指定する糖衣パラメータのため、個別の切り替えパラメータのみ提示する
  "scene-change": { before: [...S.STAGE, shown(S.NARRATION[0])], omit: ["hide-at", "stop-bgm"] },
  "reset-camera": { before: [...S.STAGE, "@camera zoom=1.08 y=-10 time=900ms ease=easeOutSine"] },
  "reset-layer-camera": { before: [...S.STAGE, "@layer-camera base zoom=1.2 x=80 time=1s"], omit: ["layer"] },
  transition: { before: [...S.STAGE, "@wait 800ms", "@freeze", "@bg hill_night.webp"], pause: false },
  // 前景画像を配置したレイヤーのみが操作対象になる（他レイヤーを選ぶと何も変化しない）
  "free-image": { before: [...S.STAGE, PICTURE("fg1", "map")], omit: ["layer"] },
  layer: { before: [...S.STAGE, PICTURE("fg2")], omit: ["layer", "visible"] },
  // 全画面サイズの前景色画像のため、配置レイヤーや depth を変えても見た目が変わらない
  image: { omit: ["layer", "depth"] },
  "blend-off": { before: [...S.STAGE, "@blend name=memory color=#ff9966 mode=overlay opacity=180"] },
  // 前景レイヤー（fg0〜fg2）には要素を配置していないため選択肢から除外する
  filter: { drop: { layer: ["fg0", "fg1", "fg2"] } },
  "filter-off": { before: [...S.STAGE, "@filter grayscale=100"], omit: ["layer"] },
  // サンプルの強度（20）は zoom-blur 向けの値で noise / vignette / scanlines では変化が視認しづらく、shader はカスタムシェーダー資産が必要なため除外する
  effect: { drop: { type: ["shader", "noise", "vignette", "scanlines"], layer: ["fg0", "fg1", "fg2"] } },
  "layer-camera": { omit: ["layer"] },
  // 立ち絵をアニメーションさせるサンプルのため、前景レイヤーを選ぶと対象が見つからない
  anim: { omit: ["layer"] },
  "stop-anim": { before: [...S.STAGE, `@anim ${S.A} left-by=400 time=4s`], pause: "1200ms" },
  kanim: { before: [...S.STAGE, KEYFRAME], omit: ["layer", "reset"] },
  // ループ揺れの途中（傾いた状態）で停止させる。ループ終了時に変形が残らない設定のため reset の有無で見た目が変わらない
  "stop-kanim": { before: [...S.STAGE, KEYFRAME, `@kanim ${S.A} keyframe=sway time=600ms loop=true`], pause: "1650ms", omit: ["layer", "reset"] },
  "particles-off": { before: [...S.STAGE, "@particles snow wind=20 layer=front"], pause: "2s" },
  "effect-off": { before: [...S.STAGE, "@effect glitch"], pause: "1500ms" },
  "layer-text": { add: "width=1120", omit: ["layer"] },
  "motion-text": { add: "width=880", omit: ["layer"] },
  html: { before: [...S.STAGE, "@set game.day = 3"], omit: ["layer"] },
  "html-hide": { before: [...S.STAGE, "@html notice x=100 y=80 width=600", `<div style="padding:24px;border-radius:12px;background:rgba(0,0,0,.65);color:#fff;font-size:28px">${S.day3}</div>`, "@end"] },
  // メッセージウィンドウと本文
  // 既に表示中のウィンドウやボタンに対する mode=show は変化が起きないため選択肢から除外する
  window: { before: [...S.STAGE, shown(S.NARRATION[0])], pause: "1500ms", omit: ["mode"] },
  nvl: { before: S.STAGE, after: S.NARRATION },
  vertical: { before: S.STAGE, after: S.NARRATION },
  // 座標指定（x, y）としっぽの向き（tail）は話者の立ち絵が非表示のときに効く（auto は down と同じ見た目になるため除外）
  balloon: { before: [BG], after: [S.AKARI[0]], drop: { tail: ["auto"] } },
  name: { before: S.STAGE, pause: false, after: [S.AKARI[0]] },
  "name-off": { before: [...S.STAGE, `@name ${S.A} as=${S.as}`, S.AKARI[0]], pause: false, after: [S.AKARI[1]] },
  clear: { before: [...S.STAGE, shown(S.NARRATION[0])], pause: "1500ms" },
  peek: { before: [...S.STAGE, shown(S.NARRATION[0])], pause: "1500ms" },
  "menu-button": { before: [...S.STAGE, shown(S.NARRATION[0])], pause: "1500ms", omit: ["mode"] },
  "text-speed": { before: S.STAGE, pause: false, after: S.NARRATION.slice(0, 2) },
  "text-speed-reset": { before: [...S.STAGE, "@text-speed 120ms", S.NARRATION[0]], pause: false, after: [S.NARRATION[1]] },
  auto: { before: S.STAGE, pause: false, after: S.NARRATION },
  "chat-open": { before: [BG], after: [`@chat ${S.A} text="${S.arrived}"`], omit: ["clear"] },
  chat: { before: [BG, `@chat-open ${S.A} me=${S.O}`] },
  "chat-close": { before: [BG, `@chat-open ${S.A} me=${S.O}`, `@chat ${S.A} text="${S.where}" wait=false`], pause: "1500ms" },
  // スタッフロール内の人名は表示テキストでありキャラクター ID ではないため置換しない（keep: true）。
  // leave パラメータはロール完走後（90 秒後）にしか差が出ないため除外する
  "staff-roll": { before: [BG], keep: true, omit: ["leave"] },
  // 入力フォームの初期表示は required や mode を変えても見た目が変わらないため除外する
  "text-input": { keep: true, omit: ["required", "mode"] },
  // 場面転換の区切りで表示される通知のため、直後に @scene-change を実行する
  notify: { after: ["@wait 600ms", "@scene-change hill_night.webp time=600ms"] },
  // 音
  "stop-bgm": { before: [...S.STAGE, ...BGM], pause: false },
  "pause-bgm": { before: [...S.STAGE, ...BGM], pause: false, after: ["@wait 2s"] },
  "resume-bgm": { before: [...S.STAGE, ...BGM, "@pause-bgm", "@wait 1500ms"], pause: false },
  "bgm-volume": { before: [...S.STAGE, ...BGM], pause: false },
  "stop-se": { before: [...S.STAGE, "@se gust.wav loop=true", "@wait 1500ms"], pause: false },
  "pause-se": { before: [...S.STAGE, ...LOOP_SE], pause: false },
  "resume-se": { before: [...S.STAGE, ...LOOP_SE, "@pause-se channel=1", "@wait 1500ms"], pause: false },
  "se-volume": { before: [...S.STAGE, ...LOOP_SE], pause: false },
  // アイテム関連（liminalia.json の items に old_key を定義済み）
  // notify=false にすると獲得トーストが出ず画面が変化しないため除外する
  "item-add": { omit: ["notify"] },
  "item-select": { before: [...S.STAGE, "@item-add old_key notify=false"] },
  // 常駐 HUD テキスト・ボタン、カットイン、漫符（解除系コマンドは解除対象を before で先に表示しておく）
  "hud-text": { before: [...S.STAGE, "@set game.day = 3"], add: "width=1200" },
  "hud-text-off": { before: [...S.STAGE, "@set game.day = 3", `@hud-text day text="${S.dayText}" x=40 y=24 size=28`] },
  "hud-button": { before: [...S.STAGE, "@set game.has_notebook = true"] },
  "hud-button-off": { before: [...S.STAGE, `@hud-button notebook label="${S.notebook}" x=1080 y=24 call=#notebook`] },
  // メッセージウィンドウ非表示の状態で再生するため layer や hide-window を変えても見た目が変わらない
  cutin: { omit: ["layer", "hide-window"] },
  "cutin-hide": { before: [...S.STAGE, "@cutin photo.webp from=left rotate=-3 name=key stay=true"], omit: ["hide-window"] },
  flash: { omit: ["layer"] },
  blink: { omit: ["layer"] },
  burst: { omit: ["layer"] },
  // 方向指定（dir）は流線タイプ（flow）のときのみ有効
  speedlines: { omit: ["dir", "layer"] },
  // type=image はカスタム画像アセットが必要になり、at=auto は汗漫符の既定位置（head-right）と同じになるため除外する
  emote: { drop: { type: ["image"], at: ["auto"] } },
  "emote-off": { before: [...S.STAGE, `@emote ${S.A} sweat at=head-right`] },
  "chara-act-off": { before: [...S.STAGE, `@chara-act ${S.A} step-in time=0ms`, `@chara-act ${S.A} shiver`] },

  // 再生デモを提供しないコマンド（専用アセットやシステム遷移が必要、または視覚・音声変化がないもの）
  "window-image": { skip: "メッセージウィンドウの枠の画像が見本に無い" },
  "text-sound": { skip: "文字の音に使える短い効果音が見本に無い" },
  "text-sound-off": { skip: "文字の音に使える短い効果音が見本に無い" },
  voice: { skip: "ボイスの素材が見本に無い" },
  "voice-auto": { skip: "ボイスの素材が見本に無い" },
  "voice-auto-off": { skip: "ボイスの素材が見本に無い" },
  "stop-voice": { skip: "ボイスの素材が見本に無い" },
  "wait-voice": { skip: "ボイスの素材が見本に無い" },
  "voice-filter": { skip: "ボイスの素材が見本に無い" },
  movie: { skip: "動画の素材が見本に無い" },
  "bg-movie": { skip: "動画の素材が見本に無い" },
  "stop-bg-movie": { skip: "動画の素材が見本に無い" },
  "wait-bg-movie": { skip: "動画の素材が見本に無い" },
  "blend-movie": { skip: "動画の素材が見本に無い" },
  blend: { skip: "重ねる画像（周辺を暗くする画像）が見本に無い" },
  flipbook: { skip: "コマ送りの連番の画像が見本に無い" },
  "flipbook-off": { skip: "コマ送りの連番の画像が見本に無い" },
  describe: { skip: "読み上げのときだけ出す文で、画面は変わらない" },
  investigate: { skip: "調べる場所のデータ（data/investigation.json の places）が見本に無い" },
  "investigate-reset": { skip: "調べる場所のデータ（data/investigation.json の places）が見本に無い" },
  archive: { skip: "図鑑のデータ（data/archive.json）が見本に無い" },
  "archive-unlock": { skip: "図鑑のデータ（data/archive.json）が見本に無い" },
  "glossary-unlock": { skip: "用語集の設定が見本に無い" },
  achieve: { skip: "実績の設定が見本に無い" },
  "achieve-progress": { skip: "実績の設定が見本に無い" },
  "item-remove": { skip: "持ち物を減らすだけで、画面は変わらない" },
  "cg-unlock": { skip: "おまけの画面に記録するだけで、その場の画面は変わらない" },
  "replay-unlock": { skip: "おまけの画面に記録するだけで、その場の画面は変わらない" },
  "replay-end": { skip: "回想の中でしか働かない" },
  wait: { skip: "待つだけで、画面は変わらない" },
  "wait-click": { skip: "クリックを待つだけで、画面は変わらない" },
  "wait-bgm": { skip: "待つだけで、画面は変わらない" },
  "wait-se": { skip: "待つだけで、画面は変わらない" },
  "wait-anim": { skip: "待つだけで、画面は変わらない" },
  "wait-camera": { skip: "待つだけで、画面は変わらない" },
  "wait-transition": { skip: "待つだけで、画面は変わらない" },
  stop: { skip: "止まるだけで、画面は変わらない" },
  freeze: { skip: "画面を止めるだけで、@transition までは何も変わらない" },
  keyframe: { skip: "動きを定義するだけで、画面は変わらない" },
  skip: { skip: "スキップを止めるだけで、画面は変わらない" },
  shortcuts: { skip: "キー操作の設定を変えるだけで、画面は変わらない" },
  config: { skip: "設定の値を変えるだけで、画面は変わらない" },
  fullscreen: { skip: "ブラウザでは、プレイヤーが押したときにしか全画面にできない" },
  quit: { skip: "ゲームを終えるコマンドで、ブラウザの中では見せられない" },
  presence: { skip: "Steam のステータスを変えるだけで、画面は変わらない" },
  "window-title": { skip: "アプリのウィンドウのタイトルを変えるだけで、画面は変わらない" },
  "open-url": { skip: "外部のページを開く" },
  autosave: { skip: "セーブするだけで、画面は変わらない" },
  autoload: { skip: "オートセーブが無いと何も起きない" },
  backlog: { skip: "バックログへの記録を止めるだけで、画面は変わらない" },
  "backlog-add": { skip: "バックログに書き足すだけで、画面は変わらない" },
  "clear-vars": { skip: "変数を消すだけで、画面は変わらない" },
  "clear-stack": { skip: "戻り先を消すだけで、画面は変わらない" },
  "sleep-game": { skip: "ほかのシナリオへ一時的に移る仕組みで、一つの例だけでは見せられない" },
  "awake-game": { skip: "ほかのシナリオへ一時的に移る仕組みで、一つの例だけでは見せられない" },
  "break-game": { skip: "ほかのシナリオへ一時的に移る仕組みで、一つの例だけでは見せられない" },
  checkpoint: { skip: "状態を記録するだけで、画面は変わらない" },
  rollback: { skip: "@checkpoint と組で使い、一つの例だけでは見せられない" },
  "clear-checkpoint": { skip: "記録を消すだけで、画面は変わらない" },
  vibrate: { skip: "スマホを振動させるだけで、画面は変わらない" },
  "vibrate-stop": { skip: "スマホの振動を止めるだけで、画面は変わらない" },
  "check-update": { skip: "更新の配布先の設定が要る" },
  purchase: { skip: "ストアの設定が要る" },
  "restore-purchases": { skip: "ストアの設定が要る" },
});

// ---- デモ用プロジェクトの生成 ----

const reference = JSON.parse(readFileSync(join(site, "src/data/reference.json"), "utf8"));
const commands = reference.flatMap((g) => g.commands).filter((c) => c.example);
const examples = (name) => commands.find((c) => c.name === name).example;
const examplesEn = (name) => {
  const c = commands.find((x) => x.name === name);
  return c.exampleEn ?? c.example;
};

rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "scenario"), { recursive: true });
cpSync(join(template, "assets"), join(root, "assets"), { recursive: true });
// @image と @cutin が参照する assets/images/ を用意する（背景画像をコピーし、@cutin 用の photo.webp は縮小版を生成）
mkdirSync(join(root, "assets/images"), { recursive: true });
cpSync(join(template, "assets/backgrounds/hill_morning.webp"), join(root, "assets/images/hill_morning.webp"));
try {
  execFileSync("cwebp", ["-quiet", "-q", "82", "-resize", "480", "270", join(template, "assets/backgrounds/hill_morning.webp"), "-o", join(root, "assets/images/photo.webp")]);
} catch {
  // cwebp が未導入の環境では元サイズのままコピーする（カットイン動作自体は同じ）
  cpSync(join(template, "assets/backgrounds/hill_morning.webp"), join(root, "assets/images/photo.webp"));
}
// 顔グラフィック表示（@face）用にアカリの立ち絵へ切り抜き範囲を設定し、英語版サンプル用に同じ立ち絵を参照する Akari / Sou を追加する
const cast = JSON.parse(readFileSync(join(template, "cast.json"), "utf8"));
cast.cast["アカリ"].appearances.default.face = { x: 190, y: 40, width: 240, height: 240 };
cast.cast["Akari"] = cast.cast["アカリ"];
cast.cast["Sou"] = cast.cast["ソウ"];
cast.speakers = [...new Set([...(cast.speakers ?? []), "Akari", "Sou"])];
writeFileSync(join(root, "cast.json"), `${JSON.stringify(cast, null, 2)}\n`);
writeFileSync(
  join(root, "liminalia.json"),
  `${JSON.stringify(
    {
      id: ID,
      title: "コマンドの例",
      version: "1.0.0",
      entry: FILE,
      titleScreen: true,
      // 英語版リファレンスは `?lang=en` で起動してシステム UI 文言を英語化する（シナリオ本体は英語で生成した ref-en.lim を実行）
      languages: ["ja", "en"],
      screen: { width: 1280, height: 720 },
      ui: {
        face: { show: "explicit", side: "left" },
        // @nvl の style=letter サンプル用スタイル。通常の NVL モードと視覚的に区別できるよう便箋風の配色とセリフ体を設定する
        nvlStyles: { letter: { background: "#efe6d2", color: "#3a2a1a", font: "serif", valign: "top", padding: [96, 220, 80, 220], fade: 400, names: false } },
      },
      items: { old_key: { name: "古い鍵", description: "錆びている。" } },
      // @chapter-card / @chapter-end のサンプルは番号・タイトル指定を省略するため、対象シナリオを chapters に登録して空の章扉になるのを防ぐ
      chapters: [
        { id: "ch1", number: "第一章", title: "星を待つ丘", subtitle: "THE HILL OF STARS", files: [FILE] },
        { id: "ch1-en", number: "Chapter 1", title: "The hill of stars", subtitle: "Waiting for the meteor shower", files: [FILE_EN] },
      ],
      // リファレンスページから個別コマンドを単発再生する用途のため、オフライン用 Service Worker は生成しない
      build: { browser: { offline: false } },
      // パラメータ変更時の即時再実行プラグイン（`?run=` で渡された行に差し替えて再生する。scripts/ref-demo-run.js）
      plugins: ["./plugins/ref-run"],
    },
    null,
    2,
  )}\n`,
);
// @map-choice（town）サンプル用のマップ定義。マーカー座標は左側の説明パネル（panel=left）と重ならない位置に配置する
mkdirSync(join(root, "data"), { recursive: true });
const townMap = {
  title: "行き先",
  titleEn: "Where to go",
  prompt: "どこへ向かう？",
  promptEn: "Where will you go?",
  background: "hill_morning.webp",
  panel: "left",
  spots: [
    { id: "observatory", label: "天文台", labelEn: "Observatory", rect: { x: 728, y: 278, width: 214, height: 214 }, desc: "丸い屋根の、町のだれも使わなくなった古い天文台。", descEn: "An old observatory with a round roof that no one in town uses anymore." },
    { id: "slope", label: "坂道", labelEn: "Slope", rect: { x: 640, y: 560, width: 220, height: 140 }, desc: "町から丘へのぼる、長い坂道。", descEn: "The long slope from the town up the hill." },
    { id: "ridge", label: "東の尾根", labelEn: "East ridge", rect: { x: 1000, y: 450, width: 260, height: 70 }, desc: "朝もやの向こうに続く山なみ。", descEn: "Mountains that go on beyond the morning mist." },
  ],
};
writeFileSync(join(root, "data/investigation.json"), `${JSON.stringify({ maps: { town: townMap } }, null, 2)}\n`);
// `?lang=en` 起動時に翻訳ファイルの 404 が発生しないよう空の lang/en.json を配置する（英語シナリオは ref-en.lim に直接出力済み）
mkdirSync(join(root, "lang"), { recursive: true });
writeFileSync(join(root, "lang/en.json"), `${JSON.stringify({ language: "en", lines: {} }, null, 2)}\n`);
// 即時再実行プラグイン（ref-run）を配置する。許可トークン表（table.json）は再生対象コマンド確定後に書き込む
const runPlugin = join(root, "plugins/ref-run");
mkdirSync(runPlugin, { recursive: true });
writeFileSync(join(runPlugin, "package.json"), `${JSON.stringify({ name: "ref-demo-run", private: true, type: "module", exports: { "./web": "./web.js" } }, null, 2)}\n`);
cpSync(join(site, "scripts/ref-demo-run.js"), join(runPlugin, "web.js"));
writeFileSync(join(runPlugin, "table.json"), "{}\n");
// @dialog の target=title（英語は title-en）および @html の data-jump="#market" の遷移先シナリオ
writeFileSync(join(root, "scenario/title.lim"), "@bg hill_morning.webp\n　OK を押したので、ジャンプ先の title に移りました。\n@stop\n");
writeFileSync(join(root, "scenario/title-en.lim"), "@bg hill_morning.webp\nYou pressed OK, so the game jumped to the target, title.\n@stop\n");

/** 言語ごとの出力シナリオ名、初期ステージ定義、および再生対象サンプルのマップ。 */
const LANGS = {
  ja: { file: FILE, S: stageOf("ja"), playable: new Map(), intro: "　コマンドのリファレンスの例を、コマンドの名前をラベルにして並べたゲームです。", market: "　市場に着きました。", notebook: "　手帳を開きました。" },
  en: { file: FILE_EN, S: stageOf("en"), playable: new Map(), intro: "A game that lists the examples from the command reference, with each command's name as a label.", market: "You arrived at the market.", notebook: "You opened the notebook." },
};
/** サンプル内の対象コマンド行末尾に spec.add の追加パラメータを付与する。 */
const withAdded = (name, lines, spec) => (spec.add ? lines.map((l) => (l.split(/\s/)[0] === `@${name}` ? `${l} ${spec.add}` : l)) : lines);
const skipped = {};
const skippedEn = {};
for (const c of commands) {
  const ja = specOf(LANGS.ja.S)[c.name] ?? {};
  if (ja.skip) skipped[c.name] = ja.skip;
  else LANGS.ja.playable.set(c.name, { lines: withAdded(c.name, c.example.split("\n").map(ja.keep ? (l) => l : rename), ja), spec: ja });
  const en = specOf(LANGS.en.S)[c.name] ?? {};
  const example = examplesEn(c.name);
  if (en.skip) continue;
  if (hasJapanese(example)) skippedEn[c.name] = "例に日本語の文があり、英語の例が無い";
  else LANGS.en.playable.set(c.name, { lines: withAdded(c.name, example.split("\n").map(en.keep ? (l) => l : renameEn), en), spec: en });
}

/** 指定言語のデモシナリオファイルを書き出し、各コマンドサンプルの行番号範囲（開始行〜終了行）を返す。 */
function writeScenario(lang) {
  const { file, S, playable, intro, market, notebook } = LANGS[lang];
  const out = ["// コマンドのリファレンスの例（site/scripts/prepare-ref-demo.mjs が作る。手で書き換えない）", BG, intro, "@stop"];
  const ranges = new Map();
  for (const [name, { lines, spec }] of playable) {
    const start = out.length + 1;
    out.push("", `# ${name}`, ...(spec.before ?? S.STAGE));
    if (spec.pause !== false) out.push(`@wait ${spec.pause ?? "800ms"}`);
    out.push(...lines, ...(spec.after ?? []), "@stop");
    ranges.set(name, [start, out.length]);
  }
  // @html の data-jump="#market" のジャンプ先と、@hud-button の call=#notebook のサブルーチン（@return で呼び出し元へ戻る）。
  // # standby はリファレンスページがプレイヤーを待機状態で事前ロードする際のエントリラベル（何も描画せず @stop する）
  out.push("", "# market", market, "@stop", "", "# notebook", notebook, "@return", "", "# standby", "@stop", "");
  writeFileSync(join(root, `scenario/${file}.lim`), out.join("\n"));
  return ranges;
}

// 再生非対応（SKIP）のサンプルも構文エラー検知のため一度チェックにかける（アセット未存在系のエラーは SKIP 理由と重複するため除外）
const OWN_MISSING = new Set(["missing-asset", "unknown-file", "unknown-label", "unknown-investigation", "unknown-archive-entry", "unknown-data-key"]);
const unplayed = Object.keys(skipped);
const unplayedLines = unplayed.flatMap((name) => ["", `# ${name}`, ...LANGS.ja.S.STAGE, ...examples(name).split("\n").map(rename), "@stop"]);
writeFileSync(join(root, "scenario/unplayed.lim"), unplayedLines.join("\n"));
writeScenario("ja");
writeScenario("en");
const skippedErrors = {};
for (const d of (await check(root)).filter((d) => d.severity === "error" && d.file === "unplayed" && !OWN_MISSING.has(d.code))) {
  const name = unplayedLines.slice(0, d.line).findLast((l) => l.startsWith("# "))?.slice(2);
  if (name) skippedErrors[name] = [skippedErrors[name], d.message].filter(Boolean).join("。");
}
rmSync(join(root, "scenario/unplayed.lim"));

// `lim check` でエラーになったサンプルを除外してシナリオを再生成する（除外で行番号がずれるためエラーがゼロになるまで繰り返す）
const failed = { ja: {}, en: {} };
/** 最終的なデモシナリオに残った `lim check` の警告一覧（scripts/check-ref-demo.ts で検査結果に含める）。 */
let warnings = [];
for (let round = 0; ; round++) {
  const ranges = { ja: writeScenario("ja"), en: writeScenario("en") };
  /** 診断 d が発生した行から該当する言語とコマンド名を特定する（個別サンプル外の診断なら null）。 */
  const exampleOf = (d) => {
    const lang = d.file === FILE ? "ja" : d.file === FILE_EN ? "en" : null;
    const hit = lang ? [...ranges[lang]].find(([, [a, b]]) => d.line >= a && d.line <= b) : undefined;
    return lang && hit ? { lang, name: hit[0] } : null;
  };
  const diagnostics = await check(root);
  const errors = diagnostics.filter((d) => d.severity === "error");
  // languages に "en" を含めたことで出る未翻訳行の警告（missing-translation）は、英語シナリオを別ファイルで持つ構成のため除外する
  warnings = diagnostics
    .filter((d) => d.severity === "warning" && d.code !== "missing-translation")
    .map((d) => {
      const example = exampleOf(d);
      return { ...(example ?? {}), text: `${d.file}:${d.line} ${d.message}` };
    });
  if (errors.length === 0) break;
  if (round > 3) throw new Error(`lim check のエラーが無くなりません:\n${errors.map((d) => `${d.file}:${d.line} ${d.message}`).join("\n")}`);
  for (const d of errors) {
    const example = exampleOf(d);
    if (!example) throw new Error(`例の外でエラー: ${d.file}:${d.line} ${d.message}`);
    const { lang, name } = example;
    failed[lang][name] = [failed[lang][name], d.message].filter(Boolean).join("。");
    LANGS[lang].playable.delete(name);
  }
}
for (const w of warnings) console.log(`  警告: ${w.text}`);

// ---- パラメータ切り替え UI（「組み立てて再生」）の定義生成 ----

/** UI 上でチップ選択可能なパラメータ型。wait / skip は画面変化がなく、folder は変更するとアセット未存在になるため除外する。 */
const CHOICE_KINDS = new Set(["enum", "variant", "position", "bool"]);
const QUIET = new Set(["wait", "skip", "folder"]);
/** 1 コマンドあたりに表示する切り替え可能パラメータの最大数。 */
const MAX_CHOICES = 4;
/** ダブルクォート内の空白を保持したままコマンド行をトークン配列に分割する（ref-demo-run.js と同一ロジック）。 */
const tokensOf = (line) => line.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
const NAMED = /^([a-z][a-z0-9-]*)=(.*)$/;
const unquote = (s) => (s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s);

/** 指定キャラクター・立ち絵セットに定義されている表情差分マップを返す（未定義なら null）。 */
function variantsOf(who, appearance) {
  const person = cast.cast[who];
  if (!person) return null;
  const sets = person.appearances ?? {};
  const set = sets[appearance ?? ""] ?? sets[person.defaultAppearance ?? ""] ?? sets.default ?? Object.values(sets)[0];
  return set?.variants ?? null;
}

/**
 * サンプルコマンド行から、リファレンスページの「組み立てて再生」でチップ選択できるパラメータ定義を抽出する。
 * line は対象コマンド行（index はサンプル内の行インデックス）、params は選択 UI 定義、tokens は `?run=` で許可するトークン一覧。
 */
function builderOf(name, lines, spec = {}) {
  const command = commands.find((c) => c.name === name);
  const index = lines.findIndex((l) => tokensOf(l)[0] === `@${name}`);
  if (!command || index < 0) return null;
  const line = lines[index];
  const args = tokensOf(line).slice(1);
  const named = new Map(args.flatMap((t) => (NAMED.test(t) ? [[t.match(NAMED)[1], t.match(NAMED)[2]]] : [])));
  const positional = args.filter((t) => !NAMED.test(t));
  const valueOf = (key) => {
    const i = command.positional.indexOf(key);
    return named.get(key) ?? (i >= 0 ? positional[i] : undefined);
  };
  const who = valueOf("who") === undefined ? undefined : unquote(valueOf("who"));
  const variants = who === undefined ? null : variantsOf(who, valueOf("appearance"));
  const valuesOf = (type) => {
    if (type.kind === "enum") return type.values ?? [];
    if (type.kind === "bool") return ["true", "false"];
    if (!variants) return [];
    if (type.kind === "variant") return Object.keys(variants);
    // 立ち位置（position）の候補は基準差分（normal → default → 先頭要素）の frame.positions から取得する
    const base = variants.normal ?? variants.default ?? Object.values(variants)[0];
    return Object.keys(base?.frame?.positions ?? {});
  };
  const found = Object.entries(command.params)
    .filter(([key, p]) => CHOICE_KINDS.has(p.type.kind) && !QUIET.has(key) && !(spec.omit ?? []).includes(key))
    .map(([key, p]) => ({ name: key, kind: p.type.kind, values: valuesOf(p.type).filter((v) => !(spec.drop?.[key] ?? []).includes(v)), default: p.default ?? spec.assume?.[key], required: !!p.required, positional: command.positional.indexOf(key), value: valueOf(key) ?? null }))
    .filter((p) => p.values.length >= 2 && (p.value === null || p.values.includes(p.value)));
  // サンプル行に明示されているパラメータ → enum/variant/position → bool の優先順で最大 MAX_CHOICES 件を選ぶ
  const rank = (p) => (p.value !== null ? 0 : p.kind === "bool" ? 2 : 1);
  const params = found.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).slice(0, MAX_CHOICES).map(({ p }) => p);
  if (params.length === 0) return null;
  const tokens = new Set(args);
  for (const p of params) {
    for (const v of p.values) {
      tokens.add(`${p.name}=${v}`);
      if (p.positional >= 0) tokens.add(v);
    }
  }
  return { index, line, params, tokens: [...tokens] };
}
const buildersOf = (lang) =>
  Object.fromEntries(
    [...LANGS[lang].playable].flatMap(([name, { lines, spec }]) => {
      const b = builderOf(name, lines, spec);
      return b ? [[name, b]] : [];
    }),
  );
const builders = { ja: buildersOf("ja"), en: buildersOf("en") };
/** ref-run プラグインが参照する実行許可テーブル（シナリオ名 → コマンド名 → サンプル行配列、差し替え基準行、許可トークン一覧）。 */
const runTable = Object.fromEntries(
  Object.keys(LANGS).map((lang) => [
    LANGS[lang].file,
    Object.fromEntries(
      [...LANGS[lang].playable].map(([name, { lines }]) => {
        const b = builders[lang][name];
        return [name, { lines, ...(b ? { base: b.line, tokens: b.tokens } : {}) }];
      }),
    ),
  ]),
);
writeFileSync(join(runPlugin, "table.json"), `${JSON.stringify(runTable, null, 2)}\n`);
/** フロントエンド側へ渡すビルダー定義（検証用の tokens 配列はプラグイン専用のため除外する）。 */
const builderList = (lang) => Object.fromEntries(Object.entries(builders[lang]).map(([name, { tokens, ...b }]) => [name, b]));

console.log("● コマンドの例のゲーム");
execFileSync(process.execPath, [lim, "build", root, "browser", "--no-verify"], { cwd: repo, stdio: "inherit" });
const out = join(site, "public/play-ref");
rmSync(out, { recursive: true, force: true });
cpSync(join(root, "dist/browser", ID), out, { recursive: true });

/** ref-demo.json に出力する再生可能サンプル一覧を整形する（識別子置換や add 付与を行った場合は played / added / renamed を記録）。 */
const listOf = (lang, original) =>
  Object.fromEntries(
    [...LANGS[lang].playable].map(([name, { lines, spec }]) => {
      const played = lines.join("\n");
      if (played === original(name)) return [name, {}];
      const renamed = played !== withAdded(name, original(name).split("\n"), spec).join("\n");
      return [name, { played, ...(spec.add ? { added: spec.add } : {}), ...(renamed ? { renamed: true } : {}) }];
    }),
  );
const data = {
  file: FILE,
  playable: listOf("ja", examples),
  fileEn: FILE_EN,
  playableEn: listOf("en", examplesEn),
  builder: builderList("ja"),
  builderEn: builderList("en"),
  skipped,
  skippedEn,
  failed: { ...skippedErrors, ...failed.ja },
  failedEn: failed.en,
  warnings,
};
writeFileSync(join(site, "src/data/ref-demo.json"), `${JSON.stringify(data, null, 2)}\n`);
console.log(`  再生できる例 ${LANGS.ja.playable.size} 件（英語 ${LANGS.en.playable.size} 件）、出さない例 ${Object.keys(skipped).length} 件、組み立てられる例 ${Object.keys(builders.ja).length} 件（英語 ${Object.keys(builders.en).length} 件）`);
for (const [name, message] of Object.entries(data.failed)) console.log(`  lim check を通らない例: @${name}: ${message}`);
for (const [name, message] of Object.entries(data.failedEn)) console.log(`  lim check を通らない英語の例: @${name}: ${message}`);
