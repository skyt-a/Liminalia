import { inspectScreenLayout } from "@liminalia/editor/screen-layout";
import { applyUiTheme, UI_THEMES, type Flow, type UiConfig, type UiThemePreset } from "@liminalia/lang";
import type { ScreenPreviewMessage, ScreenPreviewReport } from "@liminalia/studio/protocol";
import type { AssetKind, DomHost } from "../dom-host.ts";
import type { PlayerProject, SystemController, Transitions, WebPlugin } from "../plugin.ts";
import { SCREEN_CATALOG } from "../system/screen-catalog.ts";
import { playSplash } from "../system/splash.ts";
import { loadScreenTemplates } from "../system/standard-templates.ts";
import { Storage, useMemorySaveStore, type KeyValueStore } from "../system/storage.ts";
import { TEXT } from "../system/strings.ts";
import { toast } from "../system/ui.ts";
import { setWorkCssDraft, setWorkCssFileDraft } from "../work-css.ts";
import { inspectScreen } from "./inspect.ts";
import { installPartsWatch } from "./parts-watch.ts";
import { SAMPLE_ASSET, SCREEN_SAMPLES, sampleContent, sampleFlow, sampleImage, sampleSave, sampleScript, sampleSpeakers, sampleSplash, sampleWarning, type SampleContent, type SampleContext, type SampleState } from "./samples.ts";

/**
 * Studio の「ゲームの画面」プレビュー実行ランナー（`?ui-preview=screen`。開発サーバー時のみ `main.ts` から読み込まれる）。
 * 標準システム画面にモックデータ（`samples.ts`）を投入した状態で表示する。URL パラメータ仕様は `samples.ts` 冒頭を参照。
 *
 * - プレイヤーの実セーブ・既読・設定には一切読み書きしない: 起動前にストレージをインメモリの `MemoryStore` に差し替える
 * - プロジェクトの実ファイルは書き換えない: テーマ、言語、画面向き、モックおまけ定義等はメモリ上のプロジェクト設定（`virtual:liminalia/project`）にのみオーバーレイする
 * - プラグインで差し替えられた画面もそのまま表示し、差し替え元プラグイン名をレポートに含める
 * - `liminalia.json` 更新時（`live-config`）は UI スタイルを即時適用し、デバウンス後に同じ画面を再表示する（テーマ変更時はリロード）
 * - Studio でスライダー等を操作中のドラフト設定（`liminalia:screen-draft`）は画面を開き直さずその場でスタイル反映する。
 *   未保存の CSS 行（`css`）はプロジェクト CSS の末尾に適用し（`work-css.ts` の `setWorkCssDraft`）、未保存の HTML テンプレート（`template`）は
 *   該当画面のテンプレートを上書きして画面を再表示する
 * - モック状態は `loadFrom` で読み込むが、ロード用トランジション幕（`WebPlugin.transitions.load`）は無効化して画面本体のみを即座に表示する
 * - 表示完了後に可視性検査（`inspect.ts`）を実行し、非表示や前面遮蔽物などの問題を `problems` として Studio へ通知する
 * - Studio 内の iframe で動作中は親エディタの入力欄からフォーカスを奪わないよう制御する（`keepParentFocus`）
 */

/** ページ終了時に破棄されるインメモリストレージ（`localStorage` 互換インターフェース）。 */
class MemoryStore implements KeyValueStore {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
}

/** Studio 側のオリジンを取得する（開発サーバーが `<head>` に埋め込む `meta[name="liminalia-origins"]` を参照し、なければ同一オリジン）。 */
function studioOrigin(): string {
  try {
    const o = JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="liminalia-origins"]')?.content ?? "null") as { studio?: number; game?: number } | null;
    if (o && Number.isInteger(o.studio) && location.port === String(o.game)) return `${location.protocol}//${location.hostname}:${o.studio}`;
  } catch {
    // メタタグを解析できない場合は同一オリジンにフォールバックする
  }
  return location.origin;
}

export function useSampleSaveStore(params: URLSearchParams, project: PlayerProject): void {
  const store = new MemoryStore();
  useMemorySaveStore(store);
  const preview = params.get("ui-preview");
  if (preview !== "save" && preview !== "load") return;
  const c: SampleContext = { lang: sampleLanguage(params, project.languages), state: "filled", bg: params.get("bg") || `${SAMPLE_ASSET}bg` };
  const storage = new Storage(project.id, store, { protect: project.saves?.protect ?? false });
  for (const [slot, record] of sampleContent("saveload", c).slots) storage.saveSlot(slot, record);
}

