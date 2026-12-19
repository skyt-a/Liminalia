import type { ExtraConfig, Flow, ItemsConfig, UiConfig } from "@liminalia/lang";
import { createState, toSaveData, type SaveData, type Value } from "@liminalia/runtime";
import type { LogEntry } from "../system/backlog.ts";
import type { ScreenInfo } from "@liminalia/studio/protocol";
import { SCREEN_CATALOG, SYSTEM_SCREEN_VARS, type Bilingual } from "../system/screen-catalog.ts";
import type { SlotRecord } from "../system/storage.ts";

/**
 * Studio の「ゲームの画面」プレビューに投入するモックデータ（セーブ、バックログ、おまけ、図鑑、持ち物、フローチャート等）と、
 * 標準画面カタログ（`system/screen-catalog.ts`）ごとの起動手順定義。モックデータはすべてこのファイルに集約する。
 * 特定作品の固有名詞やシナリオは持ち込まず、中立なサンプル名（案内人、旅人、灯台など）で構成する。
 * DOM に依存しないため Node 環境からもインポートでき、開発サーバーから Studio への画面一覧提供や `test/screen-preview.test.ts` の網羅性検証にも使われる。
 *
 * プレビュー URL パラメータ（開発サーバー専用、ビルド成果物には含まれない）:
 *   `/?ui-preview=screen&screen=<画面ID>`
 *     `&state=empty|long`              データ状態（省略時は `filled`。`SCREEN_SAMPLES` の `states` に定義された状態のみ有効）
 *     `&orientation=portrait|landscape` 画面の向き（省略時はプロジェクト設定のまま。`portrait` で縦画面レイアウトを適用）
 *     `&lang=<言語>`                   UI 表示言語（プロジェクトの `languages` 未登録でもプレビュー中のみ一時追加）
 *     `&theme=<テーマID>`              適用するテーマプリセット名（`liminalia.json` 本体は書き換えない）
 *     `&bg=<backgrounds相対パス>`      プレビュー背景画像（省略時は自動生成 SVG）
 *     `&sample-lang=en`                モックデータの言語（省略時は表示言語に追従）
 *     `&still=1`                       入場アニメーションをスキップして静止状態で表示（スクリーンショット撮影用）
 * 表示完了時に `<html>` の `data-lm-screen-preview` が `"ready"`（失敗時は `"failed"`）になり、`window.__liminaliaScreenPreview` の更新と
 * 親ウィンドウ（Studio）への `liminalia:screen-preview` メッセージ送信（`ScreenPreviewReport`）が行われる。
 */

/** モックデータの状態種別（`filled` は通常データあり、`empty` は空状態、`long` は長文折り返し確認用）。 */
export type SampleState = "filled" | "empty" | "long";
/** モックデータの言語コード。 */
export type SampleLanguage = "ja" | "en";

export interface SampleContext {
  lang: SampleLanguage;
  state: SampleState;
  /** プレビュー背景画像のパス（`backgrounds` 配下）。 */
  bg: string;
}

/** プレビュー専用シナリオの仮想ファイル名（プロジェクト実ファイルと衝突しない名前。`main.ts` の `PREVIEW_FILE` と共通）。 */
export const SAMPLE_FILE = "__ui_preview__";
/** モック画像アセットの仮想パスプレフィックス（どのアセット種別でもこのプレフィックスなら生成 SVG の data URL を返す）。 */
export const SAMPLE_ASSET = "__sample__/";

/**
 * 画面プレビューの起動方式:
 * - `page`: サンプルページを表示したクリック待ち状態で止める
 * - `open`: サンプルページ表示後に標準画面を名前指定で開く（`@open-screen` 相当）
 * - `script`: 画面専用のサンプルシナリオ行を実行して対象 UI を表示する（選択肢、エンディング、標準コマンド画面など）
 * - `backlog`: モック履歴を含むセーブデータをロードしてからバックログ画面を開く
 * - `confirm`: サンプルページ上で「タイトルへ戻る」実行時の確認ダイアログを開く
 * - `toast`: サンプルページ上にトースト通知を表示した状態にする
 * - `term`: 用語を含むサンプルページ上で用語リンクを開いて解説ポップアップを表示する
 * - `title`: タイトル画面、`warning`: コンテンツ注意書き、`splash`: 起動スプラッシュ演出
 */
export type ScreenHow = "page" | "open" | "script" | "backlog" | "confirm" | "toast" | "term" | "title" | "warning" | "splash";

export interface ScreenSample {
  /** 起動方式（プレビュー非対応の画面では省略し、`why` に理由を記載する）。 */
  how?: ScreenHow;
  /** `how: "open"` のときに `openScreenByName` へ渡す画面名。 */
  screen?: string;
  /** `filled` 以外に切り替え可能なデータ状態一覧。 */
  states?: readonly Exclude<SampleState, "filled">[];
  /** 表示完了の判定に使う要素の CSS セレクタ（省略時はカタログの `classes[0]` を使用。プラグイン差し替え画面では不使用）。 */
  shows?: string;
  /** プレビュー非対応画面の理由説明（画面一覧 UI に表示）。 */
  why?: Bilingual;
}

