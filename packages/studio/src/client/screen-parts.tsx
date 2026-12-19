import { cssRuleValue, setCssRules, UI_CSS_DEFAULT, type CssRuleEdit, type ScreenTemplateRules, type UiConfig } from "@liminalia/lang";
import type { PartHit, PartRect, PartsMessage, PartsReply, ScreenInfo, ScreenPartInfo, ScreenPreviewMessage } from "../protocol.ts";
import { gameOrigin } from "./game-origin.ts";
import { createSignal, flush as settle, For, Repeat, Show } from "solid-js";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { FieldControl, type Field, type FieldIo, type Path } from "./game-fields.tsx";
import { SECTIONS, uiPathLabel } from "./game-view.tsx";
import { PartSync } from "./part-sync.ts";
import { COMMIT_DELAY, cssPane, selectorsToFind } from "./screen-css.tsx";
import { templatePane } from "./screen-template.tsx";
import { S, studioLanguage } from "./strings.ts";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo } from "solid-js";
import { partNote, type ThingAskItem } from "./model/thing-ask.ts";
import { Icon } from "./ui/icon.tsx";

/** 「画面パーツとCSS」ビューが利用する AI 連携インターフェース（app/views-wiring.ts で構築）。 */
export interface ScreensAi {
  /** 右ペインで AI チャットを開いているか（上部バーの AI トグルボタンと連動するリアクティブ getter）。 */
  open(): boolean;
  setOpen(on: boolean): void;
  /** 右ペインの AI チャット UI（共通の会話スレッドと入力欄）を返す。 */
  column(): JSX.Element;
  /** モード切替バーに並べる AI 用ツールボタン群（検索・一覧など）を返す。 */
  tools(): JSX.Element;
  /** 「AI」タブに表示するバッジ文字列（非表示時は空文字）。 */
  badge(): string;
  /** 現在選択中の画面およびパーツを AI 入力欄のターゲットとして通知する（未読み込み時は null）。 */
  select(item: ThingAskItem | null): void;
  /** 現在開いているタスクの選択案が CSS または liminalia.json を変更した確認待ち状態であれば、そのドラフト情報を返す（リアクティブ getter）。 */
  draft(): ScreenDraft | null;
  /** AI 案のワークツリーにおける対象ファイルの変更前テキストと変更後テキストを取得する（path はプロジェクト相対パス）。 */
  draftFile(id: string, path: string): Promise<{ base: string | null; theirs: string | null }>;
  /**
   * 確認カードの「CSS で表示」押下時にプレビューへ案の CSS を適用するハンドラを登録する。
   * 画面初期化前に要求されていた場合は登録直後に即時実行される。
   */
  onShowDraft(run: () => void): void;
}

/** プレビューに仮適用可能な AI 提案ドラフト（CSS または liminalia.json を変更した確認待ちの案）。 */
export interface ScreenDraft {
  id: string;
  /** 案の更新スタンプ（変化したらプレビューへ再適用する）。 */
  stamp: string;
  /** 案のラベル（例: 「案 A」）と識別色相。 */
  letter: string;
  hue: number;
  /** この案で変更されたプロジェクト相対ファイルパス一覧（.css および liminalia.json）。 */
  files: string[];
}

/**
 * 「画面パーツとCSS」ビューのパーツ選択・編集コントローラ。
 * プレビュー上でクリックしたパーツを枠でハイライトし、対応するテーマ設定（liminalia.json の ui）とプロジェクト CSS を右ペインで編集する。
 *
 * - テーマ設定欄は game-fields.tsx の FieldControl を共通利用する。操作中は liminalia:screen-draft でプレビューへ即時反映し、
 *   デバウンス後に part-sync.ts の 3-way マージ付きで liminalia.json へ保存する（このタブの ⌘Z で Undo 可能）。
 * - 同じ設定値を共有する同一画面内の他パーツや他画面を一覧表示し、フォーカス中は該当パーツをプレビュー上で点線ハイライトする。
 * - テーマ設定の下に主要 CSS プロパティ（色、フォントサイズ、余白、角丸、枠線）の入力欄を表示し、「セレクタ { プロパティ: 値; }」形式で
 *   プロジェクト CSS（ui.css の先頭、未定義時は ui/screens.css）へ書き込む。
 * - 上部タブで CSS 全文エディタ（screen-css.tsx）、HTML/JS テンプレートエディタ（screen-template.tsx）、AI ペインを切り替えられる。
 * - フォーム入力中のフォーカス維持のため、パーツ設定フォームはパーツ選択変更・外部変更・再読み込み時のみ最新値で再構築する。
 */

/** ゲーム設定ビューの SECTIONS 外で個別定義されている追加 UI フィールド（クイックメニューの色・影）。 */
export const EXTRA_FIELDS: readonly Field[] = [
  { path: ["menuBar", "color"], label: S.game.fields.color!, type: "color" },
  { path: ["menuBar", "shadow"], label: S.game.fields.cssShadow!, type: "shadow" },
];

/**
 * パーツペインの GUI からプロジェクト CSS へ書き込める主要プロパティ定義。
 * with は同時出力する補助プロパティ（border-width 指定時に線を表示するための border-style など）。
 */
export const CSS_FIELDS: readonly { property: string; kind: "color" | "px"; with?: { property: string; value: string } }[] = [
  { property: "color", kind: "color" },
  { property: "background-color", kind: "color" },
  { property: "font-size", kind: "px" },
  { property: "padding", kind: "px" },
  { property: "border-radius", kind: "px" },
  { property: "border-color", kind: "color" },
  { property: "border-width", kind: "px", with: { property: "border-style", value: "solid" } },
];

type CssField = (typeof CSS_FIELDS)[number];

