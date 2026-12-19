import type { Value } from "@liminalia/sdk";
import { defineCommandPlugin, defineState, PLUGIN_API_VERSION, t, withEnglish, type CommandDefinition, type CommandEnglish } from "@liminalia/sdk";

/** stage.extra に保存する状態のキー。他プラグインとの衝突を避けるためプラグイン名をプレフィックスに付ける。 */
export const STAMPS_KEY = "stamp.list";

export interface Stamp {
  image: string;
  x: number;
  y: number;
}

/** 型付きのプラグイン状態定義。コマンドの apply と Web 描画側の restorers で共有し、as unknown as Value のキャストを不要にする。 */
export const stamps = defineState<Stamp[]>(STAMPS_KEY, () => []);

export function readStamps(extra: Record<string, Value>): Stamp[] {
  return stamps.read(extra);
}

const stamp: CommandDefinition = {
  name: "stamp",
  summary: "画面にスタンプを押す。@stamp-clear で消すまで残る",
  positional: ["image"],
  params: {
    image: t.required(t.asset("images", "スタンプの画像")),
    // 数値範囲を指定すると、範囲外の値を lim check が検出し、Studio の入力欄にも同じ範囲制約が適用される
    x: t.number("中心の横位置（px）", "640", { min: 0 }),
    y: t.number("中心の縦位置（px）", "360", { min: 0 }),
    wait: t.bool("押し終わるまで次に進まない", true),
  },
  example: "@stamp stamps/ok.png x=900 y=200",
  waits: true,
  // ここでは状態の更新のみを行い、実際の描画は web 側が状態とパラメータから行う
  apply(args, extra) {
    stamps.update(extra, (list) => void list.push({ image: String(args.image), x: Number(args.x), y: Number(args.y) }));
  },
  // コマンド行単位のバリデーション（パラメータの組み合わせチェック）。fix を返すと Studio にクイックフィックスが表示される
  validate(args) {
    if (args.x !== undefined && args.x === args.y && args.x !== "640")
      return [{ severity: "info", code: "stamp-diagonal", message: `スタンプを対角線の上（${args.x}, ${args.y}）に置いています`, messageEn: `The stamp is on the diagonal (${args.x}, ${args.y})` }];
  },
};

/** 一瞬だけ表示して消えるスタンプ。セーブ状態には残さず、Web 描画側の ctx.scope で破棄するサンプル。 */
const stampBurst: CommandDefinition = {
  name: "stamp-burst",
  summary: "スタンプを一瞬だけ押して消す（状態に残さない）。notice を書くと通知も出す",
  positional: ["image"],
  params: {
    image: t.required(t.asset("images", "スタンプの画像")),
    x: t.number("中心の横位置（px）", "640"),
    y: t.number("中心の縦位置（px）", "360"),
    time: t.duration("出しておく時間", "600ms"),
    notice: t.string("あわせて出す通知の文"),
    wait: t.bool("消えるまで次に進まない", true),
    // クリックで演出をスキップできるコマンドに付与するパラメータ
    skip: t.skip(),
  },
  example: "@stamp-burst stamps/ok.png notice=確かめました",
  waits: true,
  // apply も run も持たないコマンドは、状態を変更せず Web 描画側へイベントを渡すだけになる
};