/** 各画面 ID（`system/screen-catalog.ts`）に対応するプレビュー定義。カタログに画面を追加した場合はここにも定義が必要（テストで検証）。 */
export const SCREEN_SAMPLES: Readonly<Record<string, ScreenSample>> = {
  gate: { why: { ja: "作品の設定を読む前に出す黒い面で、見た目は変わりません", en: "A black layer shown before the game's settings are read; its look doesn't change" } },
  splash: { how: "splash" },
  warning: { how: "warning", states: ["long"] },
  title: { how: "title", states: ["empty", "long"] },
  message: { how: "page", states: ["long"] },
  name: { how: "page", states: ["long"] },
  glyph: { how: "page" },
  choice: { how: "script", states: ["long"], shows: ".choices button, .lm-choices-custom" },
  menuBar: { how: "page" },
  indicator: { how: "script", shows: ".lm-indicator:not([hidden])" },
  menu: { how: "open", screen: "menu" },
  saveload: { how: "open", screen: "load", states: ["empty", "long"] },
  config: { how: "open", screen: "config" },
  backlog: { how: "backlog", states: ["empty", "long"] },
  confirm: { how: "confirm" },
  ending: { how: "script", states: ["long"] },
  extra: { how: "open", screen: "extra", states: ["empty", "long"] },
  flowchart: { how: "open", screen: "flowchart", states: ["empty", "long"] },
  help: { how: "open", screen: "help" },
  items: { how: "open", screen: "items", states: ["empty", "long"] },
  dialog: { how: "script", states: ["long"] },
  notice: { how: "script", states: ["long"] },
  toast: { how: "toast" },
  term: { how: "term", states: ["long"] },
  captions: { how: "script", states: ["long"] },
  rotate: { why: { ja: "スマホを縦に持ったときだけ出る案内です", en: "Only shown when a phone is held upright" } },
  feedback: { why: { ja: "lim build --feedback で書き出したテスト版だけに出ます", en: "Only in playtest builds made with lim build --feedback" } },
  archive: { how: "script", states: ["empty", "long"] },
  investigate: { how: "script", states: ["long"] },
  "map-choice": { how: "script", states: ["long"] },
  chapter: { how: "script", states: ["long"] },
  cutin: { how: "script" },
  hud: { how: "script", states: ["long"] },
  chat: { how: "script", states: ["empty", "long"] },
};

// ---- テキスト生成ヘルパー ----

const T = (c: SampleContext, ja: string, en: string) => (c.lang === "en" ? en : ja);
const long = (c: SampleContext) => c.state === "long";
/** シナリオコマンド用のダブルクォート文字列リテラルを生成する。 */
const q = (s: string) => JSON.stringify(s);

/** モック話者の表示名ペア（プロジェクトの `cast.json` には存在しないためプレビュー中のみ話者登録する）。 */
export function sampleSpeakers(c: SampleContext): { guide: string; traveler: string } {
  return long(c) ? { guide: T(c, "とても長い肩書きを持っている案内人", "The guide with a remarkably long title"), traveler: T(c, "遠い町から来た旅人", "A traveler from a faraway town") } : { guide: T(c, "案内人", "Guide"), traveler: T(c, "旅人", "Traveler") };
}

function pageText(c: SampleContext): string {
  if (long(c))
    return T(
      c,
      "これは見本の長い台詞です。文字の大きさや色、行の間、メッセージウィンドウの形と、文が長くなったときの折り返しを、ここで確かめられます。三行、四行と続いても、ウィンドウの中に収まっているか、名前欄と重なっていないかを見てください。",
      "This is a long sample line. Check the text size and color, the line spacing, the shape of the message window and how long text wraps. Even when it runs to three or four lines, make sure it stays inside the window and clear of the name box.",
    );
  return T(c, "これは見本の台詞です。文字の大きさや色、メッセージウィンドウの形をここで確かめられます。", "This is a sample line. Check the text size and color and the shape of the message window here.");
}

// ---- モック画像生成 ----

/** 文字列から決定論的なハッシュ整数を生成する（同じ名前なら常に同じ配色の画像になる）。 */
function seed(name: string): number {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/**
 * プレビュー用のモック SVG 画像（data URL）を生成する。空のグラデーション・太陽・丘のシルエットで構成し、配色は `name` から決定する。
 * `name` に `"portrait"` を含む場合は縦長、`"square"` を含む場合は正方形で生成する。
 */
export function sampleImage(name: string): string {
  const s = seed(name);
  const hue = s % 360;
  const hue2 = (hue + 40 + ((s >> 9) % 80)) % 360;
  const [w, h] = name.includes("portrait") ? [900, 1600] : name.includes("square") ? [800, 800] : [1600, 900];
  const sun = { x: Math.round(w * (0.55 + ((s >> 3) % 30) / 100)), y: Math.round(h * (0.22 + ((s >> 5) % 15) / 100)), r: Math.round(Math.min(w, h) * 0.09) };
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 42% 30%)"/><stop offset="1" stop-color="hsl(${hue2} 48% 70%)"/></linearGradient></defs>`,
    `<rect width="${w}" height="${h}" fill="url(#g)"/>`,
    `<circle cx="${sun.x}" cy="${sun.y}" r="${sun.r}" fill="hsl(${(hue + 180) % 360} 70% 90%)" opacity="0.85"/>`,
    `<path d="M0 ${h * 0.7} C ${w * 0.2} ${h * 0.6} ${w * 0.35} ${h * 0.78} ${w * 0.55} ${h * 0.68} S ${w * 0.85} ${h * 0.62} ${w} ${h * 0.7} V${h} H0Z" fill="hsl(${hue} 30% 22%)" opacity="0.9"/>`,
    `<path d="M0 ${h * 0.82} C ${w * 0.25} ${h * 0.76} ${w * 0.45} ${h * 0.9} ${w * 0.65} ${h * 0.82} S ${w * 0.9} ${h * 0.78} ${w} ${h * 0.84} V${h} H0Z" fill="hsl(${hue} 35% 13%)"/>`,
    `</svg>`,
  ].join("");
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** `sampleImage` に対応する仮想アセットパスを生成する。 */
const img = (name: string) => `${SAMPLE_ASSET}${name}`;