/** フォーム入力値から CSS ルール編集オブジェクトを生成する（空値の場合はプロパティ削除指定にする）。 */
export function cssFieldEdits(selector: string, f: CssField, value: unknown): CssRuleEdit[] {
  const text = value === undefined || value === "" ? undefined : f.kind === "px" ? (typeof value === "number" && Number.isFinite(value) ? `${value}px` : undefined) : String(value);
  return [{ selector, property: f.property, value: text }, ...(f.with ? [{ selector, property: f.with.property, value: text === undefined ? undefined : f.with.value }] : [])];
}

/** CSS プロパティ文字列をフォーム入力値（色文字列または px 数値）へ変換する。解釈できない値は undefined。 */
export function cssFieldValue(f: CssField, css: string | undefined): unknown {
  if (css === undefined) return undefined;
  if (f.kind === "color") return css;
  const m = /^(-?\d*\.?\d+)px$/.exec(css.trim());
  return m ? Number(m[1]) : undefined;
}

/** ゲーム設定ビューでは単一 CSS 文字列として扱う項目のうち、パーツペインでは分割コントロールで編集する項目（テキストシャドウ）。 */
const SPLIT_FIELDS: Readonly<Record<string, "shadow">> = { "system.titleShadow": "shadow" };

/** ui 設定パス（例: "system.accent"）に対応する Field 定義を返す（該当なしは null）。 */
export function partField(path: string): Field | null {
  for (const f of [...SECTIONS.flatMap((s) => s.fields), ...EXTRA_FIELDS]) if (f.path.join(".") === path) return SPLIT_FIELDS[path] ? { path: f.path, label: f.label, type: SPLIT_FIELDS[path] } : f;
  return null;
}

/** 指定した ui 設定パスがその画面のパーツまたは画面テーマ項目として参照されているか判定する。 */
function screenUses(e: ScreenInfo, path: string): boolean {
  return e.parts.some((p) => p.values.some((v) => v.path === path)) || e.theme.includes(path);
}

/** 同じ設定パスが影響する同一画面内の他パーツ名一覧と他画面名一覧を返す。 */
export function alsoAffects(path: string, entry: ScreenInfo, part: ScreenPartInfo, screens: readonly ScreenInfo[], lang: "ja" | "en"): { parts: string[]; screens: string[] } {
  return {
    parts: entry.parts.filter((p) => p !== part && p.values.some((v) => v.path === path)).map((p) => p.name[lang]),
    screens: screens.filter((e) => e.id !== entry.id && screenUses(e, path)).map((e) => e.name[lang]),
  };
}

type Obj = Record<string, unknown>;

/** ネストされたオブジェクトの指定パスへ値を設定した新しいオブジェクトを返す（削除の結果空になった親オブジェクトも除去する）。 */
function setIn(o: Obj, path: readonly string[], value: unknown): Obj {
  const [k, ...rest] = path as [string, ...string[]];
  const out = { ...o };
  const next = rest.length === 0 ? value : setIn((o[k] as Obj | undefined) ?? {}, rest, value);
  if (next === undefined || (rest.length > 0 && Object.keys(next as object).length === 0)) delete out[k];
  else out[k] = next;
  return out;
}

function getIn(o: unknown, path: readonly string[]): unknown {
  for (const k of path) o = o && typeof o === "object" ? (o as Obj)[k] : undefined;
  return o;
}


/** 現在選択中のパーツ識別情報（プレビュー再読み込み後も同一セレクタ・同一インデックスの要素を再ハイライトする）。 */
interface Picked {
  screen: string;
  selector: string;
  index: number;
}

export interface PartPickerOptions {
  api: Api;
  notify(text: string): void;
  frame: HTMLIFrameElement;
  /** 現在選択中の画面情報を返す（未選択時は undefined）。 */
  current(): ScreenInfo | undefined;
  screens(): readonly ScreenInfo[];
  /** プラグインによって差し替えられている画面 ID からプラグイン名へのマップを返す。 */
  replaced(): Record<string, string>;
  /** AI 連携インターフェース（無効時は null）およびこのビューが表示中かを返す関数。 */
  ai?: ScreensAi | null;
  shown?(): boolean;
}

export interface PartPicker {
  /** プレビュー iframe 上に重ねるハイライト描画オーバーレイ要素。 */
  overlay: HTMLElement;
  /** 右側の設定・エディタペイン要素。 */
  panel: HTMLElement;
  /** 上部ツールバーに配置する「パーツを選ぶ」モード切替ボタン要素。 */
  toggle: HTMLButtonElement;
  /** 表示対象の画面が切り替わった際の通知（パーツ選択を解除する）。 */
  screenChanged(): void;
  /** プレビュー iframe の読み込み完了通知（選択中パーツの再ハイライトと未保存ドラフトの再送を行う）。page はページ識別子。 */
  previewReady(page?: string): void;
  /** 画面カタログ読み込み完了通知（現在画面でのテンプレートタブ表示可否を再判定する）。 */
  screensLoaded(): void;
  show(): void;
  hide(): void;
  /** 外部変更や Undo 後に liminalia.json とプロジェクト CSS を再読み込みする。 */
  reload(): Promise<void>;
  /** デバウンス待機中の変更を即座に保存する。 */
  flush(): Promise<void>;
  /** プロジェクトルートからのプロジェクト CSS 相対パスを返す（未読み込み時は null）。 */
  cssFile(): string | null;
  /**
   * AI 提案ドラフトの UI 設定・CSS を保存せずプレビューへ仮適用する（未変更側は null で現在のプロジェクト値を維持）。
   * null を渡すと仮適用を解除して現在のプロジェクト表示に戻す。
   */
  previewDraft(look: { ui: UiConfig | null; css: string | null } | null): void;
}

