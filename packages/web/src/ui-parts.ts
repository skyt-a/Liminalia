import type { Value } from "@liminalia/runtime";
import type { Settings, SettingsPatch } from "./system/settings.ts";

/**
 * スタイルを持たないヘッドレス UI コンポーネント群。プロジェクトが用意した DOM 要素（CSS・画像）に対して、ボタン・スライダー・トグル・選択の操作ロジックとアクセシビリティ属性のみを付与する。
 * 状態は要素の属性・CSS 変数として反映され、外観はプロジェクト側の CSS で制御する:
 *   data-lm-hover（ホバー中）/ data-lm-focus（キーボードフォーカス中）/ data-lm-pressed（押下中）/
 *   data-lm-disabled（無効状態）/ data-lm-selected（タッチ1回目での仮選択）/ data-lm-on（トグル ON）/
 *   aria-pressed（選択肢の選択状態）/ --lm-value（スライダーの正規化位置 0〜1）
 * システム画面外（ステージ上のカスタム UI 等）でも利用でき、操作時のクリックは背面のテキスト送りへ伝播しない。
 */

/** クリック判定領域。"box" は要素の矩形全体（既定）、座標オブジェクトは要素左上基準の矩形（px）、alpha は画像の非透明ピクセル領域。 */
export type HitArea = "box" | { x: number; y: number; width: number; height: number } | { alpha: true; threshold?: number; image?: string };

export interface ButtonOptions {
  onPress(e: Event): void;
  /** 無効化フラグまたは動的判定関数（関数の場合は操作のたびに評価する）。 */
  disabled?: boolean | (() => boolean);
  hit?: HitArea;
  /** 押下時に再生する効果音（sound ディレクトリからの相対パス）。 */
  se?: string;
  /** ホバー時に再生する効果音（sound ディレクトリからの相対パス）。 */
  hoverSe?: string;
  /**
   * se 未指定時に再生するシステム UI 効果音（liminalia.json の ui.sound.ui）の種別。既定値は "select"。
   * 閉じるボタンは "cancel"、タブ切り替えは "page" を指定し、false 指定時はホバー音を含めて効果音を鳴らさない。
   */
  sound?: UiSoundKind | false;
  /** タッチ操作時に1回目のタップで選択状態（data-lm-selected）にし、2回目のタップで決定するか（ホバー演出の代替用）。 */
  tapToSelect?: boolean;
  /** スクリーンリーダー用の aria-label（要素内にテキストがない画像ボタン等で使用）。 */
  label?: string;
}

export interface ButtonHandle {
  readonly el: HTMLElement;
  setDisabled(disabled: boolean): void;
  dispose(): void;
}

/** 環境設定（system.settings）との双方向バインディング指定（プロジェクト独自設定は "custom.<キー名>"）。 */
export interface SettingBinding {
  system: { readonly settings?: Readonly<Settings>; updateSettings?(patch: SettingsPatch): Readonly<Settings>; onSettingsChange?(l: (s: Readonly<Settings>) => void): () => void };
  key: string;
}

// ---- UI 効果音 ----

let sound: ((file: string) => void) | null = null;
/** UI 効果音の再生コールバックを設定する（DomHost 初期化時に注入）。 */
export function setUiSound(play: ((file: string) => void) | null): void {
  sound = play;
}

/** システム UI 効果音の種別（liminalia.json の ui.sound.ui）。 */
export type UiSoundKind = "hover" | "select" | "cancel" | "open" | "close" | "page" | "choice";
/** 効果音種別 → 音声ファイルパス（sound からの相対パス）のマップ。 */
let uiSounds: Partial<Record<UiSoundKind, string>> = {};
/** 直近に決定・キャンセル音（select / cancel）を再生した時刻（直後の画面開閉音との二重再生を防ぐため）。 */
let pressedAt = -Infinity;