/** サンプルシナリオ先頭からの初期状態を保持する内部用オートセーブスロット識別子（一覧非表示の番号）。 */
const BASE_SLOT = "auto:999" as const;
/** 画面表示完了待機のタイムアウト（ミリ秒）。 */
const OPEN_TIMEOUT = 15_000;
/** 設定変更時の画面再表示デバウンス時間（ミリ秒）。 */
const RESHOW_DELAY = 200;
/** 表示完了後にプラグイン独自の暗転幕などが消えるのを待つ最大時間（ミリ秒）。 */
const CLEAR_TIMEOUT = 4000;

/** 画面プレビューの実行状態（`window.__liminaliaScreenPreview`。スクリーンショット撮影ツールや自動テストが参照する）。 */
export interface ScreenPreviewState {
  screen: string;
  state: SampleState;
  status: ScreenPreviewReport["status"];
  replaced: Record<string, string>;
  /** 表示失敗の理由、ページ内未処理例外、および可視性検査（`checks`）で検出された問題の一覧。 */
  problems: string[];
  /** 表示完了時の可視性検査（`inspect.ts`: 要素非表示、前面遮蔽物の残存、コンテンツ空など）の検出結果。再表示のたびに更新される。 */
  checks: string[];
}

declare global {
  interface Window {
    __liminaliaScreenPreview?: ScreenPreviewState;
    /** 現在の画面に対して可視性検査を再実行するフック（`lim shot --screen` が撮影直前に呼び出す）。 */
    __liminaliaScreenCheck?: () => string[];
  }
}

/** 画面プレビューの実行に渡されるプレイヤー環境（`main.ts` での初期化完了後に渡される）。 */
export interface ScreenPreviewEnv {
  host: DomHost;
  system: SystemController;
  /** アクティブテーマ適用済みの Web プラグイン一覧（後勝ち）。 */
  plugins: readonly WebPlugin[];
}

/** 開発中にホットリロード通知されるプロジェクト設定差分（`main.ts` の `liminalia:live-config`）。 */
export interface LiveConfig {
  ui?: UiConfig;
  extra?: PlayerProject["extra"];
  items?: PlayerProject["items"];
  languages?: string[];
  templates?: PlayerProject["templates"];
}

export interface ScreenPreview {
  readonly id: string;
  readonly context: SampleContext;
  /** 更新されたプロジェクト設定に対して、プレビュー用オーバーレイ（テーマ、言語、モックおまけ・持ち物、注意書き）を再適用する。 */
  live<T extends LiveConfig>(next: T): T;
  /** プレビュー用の画面遷移トランジション設定を返す（モック状態ロード時に幕が下りないよう `load` を除外する）。 */
  transitions(all: Transitions): Transitions;
  /** モック話者名をプロジェクトの話者リストへ追加する（プレビューセッション内のみ）。 */
  addSpeakers(speakers: string[]): void;
  /** プレビュー用サンプルシナリオ本文を返す。 */
  script(): string;
  /** `data/<名前>.json` のモックデータを返す。未定義の場合は `undefined`（プロジェクトの実ファイルにフォールバック）。 */
  data(file: string): unknown;
  /** モック画像・無音音声およびプレビュー対象テーマのアセット URL を返す。該当しない場合は `null`（プロジェクトの実アセットを使用）。 */
  asset(kind: AssetKind, path: string): string | null;
  /** モック用フローチャートデータを返す。フローチャート以外の画面プレビュー時は `null`。 */
  flow(): Flow | null;
  /** 対象画面を開いてプレビューを開始する。 */
  run(env: ScreenPreviewEnv): Promise<void>;
  /** `liminalia.json` の更新反映後に同じ画面を再表示する。 */
  changed(): void;
}

/** モックデータの言語を決定する（`sample-lang` → `lang` → プロジェクトの原文言語 → `"ja"` の優先順）。 */
function sampleLanguage(params: URLSearchParams, languages: readonly string[] | undefined): SampleContext["lang"] {
  const lang = params.get("sample-lang") ?? params.get("lang") ?? languages?.[0] ?? "ja";
  return lang.startsWith("ja") ? "ja" : "en";
}