/** 選択肢として提示するスタンプ画像パスの配列（images パラメータのカンマ区切り文字列を分割）。 */
export function pickImages(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * 押すスタンプをプレイヤーに画面上で選ばせ、選択された画像パスを変数に格納するインタラクティブ画面のサンプル（スタンプの配置自体は `@stamp (game.stamp)` で行う）。
 * Web 描画側は選択 UI を表示してクリックされた画像パスを返す。返値がない場合（ヘッドレス実行や自動テスト時）は、同じ画像一覧を通常の選択肢として
 * ctx.pick に渡して選択させる。これにより全ルートテストや lim playtest でも各分岐を網羅できる。
 */
const stampPick: CommandDefinition = {
  name: "stamp-pick",
  summary: "押すスタンプを画面で選ばせ、選んだ画像を変数に入れる",
  params: {
    images: t.required(t.string("選ばせる画像（image フォルダからのパスを , で区切る）")),
    variable: { type: { kind: "variable" }, default: "game.stamp", doc: "選んだ画像を入れる変数" },
  },
  example: "@stamp-pick images=stamps/ok.png,stamps/ng.png",
  waits: true,
  async run(args, ctx) {
    const images = pickImages(args.images);
    // 選択画面の表示中にセーブされた場合、ロード時にこのコマンドから再開させる
    ctx.resumeHere();
    const answer = await ctx.present(args, true);
    const image = await ctx.pick(
      images.map((i) => ({ label: i, target: null, value: i })),
      typeof answer === "string" && images.includes(answer) ? answer : null,
    );
    if (image) ctx.runtime.setVariable(String(args.variable), image);
  },
  // 自動テスト（lim playtest、lim shot、全ルートテスト）では UI を表示せず undefined を返し、上の ctx.pick の選択肢分岐に委ねる
  autoplay: () => undefined,
};

/** 操作途中の状態をセーブできる、宣言的 interaction（2 段階確認画面）のサンプル。 */
export const stampChallenge: CommandDefinition = {
  name: "stamp-challenge",
  summary: "照合用のスタンプを確認する",
  params: {},
  example: "@stamp-challenge",
  waits: true,
  interaction: {
    id: "stamp.challenge",
    version: 1,
    schema: {
      type: "object",
      properties: { blue: { type: "boolean" }, red: { type: "boolean" } },
      required: ["blue", "red"],
      additionalProperties: false,
    },
    initialState: { blue: false, red: false },
    entry: "inspect",
    screens: {
      inspect: [
        { id: "blue", label: "青い印を見る", when: "!state.blue", next: "inspect", state: "{ blue: true, red: state.red }" },
        { id: "red", label: "赤い印を見る", when: "!state.red", next: "inspect", state: "{ blue: state.blue, red: true }" },
        { id: "submit", label: "照合する", when: "state.blue && state.red", next: null, gamePatches: [{ path: "game.stampMatched", value: "true" }] },
        { id: "cancel", label: "照合をやめる", next: null, gamePatches: [{ path: "game.stampMatched", value: "false" }] },
      ],
    },
  },
};

const stampClear: CommandDefinition = {
  name: "stamp-clear",
  summary: "押したスタンプをすべて消す",
  params: {},
  example: "@stamp-clear",
  apply(_args, extra) {
    stamps.clear(extra);
  },
};

/**
 * 英語の概要とパラメータ説明（Studio や VS Code 拡張の英語 UI、および `lim reference --lang en` で参照される）。
 * 各コマンド定義の summaryEn / docEn に直接記述してもよいが、マップにまとめると翻訳を一括管理しやすい。
 */
const ENGLISH: Record<string, CommandEnglish> = {
  "stamp-challenge": { summary: "Check the matching stamps", example: "@stamp-challenge" },
  stamp: {
    summary: "Puts a stamp on the screen. It stays until @stamp-clear",
    params: { image: "Stamp image", x: "Horizontal position of the center (px)", y: "Vertical position of the center (px)", wait: "Don't go on until the stamp is placed" },
  },
  "stamp-burst": {
    summary: "Shows a stamp for a moment and removes it (not kept in the state). With notice, also shows a notice",
    params: { image: "Stamp image", x: "Horizontal position of the center (px)", y: "Vertical position of the center (px)", time: "How long it stays", notice: "Text of the notice shown with it", wait: "Don't go on until it disappears" },
    example: "@stamp-burst stamps/ok.png notice=Checked",
  },
  "stamp-pick": {
    summary: "Lets the player choose a stamp on a screen and puts the chosen image in a variable",
    params: { images: "Images to choose from (paths in the image folder, separated by ,)", variable: "Variable that gets the chosen image" },
  },
  "stamp-clear": { summary: "Removes all stamps" },
};

export default defineCommandPlugin({
  name: "stamp",
  // このプラグインが対象とするプラグイン API バージョン（エンジン側より新しい場合は lim check が警告する）
  apiVersion: PLUGIN_API_VERSION,
  commands: withEnglish([stamp, stampBurst, stampPick, stampClear, stampChallenge], ENGLISH),
  // カスタム式関数。シナリオ内の式から stamp_label("stamps/ok.png") のように呼び出せる（lim check が関数名と引数の個数を検証する）
  functions: {
    stamp_label: { args: 1, doc: "スタンプの画像のパスから、表示の名前（拡張子とフォルダを外したもの）", docEn: "Display name from a stamp image path (without the folder and extension)", usage: ['stamp_label("stamps/ok.png")'], run: ([path]) => String(path ?? "").replace(/^.*\//, "").replace(/\.[^.]+$/, "") },
  },
  // @stamp-pick が既定で書き込むゲーム変数。未定義変数やタイポと誤判定されないよう lim check に宣言しておく
  variables: ["game.stamp"],
  // プロジェクト全体のカスタム検証。スタンプ帳（data/stamps.json）に記録された画像のうち、アセットが存在しないものを診断として返す
  check(project) {
    const memos = (project.data("stamps.json") ?? {}) as Record<string, string>;
    return Object.keys(memos)
      .filter((image) => !project.assetExists("image", image))
      .map((image) => ({
        severity: "warning" as const,
        code: "stamp-memo-orphan",
        message: `スタンプ帳のメモの画像 ${image} が素材にありません`,
        messageEn: `The image ${image} of a stamp memo isn't in the assets`,
        file: "data/stamps.json",
      }));
  },
});