/** システム UI 効果音のファイルパスマップを設定する（DomHost が ui.sound.ui から設定）。 */
export function setUiSounds(map: Readonly<Partial<Record<UiSoundKind, string>>> | undefined): void {
  uiSounds = { ...(map ?? {}) };
}

/**
 * 指定種別のシステム UI 効果音（ui.sound.ui）を SE 音量で再生する（未設定の種別は何もしない）。
 * open / close は直前にボタン押下音（select / cancel）が鳴ったばかりの場合は省略し、二重再生を防ぐ。
 * カスタムシステム画面の開閉時などにも直接呼び出し可能。
 */
export function playSound(kind: UiSoundKind): void {
  const now = performance.now();
  if ((kind === "open" || kind === "close") && now - pressedAt < 200) return;
  const file = uiSounds[kind];
  if (!file) return;
  if (kind === "select" || kind === "cancel" || kind === "choice") pressedAt = now;
  sound?.(file);
}

// ---- ボタン ----

interface Registered {
  el: HTMLElement;
  o: ButtonOptions;
  disabled: boolean;
  mask?: AlphaMask;
}

/** DOM 要素 → 登録済みボタン情報の WeakMap（要素が GC されれば自動的に解放される）。 */
const buttons = new WeakMap<HTMLElement, Registered>();
let hovered: Registered | null = null;
let pressed: Registered | null = null;
let lastPointer: string = "mouse";
let installed = false;

const isNative = (el: HTMLElement) => el instanceof HTMLButtonElement || el instanceof HTMLInputElement || el instanceof HTMLAnchorElement;

function registeredFrom(node: Element | null): Registered | null {
  for (let n: Element | null = node; n && n !== document.body; n = n.parentElement) {
    const b = buttons.get(n as HTMLElement);
    if (b) return b;
  }
  return null;
}

function isDisabled(b: Registered): boolean {
  return b.disabled || (typeof b.o.disabled === "function" ? b.o.disabled() : b.o.disabled === true);
}

interface AlphaMask {
  src: string;
  pixels?: { width: number; height: number; data: Uint8Array };
}

// 使用中のボタンが画素を所有する。同じ画像を使うボタン間では共有し、
// 画面の破棄後は URL の索引が画素を保持し続けないようにする。
const masks = new Map<string, WeakRef<AlphaMask>>();