/** 右ペインの選択モード（パーツ / CSS / テンプレート）を保存する localStorage キー。 */
const MODE_KEY = "liminalia.studio.screens.panel";

type PanelMode = "part" | "css" | "template";

function readMode(): PanelMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "css" || v === "template" ? v : "part";
  } catch {
    // ストレージ利用不可時はパーツペインを既定とする
    return "part";
  }
}

export function partPicker(o: PartPickerOptions): PartPicker {
  const lang = studioLanguage();
  let picking = true;
  let picked: Picked | null = null;
  /** 現在フォーカス中の設定パス（同じ設定が効く関連パーツをプレビュー上で点線表示する）。 */
  let related: string | null = null;
  let visible = false;
  let raf = 0;
  let ui: UiConfig | null = null;
  let part: PartSync<UiConfig> | null = null;
  let assets: Record<string, string[]> = {};
  let commitTimer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  let loaded = false;
  /** ui 設定に未保存の変更があるか。 */
  let uiDirty = false;
  /** 読み込み済みのプロジェクト CSS ファイルパスとテキスト。 */
  let css: { file: string; text: string } | null = null;
  /** プレビューへ送信中の未保存 CSS ルール編集と、ディスク書き込み待ちの CSS ルール編集（キーは「セレクタ\nプロパティ」）。 */
  const cssDraft = new Map<string, CssRuleEdit>();
  const cssPending = new Map<string, CssRuleEdit>();
  const cssKey = (e: CssRuleEdit) => `${e.selector}\n${e.property}`;
  /** CSS ペイン側で編集中の未保存ファイル全体（プレビューで元ファイルの代わりに適用する）。 */
  let fileDraft: { file: string; css: string } | null = null;
  /** プレビューに仮適用中の AI 案の UI 設定・CSS（未適用時は null）。 */
  let external: { ui: UiConfig | null; css: string | null } | null = null;
  /** CSS ペインのカーソル位置にあるルールのセレクタ（プレビュー上で対象要素を点線表示する）。 */
  let cssCursor: string | null = null;
  let mode = readMode();
  /** 未保存ドラフトを最後に送信したプレビューページの識別子。 */
  let draftPage: string | undefined;
  /** 現在表示されているプレビューページの識別子。 */
  let shownPage: string | undefined;
  /** プレビュー iframe 内のマウスホバー座標（領域外では null）。 */
  let hover: { x: number; y: number } | null = null;
  /** プレビュー側から毎フレーム返される対象要素の矩形情報。 */
  let boxes: Extract<PartsReply, { type: "liminalia:parts-boxes" }> | null = null;
  let hitId = 0;
  const hits = new Map<number, (hit: PartHit | null) => void>();
  /** テンプレート編集に対応した画面のルール定義（未取得または非対応ならテンプレートタブを隠す）。 */
  let rules: ScreenTemplateRules | null = null;
  /** テンプレートペイン側で編集中の未保存 HTML テンプレート。 */
  let templateDraft: { screen: string; html: string } | null = null;

  // プレビュー上に重ねるオーバーレイ層（矩形は毎フレーム更新するため DOM 参照へ直接スタイルを適用する）
  let overlay!: HTMLElement;
  let hoverBox!: HTMLElement;
  let pickedBox!: HTMLElement;
  /** フォーカス中の設定値を共有する他パーツの点線枠と、CSS カーソル位置ルールに一致する要素の点線枠。 */
  const relatedBoxes: HTMLElement[] = [];
  const cssBoxes: HTMLElement[] = [];
  const [relatedCount, setRelatedCount] = createSignal(0);
  const [cssCount, setCssCount] = createSignal(0);
  /** 毎フレームの描画ループで Signal 読み取りを避けるための枠数キャッシュ。 */
  const counts = { related: 0, css: 0 };
  const pane = cssPane({
    api: o.api,
    notify: o.notify,
    completion: () => ({ screens: o.screens(), current: o.current(), lang, pathLabel: (path) => partField(path)?.label ?? null }),
    draft: (file) => {
      fileDraft = file;
      draft(ui ?? {});
    },
    saved: (state) => {
      css = { file: state.file, text: state.text };
    },
    cursor: (selector) => {
      cssCursor = selector;
    },
  });
  const tpl = templatePane({
    api: o.api,
    notify: o.notify,
    rules: () => rules,
    draft: (t) => {
      const before = JSON.stringify(templateDraft);
      templateDraft = t;
      if (JSON.stringify(t) !== before) draft(ui ?? {});
    },
  });
  /** 現在選択中の画面がカスタムテンプレート編集に対応しているか判定する。 */
  const templatable = () => {
    const id = o.current()?.id;
    return id !== undefined && !!rules?.screens[id];
  };
  /** 実効ペインモードを返す（テンプレートモード選択中でも非対応画面ではパーツモードへフォールバックする）。 */
  const shownMode = (): PanelMode => (mode === "template" && !templatable() ? "part" : mode);

  // UI 描画用 Signal（状態のソースは上のプレーン変数に持ち、再描画タイミングでのみ反映する）
  const initial = shownMode();
  const [modeView, setModeView] = createSignal<{ mode: PanelMode; templatable: boolean }>({ mode: initial, templatable: templatable() });
  const [pickingView, setPickingView] = createSignal(true);
  /** プレビューで選択中のパーツセレクタ（初期状態は undefined、選択解除時は空文字）。 */
  const [pickedView, setPickedView] = createSignal<string | undefined>(undefined);
  const [body, setBody] = createSignal<PartBody | null>(null);
  /** このビューが表示中かつ右ペインで AI チャットが開かれているか。 */
  const aiOpen = createMemo(() => (o.shown?.() ?? true) && !!o.ai?.open());

  /** CSS ペインおよびテンプレートペインの DOM 表示・非表示を現在のモードに合わせて切り替える。 */
  const hideOthers = (m: PanelMode) => {
    pane.el.hidden = m !== "css";
    tpl.el.hidden = m !== "template";
  };
  function applyMode(): void {
    const m = shownMode();
    setModeView({ mode: m, templatable: templatable() });
    // 表示切替を DOM へ反映してから CSS / テンプレートの CodeMirror をマウント・計測する
    settle();
    hideOthers(m);
    if (m !== "css") pane.hidden();
    else if (visible) pane.shown();
    if (m !== "template") tpl.hidden();
    else if (visible) tpl.shown();
    const id = o.current()?.id;
    if (id !== undefined && templatable()) tpl.open(id);
  }
  function setMode(next: PanelMode): void {
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // ストレージ書き込み失敗時はメモリ上の切替のみ行う
    }
    applyMode();
    const sel = pickedPart();
    if (shownMode() === "css" && visible && sel) pane.reveal(sel.part.selector);
  }

  /** プレビュー iframe（ゲームオリジン）へ postMessage を送る。クロスオリジン相当の分離環境でも動くよう DOM 計測やヒットテストはプレビュー側で行う。 */
  const postFrame = (m: PartsMessage | ScreenPreviewMessage) => o.frame.contentWindow?.postMessage(m, gameOrigin());
  window.addEventListener("message", (e: MessageEvent<PartsReply>) => {
    if (e.source !== o.frame.contentWindow || e.origin !== gameOrigin()) return;
    const m = e.data;
    if (m?.type === "liminalia:parts-boxes") boxes = m;
    else if (m?.type === "liminalia:parts-hit") {
      hits.get(m.id)?.(m.hit);
      hits.delete(m.id);
    }
  });
  const entryOf = (id: string) => o.screens().find((s) => s.id === id);

  /** ヒットテスト用のパーツ候補リストを返す（現在選択中の画面のパーツを優先し、他画面のパーツを後に並べる）。 */
  function candidates(): { screen: string; selector: string }[] {
    const cur = o.current();
    const rest = o.screens().filter((s) => s !== cur);
    return [...(cur ? [cur] : []), ...rest].flatMap((e) => e.parts.map((p) => ({ screen: e.id, selector: p.selector })));
  }

  /** プレビュー iframe 内座標 (x, y) にある最前面のパーツをプレビュー側へ問い合わせる。 */
  function partAt(x: number, y: number): Promise<PartHit | null> {
    const id = ++hitId;
    return new Promise((resolve) => {
      hits.set(id, resolve);
      postFrame({ type: "liminalia:parts-hit", id, x, y, candidates: candidates() });
      setTimeout(() => {
        if (hits.delete(id)) resolve(null);
      }, 2000);
    });
  }

  function pickedPart(): { entry: ScreenInfo; part: ScreenPartInfo } | null {
    if (!picked) return null;
    const entry = entryOf(picked.screen);
    const p = entry?.parts.find((x) => x.selector === picked!.selector);
    return entry && p ? { entry, part: p } : null;
  }

  const place = (box: HTMLElement, r: PartRect | null | undefined) => {
    box.hidden = !r || (r.width === 0 && r.height === 0);
    if (!r || box.hidden) return;
    box.style.left = `${r.left}px`;
    box.style.top = `${r.top}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  };

  /**
   * 点線ハイライト枠の個数と座標を更新する。
   * 個数が変化したときのみ Signal を更新し（新規追加要素は次のフレームから配置）、既存枠のスタイル座標を即時反映する。
   */
  const fitBoxes = (kind: "related" | "css", boxes: readonly HTMLElement[], rects: readonly PartRect[]) => {
    if (counts[kind] !== rects.length) {
      counts[kind] = rects.length;
      (kind === "related" ? setRelatedCount : setCssCount)(rects.length);
    }
    rects.forEach((r, i) => {
      const box = boxes[i];
      if (box?.isConnected) place(box, r);
    });
  };

  /** オーバーレイのサイズをプレビュー iframe に合わせ、選択中パーツ・関連パーツ・ホバー枠の矩形を毎フレーム更新する。 */
  function frameTick(): void {
    raf = 0;
    if (!visible) return;
    const f = o.frame;
    overlay.style.left = `${f.offsetLeft}px`;
    overlay.style.top = `${f.offsetTop}px`;
    overlay.style.width = `${f.clientWidth}px`;
    overlay.style.height = `${f.clientHeight}px`;
    // プレビュー側へ計測対象のパーツセレクタ群を送信する（計測結果は liminalia:parts-boxes で返る）
    const sel = pickedPart();
    const relatedSelectors = related && sel ? sel.entry.parts.filter((p) => p.selector !== sel.part.selector && p.values.some((v) => v.path === related)).map((p) => p.selector) : [];
    postFrame({
      type: "liminalia:parts-watch",
      candidates: picking && hover ? candidates() : [],
      picked: picked ? { selector: picked.selector, index: picked.index } : null,
      related: relatedSelectors,
      // CSS ペインでカーソルが置かれているルールのセレクタ（擬似クラスや状態属性を除去して要素検索する）
      css: mode === "css" && cssCursor ? selectorsToFind(cssCursor) : [],
      hover: picking ? hover : null,
    });
    if (picking && hover) place(hoverBox, boxes?.hover);
    place(pickedBox, picked ? boxes?.picked : null);
    fitBoxes("related", relatedBoxes, relatedSelectors.length > 0 ? (boxes?.related ?? []) : []);
    fitBoxes("css", cssBoxes, mode === "css" && cssCursor ? (boxes?.css ?? []) : []);
    raf = requestAnimationFrame(frameTick);
  }

  const point = (e: MouseEvent) => {
    const r = overlay.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function select(next: Picked | null): void {
    picked = next;
    related = null;
    setPickedView(next ? next.selector : "");
    render();
    if (mode === "css") pane.reveal(next?.selector ?? null);
    publishThing();
  }

  /**
   * 現在選択中の画面およびパーツを AI 入力欄の選択コンテキストとして公開する。
   * 画面名、パーツ名、セレクタ、関連テーマ設定パス、対象ファイル一覧を依頼コンテキストに添える。
   */
  function publishThing(): void {
    const ai = o.ai;
    if (!ai) return;
    const shown = o.current();
    if (!shown) return ai.select(null);
    // プレビュー内のパーツが現在開いている画面と別画面に属する場合（本文上の選択肢など）は、そのパーツ本来の所属画面名を使う
    const sel = pickedPart();
    const entry = sel?.entry ?? shown;
    const part = sel?.part ?? null;
    const files = ["liminalia.json", ...(css ? [css.file] : [])];
    ai.select({
      kind: "part",
      key: part ? `part:${entry.id}:${part.selector}` : `screen:${entry.id}`,
      label: part ? S.screens.aiTarget(entry.name[lang], part.name[lang]) : entry.name[lang],
      note: partNote({ screen: entry.name[lang], screenId: entry.id, part: part ? part.name[lang] : "", selector: part ? part.selector : "", values: part ? part.values.map((v) => v.path) : [], files }),
      // タスク履歴には画面 ID と表示名を記録する
      ref: { kind: "part", screen: entry.id, name: part ? S.screens.aiTarget(entry.name[lang], part.name[lang]) : entry.name[lang] },
    });
  }

  // ---- 設定・CSS の読み書き ----

  const fail = (e: unknown) => o.notify(S.game.failed(errorText(e)));

  async function load(): Promise<void> {
    try {
      const [state, list, cssState, screenRules] = await Promise.all([o.api.uiState(), o.api.assetList(), o.api.uiCss(), o.api.screenRules()]);
      rules = screenRules;
      ui = structuredClone(state.ui);
      css = { file: cssState.file, text: cssState.text };
      // 再読み込み時（Undo や外部変更時）は未保存の CSS ルール・ファイルドラフトをクリアしてプレビューへ反映する
      const drafted = cssDraft.size > 0 || fileDraft !== null;
      pane.load(cssState);
      if (drafted) {
        cssDraft.clear();
        fileDraft = null;
        draft(ui);
      }
      part = new PartSync<UiConfig>(
        {
          name: "liminalia.json",
          write: (value, baseHash) => o.api.setUi(value, baseHash ?? ""),
          describe: uiPathLabel,
          merged: (value) => {
            ui = value;
            render();
          },
        },
        state.ui,
        state.hash,
      );
      assets = Object.fromEntries(list.map((f) => [f.kind, f.files.map((x) => x.path)]));
      loaded = true;
    } catch (e) {
      fail(e);
    }
  }

  /** 未保存の CSS ルール編集のうち値が存在するものを CSS テキストへ直列化する。 */
  const cssDraftText = () =>
    [...cssDraft.values()]
      .filter((e) => e.value !== undefined)
      .map((e) => `${e.selector} { ${e.property}: ${e.value}; }`)
      .join("\n");

  /** 未保存の UI 設定・CSS・テンプレート（AI 案の仮適用中はその案の内容）をプレビューへ送信する。 */
  function draft(value: UiConfig): void {
    if (external) postFrame({ type: "liminalia:screen-draft", ui: external.ui ?? value, cssFile: external.css !== null && css ? { file: css.file, css: external.css } : fileDraft, template: templateDraft });
    else postFrame({ type: "liminalia:screen-draft", ui: value, css: cssDraftText(), cssFile: fileDraft, template: templateDraft });
    draftPage = shownPage;
  }

  const later = () => {
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = setTimeout(() => void commit(), COMMIT_DELAY);
  };

  // 以下の更新関数はフォーム再構築中の破棄対象要素の change イベントからも呼ばれ得るため、再描画や Signal 更新を伴わない
  function put(path: Path, value: unknown): void {
    if (!ui) return;
    ui = setIn(ui as Obj, path, value) as UiConfig;
    uiDirty = true;
    draft(ui);
    later();
  }

  /** CSS ルール編集を保存せずプレビューへ即時反映する。 */
  function draftCss(edits: readonly CssRuleEdit[]): void {
    for (const e of edits) cssDraft.set(cssKey(e), e);
    draft(ui ?? {});
  }

  /** CSS ルール編集をプレビューへ即時反映し、デバウンス保存を予約する。 */
  function putCss(edits: readonly CssRuleEdit[]): void {
    for (const e of edits) {
      cssDraft.set(cssKey(e), e);
      cssPending.set(cssKey(e), e);
    }
    if (css) css = { ...css, text: setCssRules(css.text, edits) };
    draft(ui ?? {});
    later();
  }

  /**
   * 確定した変更をディスクへ保存し、このタブの Undo 履歴（⌘Z）へ記録する。
   * ui 設定は liminalia.json へ、CSS ルール編集はプロジェクト CSS ファイル（新規作成時は ui.css への登録を含む）へ書き込む。
   */
  async function commit(): Promise<void> {
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = null;
    await saving;
    const run = async () => {
      if (uiDirty && ui && part) {
        uiDirty = false;
        const value = ui;
        const sync = part;
        await o.api.undoGroup("screens", undefined, () => sync.save(value));
      }
      if (cssPending.size > 0) {
        // 競合を防ぐため CSS ペイン側の未保存変更を先にフラッシュしてからパーツ側のルール編集を書き込む
        await pane.flush();
        const edits = [...cssPending.values()];
        cssPending.clear();
        css = await o.api.setUiCssRules(edits);
        pane.outside(css);
      }
    };
    saving = run().catch(fail);
    await saving;
    saving = null;
  }

  // ---- パーツ設定フォームの構築 ----

  /** 現在の画面・パーツ選択と設定値からパーツペインの表示データを再構築する。 */
  function render(): void {
    const cur = o.current();
    const sel = pickedPart();
    const replacedBy = cur ? o.replaced()[cur.id] : undefined;
    const options = (cur?.parts ?? []).map((p) => ({ value: p.selector, label: p.name[lang], selected: sel?.entry.id === cur?.id && sel?.part.selector === p.selector }));
    // 現在画面以外のパーツを選択している場合（オーバーレイ画面下のメッセージウィンドウなど）も選択肢に追加する
    if (sel && sel.entry.id !== cur?.id) options.push({ value: sel.part.selector, label: `${sel.part.name[lang]}${S.paren(sel.entry.name[lang])}`, selected: true });
    if (!sel) {
      setBody({ cur, options, empty: replacedBy ? S.screens.replacedEmpty : S.screens.pickEmpty, selector: "", rows: [], head: null, css: [], assets });
      return;
    }
    const paths = [...new Set(sel.part.values.map((v) => v.path))];
    const rows = paths.flatMap((path): PartRow[] => {
      const f = partField(path);
      if (!f) return [];
      const also = alsoAffects(path, sel.entry, sel.part, o.screens(), lang);
      const shown = also.screens.slice(0, 3);
      const names = [...also.parts, ...shown].join(S.listSep);
      const more = also.screens.length - shown.length;
      return [
        {
          path,
          field: f,
          keys: path.split("."),
          value: getIn(ui, path.split(".")),
          also: names || more > 0 ? S.screens.also(names) + (more > 0 ? S.screens.more(more) : "") : null,
          alsoTitle: [...also.parts, ...also.screens].join(S.listSep),
          nested: ["slice", "object", "list", "record", "voices", "shadow", "stroke", "em"].includes(f.type),
        },
      ];
    });
    // プロジェクト CSS 編集セクション（テーマ設定を持たないパーツではセレクタと保存先ファイル名をヘッダーに1行表示する）
    const file = css?.file ?? UI_CSS_DEFAULT;
    const selector = sel.part.selector;
    setBody({
      cur,
      options,
      empty: null,
      selector,
      rows,
      head: paths.length === 0 ? { cls: "screens-novalues", text: S.screens.noValues(selector, file) } : { cls: "screens-css-head", text: S.screens.cssHead(file) },
      css: CSS_FIELDS.map((f) => cssRow(selector, f)),
      assets,
    });
  }

  /** プロジェクト CSS プロパティ 1 項目分のフォーム行データを構築する（未保存ドラフト値があれば優先し、なければファイル内の現在値を読む）。 */
  function cssRow(selector: string, f: CssField): PartCssRow {
    const label = S.screens.css[f.property] ?? f.property;
    const field: Field = f.kind === "color" ? { path: [f.property], label, type: "color" } : { path: [f.property], label, type: "number", min: 0, step: 1, unit: "px" };
    const pending = cssDraft.get(`${selector}\n${f.property}`);
    const current = pending ? pending.value : css ? cssRuleValue(css.text, selector, f.property) : undefined;
    return { css: f, field, value: cssFieldValue(f, current) };
  }

  const bodyActions: PartBodyActions = {
    choose: (cur, value) => {
      const own = cur?.parts.find((p) => p.selector === value);
      if (own && cur) select({ screen: cur.id, selector: own.selector, index: 0 });
      else if (!value) select(null);
    },
    relate: (path) => {
      related = path;
    },
    put: (path, v) => put(path, v),
    draftAt: (keys, v) => {
      if (ui) draft(setIn(ui as Obj, keys, v) as UiConfig);
    },
    putCss: (selector, f, v) => putCss(cssFieldEdits(selector, f, v)),
    draftCss: (selector, f, v) => draftCss(cssFieldEdits(selector, f, v)),
  };

  // リアクティブオーナーは呼び出し元（画面ビュー）。オーバーレイ、右ペイン、ツールバートグルの 3 要素を生成して返す
  const els = {
    overlay: (
      <PickOverlay
        picking={pickingView()}
        picked={pickedView()}
        related={relatedCount()}
        css={cssCount()}
        refs={{ overlay: (e) => (overlay = e), related: (i, e) => (relatedBoxes[i] = e), css: (i, e) => (cssBoxes[i] = e), hover: (e) => (hoverBox = e), picked: (e) => (pickedBox = e) }}
        move={(e) => {
          if (!picking || e.pointerType !== "mouse") return;
          hover = point(e);
        }}
        leave={() => {
          hover = null;
          hoverBox.hidden = true;
        }}
        click={(e) => {
          if (!picking) return;
          const { x, y } = point(e);
          void partAt(x, y).then((hit) => {
            if (hit) select({ screen: hit.screen, selector: hit.selector, index: Math.max(0, hit.index) });
          });
        }}
      />
    ) as HTMLElement,
    panel: (
      <PartPanel
        mode={modeView().mode}
        templatable={modeView().templatable}
        body={body()}
        css={pane.el}
        template={tpl.el}
        setMode={(m) => {
          o.ai?.setOpen(false);
          setMode(m);
        }}
        actions={bodyActions}
        ai={o.ai ?? null}
        aiOpen={aiOpen()}
      />
    ) as HTMLElement,
    toggle: (
      <PickToggle
        picking={pickingView()}
        toggle={() => {
          picking = !picking;
          setPickingView(picking);
          hover = null;
          hoverBox.hidden = true;
        }}
      />
    ) as HTMLButtonElement,
  };
  hideOthers(initial);
  // AI ペインを閉じて CSS / テンプレートペインへ戻った際、非表示中に計測できなかった CodeMirror のレイアウトを再計測する
  createEffect(aiOpen, (open) => {
    if (!open && visible) queueMicrotask(applyMode);
  });

  async function flush(): Promise<void> {
    if (commitTimer) await commit();
    await saving;
    await pane.flush();
    await tpl.flush();
  }

  return {
    overlay: els.overlay,
    panel: els.panel,
    toggle: els.toggle,
    screensLoaded() {
      applyMode();
      publishThing();
    },
    screenChanged() {
      select(null);
      // 呼び出し元の画面切替完了後にマイクロタスクでテンプレート対応可否と AI 選択ターゲットを更新する
      queueMicrotask(() => {
        applyMode();
        publishThing();
      });
    },
    previewReady(page) {
      shownPage = page;
      // パーツ未選択時は空状態メッセージ（プラグイン差し替え案内など）を更新し、選択中は入力フォーカスを維持するため再構築しない
      // （保存のたびにプレビューが再読み込みされるため、再構築すると次の入力欄へ移動したフォーカスが外れてしまう）
      if (!picked) render();
      applyMode();
      // 再読み込みされた新しいプレビューページへ未保存ドラフトを再送する（同一ページへの重複送信による再リロードループは防ぐ）
      if ((cssDraft.size > 0 || fileDraft || templateDraft || external) && (page === undefined || page !== draftPage)) draft(ui ?? {});
    },
    show() {
      visible = true;
      applyMode();
      if (!raf) raf = requestAnimationFrame(frameTick);
      if (!loaded)
        void load().then(() => {
          render();
          applyMode();
        });
      else render();
    },
    hide() {
      visible = false;
      pane.hidden();
      tpl.hidden();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      boxes = null;
      postFrame({ type: "liminalia:parts-unwatch" });
    },
    async reload() {
      await flush();
      await load();
      render();
      applyMode();
      await tpl.reload();
    },
    flush,
    cssFile: () => css?.file ?? null,
    previewDraft(look) {
      external = look;
      draft(ui ?? {});
    },
  };
}

// ---- パーツペイン UI コンポーネント ----

/** パーツペイン内のテーマ設定 1 行分の描画データ。 */
interface PartRow {
  path: string;
  field: Field;
  keys: string[];
  value: unknown;
  /** 同じ設定パスを共有する他パーツ・他画面の案内テキスト（該当なしは null）。 */
  also: string | null;
  alsoTitle: string;
  /** 内部に複数の入力要素を持つ複合フィールドか（true の場合は外側の label 要素で囲まない）。 */
  nested: boolean;
}

/** パーツペイン内のプロジェクト CSS プロパティ 1 行分の描画データ。 */
interface PartCssRow {
  css: CssField;
  field: Field;
  value: unknown;
}

/** パーツペイン全体の描画データスナップショット。 */
interface PartBody {
  /** 現在開いている画面情報。 */
  cur: ScreenInfo | undefined;
  options: { value: string; label: string; selected: boolean }[];
  /** パーツ未選択時に表示する案内文（選択中は null）。 */
  empty: string | null;
  selector: string;
  rows: PartRow[];
  head: { cls: "screens-novalues" | "screens-css-head"; text: string } | null;
  css: PartCssRow[];
  assets: Record<string, string[]>;
}

interface PartBodyActions {
  /** ドロップダウンでパーツを選択した際のハンドラ（value はセレクタ、空文字は選択解除）。 */
  choose(cur: ScreenInfo | undefined, value: string): void;
  /** 設定行へのフォーカス出入り時に、同じ設定値を共有する他パーツを点線ハイライトするハンドラ。 */
  relate(path: string | null): void;
  put(path: Path, value: unknown): void;
  draftAt(keys: readonly string[], value: unknown): void;
  putCss(selector: string, f: CssField, value: unknown): void;
  draftCss(selector: string, f: CssField, value: unknown): void;
}

const MODES = ["part", "css", "template"] as const;

/**
 * プレビュー上に重ねるハイライトオーバーレイ（選択パーツを実線、ホバーおよび関連パーツ・CSS 一致要素を点線で囲む）。
 * 各枠の座標は partPicker が毎フレーム直接更新する。
 */
export function PickOverlay(props: {
  picking: boolean;
  /** 選択中パーツのセレクタ（未選択の初期状態は undefined、明示解除後は空文字）。 */
  picked: string | undefined;
  related: number;
  css: number;
  refs: { overlay(el: HTMLElement): void; related(index: number, el: HTMLElement): void; css(index: number, el: HTMLElement): void; hover(el: HTMLElement): void; picked(el: HTMLElement): void };
  move(e: PointerEvent): void;
  leave(): void;
  click(e: MouseEvent): void;
}) {
  return (
    <div
      class="screens-pick"
      data-picking={props.picking ? "true" : "false"}
      data-picked={props.picked}
      ref={(e) => props.refs.overlay(e)}
      onPointerMove={(e) => props.move(e)}
      onPointerLeave={() => props.leave()}
      onClick={(e) => props.click(e)}
    >
      <div class="screens-related">
        <Repeat count={props.related}>{(i) => <div class="screens-box is-related" hidden ref={(e) => props.refs.related(i, e)} />}</Repeat>
      </div>
      <div class="screens-related screens-css-boxes">
        <Repeat count={props.css}>{(i) => <div class="screens-box is-css" hidden ref={(e) => props.refs.css(i, e)} />}</Repeat>
      </div>
      <div class="screens-box is-hover" hidden ref={(e) => props.refs.hover(e)} />
      <div class="screens-box is-picked" hidden ref={(e) => props.refs.picked(e)} />
    </div>
  );
}

/** 上部ツールバーの「パーツを選ぶ」トグルボタン（オフにするとプレビュー内を直接クリック操作できる）。 */
export function PickToggle(props: { picking: boolean; toggle(): void }) {
  return (
    <button type="button" class="ghost toggle screens-pick-toggle" aria-pressed={props.picking ? "true" : "false"} title={S.screens.pickTitle} onClick={() => props.toggle()}>
      {S.screens.pick}
    </button>
  );
}

/** 右サイドペイン（パーツ / CSS / テンプレート / AI のモード切替バーと各ペイン本体）。 */
export function PartPanel(props: {
  mode: PanelMode;
  templatable: boolean;
  /** パーツモードのフォーム描画データ（初回構築前は null）。 */
  body: PartBody | null;
  css: HTMLElement;
  template: HTMLElement;
  setMode(mode: PanelMode): void;
  actions: PartBodyActions;
  /** AI 連携インターフェース（無効時は null となり AI タブを非表示にする）と AI ペイン表示状態。 */
  ai?: ScreensAi | null;
  aiOpen?: boolean;
}) {
  const aiOn = () => !!props.ai && !!props.aiOpen;
  return (
    <aside class={["screens-panel", { "has-ai": !!props.ai, "is-ai": aiOn() }]} aria-label={S.screens.panel} data-mode={props.mode}>
      <div class="screens-modes-row">
        <div class="segmented screens-modes" role="group" aria-label={S.screens.modesLabel}>
          <For each={MODES}>
            {(m) => (
              <button type="button" class="seg" data-mode={m} aria-pressed={props.mode === m && !aiOn() ? "true" : "false"} hidden={m === "template" && !props.templatable} onClick={() => props.setMode(m)}>
                {S.screens.modes[m]!}
              </button>
            )}
          </For>
          {/* AI タブはモード切替バーの右端に配置する */}
          <Show when={props.ai}>
            {(ai) => (
              <button type="button" class="seg screens-mode-ai" data-tab="ai" aria-pressed={aiOn() ? "true" : "false"} onClick={() => ai().setOpen(true)}>
                <Icon name="spark" />
                {S.aiCol.tabAi}
                <Show when={ai().badge()}>
                  <span class="badge">{ai().badge()}</span>
                </Show>
              </button>
            )}
          </Show>
        </div>
        <Show when={aiOn()}>{props.ai!.tools()}</Show>
      </div>
      <div class="screens-panel-bodies" hidden={aiOn()}>
        <div class="screens-part-body" hidden={props.mode !== "part"}>
          {/* 再構築のたびにフォーム要素を丸ごと作り直す（各入力欄は初期値による非制御描画） */}
          <Show when={props.body} keyed>
            {(b) => partBody(b, props.actions)}
          </Show>
        </div>
        {props.css}
        {props.template}
      </div>
      {/* 右ペインの AI チャット（このビューが表示中かつ AI タブ選択中のみマウントする） */}
      <Show when={aiOn()}>{props.ai!.column()}</Show>
    </aside>
  );
}

/** パーツモードのフォーム本体（パーツ選択ドロップダウン、テーマ設定行、プロジェクト CSS 行）。 */
function partBody(b: PartBody, a: PartBodyActions) {
  return (
    <>
      <select class="screens-part-select" aria-label={S.screens.part} onChange={(e) => a.choose(b.cur, e.currentTarget.value)}>
        <option value="" selected={b.empty !== null}>
          {S.screens.part}
        </option>
        <For each={b.options}>
          {(x) => (
            <option value={x.value} selected={x.selected}>
              {x.label}
            </option>
          )}
        </For>
      </select>
      {b.empty !== null ? (
        <p class="screens-empty">{b.empty}</p>
      ) : (
        <>
          <For each={b.rows}>{(r) => valueRow(r, b.assets, a)}</For>
          {b.head ? <p class={b.head.cls}>{b.head.text}</p> : null}
          <For each={b.css}>{(c) => cssValueRow(b.selector, c, b.assets, a)}</For>
        </>
      )}
    </>
  );
}

/** テーマ設定の 1 行を描画する（フォーカス中は同じ設定値を共有する他パーツをプレビュー上で点線表示する）。 */
function valueRow(r: PartRow, assets: Record<string, string[]>, a: PartBodyActions) {
  const io: FieldIo = { value: r.value, set: (v) => a.put(r.field.path, v), draft: (v) => a.draftAt(r.keys, v), assets };
  const inner = (
    <>
      <span class="game-label">{r.field.label}</span>
      <FieldControl f={r.field} io={io} />
    </>
  );
  return (
    <div class="screens-value" data-field={r.path} onMouseEnter={() => a.relate(r.path)} onMouseLeave={() => a.relate(null)} onFocusIn={() => a.relate(r.path)} onFocusOut={() => a.relate(null)}>
      {r.nested ? <div class="game-field">{inner}</div> : <label class="game-field">{inner}</label>}
      {r.also !== null ? (
        <p class="screens-also" title={r.alsoTitle}>
          {r.also}
        </p>
      ) : null}
    </div>
  );
}

/** プロジェクト CSS プロパティの 1 行を描画する。 */
function cssValueRow(selector: string, c: PartCssRow, assets: Record<string, string[]>, a: PartBodyActions) {
  const io: FieldIo = { value: c.value, set: (v) => a.putCss(selector, c.css, v), draft: (v) => a.draftCss(selector, c.css, v), assets };
  return (
    <div class="screens-value" data-field={`css:${c.css.property}`}>
      <label class="game-field">
        <span class="game-label">{c.field.label}</span>
        <FieldControl f={c.field} io={io} />
      </label>
    </div>
  );
}
