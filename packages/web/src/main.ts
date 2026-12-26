import { autoLayoutRules, COMMAND_META, mediaKindOf, mergePackExtra, previewLine, parseExpr, sortPacks, type CommandDefaults, type ExtraConfig, type ItemsConfig, type PackManifest, type UiConfig } from "@liminalia/lang";
import { CrashTrail, installCrashRecorder, playPlatform } from "./crash.ts";
// プラグイン SDK（@liminalia/sdk/web）が参照する描画ホスト実装を登録する
import "./sdk-host.ts";
import type { Runtime, SaveData, StageState, Value } from "@liminalia/runtime";
import { combinePlugins } from "@liminalia/plugin-host";
import { imageRevision, updateImageRevisions, type ImageRevisions } from "@liminalia/editor/image-revisions";
import type { PlayOffered } from "@liminalia/editor/pick";
import type { LayoutMessage, Origin, PlayMessage, RouteStep, StageDraft, StageInputMessage, StageMessage, StagePlayed, StageReply, UiReport } from "@liminalia/studio/protocol";
import { commandPlugins, project, webPlugins as installedPlugins } from "virtual:liminalia/project";
import { DomHost, type AssetKind, type CastEntry, type DomHostOptions, type Extensions } from "./dom-host.ts";
import { newerWebPlugins, PLUGIN_API_VERSION, renderSystem, themeRootClasses, withActiveTheme, type SeedSave, type SystemController, type Transitions } from "./plugin.ts";
import { blockInputWhilePaused, StageFreeze, StageMute, StudioSourceCache, TimerGate, windowTimers } from "./studio-stage.ts";
import { fetchPlayFrom } from "./studio-play-from.ts";
import { StageVariables } from "./studio-vars.ts";
import { createDefaultSystem } from "./system/default.ts";
import { TEXT } from "./system/strings.ts";
import { devText } from "./dev-language.ts";
import { installAssetScale, registerScaledAsset, type AssetScaleTable } from "./asset-scale.ts";
import { flushSaveStore, prepareSaveStore, saveStoreTools } from "./system/storage.ts";
import { storeRequest, watchPurchases } from "./store.ts";
import { achievementSink } from "./achievements.ts";
import { bindStoreInput } from "./store-input.ts";
import { probeUi, replacedScreens } from "./ui-probe.ts";
import { installHistoryBack, runBackHandler } from "./back.ts";
import { watchBuild } from "./build-watch.ts";
import { detectPlatform } from "./platform.ts";
import { installWorkCss } from "./work-css.ts";
import { installScreenScripts } from "./screen-scripts.ts";

/**
 * Web プレイヤーのエントリポイント。全プロジェクト共通で動作し、プロジェクト固有の設定とプラグインは
 * virtual:liminalia/project（開発サーバーおよびビルド時に生成）から受け取る。
 *
 * シナリオ・データは project/、アセットは assets/ から相対パスで読み込む。
 * デスクトップ版（preload が window.liminaliaDesktop を注入）では音声の自動再生が許可されるため開始ゲート（「クリックで開始」）を省略する。
 *
 * 開発・自動検証用クエリパラメータ:
 * - ?start=ファイル[#ラベル]: タイトル画面を省略して指定位置から開始する。?skip=N 併用で N ページ目（1 始まり、lim trace の [N]）まで即時スキップして停止する
 * - ?autostart=1: 開始ゲートを省略する（ユーザー操作なしのため音声は鳴らない）。?start 未指定時はタイトル画面を開始演出なしで表示する
 * - ?autoplay=1: 自動検証モード（lim shot 等）。入力待ち画面や動画は描画せずコマンドの autoplay ハンドラで進行する（host.automated）
 * - ?play=1&from=<id>: Studio の「ここからテストプレイ」。一時保存された該当行開始用のセーブデータを読み込んで再開する（読めなければ ?start= にフォールバック）
 * - ?studio=1: Studio のプレビュー iframe。開始ゲート・タイトル画面を出さず、親ウィンドウから受信した StageMessage を描画する。
 *   コマンド行では受信した StageState から本文なしの静止ステージのみ復元する（stage-still）。
 *   ユーザーがプレビュー内をクリックするまではフォーカスを奪わない（Studio エディタでのキー入力が吸われるのを防ぐ）。
 *   親ウィンドウからの指示で一時停止（音声・アニメーション・文字送り・オートの停止）やミュートを行う（studio-stage.ts）
 * キーボード操作（進行、スキップ、クイックセーブ／ロード、メニュー開閉）はシステム画面側で処理する（既定は system/default.ts）。
 */

/** JSON を fetch して返す。404 や非 JSON 応答（開発サーバーの SPA フォールバック HTML など）の場合は fallback を返す。 */
async function fetchJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const r = await fetch(url);
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return fallback;
    return (await r.json()) as T;
  } catch {
    // 存在しないオプショナルなマニフェスト（ビルド形態や開発サーバーで省略されるもの）は fallback で継続する
    return fallback;
  }
}


/** 製品ビルドフラグ（lim build 時に Vite の define で true が注入される。開発サーバーでは未定義）。 */
declare const __LIMINALIA_EXPORT__: boolean | undefined;
const params = new URLSearchParams(location.search);
// 立ち絵の位置調整オーバーレイではメッセージウィンドウのみを背景透過の iframe に描画する。
if (import.meta.hot && params.get("ui-preview") === "page" && params.get("cast-overlay") === "1") {
  document.documentElement.classList.add("lm-cast-overlay");
  // 親の iframe 要素と color-scheme を揃えることでブラウザの背景透過を維持する。
  document.documentElement.style.setProperty("color-scheme", "light", "important");
}
/**
 * Studio のプレビュー iframe として開かれているか（開発サーバー時のみ有効）。
 * NODE_ENV が production 以外のビルドでも true になりうる import.meta.env.DEV ではなく、import.meta.hot の有無で判定する。
 */
const studio = !!import.meta.hot && params.get("studio") === "1";
/** AI エージェントのドラフト（作業コピー）シナリオでテストプレイする際のタスク ID（開発サーバー時のみ）。 */
const draftId = import.meta.hot && /^[\w-]{1,64}$/.test(params.get("draft") ?? "") ? params.get("draft") : null;
/**
 * Studio 側のオリジン（開発サーバーでは Studio とプレイヤーを別ポートで配信し、meta[name="liminalia-origins"] にポート番号を埋め込む）。
 * メタタグが無い環境（LAN 共有やモバイル版 Studio）では同一オリジンとする。postMessage の送受信はこのオリジンのみに制限する。
 */
const studioOrigin = ((): string => {
  // ビルド済みゲームでは Studio 連携を行わない（開発サーバー時のみ有効）
  if (!import.meta.hot) return location.origin;
  try {
    const o = JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="liminalia-origins"]')?.content ?? "null") as { studio?: number; game?: number } | null;
    // 親フレームも opener も存在しない（プレイヤーを直接開いた）場合は自身のオリジンにフォールバックする
    if (o && Number.isInteger(o.studio) && location.port === String(o.game) && (window.parent !== window || window.opener)) return `${location.protocol}//${location.hostname}:${o.studio}`;
  } catch {
    // JSON パース失敗時は同一オリジンにフォールバックする
  }
  return location.origin;
})();
/**
 * スマートフォン表示エミュレーション（?device=phone、Studio プレビューの端末切替から指定。開発サーバー時のみ）。
 * タッチ端末向け UI（メニューボタン表示、メニューバー自動非表示、縦持ち案内など）とノッチ付きセーフエリアを再現する。
 */
if (import.meta.hot && params.get("device") === "phone") {
  const root = document.documentElement;
  root.classList.add("lm-emulate-touch");
  const insets = () => {
    // スマートフォン横持ち（左右ノッチ）および縦持ち（上部ノッチ・下部ホームインジケータ）の近似インセット値
    root.dataset.safeArea = window.innerWidth >= window.innerHeight ? "0 47 21 47" : "47 0 34 0";
  };
  insets();
  window.addEventListener("resize", insets);
}
/** 本番相当の表示で動作するテストプレイモード（?play=1、Studio の「テストプレイ」）。開発用の座標表示やデバッグ導線を非表示にする。 */
const play = params.get("play") === "1";
/**
 * Studio プレビューでは一時停止要求（stage-pause）に対応するため、初期化の最優先で window のタイマーを TimerGate でラップする。
 * プレイヤー内部の制御用待機（メッセージ順序制御や描画完了待ち）はラップ前の実タイマーを使い、一時停止中も制御メッセージが詰まらないようにする。
 */
const gate = import.meta.hot && studio ? new TimerGate(windowTimers(window)) : null;
if (gate) {
  gate.install(window);
  blockInputWhilePaused(window, gate);
}
const wait = (ms: number) => new Promise<void>((r) => (gate?.real ?? window).setTimeout(() => r(), ms));
const viewport = document.getElementById("viewport")!;
/**
 * Studio のシステム画面プレビュー（?ui-preview=screen&screen=<画面名>、開発サーバー時のみ。パラメータ仕様は screen-preview/samples.ts）。
 * セーブストアを開く前にインメモリのダミーストアへ切り替え、プロジェクト設定にプレビュー用データ（ダミーの解放状態、テーマ、言語、画面向き）を上書きする。
 * import.meta.hot ガードにより製品ビルドのバンドルからは除外される。
 */