/** Studio API のベースパス（`@liminalia/studio` の `STUDIO_API` と同一。ランタイム依存を避けるためリテラル定義）。 */
const STUDIO_API = "/__liminalia/studio/api";

/** 利用可能なテーマ一覧を取得する（Studio API からプロジェクト内カスタムテーマも含めて取得し、失敗時は組み込みテーマのみ返す）。 */
async function listThemes(): Promise<readonly UiThemePreset[]> {
  try {
    const r = await fetch(`${STUDIO_API}/ui/themes`);
    if (r.ok) return (await r.json()) as UiThemePreset[];
  } catch (e) {
    // Studio API を持たない単体開発サーバー（`lim dev`）では組み込みテーマ一覧にフォールバックする
    console.info("テーマの一覧を読めません。用意したテーマから選びます", e);
  }
  return UI_THEMES;
}

/** 短時間の無音 WAV データ URL を生成する（字幕テスト用 SE やバックログのボイス再生用）。 */
function silentWav(): string {
  const samples = 800;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(128, 44);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

/**
 * プラグインによって差し替えられている画面のマップ（画面 ID → プラグイン名）を返す。
 * `SCREEN_CATALOG` の差し替えフック（`screens.ending`, `title`, `extensions.renderers.archive` 等）を持つプラグインを後勝ちで記録する（標準の `std` は除外）。
 * `system` でシステム画面全体を差し替えたプラグインは、システム管轄の全画面を差し替えたものとして扱う。
 */
export function replacedScreens(plugins: readonly WebPlugin[]): Record<string, string> {
  const out: Record<string, string> = {};
  /** `DomHost` 直轄の UI（メッセージ枠、名前欄、選択肢など）を除いた、システムコントローラ管轄の画面か判定する。 */
  const bySystem = (id: string) => !["message", "name", "glyph", "choice", "dialog", "notice", "captions", "gate", "rotate", "feedback"].includes(id);
  const has = (p: WebPlugin, hook: string): boolean => {
    let o: unknown = p;
    for (const k of hook.split(".")) o = o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined;
    return o !== undefined && o !== null;
  };
  for (const p of plugins) {
    // 標準コマンドパッケージ（`std`）のレンダラは標準実装のため除外する（後続プラグインが同フックを持てば差し替えとして記録される）
    if (p.name === "std") continue;
    for (const e of SCREEN_CATALOG) if (e.replace.some((hook) => has(p, hook)) || (!!p.system && e.owner === "web" && bySystem(e.id))) out[e.id] = p.name;
  }
  return out;
}

/**
 * Studio 内の iframe で開かれたプレビューが親画面の入力欄（CSS エディタ等）からフォーカスを奪うのを防ぐ。
 * 再表示時に画面内の先頭ボタン等へ自動 `focus()` されると編集中の入力欄からフォーカスが外れるため、iframe が未フォーカス状態の間は `focus()` を無視する
 * （ユーザーがプレビュー内をクリックした後は通常どおりフォーカス移動が機能する）。単体ウィンドウで開かれた場合は何もしない。
 */
function keepParentFocus(): void {
  if (window.parent === window) return;
  for (const proto of [HTMLElement.prototype, SVGElement.prototype]) {
    const focus = proto.focus;
    proto.focus = function (this: HTMLElement | SVGElement, options?: FocusOptions) {
      if (document.hasFocus()) focus.call(this, options);
    };
  }
}

/**
 * 画面プレビューを初期化する（プレイヤーがストレージやプロジェクト設定を読み込む前に呼び出す）。
 * インメモリストレージへの切り替えとモック設定のオーバーレイを行い、未定義またはプレビュー非対応の画面は `run` 時に理由を通知する。
 */
export async function prepareScreenPreview(params: URLSearchParams, project: PlayerProject): Promise<ScreenPreview> {
  keepParentFocus();
  const id = params.get("screen") ?? "";
  const sample = SCREEN_SAMPLES[id] ?? { why: { ja: `${id} という画面はありません`, en: `There is no screen named ${id}` } };
  const asked = params.get("state");
  const state: SampleState = asked === "empty" || asked === "long" ? asked : "filled";
  const lang = params.get("lang");
  const c: SampleContext = { lang: sampleLanguage(params, project.languages), state: sample.states?.includes(state as never) ? state : "filled", bg: params.get("bg") || `${SAMPLE_ASSET}bg` };
  const content: SampleContent = sampleContent(id, c);

  // 実セーブや設定に触れないインメモリストレージを構成し、サンプルシナリオ初期状態のベースセーブと画面別モックデータを投入する
  const store = new MemoryStore();
  useMemorySaveStore(store);
  const storage = new Storage(project.id, store, { protect: project.saves?.protect ?? false });
  storage.saveSlot(BASE_SLOT, { version: 1, save: sampleSave(), date: new Date(0).toISOString(), title: "", log: content.log });
  for (const [slot, record] of content.slots) storage.saveSlot(slot, record);
  for (const [key, value] of Object.entries(content.store)) storage.write(key, value);

  // メモリ上のプロジェクト設定にプレビュー用オーバーレイを適用する
  const p = project as { -readonly [K in keyof PlayerProject]: PlayerProject[K] };
  // クラッシュレポート送信や他アプリからのセーブ引き継ぎはプレビュー中は無効化する
  delete p.crashReport;
  if (p.saves?.carryFrom) p.saves = { ...p.saves, carryFrom: {} };
  if (content.project.extra) p.extra = content.project.extra;
  if (content.project.items) p.items = content.project.items;
  if (id === "title" && c.state === "long") p.title = c.lang === "en" ? "A sample title that runs long enough to wrap across the title screen" : "タイトル画面で折り返すほど長い、見本の作品の題名";
  // 画面向きの指定に合わせて解像度の縦横を入れ替える
  const orientation = params.get("orientation");
  const portrait = p.screen.height > p.screen.width;
  if ((orientation === "portrait" && !portrait) || (orientation === "landscape" && portrait)) p.screen = { width: p.screen.height, height: p.screen.width };
  // 指定された表示言語がプロジェクトの `languages` にない場合はプレビュー中のみ追加する
  const withLanguage = (languages: string[] | undefined): string[] | undefined => (lang && !(languages ?? []).includes(lang) ? ((languages?.length ?? 0) >= 2 ? [...languages!, lang] : [lang]) : languages);
  const languages = withLanguage(p.languages);
  if (languages) p.languages = languages;
  // テーマ指定がある場合はプロジェクトの `ui` 設定に重ね、テーマ付属アセットは data URL 経由で提供する
  const themeId = params.get("theme");
  const themes = themeId ? await listThemes() : [];
  const theme = themeId ? (themes.find((t) => t.id === themeId) ?? null) : null;
  if (themeId && !theme) console.warn(`ゲームの画面の見本: テーマ ${themeId} がありません`);
  const themeAssets = new Map(Object.entries(theme?.assets ?? {}).map(([file, body]) => [`themes/${theme!.id}/${file}`, `data:image/svg+xml,${encodeURIComponent(body)}`]));

  const withOverrides = (ui: UiConfig | undefined): UiConfig | undefined => {
    let next: UiConfig = theme ? applyUiTheme(ui ?? {}, theme, themes) : (ui ?? {});
    if (id === "warning" && (!next.contentWarning?.text || c.state === "long")) next = { ...next, contentWarning: { ...next.contentWarning, ...sampleWarning(c) } };
    if (id === "warning") next = { ...next, contentWarning: { ...next.contentWarning!, always: true } };
    return next;
  };
  const ui = withOverrides(p.ui);
  if (ui) p.ui = ui;
  const sound = silentWav();

  let env: ScreenPreviewEnv | null = null;
  let reshowTimer: ReturnType<typeof setTimeout> | null = null;
  /** ディスク上の保存済みテンプレート（`ui.templates`）と、Studio 編集中の未保存ドラフトテンプレート（対象画面のみ上書き）。 */
  let savedTemplates = p.templates;
  let templateDraft: { screen: string; html: string } | null = null;
  const withTemplateDraft = (t: PlayerProject["templates"]): PlayerProject["templates"] => (templateDraft ? { ...t, [templateDraft.screen]: templateDraft.html } : t);
  /** 連続更新をまとめるため短時間デバウンスして画面を開き直す。 */
  const reshow = () => {
    if (reshowTimer) clearTimeout(reshowTimer);
    reshowTimer = setTimeout(() => {
      reshowTimer = null;
      if (env) void open(env, true);
    }, RESHOW_DELAY);
  };
  const parentOrigin = studioOrigin();
  // プレビューインスタンス識別子（Studio 側がリロード発生を検知して未保存ドラフトを再送するために使用）
  const page = Math.random().toString(36).slice(2, 10);
  installPartsWatch(parentOrigin);
  const view: ScreenPreviewState = { screen: id, state: c.state, status: "loading", replaced: {}, problems: [], checks: [] };
  window.__liminaliaScreenPreview = view;
  /** 画面オープン失敗理由およびページ内例外の蓄積リスト（再表示時もクリアせず保持する）。 */
  const errors: string[] = [];
  const refresh = () => (view.problems = [...new Set([...errors, ...view.checks])]);
  const report = (status: ScreenPreviewReport["status"], problem?: string) => {
    view.status = status;
    if (problem) errors.push(problem);
    refresh();
    document.documentElement.dataset.lmScreenPreview = status;
    const message: ScreenPreviewReport = { type: "liminalia:screen-preview", screen: id, state: c.state, status, replaced: view.replaced, problems: [...view.problems], page, ...(status === "ready" ? { layout: inspectScreenLayout() } : {}) };
    if (window.parent !== window) window.parent.postMessage(message, parentOrigin);
  };
  // ページ内の未処理エラー・Promise 拒否を記録して Studio と自動撮影ツールへ通知する
  window.addEventListener("error", (e) => {
    errors.push(String(e.message));
    refresh();
  });
  window.addEventListener("unhandledrejection", (e) => {
    errors.push(String((e.reason as Error | undefined)?.message ?? e.reason));
    refresh();
  });

  /** 条件が満たされるまでポーリング待機する（非表示 iframe 内では `requestAnimationFrame` が停止するためタイマーを使用）。 */
  const until = async (ok: () => boolean, what: string, timeout = OPEN_TIMEOUT): Promise<void> => {
    const deadline = performance.now() + timeout;
    while (!ok()) {
      if (performance.now() > deadline) throw new Error(`${what}を待ちきれませんでした`);
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  /** 条件が満たされるまで最大 `ms` ミリ秒待機する（タイムアウトしても例外にせず続行する）。 */
  const atMost = async (ok: () => boolean, ms: number): Promise<void> => {
    const deadline = performance.now() + ms;
    while (!ok() && performance.now() < deadline) await new Promise((r) => setTimeout(r, 30));
  };
  /**
   * 画面の初期描画が落ち着くまで待機する（Web フォント読み込み完了および入場アニメーション終了まで最大 3 秒、無限ループ演出は除外）。
   * `quick: true` の場合（`?still=1` 撮影時や設定変更による再表示時）はアニメーションを即座に完了状態へ進める。
   */
  const settle = async (quick: boolean) => {
    await document.fonts.ready;
    await new Promise((r) => setTimeout(r, 60));
    const finite = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
    if (quick) for (const a of finite) a.finish();
    else await Promise.race([Promise.allSettled(finite.map((a) => a.finished)), new Promise((r) => setTimeout(r, 3000))]);
  };
  const still = params.get("still") === "1";

  /** スプラッシュ演出をループ再生する（クリックで次ステップへ進み、終了後は先頭から繰り返す。`WebPlugin.splash` があればそちらを使用）。 */
  let splashing = false;
  const loopSplash = (e: ScreenPreviewEnv) => {
    if (splashing) return;
    splashing = true;
    const plugin = [...e.plugins].reverse().find((x) => x.splash)?.splash;
    const own = p.ui?.splash;
    const noticeOnly = params.get("splash-part") === "notice";
    const hasOwnNotice = !!(own?.notice && (own.notice.title || (own.notice.blocks ?? []).length > 0));
    const hasOwn = !!(own && ((own.logos ?? []).some((l) => l?.image) || hasOwnNotice));
    const fallback = sampleSplash(c);
    const fallbackNotice = { ...fallback.notice, ...(own?.notice?.background ? { background: own.notice.background } : {}), ...(own?.notice?.color ? { color: own.notice.color } : {}) };
    const config = noticeOnly
      ? { ...own, logos: [], notice: hasOwnNotice ? { ...own!.notice, auto: false } : fallbackNotice, skip: true }
      : hasOwn
        ? { ...own, ...(own.logos ? { logos: own.logos.map((l) => ({ ...l, time: 3_600_000 })) } : {}), ...(own.notice ? { notice: { ...own.notice, auto: false } } : {}), skip: true }
        : { ...fallback, notice: fallbackNotice, skip: true };
    const layer = e.host.stage.querySelector<HTMLElement>(".lm-sys") ?? e.host.stage;
    void (async () => {
      for (;;) {
        try {
          if (plugin) await plugin(e.host.context);
          else await playSplash(layer, config, { asset: (path) => e.host.context.asset("images", path) });
        } catch (err) {
          report("failed", String((err as Error).message ?? err));
          return;
        }
        // 一通り完了したら短い間隔を空けて先頭から再生し直す
        await new Promise((r) => setTimeout(r, 400));
      }
    })();
  };

  /** ベース状態から対象画面を開く（再表示時も同じ手順を実行）。 */
  const show = async (e: ScreenPreviewEnv): Promise<void> => {
    const { host, system } = e;
    const how = sample.how!;
    // 確認ダイアログの再表示時は、既存のダイアログを Esc で閉じてから開き直す（背景オーバーレイの多重重なりを防ぐ）
    if (how === "confirm" && system.screen === "confirm") {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await until(() => system.screen !== "confirm", "前の確認が閉じるの");
    }
    if (how === "title") {
      // 標準タイトル画面がテンプレートを使用する前に事前ロードしておく（失敗時はタイトル画面側でフォールバック処理される）
      await loadScreenTemplates().catch(() => undefined);
      await system.showTitle(true);
      await until(() => system.mode === "title", "タイトル画面");
      return;
    }
    if (how === "warning") {
      // コンテンツ注意書きは `boot` 全体のクラッシュ復帰処理を通さず、専用メソッドを直接呼び出して表示する
      const warn = (system as unknown as { showContentWarning?: () => Promise<boolean> }).showContentWarning;
      if (!warn) throw new Error("このシステム画面は注意書きを出せません");
      void warn.call(system);
      await until(() => !!host.stage.querySelector(".lm-warning"), "注意書き");
      return;
    }
    if (how === "splash") {
      loopSplash(e);
      await until(() => !!host.stage.querySelector(".lm-splash, .lm-splash-screen") || !!e.plugins.some((x) => x.splash), "起動の演出");
      return;
    }
    if (!system.loadFrom) throw new Error("このシステム画面はセーブを読み込めないため、見本を出せません");
    await system.loadFrom(BASE_SLOT);
    if (how === "script") {
      // サンプルシナリオを実行して対象画面の要素が出現するまで待つ（プラグイン差し替え画面ではクリック待ち・選択肢・画面オープン状態で判定）
      const shows = sample.shows ?? SCREEN_CATALOG.find((x) => x.id === id)?.classes[0] ?? "";
      const blocked = () => host.waiting || host.choosing || system.screen !== null;
      await until(() => (view.replaced[id] ? blocked() : shows !== "" && !!document.querySelector(shows)), "画面");
      // トースト通知やカットインなど画面と同時に走る演出が待機状態に達するまで短時間待つ（待機状態にならない画面もあるためタイムアウト後は続行）
      await atMost(blocked, 1500);
      return;
    }
    await until(() => host.waiting, "見本のページ");
    if (how === "open" || how === "backlog") {
      const name = how === "backlog" ? "backlog" : sample.screen!;
      void system.request?.({ name: "open-screen", args: { screen: name } });
      await until(() => system.screen !== null, `画面（${name}）`);
    } else if (how === "confirm") {
      void system.perform?.("title");
      await until(() => system.screen === "confirm", "確認");
    } else if (how === "toast") {
      toast(host.stage.querySelector<HTMLElement>(".lm-sys") ?? host.stage, TEXT.toast.saved, 3_600_000);
    } else if (how === "term") {
      const term = await (async () => {
        await until(() => !!host.stage.querySelector(".lm-term"), "用語");
        return host.stage.querySelector<HTMLElement>(".lm-term")!;
      })();
      term.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await until(() => !!host.stage.querySelector(".lm-term-pop"), "用語の説明");
    }
  };

  /**
   * 表示された画面の可視性検査（`inspect.ts`）を実行する。検査セレクタは、標準画面ではサンプル定義の `shows` またはカタログ先頭クラス、
   * プラグイン差し替え画面では `[data-lm-screen]` 属性を使用する（いずれも特定できない場合は検査しない）。
   */
  const check = (e: ScreenPreviewEnv): string[] => {
    const name = e.system.screen;
    const selector = view.replaced[id] ? (name !== null ? `[data-lm-screen="${CSS.escape(name)}"]` : null) : (sample.shows ?? SCREEN_CATALOG.find((x) => x.id === id)?.classes[0] ?? null);
    return inspectScreen(e.host.stage, { selector, filled: c.state !== "empty" });
  };

  const open = async (e: ScreenPreviewEnv, quick: boolean) => {
    report("loading");
    view.checks = [];
    try {
      await show(e);
      await settle(quick);
      e.host.stage.style.visibility = "";
      // プラグイン独自のトランジション幕などが消えるまで最大 CLEAR_TIMEOUT 待機し、残存していれば `checks` / `problems` に記録する
      await atMost(() => check(e).length === 0, CLEAR_TIMEOUT);
      view.checks = check(e);
      report("ready");
    } catch (err) {
      e.host.stage.style.visibility = "";
      report("failed", String((err as Error).message ?? err));
    }
  };

  return {
    id,
    context: c,
    live: (next) => {
      savedTemplates = next.templates;
      const out = { ...next, ui: withOverrides(next.ui), languages: withLanguage(next.languages), templates: withTemplateDraft(next.templates) };
      if (content.project.extra) out.extra = content.project.extra;
      if (content.project.items) out.items = content.project.items;
      return out;
    },
    addSpeakers: (speakers) => {
      const { guide, traveler } = sampleSpeakers(c);
      for (const s of [guide, traveler]) if (!speakers.includes(s)) speakers.push(s);
    },
    transitions: (all) => {
      const rest = { ...all };
      delete rest.load;
      return rest;
    },
    script: () => sampleScript(id, c),
    data: (file) => content.data[file.endsWith(".json") ? file : `${file}.json`],
    asset: (kind, path) => {
      if (path.startsWith(SAMPLE_ASSET)) return kind === "bgm" || kind === "se" || kind === "voice" ? sound : sampleImage(path.slice(SAMPLE_ASSET.length));
      return (kind === "images" && themeAssets.get(path)) || null;
    },
    flow: () => (id === "flowchart" ? sampleFlow(c) : null),
    async run(next) {
      env = next;
      view.replaced = replacedScreens(next.plugins);
      window.__liminaliaScreenCheck = () => (env ? check(env) : []);
      // Studio のエディタ操作中に送られる未保存ドラフト設定をリアルタイム適用する（保存時は `live-config` で正式反映される）
      window.addEventListener("message", (e: MessageEvent<ScreenPreviewMessage>) => {
        if (e.source !== window.parent || e.origin !== parentOrigin || e.data?.type !== "liminalia:screen-draft") return;
        const ui = withOverrides(e.data.ui) ?? {};
        p.ui = ui;
        next.host.setUi(ui);
        next.system.uiChanged?.();
        // パーツ編集欄の未保存カスタム CSS 行（プロジェクト CSS のさらに後段へ適用）
        if (typeof e.data.css === "string") setWorkCssDraft(e.data.css);
        // CSS エディタ欄の未保存ファイル内容（該当 CSS ファイルの内容を差し替え）
        if (e.data.cssFile !== undefined) setWorkCssFileDraft(e.data.cssFile);
        // テンプレート欄の未保存 HTML テンプレート（該当画面のテンプレートを差し替えて再表示）
        if (e.data.template !== undefined) {
          const before = JSON.stringify(p.templates ?? null);
          templateDraft = e.data.template;
          const next = withTemplateDraft(savedTemplates);
          if (next) p.templates = next;
          else delete p.templates;
          if (JSON.stringify(p.templates ?? null) !== before) reshow();
        }
      });
      if (!sample.how) {
        report("failed", c.lang === "en" ? sample.why!.en : sample.why!.ja);
        return;
      }
      // ベースページ経由の遷移途中が見えないよう、画面を開き終えるまでステージを一時非表示にする
      next.host.stage.style.visibility = "hidden";
      await open(next, still);
    },
    changed() {
      if (!env) return;
      // 注意書きとスプラッシュ演出は起動シーケンスに組み込まれているためページごとリロードする
      if (sample.how === "warning" || sample.how === "splash") return location.reload();
      reshow();
    },
  };
}