// ---- サンプルシナリオ生成 ----

/** サンプルシナリオ共通の初期化コマンド列（背景とメッセージウィンドウを待機時間なしで即時表示）。 */
function setup(c: SampleContext): string[] {
  return ["@text-speed 0ms", `@bg ${q(c.bg)} time=0ms`, "@window show"];
}

/** 言語に応じた台詞行（日本語は `話者「…」`、英語は `話者 "…"`）を生成する。 */
const say = (c: SampleContext, name: string, text: string) => (c.lang === "en" ? `${name} "${text}"` : `${name}「${text}」`);

/** 標準サンプルページ 1 行分の台詞を生成する。 */
function page(c: SampleContext): string {
  return say(c, sampleSpeakers(c).guide, pageText(c));
}

/**
 * `SAMPLE_FILE` のシナリオ全文を生成する。`how: "script"` の画面は画面別の専用コマンド列、それ以外は基本サンプルページを配置する。
 * 選択肢などのジャンプ先は `# end` に統一し、ベースセーブから先頭実行する。
 */
export function sampleScript(id: string, c: SampleContext): string {
  const body = SCREEN_SAMPLES[id]?.how === "script" ? screenLines(id, c) : [...(id === "backlog" ? ["@backlog off"] : []), ...(id === "items" ? sampleItemLines(c) : []), id === "term" ? termPage(c) : page(c)];
  // チャット画面プレビューでは通常メッセージウィンドウを非表示にし、吹き出しのみを表示する
  const head = id === "chat" ? setup(c).map((l) => (l === "@window show" ? "@window hide" : l)) : setup(c);
  return [...head, ...body, "@stop", "# end", "@stop"].join("\n");
}

/** 用語ポップアップ確認用の、用語を含む台詞行を生成する。 */
function termPage(c: SampleContext): string {
  const g = sampleGlossary(c)[0]!;
  return say(c, sampleSpeakers(c).guide, T(c, `${g.term}に会ったら、道を尋ねてください。`, `If you meet the ${g.term}, ask them the way.`));
}