const screenPreview = import.meta.hot && params.get("ui-preview") === "screen" ? await (await import("./screen-preview/run.ts")).prepareScreenPreview(params, project) : null;
// 「ゲームの設定」プレビュー（?ui-preview=page, save 等）でも実セーブデータ・既読・設定を読み書きしないようインメモリのサンプルストアを使う
if (import.meta.hot && params.get("ui-preview") && !screenPreview) (await import("./screen-preview/run.ts")).useSampleSaveStore(params, project);
// ブラウザタブのタイトルにプロジェクトのタイトルを設定する
if (project.title) document.title = project.title;
/** セーブデータストア（Web / iOS 版は IndexedDB）を初期化し、自プロジェクトおよび引き継ぎ元プロジェクト（saves.carryFrom）のデータを並列プリロードする。 */
const savesReady = prepareSaveStore([project.id, ...Object.keys(project.saves?.carryFrom ?? {})]);
/*
 * 起動時に必要な軽量マニフェスト群を並列取得する（直列待ちによるリモート配信時の起動遅延を防ぐ）:
 * - アセットのコンテンツハッシュ表（"characters/a.png" → 短縮ハッシュ。キャッシュバスティング用、開発サーバーでは空）
 * - モバイル向け再圧縮で拡張子が変わったアセットの対応表（"voice/a.ogg" → "voice/a.m4a"、build.mobile）
 * - 縮小出力された画像の元サイズ表（"characters/a.png" → [元幅, 元高, 出力幅, 出力高]、images.scale）
 * - モバイル向け再圧縮音源から事前抽出したループ区間表（"bgm/a.ogg" → 秒。再エンコードでループタグが失われるためビルド時に抽出）
 * - ビルド情報（project/build.json。バージョン更新だけで JS バンドルが変わらないよう外部 JSON から読む）
 * - 追加コンテンツ／パッチ（packs）一覧とキャスト定義（cast.json）
 */
/** 起動フェーズ名を記録する（Studio 側のスクリーンショット撮影タイムアウト時の診断ログ用。describePage が参照）。 */
const boot = (stage: string) => {
  (globalThis as { __liminaliaBoot?: string }).__liminaliaBoot = stage;
};
boot("project");
const [assetHashes, assetRenamed, assetScale, audioLoops, buildInfo, packIds, projectCast] = await Promise.all([
  import.meta.hot ? ({} as Record<string, string>) : fetchJson<Record<string, string>>("project/assets.json", {}),
  import.meta.hot ? ({} as Record<string, string>) : fetchJson<Record<string, string>>("project/assets-renamed.json", {}),
  import.meta.hot ? ({} as AssetScaleTable) : fetchJson<AssetScaleTable>("project/assets-scale.json", {}),
  import.meta.hot ? ({} as Record<string, { start?: number; end?: number }>) : fetchJson<Record<string, { start?: number; end?: number }>>("project/audio-loops.json", {}),
  import.meta.hot ? null : fetchJson<{ version?: string; date?: string } | null>("project/build.json", null),
  import.meta.hot ? ([] as string[]) : window.liminaliaDesktop?.packs ? window.liminaliaDesktop.packs().catch((e: unknown): string[] => {
        // パック一覧の取得に失敗した場合はパックなしで起動を継続する（コンソールに警告を出力）
        console.warn("パックの一覧を読めません", e);
        return [];
      }) : fetchJson<string[]>("packs/index.json", []),
  fetchJson<{ speakers: string[]; cast: Record<string, CastEntry> }>("project/cast.json", { speakers: [], cast: {} }),
]);
if (Object.keys(assetScale).length > 0) installAssetScale();
/** 言語別差し替えアセット一覧（言語コード → "種別/パス" の Set）と現在のアセット言語（デフォルト言語時は空文字、システム画面が setAssetLanguage で更新）。 */
const localizedAssets = new Map(Object.entries(project.localizedAssets ?? {}).map(([language, keys]) => [language, new Set(keys)]));
let assetLanguage = "";

/**
 * 追加コンテンツ・修正パッチ（packs/<id>/）。デスクトップ版は実ディレクトリ一覧、Web 版は packs/index.json を参照する（開発サーバーでは無効）。
 * 本体バージョン（liminalia.json の version）が requires 条件を満たさないパックはスキップして警告し、同名ファイルは読み込み順で後勝ち上書きする。
 */
if (buildInfo?.version) (project as { version?: string }).version = buildInfo.version;
const packs: PackManifest[] = [];
// 各パックのマニフェスト（pack.json）を並列取得する（適用順序は一覧順を維持）
boot("packs");
const manifests = await Promise.all(packIds.map((id) => fetchJson<PackManifest | null>(`packs/${encodeURIComponent(id)}/pack.json`, null)));
packIds.forEach((id, i) => {
  const m = manifests[i];
  if (!m) return;
  if (m.requires && project.version && m.requires !== project.version) {
    console.warn(`パック ${m.id} はバージョン ${m.requires} 用です（現在は ${project.version}）。読み込みません`);
    return;
  }
  packs.push({ ...m, id });
});
const sortedPacks = sortPacks(packs);
/** ファイルパス → 上書き提供元パック ID のマップを構築する（優先順で後のパックが勝つ）。 */
const packOwner = (kind: "scenario" | "data" | "assets") => new Map(sortedPacks.flatMap((p) => (p.files?.[kind] ?? []).map((f) => [f, p.id] as const)));
const packScenario = packOwner("scenario");
const packData = packOwner("data");
const packAssets = packOwner("assets");
const packUrl = (id: string, path: string) => `packs/${encodeURIComponent(id)}/${path.split("/").map(encodeURIComponent).join("/")}`;
/** cast.json を上書きする最優先パック（パッチ等）。 */
const castPack = sortedPacks.findLast((p) => p.files?.cast);
const cast = castPack ? await fetchJson<{ speakers: string[]; cast: Record<string, CastEntry> }>(packUrl(castPack.id, "cast.json"), { speakers: [], cast: {} }) : projectCast;
// 画面プレビュー用のサンプル話者名をキャスト一覧に追加する（実プロジェクトの cast.json は変更しない）
screenPreview?.addSpeakers(cast.speakers);
if (sortedPacks.some((p) => p.extra)) (project as { extra?: ExtraConfig | undefined }).extra = mergePackExtra(project.extra, sortedPacks);

// 選択中のシステムテーマプリセット（ui.system.preset）の画面・演出定義を各プラグインに反映する
const themePreset = project.ui?.system?.preset;
const webPlugins = installedPlugins.map((p) => withActiveTheme(p, themePreset));
// エンジンの対応バージョンより新しいプラグイン API を要求するプラグインがあれば警告を出力する
for (const p of newerWebPlugins(installedPlugins)) console.warn(`プラグイン ${p.name} はプラグイン API バージョン ${p.apiVersion} 向けで、このエンジン（バージョン ${PLUGIN_API_VERSION}）より新しい API を使います`);

// プラグインの描画拡張（renderers / restorers / relocalizers）を統合する（同名コマンドは後勝ち）
const extensions: Extensions = { renderers: {}, restorers: [], relocalizers: [] };
for (const p of webPlugins) {
  Object.assign(extensions.renderers, p.extensions?.renderers ?? {});
  extensions.restorers!.push(...(p.extensions?.restorers ?? []));
  extensions.relocalizers!.push(...(p.extensions?.relocalizers ?? []));
  if (p.extensions?.text) extensions.text = p.extensions.text;
  if (p.extensions?.dialogue) extensions.dialogue = p.extensions.dialogue;
  if (p.extensions?.sprites) extensions.sprites = { ...extensions.sprites, ...p.extensions.sprites };
  if (p.extensions?.spriteParts) extensions.spriteParts = { ...extensions.spriteParts, ...p.extensions.spriteParts };
}

const status = document.createElement("div");
status.className = "status";
let diagnostics = 0;
/** テストプレイ用の開発支援 UI（開発サーバー時のみ、play-dev.ts）。ロード完了前に発生した診断は early にバッファして引き渡す。 */
let playDev: import("./play-dev.ts").PlayDev | null = null;
const early: Parameters<NonNullable<DomHostOptions["onDiagnostic"]>>[0][] = [];
/** 直近に表示したページのソース位置（Studio への応答用）。 */
let lastPage: { file: string; line: number } | null = null;
/** クラッシュレポートに添付する直近ページ位置とランタイム診断の履歴（crash.ts）。 */
const crashTrail = new CrashTrail();
/** 直近に表示したページの識別キー（テスト版のフィードバック機能で行編集後も同一ページを追跡するために使用）。 */
let lastPageKey: string | undefined;
/** Studio プレビュー時にページ開始ごとに呼ばれるコールバック（プレビュー内操作による自発的なページ進行を親へ通知する）。 */
let onStudioPage: ((at: { file: string; line: number }) => void) | null = null;
/** Studio プレビュー時に変数代入ごとに呼ばれるコールバック（各変数値の代入元ファイル・行番号を記録する）。 */
let onStudioAssign: ((path: string, at: { file: string; line: number }) => void) | null = null;
/** Studio プレビュー用のブレークポイントフック（connectStudio が設定）。 */
let studioBeforeStep: ((at: { file: string; line: number }) => Promise<void> | void) | null = null;

/**
 * Studio「ゲームの設定」用の UI プレビューモード（?ui-preview=page|choice|title|menu|save|load|config|log|ending|nvl、開発サーバー時のみ）。
 * nvl は NVL 段落を 2 つ表示し（?nvl-style= で ui.nvlStyles のスタイル名を適用）、それ以外はプレビュー用シナリオ（PREVIEW_FILE）の実行または該当画面のオープンを行う。
 * ?bg= でサンプル背景を指定でき、?ui-preview=command&cmd=<コマンド名> ではパーツパネル用のコマンドプレビューをループ再生する
 * （?bg2=, ?who=, ?speaker=, ?bgm=, ?se=, ?voice= も参照）。?sample-lang=en 指定時はサンプルテキストを英語にする。
 */
const uiPreview = import.meta.hot ? params.get("ui-preview") : null;
const systemPreview = !!uiPreview && ["menu", "save", "load", "config", "log"].includes(uiPreview);
/**
 * レイアウト編集モード（?ui-preview=page|choice かつ layout=1）。?sprites= で指定された [キャラクター ID, 立ち位置] の立ち絵も配置し、
 * Studio からの計測・ライブ移動メッセージ（liminalia:layout-probe / layout-draft）に応答する（layout-probe.ts）。
 */
const layoutMode = (uiPreview === "page" || uiPreview === "choice") && params.get("layout") === "1";
const PREVIEW_FILE = "__ui_preview__";
const sampleEnglish = params.get("sample-lang") === "en";