function alphaSource(b: Registered, hit: { image?: string }): string | null {
  if (hit.image) return hit.image;
  if (b.el instanceof HTMLImageElement) return b.el.currentSrc || b.el.src;
  const m = /url\(["']?(.+?)["']?\)/.exec(getComputedStyle(b.el).backgroundImage);
  return m ? m[1]! : null;
}

function loadMask(src: string): AlphaMask {
  const cached = masks.get(src)?.deref();
  if (cached) return cached;
  const mask: AlphaMask = { src };
  // データ URL 自体が大きい場合は索引に残さない。
  if (src.length < 4096) {
    masks.set(src, new WeakRef(mask));
    if (masks.size > 64) masks.delete(masks.keys().next().value!);
  }
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    const canvas = document.createElement("canvas");
    try {
      const width = canvas.width = img.naturalWidth;
      const height = canvas.height = img.naturalHeight;
      if (!width || !height) return;
      const g = canvas.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(img, 0, 0);
      // 任意のしきい値を後から適用できるよう、アルファを 8 bit のまま保持する。
      const data = new Uint8Array(width * height);
      for (let y = 0; y < height; y += 256) {
        const rgba = g.getImageData(0, y, width, Math.min(256, height - y)).data;
        for (let j = 3, i = y * width; j < rgba.length; j += 4) data[i++] = rgba[j]!;
      }
      mask.pixels = { width, height, data };
    } catch {
      // 画像の読み込み中や読み出しが許可されない場合は従来どおり矩形で判定する。
    } finally {
      canvas.width = canvas.height = 0;
    }
  };
  img.src = src;
  return mask;
}

function alphaAt(b: Registered, src: string, u: number, v: number, threshold: number): boolean {
  if (b.mask?.src !== src) b.mask = loadMask(src);
  const c = b.mask.pixels;
  if (!c) return true;
  const x = Math.min(c.width - 1, Math.max(0, Math.floor(u * c.width)));
  const y = Math.min(c.height - 1, Math.max(0, Math.floor(v * c.height)));
  return c.data[y * c.width + x]! > threshold;
}

/** クライアント座標 (x, y) がボタンの有効ヒット領域内にあるか判定する。 */
function hits(b: Registered, x: number, y: number): boolean {
  const r = b.el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
  const hit = b.o.hit ?? "box";
  if (hit === "box") return true;
  if ("alpha" in hit) {
    const src = alphaSource(b, hit);
    return src ? alphaAt(b, src, (x - r.left) / r.width, (y - r.top) / r.height, hit.threshold ?? 0) : true;
  }
  // ステージ全体がスケーリング表示されているため、要素のローカル論理ピクセル座標へ変換する
  const lx = ((x - r.left) / r.width) * (b.el.offsetWidth || r.width);
  const ly = ((y - r.top) / r.height) * (b.el.offsetHeight || r.height);
  return lx >= hit.x && lx <= hit.x + hit.width && ly >= hit.y && ly <= hit.y + hit.height;
}

/**
 * 指定クライアント座標でヒットする最前面の登録ボタンを返す。
 * 最前面ボタンのヒット領域外（透過ピクセル等）であれば背面のボタンを続けて判定し、非ボタン要素（メッセージ枠等）に遮られた時点で探索を打ち切る。
 */
function topAt(x: number, y: number): Registered | null {
  const tried = new Set<Registered>();
  for (const node of document.elementsFromPoint(x, y)) {
    const b = registeredFrom(node);
    if (!b) return null;
    if (tried.has(b)) continue;
    if (hits(b, x, y)) return b;
    tried.add(b);
  }
  return null;
}

function setHover(b: Registered | null): void {
  if (hovered === b) return;
  hovered?.el.removeAttribute("data-lm-hover");
  hovered = b;
  if (b) {
    b.el.setAttribute("data-lm-hover", "");
    if (!isDisabled(b)) {
      if (b.o.hoverSe) sound?.(b.o.hoverSe);
      else if (b.o.sound !== false) playSound("hover");
    }
  }
}

function activate(b: Registered, e: Event): void {
  if (isDisabled(b)) return;
  // tapToSelect 有効時のタッチ1回目は選択状態の付与のみ行う（2回目のタップで発火）
  if (b.o.tapToSelect && lastPointer === "touch" && !b.el.hasAttribute("data-lm-selected")) {
    for (const other of document.querySelectorAll("[data-lm-selected]")) other.removeAttribute("data-lm-selected");
    b.el.setAttribute("data-lm-selected", "");
    b.el.focus({ preventScroll: true });
    if (b.o.sound !== false) playSound("hover");
    return;
  }
  b.el.removeAttribute("data-lm-selected");
  if (b.o.se) {
    sound?.(b.o.se);
    pressedAt = performance.now();
  } else if (b.o.sound !== false) playSound(b.o.sound ?? "select");
  b.o.onPress(e);
}

function install(): void {
  if (installed) return;
  installed = true;
  // ホバー判定は 1 アニメーションフレームにつき最大 1 回に間引く（pointermove ごとの elementsFromPoint 呼び出しを避けるため）
  let move: PointerEvent | null = null;
  document.addEventListener(
    "pointermove",
    (e) => {
      lastPointer = e.pointerType;
      if (move === null)
        requestAnimationFrame(() => {
          const m = move!;
          move = null;
          setHover(m.pointerType === "touch" ? null : topAt(m.clientX, m.clientY));
        });
      move = e;
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    (e) => {
      lastPointer = e.pointerType;
      const b = topAt(e.clientX, e.clientY);
      pressed?.el.removeAttribute("data-lm-pressed");
      pressed = b && !isDisabled(b) ? b : null;
      pressed?.el.setAttribute("data-lm-pressed", "");
    },
    true,
  );
  const release = () => {
    pressed?.el.removeAttribute("data-lm-pressed");
    pressed = null;
  };
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  // 要素の重なりやカスタムヒット領域（透過抜き等）で背面ボタンへ振り替えるケースのみドキュメントレベルのキャプチャで処理する
  document.addEventListener(
    "click",
    (e) => {
      // キーボード操作（Enter / Space）由来の合成 click（detail === 0）は座標を持たないため対象ボタン自身のハンドラに任せる
      if (e.detail === 0) return;
      const inside = registeredFrom(e.target as Element | null);
      if (!inside) return;
      const top = topAt(e.clientX, e.clientY);
      if (top === inside) return;
      // ヒット領域外（透過部分）の場合は背面でヒットしたボタンを発火させ、該当なしなら無視する（いずれの場合もステージのテキスト送りへは流さない）
      e.stopPropagation();
      e.preventDefault();
      if (top) activate(top, e);
    },
    true,
  );
}

/** 任意の要素にボタン動作を付与する。<button> 以外の要素にはキーボード操作用の tabindex と role="button" を補完する。 */
export function button(el: HTMLElement, o: ButtonOptions): ButtonHandle {
  install();
  const b: Registered = { el, o, disabled: false };
  buttons.set(el, b);
  if (!isNative(el)) {
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    if (!el.hasAttribute("role")) el.setAttribute("role", "button");
  }
  if (o.label) el.setAttribute("aria-label", o.label);
  const onKey = (e: KeyboardEvent) => {
    if (isNative(el) || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    e.stopPropagation();
    activate(b, e);
  };
  // ボタン押下の click イベントが背面のステージ（テキスト送り）へ伝播しないよう遮断する
  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    activate(b, e);
  };
  el.addEventListener("click", onClick);
  const onFocus = () => el.setAttribute("data-lm-focus", "");
  const onBlur = () => {
    el.removeAttribute("data-lm-focus");
    el.removeAttribute("data-lm-selected");
  };
  el.addEventListener("keydown", onKey);
  el.addEventListener("focus", onFocus);
  el.addEventListener("blur", onBlur);
  const sync = () => {
    const off = isDisabled(b);
    el.toggleAttribute("data-lm-disabled", off);
    el.setAttribute("aria-disabled", String(off));
  };
  sync();
  return {
    el,
    setDisabled(disabled) {
      b.disabled = disabled;
      sync();
    },
    dispose() {
      buttons.delete(el);
      delete b.mask;
      if (pressed === b) {
        pressed = null;
        el.removeAttribute("data-lm-pressed");
      }
      if (hovered === b) setHover(null);
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("click", onClick);
      el.removeEventListener("focus", onFocus);
      el.removeEventListener("blur", onBlur);
    },
  };
}

// ---- 環境設定とのバインディング ----

function readSetting(binding: SettingBinding): Value | undefined {
  const s = binding.system.settings;
  if (!s) return undefined;
  if (binding.key.startsWith("custom.")) return s.custom[binding.key.slice(7)];
  return (s as unknown as Record<string, Value>)[binding.key];
}

function writeSetting(binding: SettingBinding, value: Value): void {
  const patch: SettingsPatch = binding.key.startsWith("custom.") ? { custom: { [binding.key.slice(7)]: value } } : ({ [binding.key]: value } as SettingsPatch);
  binding.system.updateSettings?.(patch);
}

// ---- スライダー ----

export interface SliderOptions {
  min: number;
  max: number;
  /** 値の刻み幅（既定値: 1）。 */
  step?: number;
  /** 初期値（setting バインド指定時は設定側の現在値が優先される）。 */
  value?: number;
  /** ドラッグやキー操作で値が変化するたびに即時呼ばれるコールバック。 */
  onChange?(value: number): void;
  /** 操作確定時（ポインタ解放時またはキーアップ時）に呼ばれるコールバック。 */
  onCommit?(value: number): void;
  orientation?: "horizontal" | "vertical";
  /** スライダーつまみ要素。指定時は位置スタイル（水平は left、垂直は bottom の %）を更新し、未指定時は el の --lm-value（0〜1）のみ更新する。 */
  thumb?: HTMLElement;
  /** 環境設定項目との双方向バインディング（値変更時に system.updateSettings で保存・反映し、外部からの設定変更にも追従する）。 */
  setting?: SettingBinding;
  label?: string;
}

export interface SliderHandle {
  readonly value: number;
  set(value: number): void;
  dispose(): void;
}

/**
 * 任意の要素にスライダー動作を付与する。`<input type="range">` の場合はネイティブ操作を利用し、
 * それ以外の要素ではポインタドラッグ（タッチ対応）および矢印キー / PageUp / PageDown / Home / End 操作を実装する（role="slider"）。
 */
export function slider(el: HTMLElement, o: SliderOptions): SliderHandle {
  const step = o.step ?? 1;
  const clamp = (v: number) => Math.min(o.max, Math.max(o.min, Math.round((v - o.min) / step) * step + o.min));
  const bound = o.setting ? readSetting(o.setting) : undefined;
  let value = clamp(typeof bound === "number" ? bound : (o.value ?? o.min));
  const show = () => {
    const ratio = o.max === o.min ? 0 : (value - o.min) / (o.max - o.min);
    el.style.setProperty("--lm-value", String(ratio));
    if (o.thumb) {
      if (o.orientation === "vertical") o.thumb.style.bottom = `${ratio * 100}%`;
      else o.thumb.style.left = `${ratio * 100}%`;
    }
    if (el instanceof HTMLInputElement) el.value = String(value);
    else {
      el.setAttribute("aria-valuenow", String(value));
    }
  };
  const change = (v: number, commit: boolean) => {
    const next = clamp(v);
    if (next !== value) {
      value = next;
      show();
      if (o.setting) writeSetting(o.setting, value);
      o.onChange?.(value);
    }
    if (commit) o.onCommit?.(value);
  };
  const cleanups: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };
  if (o.label) el.setAttribute("aria-label", o.label);
  if (el instanceof HTMLInputElement) {
    el.type = "range";
    el.min = String(o.min);
    el.max = String(o.max);
    el.step = String(step);
    on("input", () => change(Number(el.value), false));
    on("change", () => change(Number(el.value), true));
  } else {
    el.setAttribute("role", "slider");
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    el.setAttribute("aria-valuemin", String(o.min));
    el.setAttribute("aria-valuemax", String(o.max));
    if (o.orientation === "vertical") el.setAttribute("aria-orientation", "vertical");
    const fromPoint = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const ratio = o.orientation === "vertical" ? (r.bottom - e.clientY) / r.height : (e.clientX - r.left) / r.width;
      return o.min + Math.min(1, Math.max(0, ratio)) * (o.max - o.min);
    };
    let dragging = false;
    on("pointerdown", (e) => {
      dragging = true;
      el.setPointerCapture(e.pointerId);
      el.setAttribute("data-lm-pressed", "");
      change(fromPoint(e), false);
      e.stopPropagation();
    });
    on("pointermove", (e) => {
      if (dragging) change(fromPoint(e), false);
    });
    const end = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      el.removeAttribute("data-lm-pressed");
      change(fromPoint(e), true);
    };
    on("pointerup", end);
    on("pointercancel", end);
    on("click", (e) => e.stopPropagation());
    on("keydown", (e) => {
      const big = Math.max(step, (o.max - o.min) / 10);
      const delta: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big };
      if (e.key in delta) change(value + delta[e.key]!, true);
      else if (e.key === "Home") change(o.min, true);
      else if (e.key === "End") change(o.max, true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    on("focus", () => el.setAttribute("data-lm-focus", ""));
    on("blur", () => el.removeAttribute("data-lm-focus"));
  }
  // 外部（設定リセット等）で設定値が変更された際に表示を同期する
  if (o.setting?.system.onSettingsChange) {
    cleanups.push(
      o.setting.system.onSettingsChange(() => {
        const v = readSetting(o.setting!);
        if (typeof v === "number" && clamp(v) !== value) {
          value = clamp(v);
          show();
        }
      }),
    );
  }
  show();
  return {
    get value() {
      return value;
    },
    set(v) {
      change(v, true);
    },
    dispose() {
      for (const c of cleanups) c();
    },
  };
}

// ---- トグルスイッチ・単一選択グループ ----

export interface ToggleOptions {
  value?: boolean;
  onChange?(value: boolean): void;
  setting?: SettingBinding;
  se?: string;
  label?: string;
}

export interface ToggleHandle {
  readonly value: boolean;
  set(value: boolean): void;
  dispose(): void;
}

/** 任意の要素に ON/OFF トグルスイッチ動作を付与する（押下ごとに反転し、role="switch" / aria-checked / data-lm-on を更新）。 */
export function toggle(el: HTMLElement, o: ToggleOptions): ToggleHandle {
  let value = o.setting && typeof readSetting(o.setting) === "boolean" ? (readSetting(o.setting) as boolean) : (o.value ?? false);
  const show = () => {
    el.setAttribute("aria-checked", String(value));
    el.toggleAttribute("data-lm-on", value);
  };
  const set = (v: boolean) => {
    if (v === value) return;
    value = v;
    show();
    if (o.setting) writeSetting(o.setting, value);
    o.onChange?.(value);
  };
  el.setAttribute("role", "switch");
  const handle = button(el, { onPress: () => set(!value), ...(o.se ? { se: o.se } : {}), ...(o.label ? { label: o.label } : {}) });
  const off = o.setting?.system.onSettingsChange?.(() => {
    const v = readSetting(o.setting!);
    if (typeof v === "boolean" && v !== value) {
      value = v;
      show();
    }
  });
  show();
  return {
    get value() {
      return value;
    },
    set,
    dispose() {
      handle.dispose();
      off?.();
    },
  };
}

export interface ChoiceOptions<T extends Value> {
  value?: T;
  onChange?(value: T): void;
  setting?: SettingBinding;
  se?: string;
}

export interface ChoiceHandle<T extends Value> {
  readonly value: T | undefined;
  set(value: T): void;
  dispose(): void;
}

/** 複数要素から1つを選択するボタングループを構成する（選択中の要素に aria-pressed="true" を付与。設定画面の「既読のみ／すべて」等で使用）。 */
export function choice<T extends Value>(items: readonly { el: HTMLElement; value: T }[], o: ChoiceOptions<T>): ChoiceHandle<T> {
  let value = (o.setting ? (readSetting(o.setting) as T | undefined) : undefined) ?? o.value;
  const show = () => {
    for (const it of items) it.el.setAttribute("aria-pressed", String(it.value === value));
  };
  const handles = items.map((it) =>
    button(it.el, {
      ...(o.se ? { se: o.se } : {}),
      onPress: () => {
        if (it.value === value) return;
        value = it.value;
        show();
        if (o.setting) writeSetting(o.setting, value);
        o.onChange?.(value);
      },
    }),
  );
  const off = o.setting?.system.onSettingsChange?.(() => {
    const v = readSetting(o.setting!) as T | undefined;
    if (v !== value) {
      value = v;
      show();
    }
  });
  show();
  return {
    get value() {
      return value;
    },
    set(v: T) {
      value = v;
      show();
    },
    dispose() {
      for (const h of handles) h.dispose();
      off?.();
    },
  };
}

/** カスタムのトラック＆サム要素によるスクロールバーコンポーネント（ui-scrollbar.ts）。 */
export { scrollbar, type ScrollbarHandle, type ScrollbarOptions } from "./ui-scrollbar.ts";