/** `how: "script"` の各画面を表示するためのシナリオコマンド列を返す。 */
function screenLines(id: string, c: SampleContext): string[] {
  const { guide, traveler } = sampleSpeakers(c);
  switch (id) {
    case "choice": {
      const options = long(c)
        ? [T(c, "灯台の上まで階段を上り、遠くの海を見渡してから、町へ戻る道を探す", "Climb the lighthouse stairs, look out over the far sea, then look for the road back to town"), T(c, "港の市場で、案内人に聞いた古い地図を売っている店を探す", "Find the shop in the harbor market that sells the old map the guide mentioned"), T(c, "今日はここで休む", "Rest here today")]
        : [T(c, "灯台へ行く", "Go to the lighthouse"), T(c, "港の市場を見る", "Look around the harbor market"), T(c, "今日は休む", "Rest today")];
      return ["@choice", ...options.map((o) => `  - ${o} -> #end`), "@end"];
    }
    case "indicator":
      return ["@auto start", page(c), say(c, guide, T(c, "オートで進んでいます。", "Auto mode is on.")), "@wait 3600s"];
    case "ending":
      return [`@title-screen ending=good title=${q(long(c) ? T(c, "長い旅の終わりに灯台の明かりを見上げた日", "The day we looked up at the lighthouse at the end of a long journey") : T(c, "灯台の明かり", "The lighthouse light"))}`];
    case "dialog":
      return [`@dialog ${q(long(c) ? T(c, "これは見本の確認です。長い文のときに、ダイアログの中で折り返して、ボタンと重ならないかを確かめてください。先へ進みますか？", "This is a sample confirmation. Check that long text wraps inside the dialog and stays clear of the buttons. Do you want to go on?") : T(c, "これは見本の確認です。先へ進みますか？", "This is a sample confirmation. Go on?"))} type=confirm`];
    case "notice":
      return [
        `@notify ${q(T(c, "港の市場が開きました", "The harbor market is open"))} title=${q(T(c, "お知らせ", "Notice"))} time=3600s max=4`,
        `@notify ${q(long(c) ? T(c, "灯台の記録に新しいページが加わりました。図鑑から読み返せます", "A new page was added to the lighthouse log. You can read it again in the archive") : T(c, "記録が増えました", "A new entry was added"))} kind=success time=3600s max=4`,
        `@notify ${q(T(c, "道が分かれています", "The road splits here"))} kind=warning time=3600s max=4`,
        page(c),
      ];
    case "captions":
      // 字幕は一定時間で消えるためループで再表示し続ける（SE 音声自体はモックパスで字幕のみ表示させる）
      return ["# captions", `@se ${q(img("se"))} caption=${q(long(c) ? T(c, "［遠くで汽笛が長く鳴り、波の音が重なる］", "[A ship's horn sounds long in the distance over the waves]") : T(c, "［汽笛が鳴る］", "[A ship's horn sounds]"))}`, "@wait 2000ms", "@jump #captions"];
    case "archive":
      return [...(c.state === "empty" ? [] : sampleArchive(c).entries.map((e) => `@archive-unlock ${e.id} notify=false`)), "@archive"];
    case "investigate":
      return ["@investigate sample opening=false"];
    case "map-choice":
      return ["@map-choice sample result=temp.where"];
    case "chapter":
      return [
        `@chapter-card number=${q(T(c, "第一章", "Chapter 1"))} title=${q(long(c) ? T(c, "灯台へ続く長い坂道と、港に残された古い地図", "The long slope to the lighthouse and the old map left at the harbor") : T(c, "灯台へ", "To the lighthouse"))} subtitle=${q(T(c, "見本の章", "A sample chapter"))} time=3600s fade=0ms`,
      ];
    case "cutin":
      return [`@cutin ${q(img("cutin-square"))} width=360 height=360 stay=true in=0ms`, page(c)];
    case "hud":
      return [
        `@hud-button sample call=#end label=${q(T(c, "地図", "Map"))} x=40 y=40`,
        `@hud-text day text=${q(long(c) ? T(c, "三日目の夕方、港の近く", "Day 3, evening, near the harbor") : T(c, "三日目", "Day 3"))} x=40 y=110`,
        page(c),
      ];
    case "chat": {
      const lines = c.state === "empty" ? [] : [
        `@chat ${q(traveler)} text=${q(T(c, "いまどこ？", "Where are you?"))} wait=false`,
        `@chat ${q(guide)} text=${q(long(c) ? T(c, "灯台の下にいます。坂を上ってくると、右手に古い門が見えるので、そこをくぐってください。", "I'm below the lighthouse. As you come up the slope you'll see an old gate on your right; go through it.") : T(c, "灯台の下です", "Below the lighthouse"))} wait=false`,
        `@chat ${q(traveler)} text=${q(T(c, "すぐ行きます", "On my way"))} wait=false`,
      ];
      return [`@chat-open ${q(T(c, "案内人", "Guide"))} me=${q(traveler)}`, ...lines, `@chat ${q(guide)} text=${q(T(c, "待っています", "I'll wait"))}`];
    }
  }
  return [page(c)];
}

// ---- セーブデータとバックログ ----

/** サンプルシナリオ先頭から開始する初期セーブデータを生成する。 */
export function sampleSave(): SaveData {
  return toSaveData(createState(SAMPLE_FILE));
}

const DATES = ["2026-04-12T21:34:00", "2026-04-11T08:05:00", "2026-04-09T23:51:00", "2026-04-03T14:20:00", "2026-03-28T19:02:00", "2026-03-15T10:47:00"];

/** モック用のセーブスロット一覧（通常スロット、クイックセーブ、オートセーブ）を生成する。`empty` 状態では空配列。 */
export function sampleSlots(c: SampleContext): [slot: number | "quick" | "auto:0", record: SlotRecord][] {
  if (c.state === "empty") return [];
  const save = sampleSave();
  const chapter = (n: number) => (long(c) ? T(c, `第${n}章　灯台へ続く長い坂道と、港に残された古い地図`, `Chapter ${n}: The long slope to the lighthouse and the old map left at the harbor`) : T(c, `第${n}章　灯台へ`, `Chapter ${n}: To the lighthouse`));
  const titles = long(c)
    ? [pageText(c), T(c, "港の市場で、古い地図を売っている店を探して、細い路地を何度も曲がった。", "In the harbor market I turned down narrow alley after alley, looking for the shop that sells the old map.")]
    : [T(c, "灯台の明かりが、海の向こうで揺れていた。", "The lighthouse light flickered across the sea."), T(c, "港の市場は、朝からにぎやかだった。", "The harbor market was busy from early morning."), T(c, "地図の端に、知らない町の名前があった。", "At the edge of the map was the name of a town I didn't know.")];
  const record = (i: number, extra: Partial<SlotRecord> = {}): SlotRecord => ({
    version: 1,
    save,
    date: DATES[i % DATES.length]!,
    title: titles[i % titles.length]!,
    thumb: sampleImage(`slot-${i}`),
    chapter: chapter(1 + (i % 3)),
    playTime: (3 + i * 47) * 60_000 + i * 13_000,
    ...extra,
  });
  return [
    [0, record(0, { memo: long(c) ? T(c, "灯台の前の分かれ道。左を選んだあとで、右の道も確かめに戻るためのセーブ。", "The fork before the lighthouse. Saved to come back and try the right path after taking the left.") : T(c, "分かれ道の前", "Before the fork") })],
    [1, record(1, { locked: true })],
    [2, record(2)],
    [3, record(3, { memo: T(c, "見本のメモ", "A sample memo") })],
    [5, record(4)],
    ["quick", record(5)],
    ["auto:0", record(1)],
  ];
}