/** レイアウト編集プレビューに表示する常駐 HUD コマンド行を抽出する（?hud= に渡された単一行の @hud-button / @hud-text のみ許可）。 */
function layoutHud(): string[] {
  try {
    const list = JSON.parse(params.get("hud") ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((l): l is string => typeof l === "string" && /^@hud-(button|text)\s/.test(l) && !/[\r\n]/.test(l)) : [];
  } catch {
    // Studio から渡されたプレビューパラメータが不正な JSON の場合は空配列とする
    return [];
  }
}

/** レイアウト編集プレビューに表示する立ち絵リストを抽出する（?sprites= のうち cast.json に存在するキャラと有効な位置名のみ許可）。 */
function layoutSprites(): [string, string][] {
  try {
    const list = JSON.parse(params.get("sprites") ?? "[]") as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string" && Object.hasOwn(cast.cast, p[0]) && /^[\p{L}\p{N}_-]+$/u.test(p[1]));
  } catch {
    // Studio から渡されたプレビューパラメータが不正な JSON の場合は空配列とする
    return [];
  }
}

function previewScript(): string {
  // コマンドパーツのプレビューは製品ビルドでは無効化する（__LIMINALIA_EXPORT__ は lim build 時に true）
  if (!(typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__) && uiPreview === "command") return commandPreviewScript();
  // エンディング表示プレビュー（ui.ending）: 即座にエンディングタイトルを表示して待機する
  if (uiPreview === "ending") return `@title-screen ending=good title=${JSON.stringify(sampleEnglish ? "Sample ending" : "見本のエンディング")}`;
  const bg = params.get("bg");
  const speaker = cast.speakers[0];
  if (uiPreview === "nvl") {
    const style = params.get("nvl-style") ?? "";
    return [
      "@text-speed 0ms",
      ...(bg ? [`@bg ${JSON.stringify(bg)} time=0ms`] : []),
      `@nvl on${/^[\p{L}\p{N}_-]+$/u.test(style) ? ` style=${style}` : ""}`,
      sampleEnglish
        ? speaker
          ? `${speaker} "This is a sample of NVL. Check the background, margins, text size and color here."`
          : "This is a sample of NVL. Check the background, margins, text size and color here."
        : speaker
          ? `${speaker}「NVL の見本です。背景、余白、文字サイズや色を、ここで確認できます。」`
          : "　NVL の見本です。背景、余白、文字サイズや色を、ここで確認できます。",
      sampleEnglish ? "The second paragraph is narration. Paragraphs stack on the screen." : "　二つ目の段落は地の文です。段落は画面に積み重なります。",
      "@stop",
    ].join("\n");
  }
  // 本文プレビュー・選択肢プレビューのいずれでも背景とメッセージウィンドウを表示する
  const instant = systemPreview || layoutMode;
  const setup = [
    ...(instant ? ["@text-speed 0ms"] : []),
    ...(bg ? [`@bg ${JSON.stringify(bg)}${instant ? " time=0ms" : ""}`] : []),
    ...(layoutMode ? layoutSprites().map(([who, at]) => `@chara ${JSON.stringify(who)} at=${at} time=0ms`) : []),
    ...(layoutMode ? layoutHud() : []),
    "@window show",
  ];
  return [
    ...setup,
    sampleEnglish
      ? speaker
        ? `${speaker} "This is a sample of the game settings. Check the text size and color, and the shape of the message window and name box here."`
        : "This is a sample of the game settings. Check the text size and color, and the shape of the message window here."
      : speaker
        ? `${speaker}「ゲームの設定の見本です。文字サイズや色、メッセージウィンドウと名前欄の形を、ここで確認できます。」`
        : "　ゲームの設定の見本です。文字サイズや色、メッセージウィンドウの形を、ここで確認できます。",
    sampleEnglish ? "The second page is narration. Pages already read are shown in the read color." : "　二ページ目は地の文です。既読のページは、既読の色で表示されます。",
    "@jump #ask",
    "# choice",
    ...setup,
    "# ask",
    "@choice",
    sampleEnglish ? "  - First choice -> #end" : "  - 一つ目の選択肢 -> #end",
    sampleEnglish ? "  - Second choice -> #end" : "  - 二つ目の選択肢 -> #end",
    "@end",
    "# end",
    "@stop",
  ].join("\n");
}

function commandPreviewScript(): string {
  const preview = COMMAND_META[params.get("cmd") ?? ""]?.preview;
  const bg = params.get("bg");
  // シナリオインジェクションを防ぐため、空白・改行・引用符・@・{} を含むキャラクター名や話者名は拒否する
  const name = (v: string | null) => (v !== null && /^[^\s"@{}]+$/u.test(v) ? v : null);
  const who = name(params.get("who"));
  const quoted = (key: string, fallback: string | null = null) => JSON.stringify(params.get(key) ?? fallback ?? "");
  const fill = (line: string) =>
    line
      .replaceAll("{bg}", quoted("bg"))
      .replaceAll("{bg2}", quoted("bg2", bg))
      .replaceAll("{bgm}", quoted("bgm"))
      .replaceAll("{se}", quoted("se"))
      .replaceAll("{voice}", quoted("voice"))
      .replaceAll("{speaker}", name(params.get("speaker")) ?? who ?? "")
      .replaceAll("{who}", who ?? "");
  // コマンドプレビューの本文はクリック待ちなしで自動進行（@auto start）させる
  const setup = ["@auto start", ...(bg ? [`@bg ${JSON.stringify(bg)} time=0ms`] : []), ...(who ? [`@chara ${who} at=center time=0ms`] : [])];
  if (!preview) return [...setup, "@stop"].join("\n");
  const language = sampleEnglish ? "en" : "ja";
  return [...setup, "# loop", "@wait 600ms", ...preview.lines.map((l) => fill(previewLine(l, language))), "@wait 1200ms", ...(preview.reset ?? []).map(fill), "@jump #loop"].join("\n");
}

/** アセット識別キー（例: "bgm/a.ogg"）を解決する。現在の表示言語用の差し替えアセットがあれば `@<言語>/<パス>` に切り替える。 */
function assetKey(kind: AssetKind, rawPath: string): string {
  const path = assetLanguage && localizedAssets.get(assetLanguage)?.has(`${kind}/${rawPath}`) ? `@${assetLanguage}/${rawPath}` : rawPath;
  return `${kind}/${path}`;
}

let previewImages: ImageRevisions | null = null;
const assetsRoot = import.meta.hot ? new URL("assets/", document.baseURI).href : "";

/** 表示中の img 要素および次回読み込み画像の URL に Studio のキャッシュバスターリビジョンを付与する（言語別アセットも実パスで照合）。 */
function previewImageUrl(src: string): string {
  if (!previewImages || src.startsWith("blob:") || src.startsWith("data:")) return src;
  let url: URL;
  let path: string;
  try {
    url = new URL(src, document.baseURI);
    if (!url.href.startsWith(assetsRoot)) return src;
    path = decodeURIComponent(url.href.slice(assetsRoot.length).split(/[?#]/, 1)[0]!);
  } catch {
    // プラグインが独自に生成した外部 URL 等はそのまま返す。
    return src;
  }
  const rev = imageRevision(previewImages, path);
  if (!rev) return src;
  url.searchParams.set("studioImage", String(rev));
  return url.href;
}

let stageDraft: StageDraft | undefined;
/** Studio がコマンド行の直後を静止表示している間のステージ状態（通常の再生中は null）。 */
let stillStage: StageState | null = null;
/** 画面に出ているステージ状態。静止表示中の system.runtime は破棄済みで直前のページの状態を残しているため、そのまま使うと消した立ち絵が戻る。 */
const stageOnScreen = (): StageState | null => stillStage ?? system.runtime?.state.stage ?? null;
/** Studio プレビュー用のシナリオテキストキャッシュ（ファイル名 → { text, hash }）。HMR イベントおよびソースハッシュ変更時に無効化する。 */
const studioSourceCache = import.meta.hot && studio ? new StudioSourceCache() : null;
let stageSourceFile = "";
let stageSourceHash = "";
/** shownAt() の待機を即時解除するための起床コールバック（ページ表示・プレイ終了・選択肢表示時に呼ぶ）。 */
let notifyShown: (() => void) | null = null;
const wakeShown = () => {
  const fn = notifyShown;
  notifyShown = null;
  fn?.();
};
const hostOptions: DomHostOptions = {
  // 描画要素へのシナリオ行位置の付与（開発サーバー時のみ data-lim-source を出力）
  ...(import.meta.hot ? { sourceAt: () => system.runtime?.at ?? null } : {}),
  screen: project.screen,
  root: viewport,
  cast: cast.cast,
  ...(autoLayoutRules(project.autoLayout) ? { autoLayout: autoLayoutRules(project.autoLayout)! } : {}),
  extensions,
  studio,
  loadSource: async (file) => {
    if (studio && stageDraft?.file === file) return stageDraft.text;
    if (uiPreview && file === PREVIEW_FILE) return screenPreview ? screenPreview.script() : previewScript();
    const pack = packScenario.get(file);
    if (studioSourceCache && !draftId && !pack) {
      const cached = studioSourceCache.get(file, stageSourceFile, stageSourceHash);
      if (cached !== null) return cached;
    }
    // AI ドラフトでのテストプレイ（?draft=<タスクID>、開発サーバー時のみ）では作業コピー API からシナリオを取得する
    const r = await fetch(
      draftId ? `/__liminalia/studio/api/agents/draft?id=${encodeURIComponent(draftId)}&file=${encodeURIComponent(file)}` : pack ? packUrl(pack, `scenario/${file}.lim`) : `project/scenario/${file.split("/").map(encodeURIComponent).join("/")}.lim`,
      studio ? { cache: "no-store" } : undefined,
    );
    if (!r.ok) throw new Error(`${file}.lim を読み込めません（${r.status}）`);
    const text = await r.text();
    if (studioSourceCache && !draftId && !pack) {
      studioSourceCache.set(file, text, stageSourceFile, stageSourceHash);
    }
    return text;
  },
  loadData: async (name) => {
    // 画面プレビューモード用のモックデータ（図鑑や探索ポイントなど）があれば優先して返す
    const sample = screenPreview?.data(name);
    if (sample !== undefined) return structuredClone(sample);
    // 拡張子 .json が省略されていれば補完する（ドットを含むベース名にも対応: code.en → code.en.json）
    const file = name.endsWith(".json") ? name : `${name}.json`;
    const pack = packData.get(file);
    // 製品ビルドでは project.dataFiles に存在しないファイルへの fetch を抑止して不要な 404 を防ぐ。
    // 開発サーバーでは起動後に新規データファイルが追加される場合があるため事前リストで制限せず fetch する
    if (!pack && !import.meta.hot && project.dataFiles && !project.dataFiles.includes(file)) throw new Error(`data/${name} がありません`);
    const r = await fetch(pack ? packUrl(pack, `data/${file}`) : `project/data/${file.split("/").map(encodeURIComponent).join("/")}`);
    if (!r.ok) throw new Error(`data/${name} を読み込めません（${r.status}）`);
    const data: unknown = await r.json();
    return data;
  },
  asset: (kind: AssetKind, rawPath: string) => {
    // 画面プレビュー用のダミー画像・音声やプレビュー対象テーマのアセットがあれば優先して返す
    const sample = screenPreview?.asset(kind, rawPath);
    if (sample) return sample;
    const key = assetKey(kind, rawPath);
    if (draftId && mediaKindOf(rawPath) === "image") {
      return `/__liminalia/studio/api/agents/draft-image?${new URLSearchParams({ id: draftId, path: key })}`;
    }
    const pack = packAssets.get(key);
    if (pack) return packUrl(pack, `assets/${key}`);
    const url = `assets/${(assetRenamed[key] ?? key).split("/").map(encodeURIComponent).join("/")}`;
    const hash = assetHashes[key];
    const base = hash ? `${url}?v=${hash}` : url;
    const full = import.meta.hot && previewImages && (kind === "backgrounds" || kind === "characters" || kind === "images") ? previewImageUrl(base) : base;
    const scaled = assetScale[key];
    if (scaled) registerScaledAsset(full, scaled);
    return full;
  },
  // パックによって上書きされた音声ファイルには本体ビルド時のループ区間テーブルを適用しない
  audioLoop: (kind: AssetKind, rawPath: string) => {
    const key = assetKey(kind, rawPath);
    return packAssets.has(key) ? undefined : audioLoops[key];
  },
  onDiagnostic: (d) => {
    if (d.code === "unsupported-command" || d.code === "unknown-command" || d.code === "script-skipped") {
      console.info(`${d.file}:${d.line} ${d.message}`);
      return;
    }
    diagnostics++;
    crashTrail.diagnostic(d);
    console.warn(`${d.file}:${d.line} [${d.code}] ${d.message}`);
    // 開発サーバー時はテストプレイ画面隅のバッジおよび Studio のチェックパネルにもランタイム診断を転送する
    if (import.meta.hot) {
      if (playDev) playDev.diagnostic(d);
      else if (early.length < 200) early.push(d);
    }
  },
  onPage: (at, key) => {
    lastPage = at;
    lastPageKey = key;
    wakeShown();
    crashTrail.page(at);
    onStudioPage?.(at);
    status.textContent = `${at.file}:${at.line}${diagnostics ? `\n${devText(`エラーと警告 ${diagnostics} 件`, `${diagnostics} ${diagnostics === 1 ? "error or warning" : "errors and warnings"}`)}` : ""}`;
  },
};
const host = new DomHost(hostOptions);
// 自動テストモード（?autoplay=1、または lim playtest ランナーからの設定）: 入力待ち画面や動画はコマンドの autoplay ハンドラで自動進行する
if (params.get("autoplay") === "1") host.automated = true;
// スクリーンショット撮影モード（lim shot の ?autoplay=shot）: 撮影対象位置に到達するまで autoplay で進め、到達後は入力待ち画面も実描画する
const shotSkip = Number(params.get("skip") ?? 0);
if (params.get("autoplay") === "shot") host.automateWhile(() => !shotArrived(shotSkip));
/** 撮影対象ページに到達したか判定する。skip <= 1 なら開始直後から（最初のページ以前の選択肢や入力画面も撮影対象）、skip >= 2 なら指定ページ到達後とする。 */
function shotArrived(skip: number): boolean {
  return skip <= 1 || system.pages >= skip;
}
/** 入力待ち画面（autoplay を持つコマンド）がこの時間（ms）連続して描画されたら撮影可能とみなす（早送りされる動画はこれより短時間で完了する）。 */
const SHOT_INPUT_SETTLE_MS = 500;
// システム画面プレビューでは、バックログ等の下準備用ページを描画し終えるまでステージを非表示にしておく。
// visibility: hidden であればレイアウト計測やセーブサムネイル生成は通常どおり機能する。
if (systemPreview) host.stage.style.visibility = "hidden";
host.setUi(project.ui);
host.stage.classList.add(...themeRootClasses(installedPlugins, themePreset));
// 通知（@notify）のカスタムレンダラを設定（複数プラグイン指定時は後勝ち）
host.noticeLook = [...webPlugins].reverse().find((p) => p.screens?.toast)?.screens?.toast;
// 選択肢・名前欄・ダイアログのカスタムレンダラを設定（同一画面種別は後勝ち）
host.screens = Object.assign({}, ...webPlugins.map((p) => p.screens ?? {}));
// カスタム画面テンプレート（ui.templates。開発サーバーではホットリロードで更新される）を選択肢レンダラへ接続する
host.templateSource = () => project.templates;
for (const p of webPlugins) {
  boot(`setup ${p.name ?? ""}`);
  await p.setup?.(host);
}
// プロジェクト固有の CSS（ui.css）はテーマおよび全プラグインの setup 後に挿入して最優先にする
installWorkCss();
// カスタム画面スクリプト（ui/screens/<画面>/<画面>.js）を登録する
installScreenScripts();

const { implementations } = combinePlugins(commandPlugins);
let ended = false;
boot("saves");
await savesReady;
const factory = [...webPlugins].reverse().find((p) => p.system)?.system ?? createDefaultSystem;
const title = [...webPlugins].reverse().find((p) => p.title)?.title;
const system: SystemController = factory({
  preview: studio,
  host,
  project,
  // URL クエリ（?lang=…）による初期表示言語指定（Studio プレビューの言語選択や公式サイト英語版からの起動用）。
  // プロジェクトの対応言語に含まれていればこのセッション限りで適用し、コンフィグの保存言語は上書きしない
  ...(params.get("lang") ? { language: params.get("lang")! } : {}),
  ...(title ? { title } : {}),
  // 標準システム画面のカスタム差し替え（同一画面は後のプラグインが優先）
  ...(webPlugins.some((p) => p.screens) ? { screens: Object.assign({}, ...webPlugins.map((p) => p.screens ?? {})) } : {}),
  // 起動スプラッシュ演出（後のプラグインが優先）
  ...(() => {
    const splash = [...webPlugins].reverse().find((p) => p.splash)?.splash;
    return splash ? { splash } : {};
  })(),
  ...(() => {
    const endSplash = [...webPlugins].reverse().find((p) => p.endSplash)?.endSplash;
    return endSplash ? { endSplash } : {};
  })(),
  // 画面遷移トランジション（同一項目は後のプラグインが優先。画面プレビューモードではダミーデータ読込時のロード幕を抑止する）
  ...(() => {
    if (!webPlugins.some((p) => p.transitions)) return {};
    const transitions: Transitions = Object.assign({}, ...webPlugins.map((p) => p.transitions ?? {}));
    return { transitions: screenPreview ? screenPreview.transitions(transitions) : transitions };
  })(),
  // 標準システム画面の UI 文言オーバーライド（同一キーは後のプラグインが優先）
  ...(webPlugins.some((p) => p.texts) ? { texts: Object.assign({}, ...webPlugins.map((p) => p.texts ?? {})) as Record<string, string> } : {}),
  // セーブデータに付加するプロジェクト固有メタデータ（全プラグインの戻り値をマージ）
  ...(webPlugins.some((p) => p.slotMeta)
    ? { slotMeta: (runtime: Runtime) => Object.assign({}, ...webPlugins.map((p) => p.slotMeta?.({ runtime, host }) ?? {})) as Record<string, Value> }
    : {}),
  // セーブスロット一覧に表示する章タイトル（非 null を返した最後のプラグインを採用）
  ...(webPlugins.some((p) => p.slotChapter)
    ? {
        slotChapter: (runtime: Runtime, label: { file: string; label: string | null } | null) => {
          let name: string | null = null;
          for (const p of webPlugins) {
            const n = p.slotChapter?.({ runtime, host, label });
            if (typeof n === "string") name = n;
          }
          return name;
        },
      }
    : {}),
  extensions,
  commands: implementations,
  speakers: cast.speakers,
  onDiagnostic: (d) => host.onDiagnostic(d),
  setTextSpeed: (ms) => {
    hostOptions.defaultPerChar = ms;
  },
  setAssetLanguage: (language) => {
    assetLanguage = language;
  },
  onAssign: (path, _value, at) => onStudioAssign?.(path, at),
  ...(studio ? { beforeStep: (at: { file: string; line: number }) => studioBeforeStep?.(at) } : {}),
  // 翻訳ファイルを上書きする最新のパック（パッチ等）があればそちらから読み込む
  loadTranslation: (language) => {
    const pack = sortedPacks.findLast((p) => p.files?.lang?.includes(language));
    // 製品ビルドでは未収録言語への不要な fetch を抑止する（開発サーバーでは翻訳ファイルの動的追加を考慮して fetch を試みる）
    if (!pack && !import.meta.hot && project.translations && !project.translations.includes(language)) return Promise.resolve(null);
    return fetchJson(pack ? packUrl(pack.id, `lang/${language}.json`) : `project/lang/${encodeURIComponent(language)}.json`, null);
  },
  // パックで分岐が追加されている場合を考慮し、最後に読み込んだパックの統合済みフローチャートを優先する
  loadFlow: () => {
    // 画面プレビューモード用のサンプルフローチャートがあればそれを返す
    const sample = screenPreview?.flow();
    if (sample) return Promise.resolve(sample);
    return sortedPacks.length > 0 ? fetchJson(packUrl(sortedPacks.at(-1)!.id, "flow.json"), null) : fetchJson("project/flow.json", null);
  },
  // ストア実績連携フック（デスクトップ版の Steam 実績など、achievements.ts）
  ...achievementSink(),
  onEnd: (result) => {
    ended = true;
    window.__liminalia!.ended = true;
    wakeShown();
    // 最終実行行を取得（result.at は次に実行予定だった unit インデックスであり、ソース行番号とは異なる）
    const at = system.runtime?.at;
    console.info(`終了: ${result.reason} (${at ? `${at.file}:${at.line}` : result.at.unit})`);
  },
});

// コマンド描画・restorer・カスタム画面からシステム画面を操作する API（RenderContext.system）を接続
host.system = renderSystem(system);
// シナリオからのシステム要求（@auto, @open-screen 等）をシステム画面へ委譲し、未処理ならホスト側の既定動作や
// ストア課金ハンドラ（@purchase / @restore-purchases、store.ts）へフォールバックする
const storeProducts = project.store?.products ?? {};
host.systemRequest = async (req) => (await system.request?.(req)) || (await storeRequest(req, { products: storeProducts, system, layer: host.stage }));
// 購入済みアイテム状態（system.purchases）をストア側と同期する（モバイルアプリ・デスクトップ版のストア連携時のみ）
if (!import.meta.hot) watchPurchases(storeProducts, system);
// Steam Input のアクション割り当てを開始（デスクトップ版で build.steam.input 設定がある場合）
bindStoreInput(system);
// 適用中のパック一覧をシステム変数（system.packs.<id> = バージョンまたは true）としてシナリオに公開する
if (system.systemVariables) system.systemVariables.packs = Object.fromEntries(sortedPacks.map((p) => [p.id, p.version ?? true]));
for (const p of webPlugins) {
  boot(`ready ${p.name ?? ""}`);
  await p.ready?.({ host, system });
}

// ビルド時に同梱されたシードセーブデータ（テスト・デバッグ用初期セーブ）を登録する
boot("seeds");
const seeds = await fetchJson<SeedSave[]>("project/seed-saves.json", []);
if (seeds.length > 0) system.installSeedSaves(seeds);

// 開発モード時は右上に現在のファイル・行番号インジケータを表示する（Studio プレビュー・テストプレイ本番表示・UI プレビューでは非表示）
if (import.meta.env.DEV && !studio && !play && !uiPreview) host.stage.append(status);
// クラッシュレコーダの登録（ビルド済みゲームのみ）
if (!import.meta.hot) {
  installCrashRecorder({
    projectId: project.id,
    version: project.version ?? "",
    where: () => (lastPage ? `${lastPage.file}:${lastPage.line}` : ""),
    context: () => {
      const step = system.runtime?.at;
      // ビルド時のエンジンバージョン（project/build.json の engine、存在する場合のみ添付）
      const engine = (buildInfo as { engine?: unknown } | null)?.engine;
      return { step: step ? `${step.file}:${step.line}` : null, trail: crashTrail, language: assetLanguage, ...(buildInfo?.date ? { build: buildInfo.date } : {}), ...(typeof engine === "string" && engine ? { engine } : {}) };
    },
  });
}
// プレイ統計の送信（build.analytics が設定された製品ビルドのみ。プレイヤーが同意するまで送信しない、analytics.ts）。
// 未設定プロジェクトのビルドでは __LIMINALIA_ANALYTICS__ が false となり統計モジュール自体がバンドルから除外される
if (typeof __LIMINALIA_ANALYTICS__ !== "undefined" && __LIMINALIA_ANALYTICS__ && !import.meta.hot && project.analytics && !uiPreview) {
  const target = project.analytics;
  void import("./analytics.ts").then((m) => {
    if (!m.analyticsAskable(host)) return;
    const analytics = m.installAnalytics({
      url: target.url,
      projectId: project.id,
      version: project.version ?? "",
      platform: playPlatform(),
      language: () => assetLanguage,
      // 自動テスト実行中（lim playtest 等）は統計を送信しない
      consent: () => m.analyticsConsent(project.id) === true && !host.automated,
      where: () => lastPage,
    });
    const choose = host.choose.bind(host);
    host.choose = async (...args) => {
      const at = system.runtime?.at ?? null;
      const picked = await choose(...args);
      if (at && picked !== null) analytics.choice(at, picked, args[0].length, args[3]?.[picked] ?? null);
      return picked;
    };
  });
}
// テストビルド用フィードバック UI（lim build --feedback 時のみ。製品ビルドでは __LIMINALIA_FEEDBACK__ が false となりバンドルから除外される）
if (typeof __LIMINALIA_FEEDBACK__ !== "undefined" && __LIMINALIA_FEEDBACK__ && project.feedback && !studio && !uiPreview) {
  const { installFeedback } = await import("./feedback.ts");
  installFeedback({
    stage: host.stage, project, build: buildInfo,
    where: () => (lastPage ? { ...lastPage, ...(lastPageKey ? { key: lastPageKey } : {}) } : null),
    playState: () => {
      const at = system.runtime?.at;
      return { mode: system.mode, screen: system.screen, pages: system.pages, at: at ? `${at.file}:${at.line}` : null, waiting: host.waiting, choosing: host.choosing, background: system.runtime?.state.stage.background ?? null };
    },
  });
}
// 変数ウォッチャー（開発サーバー限定、F9 で開閉。製品ビルドには含まれない）
if (import.meta.hot && !studio && !uiPreview) void import("./var-watch.ts").then((m) => m.installVarWatch(host.stage, system));
// パフォーマンスモニター（開発サーバー限定、F10 で開閉、lim profile からも参照。製品ビルドには含まれない）
if (import.meta.hot && !studio && !uiPreview) void import("./perf-watch.ts").then((m) => m.installPerfWatch(host.stage));
// テストプレイ用開発ツール（開発サーバー限定）: シナリオ更新時の「この場所から読み直す」（⇧R）、「このページをシナリオで開く」（⇧E）、
// ランタイム診断バッジ、および場面へのコメント追加（M）を有効化する。
// 製品ビルドには含まれない
if (import.meta.hot && !studio && !uiPreview) {
  const hot = import.meta.hot;
  void import("./play-dev.ts").then((m) => {
    playDev = m.installPlayDev({
      stage: host.stage,
      system,
      // 選択肢表示中はその選択肢コマンドの行、それ以外は直近に表示したページの行を対象とする
      page: () => (host.choosing && system.runtime?.at ? system.runtime.at : lastPage),
      hot,
      corner: params.get("autostart") !== "1",
      belowStatus: !play,
      // コメント追加機能はプロジェクト本体のシナリオを独立ウィンドウ（タブ）でテストプレイしている場合のみ有効にする。
      // AI ドラフト再生時（作業コピーで行番号が本体と一致しない）や Studio 内埋め込み比較ビュー（狭小枠で M キーもゲーム側に残す）では無効化する
      comment: !draftId && window.parent === window,
    });
    for (const d of early.splice(0)) playDev.diagnostic(d);
  });
}

// 開発サーバー時: 立ち絵の位置調整画面へのリンク（?autostart=1 等では非表示）とホットリロード購読を設定する
if (import.meta.hot) {
  if (params.get("autostart") !== "1" && !studio && !play && !uiPreview) {
    const link = document.createElement("a");
    link.className = "dev-link";
    link.href = "/__liminalia/cast";
    link.target = "_blank";
    link.textContent = devText("立ち絵の位置調整", "Sprite positions");
    link.addEventListener("click", (e) => {
      e.stopPropagation();
      // 現在ステージ上に表示されている先頭の立ち絵を初期選択状態で開く
      const [who, sprite] = Object.entries(system.runtime?.state.stage.sprites ?? {})[0] ?? [];
      const q = who && sprite ? `?${new URLSearchParams({ who, appearance: sprite.appearance, variant: sprite.variant, position: sprite.at })}` : "";
      link.href = `/__liminalia/cast${q}`;
    });
    host.stage.append(link);
  }
  // データファイルやプラグインコードの変更通知（vite.config.ts の playerOnlyReload）でプレイヤーのみリロードする
  import.meta.hot.on("liminalia:player-reload", () => location.reload());
  // シナリオ保存時に Studio プレビュー用のソースキャッシュを無効化する
  import.meta.hot.on("liminalia:scenario-changed", (data?: { file?: string }) => {
    studioSourceCache?.invalidate(data?.file);
  });
  // liminalia.json のライブ設定更新（変数初期値・コマンド既定値は次回開始／ロードから、UI・操作設定は即時反映）
  import.meta.hot.on("liminalia:live-config", (sent: { variables?: Record<string, Value>; ui?: UiConfig; templates?: Record<string, string>; extra?: ExtraConfig; items?: ItemsConfig; languages?: string[]; commandDefaults?: CommandDefaults; autoLayout?: unknown; version?: string }) => {
    // 画面プレビューモードではプレビュー用の上書き設定（テーマ、言語、ダミー解放データ・所持品）を再適用する
    const next = screenPreview ? screenPreview.live(sent) : sent;
    const p = project as { variables?: Record<string, Value> | undefined; ui?: UiConfig | undefined; templates?: Record<string, string> | undefined; extra?: ExtraConfig | undefined; items?: ItemsConfig | undefined; languages?: string[] | undefined; commandDefaults?: CommandDefaults | undefined };
    p.variables = next.variables;
    p.commandDefaults = next.commandDefaults;
    p.ui = next.ui;
    // カスタム画面テンプレートを更新（次回画面オープン時から反映）
    p.templates = next.templates;
    p.extra = next.extra;
    p.items = next.items;
    p.languages = next.languages;
    // プロジェクトバージョンを更新（次回開始・ロード時にランタイムへ渡り、セーブデータのバージョンおよび save.version に反映される）
    (project as { version?: string | undefined }).version = sent.version;
    // 自動配置ルールを即時更新し、現在表示中の立ち絵も新しいルールで再配置する
    (project as { autoLayout?: unknown }).autoLayout = sent.autoLayout;
    const rules = autoLayoutRules(sent.autoLayout);
    if (system.runtime) system.runtime.autoLayout = rules;
    void host.replaceAutoLayout(rules, stageOnScreen());
    // システムテーマプリセットが変更された場合は画面コンポーネント構成が変わるためページをリロードする
    if (next.ui?.system?.preset !== themePreset && installedPlugins.some((p) => p.themes)) {
      location.reload();
      return;
    }
    host.setUi(next.ui);
    system.uiChanged?.();
    if (screenPreview) screenPreview.changed();
    else if (uiPreview) reportUi();
  });
  import.meta.hot.on("liminalia:cast", async () => {
    const next = await fetchJson<{ cast: Record<string, CastEntry> } | null>("project/cast.json", null);
    if (next && system.runtime) system.runtime.cast = next.cast ?? {};
    if (next) await host.replaceCast(next.cast ?? {}, stageOnScreen());
    // レイアウト編集モード時はドラッグ中の一時オフセットをクリアし、更新後の配置矩形を Studio へ再通知する
    if (layoutMode) {
      (await layoutProbe()).nudgeSprites(host.context, {});
      reportLayout();
    }
  });
}

/**
 * プレイ中に新しいビルドがデプロイされたら更新通知バナーを出す（Web ブラウザ配信時のみ。project/build.json の date で判定。
 * デスクトップ版およびモバイルアプリ版はローカルパッケージ同梱のため別のアップデート機構を使う）。
 */
const buildWatch = !import.meta.hot && buildInfo?.date && !detectPlatform().app ? watchBuild({ stamp: buildInfo.date, parent: host.stage }) : null;

boot("ready");
window.__liminalia = {
  host,
  system,
  runtime: () => system.runtime,
  pages: () => system.pages,
  screen: () => ({ mode: system.mode, screen: system.screen }),
  shotReady: () => host.shotReady,
  shotState: (skip) => {
    const pages = system.pages;
    if (window.__liminalia?.ended) return { ready: "end", pages };
    if (pages >= skip && host.waiting) return { ready: "page", pages };
    const arrived = shotArrived(skip);
    // 撮影対象ページより手前にある選択肢は自動選択しないため blocked として返す
    if (host.choosing) return arrived ? { ready: "choice", pages } : { blocked: "choice", pages };
    if (arrived && (host.interactiveFor() ?? 0) >= SHOT_INPUT_SETTLE_MS) return { ready: "input", pages };
    return null;
  },
  ended: false,
  // モバイルアプリがバックグラウンドへ移行する直前に呼ばれるフック（オートセーブと永続化完了待機 Promise を返す）
  leave: () => {
    system.leave?.();
    return flushSaveStore();
  },
  flushSaves: flushSaveStore,
  saves: saveStoreTools(),
  // 戻る操作フック（Android のシステム戻るボタン／ジェスチャー、モバイルブラウザの履歴戻る）。処理した場合は true を返す（false ならアプリ最小化や前ページ遷移）。
  // モーダル入力パネル側で未処理の場合（その上にシステムメニュー等が開いている状態）はシステム画面側へ委譲する
  back: () => runBackHandler() === true || (system.back?.() ?? false),
  checkBuild: () => buildWatch?.check() ?? Promise.resolve(false),
};
// モバイルブラウザおよびホーム画面追加 PWA では、誤って戻る操作でゲームから離脱しないようダミー履歴を 1 件積む（ネイティブアプリや Studio 内では不要）
if (!studio && !uiPreview && window.parent === window && !detectPlatform().app) installHistoryBack(() => window.__liminalia!.back!());
// デスクトップ版ではウィンドウクローズ前（終了メニュー、閉じるボタン、Cmd+Q、更新再起動）にオートセーブとファイル書き出し完了を待機する
window.liminaliaDesktop?.onBeforeClose?.(() => {
  system.leave?.();
  return flushSaveStore();
});

/**
 * Studio プレビュー内では、プレビュー側がフォーカスを持っていない間（ユーザーが Studio エディタで入力中）のプログラム的な focus() 呼び出しを抑止する。
 * 選択肢ボタン、テキスト入力、システム画面、プラグイン UI が個別に focus() を呼んでもエディタの入力フォーカスを奪わないようにし、
 * ユーザーがプレビュー内をクリックしてフォーカスを移した後は通常どおり動作させる。
 */
function keepFocusInStudio(): void {
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (document.hasFocus()) focus.call(this, options);
  };
}

/** ステージ上でページまたは選択肢の表示が開始されるまでの最大待機時間（ミリ秒）。 */
const SHOWN_TIMEOUT = 3000;

/**
 * loadSave 実行後、最初に表示されたページ（または選択肢）のソース位置を返す（到達前に終了した場合は null）。
 * カスタムシステム画面によってはトランジション演出の都合でページ描画前に loadSave が解決することがあるため、
 * ページ表示または選択肢停止まで最大 SHOWN_TIMEOUT 待機する（タイムアウト時はランタイムの現在位置を返す）。
 */
async function shownAt(stale?: () => boolean): Promise<{ file: string; line: number } | null> {
  const deadline = performance.now() + SHOWN_TIMEOUT;
  for (;;) {
    if (stale?.()) return null;
    if (lastPage) return lastPage;
    if (ended) return null;
    const at = system.runtime?.at ?? null;
    if ((at && host.choosing) || performance.now() > deadline) return at;
    // ページ表示・終了・選択肢表示の通知で即時起床し、イベント取りこぼし防止の短いポーリングも併用する
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        if (notifyShown === done) notifyShown = null;
        resolve();
      };
      notifyShown = done;
      const timer = setTimeout(done, 16);
    });
  }
}

/**
 * 直前のステージ更新処理（セーブ復元や静止画再構築）の完了を待つタイムアウト上限（ミリ秒）。
 * 復元処理が並列に重なると状態やランタイム破棄が競合するため、直列キューで順次実行する。
 */
const STAGE_TURN_TIMEOUT = 5000;

/**
 * Studio プレビュー連携: 親ウィンドウ（同一オリジンまたは studioOrigin）から StageMessage を受信して描画し、StageReply を返す。
 * プレビューを別ウィンドウ（ポップアップ）に分離している場合は window.opener を親ウィンドウとして通信する。
 */
let shows = 0;
let stageTurn: Promise<unknown> = Promise.resolve();
function connectStudio(timers: TimerGate): void {
  const studioWindow: Window = window.parent !== window ? window.parent : (window.opener ?? window.parent);
  const reply = (m: StageReply) => studioWindow.postMessage(m, studioOrigin);
  const freeze = new StageFreeze(timers, host.audio);
  const mute = new StageMute(host.audio);
  const controlled = () => reply({ type: "liminalia:stage-controlled", paused: freeze.paused, muted: mute.isMuted });
  // 要求された初期ページの描画完了後に進んだ分は、プレビュー上での自発的進行（クリック、オート、スキップ、選択肢選択）として親へ通知する
  let progressing = false;
  // 初期ページ以降に実行された変数代入行と選択履歴（新規プレビュー要求のたびにリセット）
  let assigned: Record<string, Origin> = {};
  let choices: RouteStep[] = [];
  onStudioAssign = (path, at) => {
    // 再代入されたキーを末尾に移動する（Studio UI 側がネストパスの最終代入行を参照するため）
    delete assigned[path];
    assigned[path] = { file: at.file, line: at.line };
  };
  // インスペクタからの一時変数上書き（stage-set-var）、現在の表示行、およびランタイム稼働フラグ（静止プレビューや終了時は false）
  let stageVars = new StageVariables();
  let stageAt: { file: string; line: number } | null = null;
  let live = false;
  let stillNext: SaveData | null = null;
  let stillSource: string | undefined;
  /** 別ウィンドウ（ポップアップ）で開いたプレビュー専用のコメント追加 UI ハンドル。 */
  const stageComment: Promise<import("./stage-comment.ts").StageCommentHandle> | null =
    window.parent === window && window.opener ? import("./stage-comment.ts").then((m) => m.installStageComment({ reply, currentAt: () => stageAt })) : null;
  const played = (): StagePlayed | null => {
    const rt = system.runtime;
    // ページ（または選択肢）表示開始時点の rt.save() は、そのページ先頭から再開可能なスナップショットとなる
    return rt ? { save: stageVars.patch(rt, rt.save()), temp: rt.state.temp, assigned, choices, system: rt.system } : null;
  };
  // ブレークポイント定義（"ファイル:行" → 条件式または null）、停止中ランタイムの再開関数、およびステップ実行フラグ
  let breakpoints = new Map<string, string | null>();
  let held: (() => void) | null = null;
  let stepping = false;
  /** ブレークポイント条件式が真か評価する（構文エラーや評価エラー時はユーザーが気づけるよう停止扱いの true を返す）。 */
  const holds = (cond: string): boolean => {
    try {
      const v = system.runtime?.eval(parseExpr(cond));
      return v !== false && v !== null && v !== undefined && v !== 0 && v !== "";
    } catch {
      // 式の評価エラー自体はランタイム診断で通知済みのため、ブレークポイントを素通りさせず停止させる
      return true;
    }
  };
  studioBeforeStep = (at) => {
    // 要求された初期ページの復元完了まではブレークポイントで止めず、その後のプレビュー進行時のみ停止させる
    if (!progressing) return;
    if (!stepping) {
      const key = `${at.file}:${at.line}`;
      if (!breakpoints.has(key)) return;
      const cond = breakpoints.get(key);
      if (cond && !holds(cond)) return;
    }
    stepping = false;
    return new Promise<void>((resolve) => {
      held = resolve;
      stageAt = at;
      freeze.pause();
      controlled();
      reply({ type: "liminalia:stage-break", at, played: played() });
    });
  };
  const progress = (at: { file: string; line: number } | null) => {
    if (progressing && at) {
      stageAt = at;
      reply({ type: "liminalia:stage-progress", at, played: played() });
    }
  };
  onStudioPage = progress;
  const choose = host.choose.bind(host);
  host.choose = async (...args) => {
    const at = system.runtime?.at ?? null;
    progress(at);
    // choose() が host.choosing = true を設定した直後にマイクロタスクで shownAt() の待機を起床させる
    queueMicrotask(wakeShown);
    const picked = await choose(...args);
    const [texts, , looks] = args;
    if (at && picked !== null) choices.push({ file: at.file, line: at.line, option: picked, text: texts[picked] || looks?.[picked]?.image || "" });
    return picked;
  };
  /** ステージ更新処理を直列キューに積む。待機中に後続の要求が到着していた場合は古い要求をスキップする。 */
  const enqueue = (seq: number, work: () => Promise<void>) => {
    const turn = stageTurn.then(() => (seq === shows ? work() : undefined));
    // 表示のたびに完了済みの処理をタイムアウトまで保持しない。
    const timers = gate?.real ?? window;
    let timeout: number;
    const expired = new Promise<void>((resolve) => {
      timeout = timers.setTimeout(() => resolve(), STAGE_TURN_TIMEOUT);
    });
    stageTurn = Promise.race([turn, expired]).catch((e: unknown) => console.warn(e)).finally(() => timers.clearTimeout(timeout));
  };
  async function playSequence(seq: number, sequence: NonNullable<Extract<StageMessage, { type: "liminalia:stage-show" }>["sequence"]>): Promise<void> {
    const timeout = performance.now() + 10 * 60_000;
    while (seq === shows && !ended && !freeze.paused && performance.now() < timeout) {
      const at = lastPage as { file: string; line: number } | null;
      if (host.choosing || !at || at.file !== sequence.file || at.line >= sequence.through) return;
      if (host.waiting) {
        await wait(sequence.hold);
        if (seq === shows && !freeze.paused && !ended && host.waiting && lastPage === at) host.advance();
      } else await wait(25);
    }
  }
  const showSave = (save: SaveData, draft?: StageDraft, sequence?: Extract<StageMessage, { type: "liminalia:stage-show" }>["sequence"], source?: string) => {
    if (!system.loadSave) return;
    const loadSave = system.loadSave.bind(system);
    const seq = ++shows;
    wakeShown();
    progressing = false;
    enqueue(seq, async () => {
      lastPage = null;
      ended = false;
      stillStage = null;
      assigned = {};
      choices = [];
      const instant = !!draft || !!stageDraft;
      stageDraft = draft;
      stageSourceFile = save.position.unit.split("::")[0] ?? "";
      stageSourceHash = source ?? "";
      await loadSave(save, { instant });
      const at = await shownAt(() => seq !== shows);
      if (seq === shows) {
        stageAt = at;
        live = at !== null;
        const rt = system.runtime;
        reply({ type: "liminalia:stage-shown", at, ...(draft && source && !sequence ? { draftSource: source } : {}), ...(rt ? { system: rt.system } : {}) });
        progressing = true;
        if (sequence) void playSequence(seq, sequence);
      }
    });
  };
  host.stage.addEventListener("click", (event) => {
    if (!stillNext || freeze.paused || (event.target instanceof Element && event.target.closest("button, a, input, select, textarea"))) return;
    const next = stillNext;
    const source = stillSource;
    stillNext = null;
    stillSource = undefined;
    showSave(next, stageDraft, undefined, source);
  }, { capture: true });
  window.addEventListener("message", (e: MessageEvent<StageMessage>) => {
    if (e.origin !== studioOrigin || e.source !== studioWindow) return;
    const m = e.data;
    if (m?.type === "liminalia:stage-show" || m?.type === "liminalia:stage-still") {
      // ブレークポイントで停止中だった旧ランタイムの再開コールバックは新規要求到着時に破棄する
      held = null;
      // 一時変更した変数値（stage-set-var）はステージ再構築時にリセットする
      live = false;
      stillNext = null;
      stillSource = undefined;
      stageVars = new StageVariables();
    }
    if (m?.type === "liminalia:stage-show") {
      if (!system.loadSave) {
        console.warn("このシステム画面は loadSave を持たないため、Studio のプレビューに使えません");
        return;
      }
      showSave(m.save, m.draft, m.sequence, m.source);
    } else if (m?.type === "liminalia:stage-still") {
      const seq = ++shows;
      wakeShown();
      progressing = false;
      enqueue(seq, async () => {
        stageDraft = m.draft;
        await showStill(m.stage);
        if (seq === shows) {
          stillNext = m.next ?? null;
          stillSource = m.source;
          reply({ type: "liminalia:stage-still-shown" });
        }
      });
    } else if (m?.type === "liminalia:stage-idle") {
      if (window.parent !== window) document.documentElement.classList.toggle("studio-idle", m.idle);
    } else if (m?.type === "liminalia:stage-images") {
      updateImageRevisions(previewImages ??= {}, m.paths);
      host.refreshPreviewImages(previewImageUrl, !m.paths || m.paths.some(path => path.startsWith("characters/")));
    } else if (m?.type === "liminalia:stage-cast") {
      void host.replaceCast(m.cast, stageOnScreen());
    } else if (m?.type === "liminalia:stage-pause") {
      // キュー順序を待たずに即座に一時停止する（復元途中であればその時点で凍結する）
      freeze.pause();
      controlled();
    } else if (m?.type === "liminalia:stage-resume") {
      freeze.resume();
      controlled();
      // ブレークポイント停止中であれば該当コマンドから実行を再開する
      const go = held;
      held = null;
      go?.();
    } else if (m?.type === "liminalia:stage-measure") {
      // フォント読み込み完了後にページ溢れを計測する（非表示クローンで計測するためキュー待ち不要で現在の表示にも影響しない）
      const { id, pages } = m;
      void document.fonts.ready.then(() => reply({ type: "liminalia:stage-measured", id, results: host.measurePages(pages as never) }));
    } else if (m?.type === "liminalia:stage-step") {
      // 停止中のコマンドを 1 ステップ実行し、次のコマンド直前で再度一時停止する
      if (held) {
        stepping = true;
        freeze.resume();
        controlled();
        const go = held;
        held = null;
        go();
      }
    } else if (m?.type === "liminalia:stage-breakpoints") {
      breakpoints = new Map(m.points.map((p) => [`${p.file}:${p.line}`, p.cond?.trim() ? p.cond.trim() : null]));
    } else if (m?.type === "liminalia:stage-mute") {
      mute.set(m.muted);
      controlled();
    } else if (m?.type === "liminalia:stage-resize") {
      // ポップアッププレビューのクライアント領域を指定サイズにリサイズする（resizeTo は外枠指定のためウィンドウフレーム差分を加算）
      if (window.opener && window.parent === window) window.resizeTo(m.width + window.outerWidth - window.innerWidth, m.height + window.outerHeight - window.innerHeight);
    } else if (m?.type === "liminalia:stage-set-var") {
      // 進行中のステージ再構築と競合しないよう直列キューの完了後に変数を書き換える（一時停止中でも反映可能）
      const { path, value } = m;
      void stageTurn.then(() => {
        const rt = system.runtime;
        const error = rt && live && !ended ? stageVars.set(rt, path, value) : "no-play";
        reply({ type: "liminalia:stage-var-set", path, value, at: stageAt, played: played(), ...(error ? { error } : {}) });
      });
    } else if (m?.type === "liminalia:stage-comment-state" || m?.type === "liminalia:stage-comment-mode" || m?.type === "liminalia:stage-comment-ack") {
      void stageComment?.then((h) => h.handle(m));
    } else if (m?.type === "liminalia:stage-camera-preview") {
      host.previewStudioCamera(m);
    }
  });
  forwardStudioInput(studioWindow);
  installPick(studioWindow);
  reply({ type: "liminalia:stage-ready" });
}

/**
 * Studio の「プレビューの要素を選択」（pick.ts。初回起動まで遅延ロード、開発サーバー時のみ）。studioOrigin の親ウィンドウからのみ受信する。
 * ポインタ入力自体は Studio 側のオーバーレイが受け取り座標のみ転送されるため、ゲーム本編は進行せず一時停止中でも要素選択が可能。
 */
function installPick(studioWindow: Window): void {
  let picker: Promise<import("./pick.ts").Picker> | null = null;
  window.addEventListener("message", (e: MessageEvent<unknown>) => {
    if (e.origin !== studioOrigin || e.source !== studioWindow) return;
    const type = (e.data as { type?: unknown } | null)?.type;
    if (typeof type !== "string" || !type.startsWith("liminalia:pick-")) return;
    picker ??= import("./pick.ts").then((m) => m.createPicker({ reply: (r) => studioWindow.postMessage(r, studioOrigin) }));
    void picker.then((p) => p.handle(e.data));
  });
}

/*
 * プレビュー側がフォーカスを持っていても、Studio のショートカット（⌘/Ctrl 併用キーや F2/F6/F12）およびマウスの戻る・進むボタンが機能するよう、
 * ブラウザ既定動作（ページ保存や印刷など）を抑止して Studio 側へ StageInputMessage として転送する（panes/stage.tsx が処理）。
 * ゲーム進行・選択キー（Enter, Space, 矢印キーなど）はプレビュー側でそのまま処理する。
 */
/**
 * Studio 側へ転送すべきショートカットキー（@liminalia/studio の client/app/keys.ts および model/stage-controls.ts）か判定する。
 * プレビュー内の入力欄にフォーカスがある場合は文字入力やクリップボード操作（⌘C / ⌘V 等）をプレビュー側に残し、修飾キー単独やリロード・開発者ツールも転送しない。
 */
function studioShortcut(e: KeyboardEvent): boolean {
  if (["Meta", "Control", "Shift", "Alt"].includes(e.key)) return false;
  const typing = e.target instanceof HTMLElement && !!e.target.closest("input, textarea, select, [contenteditable]");
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return !e.altKey && (e.key === "F2" || e.key === "F6" || e.key === "F12" || (e.key === "?" && !typing));
  const key = e.key.toLowerCase();
  if (e.altKey) return !e.shiftKey && ["KeyK", "KeyR", "KeyP"].includes(e.code);
  // ⌘⇧ / Ctrl+Shift 系: プレビュー制御（一時停止、ミュート、拡大、全画面、追従）および全体検索
  if (e.shiftKey) return ["p", "m", "b", "enter", "j", "f", "z", "+", ";"].includes(key) || /^Digit[1-9]$/.test(e.code);
  if (typing && ["a", "c", "v", "x", "z", "y"].includes(key)) return false;
  return ["k", "p", "[", "]", "s", "f", "=", "+", "-", "0", "e", "z", "y", "/"].includes(key) || /^Digit[1-9]$/.test(e.code);
}

function forwardStudioInput(studioWindow: Window): void {
  window.addEventListener(
    "keydown",
    (e) => {
      if (!studioShortcut(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      studioWindow.postMessage({ type: "liminalia:stage-key", key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, repeat: e.repeat } satisfies StageInputMessage, studioOrigin);
    },
    true,
  );
  for (const type of ["mousedown", "mouseup"] as const) {
    window.addEventListener(
      type,
      (e) => {
        if (e.button !== 3 && e.button !== 4) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (type === "mouseup") studioWindow.postMessage({ type: "liminalia:stage-mouse", button: e.button } satisfies StageInputMessage, studioOrigin);
      },
      true,
    );
  }
}

/**
 * コマンド行を実行した直後（次の本文表示前）の静止ステージを復元する。既存のランタイムは破棄して進行を止め、
 * DomHost の restore（ロード時と共通、プラグインの restorers も実行）のみで描画する（メッセージ枠の本文と名前もクリアされる）。
 * システム画面を介さないため、カスタムシステム画面を使用するプロジェクトでも同一動作となる。
 */
async function showStill(stage: StageState): Promise<void> {
  system.runtime?.dispose();
  stillStage = stage;
  lastPage = null;
  await host.reconcile({ stage });
}

const start = params.get("start") ?? (project.titleScreen ? null : project.entry);
const autostart = params.get("autostart") === "1";
/** Studio の「ここからテストプレイ」が一時保存したセーブデータ（?play=1&from=、開発サーバー時のみ。取得失敗時は ?start= にフォールバック）。 */
const playFrom = import.meta.hot && play ? await fetchPlayFrom(params.get("from")) : null;

/** 開発用の開始位置から起動する。Web Audio 解禁のためのユーザー操作が必要なため、?autostart=1 以外は開始ゲートを挟む。 */
function startOnClick(run: () => void): void {
  if (autostart) {
    run();
    return;
  }
  const gate = document.createElement("div");
  gate.className = "layer start";
  // 現在の表示言語の開始ゲート文言を表示（タッチデバイスでは「タップで開始」）
  const touch = typeof matchMedia === "function" && matchMedia("(any-pointer: coarse)").matches;
  gate.textContent = touch ? TEXT.gateTouch : TEXT.gate;
  host.stage.append(gate);
  gate.addEventListener(
    "click",
    async (e) => {
      e.stopPropagation();
      gate.remove();
      await host.audio.unlock();
      run();
    },
    { once: true },
  );
}
// import.meta.hot ガードと組み合わせることで、製品ビルドではデッドコード除去により connectStudio ごと除外される
if (screenPreview) {
  // システム画面プレビュー: モックデータで対象画面を開き、描画完了後に Studio へ通知する
  void screenPreview.run({ host, system, plugins: webPlugins });
} else if (uiPreview) {
  if (layoutMode) {
    // レイアウト編集モード: ビューポートリサイズ時（Studio ペイン幅変更など）に再計測して Studio へ通知する
    window.addEventListener("resize", () => reportLayout());
    // Studio からの要求に応じて現在の配置計測値を返し、ドラッグ中のライブプレビュー位置を反映する（保存時は live-config / cast イベントで本反映）
    window.addEventListener("message", (e: MessageEvent<LayoutMessage>) => {
      if (e.source !== window.parent || e.origin !== studioOrigin) return;
      const msg = e.data;
      if (msg?.type === "liminalia:layout-probe") reportLayout();
      else if (msg?.type === "liminalia:layout-draft") {
        if (msg.ui) {
          (project as { ui?: UiConfig }).ui = msg.ui;
          host.setUi(msg.ui);
          system.uiChanged?.();
        }
        if (msg.sprites) void layoutProbe().then((probe) => probe.nudgeSprites(host.context, msg.sprites!));
        if (msg.hud) void layoutProbe().then((probe) => probe.placeHud(host.context, msg.hud!));
      }
    });
  }
  // NVL プレビュー: 1 段落目の表示完了後に自動進行させ、2 段落並んだ状態を表示する
  if (uiPreview === "nvl") {
    const next = () => (host.waiting ? host.advance() : void setTimeout(next, 50));
    next();
  }
  // 本文または選択肢の表示準備が整ったら、UI 設定の適用診断レポートを Studio へ送信する
  const ready = () => {
    if (!(uiPreview === "page" ? host.waiting : uiPreview === "choice" ? host.choosing : true)) return void setTimeout(ready, 100);
    reportUi();
  };
  ready();
  if (uiPreview === "title") void system.showTitle(true);
  else {
    system.startAt(uiPreview === "choice" ? `${PREVIEW_FILE}#choice` : PREVIEW_FILE);
    if (systemPreview) {
      // サンプル本文ページを 1 度描画してからシステム画面を開く（セーブサムネイルやバックログにサンプルページを反映させるため）
      const open = () => {
        if (!host.waiting) return void setTimeout(open, 50);
        void system.request?.({ name: "open-screen", args: { screen: uiPreview } });
        host.stage.style.visibility = "";
      };
      open();
    }
  }
} else if (import.meta.hot && studio && gate) {
  keepFocusInStudio();
  connectStudio(gate);
} else if (playFrom && system.loadSave) {
  // Studio の「ここからテストプレイ」: 指定行の直前状態（背景、立ち絵、BGM、変数）を持つセーブデータから開始する
  const loadSave = system.loadSave.bind(system);
  startOnClick(() => void loadSave(playFrom));
} else if (params.get("resume") === "1" && system.resumeLeft) {
  // モバイルアプリで WebView プロセス再起動からの復帰時（?resume=1）は、バックグラウンド移行時のオートセーブから再開する（無ければ通常起動）
  const resume = system.resumeLeft.bind(system);
  startOnClick(() => void resume().then((ok) => (ok ? undefined : system.boot())));
} else if (start !== null) {
  system.devSkipUntil = Number(params.get("skip") ?? 0);
  startOnClick(() => system.startAt(start));
} else if (autostart) {
  void system.showTitle(true);
} else if (window.liminaliaDesktop) {
  void system.boot();
} else {
  system.showGate();
}
// 初期ローディング表示（index.html の #lm-boot）を除去してゲーム画面を表示する
document.getElementById("lm-boot")?.remove();

// 案の比較ビュー: Studio 内に並べて埋め込まれた各テストプレイ iframe（?play=1）を親からの一括操作メッセージで 1 ステップ進める（開発サーバー時のみ）
if (import.meta.hot && play && window.parent !== window) {
  // 案の比較プレビュー（?play=1 の埋め込み iframe）でも要素ピッカーを有効化する
  installPick(window.parent);
  // 現在表示中の選択肢ラベル一覧を親ウィンドウ（案の比較 UI）へ変化時のみ通知する（選択実行は親からの play-step.choose で行う）
  let offeredKey = "";
  setInterval(() => {
    const options = (host.offered()?.options ?? []).filter((x): x is string => typeof x === "string" && x !== "").slice(0, 12);
    const key = JSON.stringify(options);
    if (key === offeredKey) return;
    offeredKey = key;
    window.parent.postMessage({ type: "liminalia:play-offered", options: options.map((x) => x.slice(0, 120)) } satisfies PlayOffered, studioOrigin);
  }, 300);
  window.addEventListener("message", (e: MessageEvent<PlayMessage>) => {
    if (e.source !== window.parent || e.origin !== studioOrigin || e.data?.type !== "liminalia:play-step") return;
    const offered = host.offered();
    if (offered) {
      // 選択肢などの入力候補が表示中なら指定ラベルと完全一致（無ければ部分一致）する候補を選択し、該当なしならユーザーの手動選択に委ねる
      const want = (e.data.choose ?? "").trim();
      if (!want) return;
      const at = offered.options.findIndex((o) => o === want);
      const near = at >= 0 ? at : offered.options.findIndex((o) => o !== null && o.includes(want));
      if (near >= 0) host.chooseOffered(offered.id, near);
    } else if (host.waiting) {
      host.advance();
    }
  });
}

/** UI プレビュー上でプラグインにより差し替え済みの画面と無効になる設定項目を検出し、Studio（「ゲームの設定」）へ通知する（ui-probe.ts）。 */
function reportUi(): void {
  // 設定適用直後のレイアウトが確定した次フレームで計測する
  requestAnimationFrame(() => {
    const probe = uiPreview === "page" || uiPreview === "choice" ? probeUi(host.context) : { probed: [], ignored: [] };
    const report: UiReport = { type: "liminalia:ui-report", replaced: replacedScreens(webPlugins), ...probe };
    window.parent.postMessage(report, studioOrigin);
    reportLayout();
  });
}

/** レイアウト計測モジュール（layout-probe.ts）をレイアウト編集モード時のみ遅延ロードする。 */
function layoutProbe(): Promise<typeof import("./layout-probe.ts")> {
  return import("./layout-probe.ts");
}

/** レイアウト編集モード: 立ち絵の配置完了と次フレーム描画を待ってから現在の配置矩形を Studio へ送信する。 */
function reportLayout(): void {
  if (!layoutMode) return;
  void Promise.all([layoutProbe(), host.context.spriteReady()]).then(([probe]) =>
    requestAnimationFrame(() => window.parent.postMessage(probe.layoutReport(host.context, system.runtime?.state.stage, host.context.cast), studioOrigin)),
  );
}