/** モック用のバックログ履歴（ボイス付き、同時発話、選択済み選択肢、ルビを含む）を生成する。`empty` 状態では空配列。 */
export function sampleLog(c: SampleContext): LogEntry[] {
  if (c.state === "empty") return [];
  const { guide, traveler } = sampleSpeakers(c);
  const at = (line: number) => ({ file: SAMPLE_FILE, line });
  const voice = (file: string, who: string) => ({ file: `${SAMPLE_ASSET}${file}.ogg`, volume: 1, folder: "voice", who });
  const text = (s: string) => [{ text: s }];
  const longer = (s: string, more: string) => (long(c) ? `${s}${more}` : s);
  return [
    { speaker: null, at: at(1), parts: text(longer(T(c, "坂道を上ると、海の向こうに灯台が見えた。", "At the top of the slope, a lighthouse came into view across the sea."), T(c, "風は冷たく、港の方からは市場のにぎわいがかすかに届いていた。どこかで汽笛が鳴り、鳥が一斉に飛び立った。", " The wind was cold, and the bustle of the market drifted up faintly from the harbor. Somewhere a ship's horn sounded and the birds took off all at once."))) },
    { speaker: guide, at: at(2), parts: text(longer(T(c, "「ようこそ。ここから先は、私が案内します」", "\"Welcome. I'll show you the way from here.\""), T(c, "「足元が悪いので、手すりにつかまりながら、ゆっくり上ってきてください」", " \"The footing is poor, so hold the rail and come up slowly.\""))), voice: voice("guide-1", guide) },
    { speaker: traveler, at: at(3), parts: text(T(c, "「よろしくお願いします」", "\"Thank you.\"")), voice: voice("traveler-1", traveler) },
    { speaker: guide, at: at(4), parts: text(T(c, "「では、行きましょう」", "\"Then let's go.\"")), voice: { ...voice("guide-2", guide), also: [voice("traveler-2", traveler)] }, with: [{ speaker: traveler }] },
    { speaker: null, at: at(5), parts: text(T(c, "灯台へ行く", "Go to the lighthouse")), choice: true },
    { speaker: null, at: at(6), parts: c.lang === "en" ? text("The old keeper's hut still had its light on.") : [{ text: "古い" }, { text: "灯台守", ruby: "とうだいもり" }, { text: "の小屋には、まだ明かりがついていた。" }] },
    { speaker: traveler, at: at(7), parts: text(longer(T(c, "「誰か住んでいるんですか」", "\"Does someone live there?\""), T(c, "「こんなに風の強い場所で、ひとりで暮らすのは大変そうですね」", " \"Living alone somewhere this windy must be hard.\""))) },
  ];
}

// ---- おまけ・用語集・持ち物・図鑑・フローチャート ----

/** モック用の用語集定義（用語ポップアップおよびおまけの用語集タブで共用）。 */
export function sampleGlossary(c: SampleContext): NonNullable<ExtraConfig["glossary"]> {
  /** 日本語表示時のみ読み仮名（一覧ソートおよび見出しルビ用）を付与する。 */
  const reading = (r: string) => (c.lang === "en" ? {} : { reading: r });
  return [
    { id: "keeper", term: T(c, "灯台守", "lighthouse keeper"), ...reading("とうだいもり"), group: T(c, "人", "People"), description: long(c) ? T(c, "灯台の明かりを守る人。夜ごとに火を確かめ、霧の日には鐘を鳴らして船に岬の場所を知らせる。町の人からは、昔の話をよく知る人として頼られている。", "The person who tends the lighthouse light. They check the flame every night and ring the bell on foggy days to tell ships where the cape is. The townsfolk rely on them as someone who knows the old stories.") : T(c, "灯台の明かりを守る人。", "The person who tends the lighthouse light.") },
    { id: "market", term: T(c, "港の市場", "harbor market"), ...reading("みなとのいちば"), group: T(c, "場所", "Places"), description: T(c, "朝から開く、港の前の市場。", "The market in front of the harbor that opens in the morning.") },
    { id: "map", term: T(c, "古い地図", "old map"), ...reading("ふるいちず"), group: T(c, "物", "Things"), description: T(c, "知らない町の名前が書かれた地図。", "A map with the name of an unknown town on it.") },
  ];
}

/** モック用のおまけ設定（CG、回想、音楽、実績、用語集、エンディング）。 */
export function sampleExtra(c: SampleContext): ExtraConfig {
  const title = (ja: string, en: string, ja2: string, en2: string) => (long(c) ? T(c, ja2, en2) : T(c, ja, en));
  return {
    cg: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `cg${n}`, title: title(`見本の絵 ${n}`, `Sample picture ${n}`, `灯台へ続く長い坂道から見下ろした港 ${n}`, `The harbor seen from the long slope to the lighthouse ${n}`), group: n <= 3 ? T(c, "第一章", "Chapter 1") : T(c, "第二章", "Chapter 2"), images: [img(`cg-${n}`)] })),
    replay: [1, 2, 3].map((n) => ({ id: `scene${n}`, title: title(`見本の回想 ${n}`, `Sample scene ${n}`, `灯台守の小屋で聞いた昔の話 ${n}`, `The old story heard in the keeper's hut ${n}`), target: SAMPLE_FILE, thumb: img(`replay-${n}`) })),
    music: [1, 2, 3].map((n) => ({ file: `${SAMPLE_ASSET}bgm-${n}.ogg`, title: title(`見本の曲 ${n}`, `Sample track ${n}`, `霧の朝に灯台から聞こえる鐘の音 ${n}`, `The bell heard from the lighthouse on a misty morning ${n}`), artist: T(c, "見本の作曲者", "Sample composer") })),
    achievements: [
      { id: "first", title: title("はじめの一歩", "First step", "はじめて灯台の上まで上り、海を見渡した", "Climbed to the top of the lighthouse and looked out to sea"), description: T(c, "見本の実績。", "A sample achievement.") },
      { id: "count", title: T(c, "市場めぐり", "Market rounds"), description: T(c, "市場の店を回る。", "Visit the market stalls."), goal: 5 },
      { id: "hidden", title: T(c, "見本の隠し実績", "Hidden sample"), description: T(c, "見本の実績。", "A sample achievement."), hidden: true },
    ],
    glossary: sampleGlossary(c),
  };
}

/** おまけ要素の解放状態を表すシステム変数マップを生成する（`empty` 状態では未解放）。 */
function sampleUnlocks(c: SampleContext): Record<string, Value> {
  if (c.state === "empty") return {};
  return {
    cg_unlocked: { [img("cg-1")]: true, [img("cg-2")]: true, [img("cg-4")]: true, [img("cg-5")]: true },
    replay_unlocked: { scene1: true, scene2: true },
    bgm_heard: { [`${SAMPLE_ASSET}bgm-1.ogg`]: true, [`${SAMPLE_ASSET}bgm-2.ogg`]: true },
    achievements: { first: "2026-04-12T21:34:00" },
    achievement_progress: { count: 3 },
    glossary_unlocked: { keeper: true, market: true },
  };
}

/** モック用のアイテム定義マップ。 */
export function sampleItems(c: SampleContext): ItemsConfig {
  return {
    lamp: { name: long(c) ? T(c, "灯台守から借りた古い手提げのランプ", "The old hand lamp borrowed from the keeper") : T(c, "ランプ", "Lamp"), image: img("item-lamp-square"), description: long(c) ? T(c, "灯台守から借りた手提げのランプ。油は半分ほど残っている。風の強い日でも消えにくいよう、火のまわりに細かい網が張ってある。", "A hand lamp borrowed from the keeper, about half full of oil. A fine mesh around the flame keeps it from going out even on windy days.") : T(c, "灯台守から借りたランプ。", "A lamp borrowed from the keeper.") },
    map: { name: T(c, "古い地図", "Old map"), image: img("item-map-square"), description: T(c, "知らない町の名前が書かれた地図。", "A map with the name of an unknown town on it.") },
    key: { name: T(c, "小屋の鍵", "Hut key"), image: img("item-key-square"), description: T(c, "灯台守の小屋の鍵。", "The key to the keeper's hut.") },
  };
}

/** アイテム所持状態を付与するシナリオコマンド列（`empty` 状態では空配列）。 */
function sampleItemLines(c: SampleContext): string[] {
  return c.state === "empty" ? [] : ["@item-add lamp notify=false", "@item-add map count=2 notify=false"];
}

/** モック用の図鑑データ（`data/archive.json` 相当: 一覧・年表・相関図）。 */
export function sampleArchive(c: SampleContext): { title: string; notify: boolean; categories: Record<string, unknown>[]; entries: ({ id: string } & Record<string, unknown>)[] } {
  const longText = T(c, "灯台の明かりを守る人。夜ごとに火を確かめ、霧の日には鐘を鳴らして船に岬の場所を知らせる。町の人からは、昔の話をよく知る人として頼られている。", "The person who tends the lighthouse light. They check the flame every night and ring the bell on foggy days to tell ships where the cape is.");
  return {
    title: T(c, "図鑑", "Archive"),
    notify: false,
    categories: [
      { id: "people", label: T(c, "人物", "People"), type: "relations" },
      { id: "places", label: T(c, "場所", "Places") },
      { id: "events", label: T(c, "出来事", "Events"), type: "timeline" },
    ],
    entries: [
      { id: "guide", category: "people", title: long(c) ? T(c, "とても長い肩書きを持っている案内人", "The guide with a remarkably long title") : T(c, "案内人", "Guide"), summary: T(c, "灯台への道を案内する人。", "The one who shows the way to the lighthouse."), image: img("archive-guide-square"), x: 30, y: 40, links: [{ to: "traveler", label: T(c, "案内する", "Guides"), tone: "positive" }], sections: [{ title: T(c, "人柄", "Character"), text: long(c) ? longText : T(c, "口数は少ないが、道にはくわしい。", "Quiet, but knows every road.") }] },
      { id: "traveler", category: "people", title: T(c, "旅人", "Traveler"), summary: T(c, "遠い町から来た人。", "Someone from a faraway town."), image: img("archive-traveler-square"), x: 70, y: 55, sections: [{ text: T(c, "古い地図を持って港に着いた。", "Arrived at the harbor with an old map.") }] },
      { id: "lighthouse", category: "places", title: T(c, "灯台", "Lighthouse"), summary: T(c, "岬の先に立つ白い灯台。", "A white lighthouse at the tip of the cape."), image: img("archive-lighthouse"), sections: [{ text: T(c, "夜になると明かりが海を照らす。", "At night its light sweeps the sea.") }] },
      { id: "market", category: "places", title: T(c, "港の市場", "Harbor market"), summary: T(c, "朝から開く市場。", "A market that opens in the morning."), image: img("archive-market"), sections: [{ text: T(c, "魚と果物の店が多い。", "Mostly fish and fruit stalls.") }] },
      { id: "arrival", category: "events", title: T(c, "港に着く", "Arrival at the harbor"), date: T(c, "一日目", "Day 1"), sections: [{ text: T(c, "船で港に着いた。", "Arrived at the harbor by boat.") }] },
      { id: "climb", category: "events", title: T(c, "灯台に上る", "Climbing the lighthouse"), date: T(c, "三日目", "Day 3"), sections: [{ text: T(c, "階段を上って海を見渡した。", "Climbed the stairs and looked out to sea.") }] },
    ],
  };
}

/** モック用の調査パート・マップ移動データ（`data/investigation.json` 相当: `@investigate sample` / `@map-choice sample` 用）。 */
export function sampleInvestigation(c: SampleContext): unknown {
  const desc = long(c)
    ? T(c, "朝から開く港の市場。魚と果物の店が多く、奥には古い地図を売る店がある。細い路地が入り組んでいるので、迷わないように気をつけて進むこと。", "The harbor market opens in the morning. Most stalls sell fish and fruit, and at the back is a shop that sells old maps. The alleys twist, so take care not to get lost.")
    : T(c, "朝から開く港の市場。", "The harbor market that opens in the morning.");
  return {
    places: {
      sample: {
        title: T(c, "灯台の前", "In front of the lighthouse"),
        file: SAMPLE_FILE,
        finish: "button",
        incomplete: "#end",
        views: [
          {
            id: "front",
            label: T(c, "正面", "Front"),
            background: img("investigate"),
            spots: [
              { id: "door", label: long(c) ? T(c, "灯台守の小屋の古い木の扉", "The old wooden door of the keeper's hut") : T(c, "扉", "Door"), rect: { x: 180, y: 300, width: 220, height: 260 }, target: "#end", required: true },
              { id: "bell", label: T(c, "鐘", "Bell"), rect: { x: 620, y: 160, width: 160, height: 160 }, target: "#end" },
              { id: "path", label: T(c, "坂道", "Slope"), rect: { x: 900, y: 420, width: 260, height: 200 }, target: "#end" },
            ],
          },
        ],
      },
    },
    maps: {
      sample: {
        title: T(c, "町の地図", "Town map"),
        prompt: T(c, "どこへ行きますか", "Where will you go?"),
        file: SAMPLE_FILE,
        background: img("map"),
        spots: [
          { id: "lighthouse", label: T(c, "灯台", "Lighthouse"), rect: { x: 900, y: 120, width: 200, height: 160 }, desc: T(c, "岬の先に立つ白い灯台。", "A white lighthouse at the tip of the cape."), image: img("map-lighthouse") },
          { id: "market", label: long(c) ? T(c, "港の前の朝から開く市場", "The morning market in front of the harbor") : T(c, "港の市場", "Harbor market"), rect: { x: 360, y: 380, width: 220, height: 160 }, desc, image: img("map-market") },
          { id: "forest", label: T(c, "北の森", "North forest"), rect: { x: 160, y: 100, width: 200, height: 160 }, desc: T(c, "まだ入れない。", "Not open yet."), locked: "true" },
        ],
      },
    },
  };
}

/** モック用のフローチャートデータ（シーン分岐、選択肢、2 種類のエンディングを含む）。 */
export function sampleFlow(c: SampleContext): Flow {
  const t = (ja: string, en: string, ja2: string, en2: string) => (long(c) ? T(c, ja2, en2) : T(c, ja, en));
  const scene = (id: string, title: string, end?: { ending: string; title: string }) => ({ id, title, anchor: null, nodes: [id], pages: 3, ...(end ? { end } : {}) });
  return {
    entry: "s1",
    scenes: [
      scene("s1", t("港に着く", "Arriving at the harbor", "船で港に着き、坂の上に灯台を見つける", "Arriving by boat and spotting the lighthouse on the hill")),
      scene("s2", ""),
      scene("s3", t("灯台へ", "To the lighthouse", "灯台へ続く長い坂道を上る", "Climbing the long slope to the lighthouse")),
      scene("s4", t("市場へ", "To the market", "港の市場で古い地図の店を探す", "Looking for the map shop in the harbor market")),
      scene("s5", t("明かり", "The light", "灯台の明かりを見上げる", "Looking up at the lighthouse light"), { ending: "good", title: T(c, "灯台の明かり", "The lighthouse light") }),
      scene("s6", t("地図", "The map", "地図の端の町へ旅立つ", "Setting out for the town at the map's edge"), { ending: "normal", title: T(c, "知らない町へ", "To an unknown town") }),
    ],
    links: [
      { from: "s1", to: "s2" },
      { from: "s2", to: "s3", choice: T(c, "灯台へ行く", "Go to the lighthouse") },
      { from: "s2", to: "s4", choice: T(c, "港の市場を見る", "Look around the harbor market") },
      { from: "s3", to: "s5" },
      { from: "s4", to: "s6" },
    ],
    pages: {},
  };
}

/** フローチャート上で到達済みにするシーン ID 一覧（`empty` 状態では空配列）。 */
function sampleReached(c: SampleContext): string[] {
  return c.state === "empty" ? [] : ["s1", "s2", "s3", "s5"];
}

/** モック用のコンテンツ注意書き設定（プロジェクト側に `ui.contentWarning` が未設定の場合に使用）。 */
export function sampleWarning(c: SampleContext): NonNullable<UiConfig["contentWarning"]> {
  return {
    text: long(c)
      ? T(c, "これは見本の注意書きです。この作品には、暗い場面や大きな音が出る場面があります。長い文のときに、枠の中で折り返して、ボタンと重ならないかを確かめてください。気分が悪くなったら、休憩を取りながら遊んでください。", "This is a sample content warning. This game has dark scenes and scenes with loud sounds. Check that long text wraps inside the panel and stays clear of the buttons. If you feel unwell, take a break.")
      : T(c, "これは見本の注意書きです。この作品には、暗い場面や大きな音が出る場面があります。", "This is a sample content warning. This game has dark scenes and scenes with loud sounds."),
    always: true,
  };
}

/** モック用のスプラッシュ設定（プロジェクト側に `ui.splash` が未設定の場合に使用。クリック待機ステップを含める）。 */
export function sampleSplash(c: SampleContext): NonNullable<UiConfig["splash"]> {
  return {
    notice: {
      title: T(c, "ご注意", "Notice"),
      blocks: [
        { label: T(c, "見本", "Sample"), text: T(c, "これは起動の演出の見本です。", "This is a sample opening sequence.") },
        { label: T(c, "音", "Sound"), text: T(c, "音が出ます。\n音量にご注意ください。", "This game plays sound.\nMind the volume.") },
      ],
      auto: false,
    },
    skip: false,
  };
}

/**
 * 画面別のモックデータ一式:
 * - `project`: メモリ上のプロジェクト設定へ重ねる定義（`extra`, `items`）
 * - `data`: `data/<ファイル名>` として返す仮想 JSON データ（図鑑、調査パートなど）
 * - `store`: インメモリストレージへ書き込む値（`"liminalia:<projectId>:"` 以降のキー。`system` 変数や到達シーン `scene:<id>` など）
 * - `slots`: モックセーブスロット一覧
 * - `log`: ベースセーブに埋め込むバックログ履歴
 */
export interface SampleContent {
  project: { extra?: ExtraConfig; items?: ItemsConfig };
  data: Record<string, unknown>;
  store: Record<string, unknown>;
  slots: [slot: number | "quick" | "auto:0", record: SlotRecord][];
  log: LogEntry[];
}

export function sampleContent(id: string, c: SampleContext): SampleContent {
  const out: SampleContent = { project: {}, data: {}, store: {}, slots: [], log: [] };
  // セーブデータの有無が影響する画面（タイトルの「つづきから」、セーブ／ロード、ポーズメニュー）
  if (["title", "saveload", "menu"].includes(id)) out.slots = sampleSlots(c);
  if (id === "backlog") out.log = sampleLog(c);
  if (id === "extra") {
    out.project.extra = sampleExtra(c);
    out.store.system = sampleUnlocks(c);
  }
  // 用語ポップアップ確認時はあらかじめ解放済みにし、初回解放トーストが重ならないようにする
  if (id === "term") {
    out.project.extra = { glossary: sampleGlossary(c) };
    out.store.system = { glossary_unlocked: Object.fromEntries(sampleGlossary(c).map((g) => [g.id, true])) };
  }
  if (id === "flowchart") {
    out.project.extra = { flowchart: true, endings: true };
    for (const s of sampleReached(c)) out.store[`scene:${s}`] = true;
  }
  if (id === "items") out.project.items = sampleItems(c);
  if (id === "archive") out.data["archive.json"] = sampleArchive(c);
  if (id === "investigate" || id === "map-choice") out.data["investigation.json"] = sampleInvestigation(c);
  // クローズドキャプション表示を有効化
  if (id === "captions") out.store.config = { captions: true };
  return out;
}

/**
 * Studio へ渡す標準画面カタログ情報（`SCREEN_CATALOG` にプレビュー可否、対応データ状態、非対応理由を付加したもの）を生成する。
 * 開発サーバーが `@liminalia/studio` の `setScreenTable` に登録し、Studio フロントエンドは `GET /screens` で取得する。
 */
export function screenPreviewTable(): ScreenInfo[] {
  return SCREEN_CATALOG.map((e) => {
    const s = SCREEN_SAMPLES[e.id];
    const why = s?.why ?? (s?.how ? undefined : { ja: "見本を用意していません", en: "No sample yet" });
    return {
      id: e.id,
      name: e.name,
      owner: e.owner,
      opens: !!s?.how,
      states: [...(s?.states ?? [])],
      ...(why ? { why } : {}),
      texts: e.texts,
      theme: e.theme,
      classes: e.classes,
      vars: e.vars,
      ...(e.systemVars ? { systemVars: true, systemVarNames: SYSTEM_SCREEN_VARS } : {}),
      replace: e.replace,
      parts: e.parts,
    };
  });
}
