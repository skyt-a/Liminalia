import { autoDelay, DEFAULT_SETTINGS, fontFamilyOf, PAD_BUTTONS, SETTING_RANGES, WINDOW_SCALES, type InactiveAction, type Settings } from "./settings.ts";
import { UI_KEY_ACTIONS, type UiKeyAction } from "@liminalia/lang";
import type { Value } from "@liminalia/runtime";
import { fullscreen } from "./fullscreen.ts";
import { TEXT } from "./strings.ts";
import { languageName } from "./translation.ts";
import { padLabel } from "./pad-names.ts";
import { choice as uiChoice, slider as uiSlider, toggle as uiToggle } from "../ui-parts.ts";
import { el } from "./ui.ts";
import type { ScreenTemplates, TemplateItem } from "./template.ts";

/** キー識別子を設定画面表示用のラベル文字列へ変換する。 */
export function keyName(key: string): string {
  const names: Record<string, string> = { " ": "Space", Escape: "Esc", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };
  return names[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}

/** 前回開いていたタブ ID（設定画面を開き直した際に同じタブを初期表示する）。 */
let lastTab = "text";

export interface ConfigOptions {
  /** 「初期設定に戻す」で適用するデフォルト設定（`liminalia.json` の `ui.defaults`、未指定時はエンジンの既定値）。 */
  defaults?: Settings;
  /** セーブデータ一式のエクスポート／インポートコールバック（指定時のみ該当ボタンを表示）。 */
  exportSaves?(): void;
  importSaves?(): void;
  /** 表現フィルタ設定項目（プロジェクト側で有効な場合のみ表示。`label` は項目名）。 */
  contentFilter?: { label: string };
  /** システムボイス設定（プロジェクト側で有効な場合のみ表示。`characters` は選択可能なキャラクター一覧、空なら ON/OFF のみ）。 */
  systemVoice?: { characters: string[] };
  /** キーボード・ゲームパッドのボタン割り当て制御（「操作」タブ用。`keys` は `ui.keys` と既定値を統合した実効キー一覧を返す）。 */
  controls?: { keys(action: UiKeyAction, player: Readonly<Record<string, string[]>>): readonly string[]; capturePad(take: ((button: string) => void) | null): void };
  /**
   * 設定画面外での設定変更（`M` キーでのミュート切替など）を購読し、開いている設定画面の表示へ即時同期する。戻り値は解除関数。
   */
  subscribe?(listener: (s: Readonly<Settings>) => void): () => void;
  /** ウィンドウ倍率選択の設定（デスクトップ版のみ。`game` は基本解像度、`available` は現在のディスプレイで利用可能な領域サイズ）。 */
  screenSize?: { game: { width: number; height: number }; available: { width: number; height: number } };
  /**
   * 最小化時および非アクティブ時の動作設定（デスクトップ版のみ）。`hiddenDefault` はプレイヤー未設定時の最小化動作（`ui.screen.pauseInBackground`）。
   */
  inactive?: { hiddenDefault: InactiveAction };
  /** 音量スライダー操作確定時に再生するテスト音声コールバック（`ui.settings.samples`、マスター音量は SE を使用。指定時のみ再生）。 */
  sample?(kind: "bgm" | "se" | "voice"): void;
  /** プレイ統計送信のオプトイン設定（`build.analytics` 設定時のみ表示。`analytics.ts` で端末単位に独立保存される）。 */
  analytics?: { get(): boolean; set(on: boolean): void };
  /** プロジェクト側で既読テキスト色（`ui.text.readColor`）が定義されているか（プレイヤー未設定時の初期選択状態の判定用）。 */
  readColor?: boolean;
  /**
   * キャラクター別ボイス音量に未登場キャラも含めて表示する設定（`ui.settings.voiceSpeakers` が `"all"` または `"masked"` の場合）。
   * `all` はキャスト一覧、`masked: true` の場合はボイス未再生のキャラクター名を伏せて表示する。
   */
  speakers?: { all: readonly string[]; masked: boolean };
  /** プロジェクト登録フォントの `font-family` 一覧（`ui.fonts` の `family`。プレビュー文へのフォント適用に使用）。 */
  fontFamilies?: readonly string[];
}

/**
 * 「初期設定に戻す」実行後の設定オブジェクトを生成する。基本設定は `defaults`（`ui.defaults`）へ戻しつつ、
 * ボイス既聴話者一覧、表示言語、全画面、振動・点滅軽減、TTS 読み上げ、高コントラスト、選択肢制限時間はプレイヤーの選択を維持する（`ConfigScreenApi.reset` と共通）。
 */
export function resetSettings(s: Readonly<Settings>, defaults: Readonly<Settings>): Settings {
  return { ...defaults, voiceSpeakers: s.voiceSpeakers, language: s.language, fullscreen: s.fullscreen, reduceShake: s.reduceShake, reduceFlash: s.reduceFlash, selfVoicing: s.selfVoicing, highContrast: s.highContrast, choiceTimer: s.choiceTimer };
}

/** スライダー項目（`[data-setting]` 行内の `<input>`）のバインディング定義。 */
interface SliderSpec {
  range: { min: number; max: number; step: number };
  get(): number;
  put(v: number): void;
  /** 現在値の表示文字列フォーマッタ（`data-field="<設定名>"` 要素へ出力）。 */
  show?(v: number): string;
  label?: string;
  commit?: (() => void) | undefined;
}

/** 選択肢ボタン群・トグル項目（`data-value` / `data-toggle`）のバインディング定義。 */
interface ValueSpec {
  get(): Value;
  put(v: Value): void;
  /** `data-value` 属性文字列を設定値の型へ変換する。 */
  parse(raw: string): Value;
}

/** `data-value` の文字列を既存設定値 `sample` の型に合わせてパースする（boolean / number / カスタム設定の自動判別）。 */
function parseLike(sample: unknown, raw: string): Value {
  if (typeof sample === "boolean") return raw === "true";
  if (typeof sample === "number") return Number(raw);
  if (sample !== undefined) return raw;
  if (raw === "true" || raw === "false") return raw === "true";
  return raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
}

/**
 * 設定画面を HTML テンプレート（標準または `ui.templates.config`、`screens/config.ts`）から構築する。
 * 各 `[data-setting]` 行のコントロールを設定値と双方向バインドし、変更時は即座に `change()` で反映・保存するとともに文字速度・オート待機のプレビューを更新する。
 * 現在の環境で利用できない設定行は DOM から除去し、タブ切り替え（`data-role="page"` / `data-page`）や可変長リスト（話者別音量、言語、ウィンドウ倍率、システムボイス、キー／パッド割り当て）を初期化する。
 * 画面スクリプト（`ui/screens/config/config.js`）があれば実行し、クローズ時に `dispose` する。
 */
export function createConfig(templates: ScreenTemplates, initial: Settings, change: (s: Settings) => void, close: () => void, languages: readonly string[] = [], o: ConfigOptions = {}): { el: HTMLElement; dispose(): void } {
  let s: Settings = { ...initial };
  /** UI コントロールへの値同期中フラグ（`part.set` から発火する `onChange` での再帰書き込みを防ぐ）。 */
  let syncing = false;
  const set = (patch: Partial<Settings>) => {
    if (syncing) return;
    s = { ...s, ...patch };
    change(s);
    restartPreview();
  };
  const syncs: (() => void)[] = [];
  const C = TEXT.config;

  // 文字表示速度スライダーは「右へ動かすほど速い」操作感にするため `(最大ミリ秒 - 現在ミリ秒)` の値で扱う
  const speed = SETTING_RANGES.textSpeed;
  const trySample = (kind: "bgm" | "se" | "voice") => (o.sample ? () => o.sample!(kind) : undefined);
  const volume = (key: "master" | "bgm" | "se" | "ambience" | "voice", sample: "bgm" | "se" | "voice"): SliderSpec => ({ range: SETTING_RANGES[key], get: () => s[key], put: (v) => set({ [key]: v }), show: String, label: C[key], commit: trySample(sample) });
  const percent = (key: "windowOpacity" | "textScale"): SliderSpec => ({ range: SETTING_RANGES[key], get: () => s[key], put: (v) => set({ [key]: v }), show: (v) => `${v}%`, label: C[key] });
  const sliders: Record<string, SliderSpec> = {
    textSpeed: {
      range: { min: 0, max: speed.max - speed.min, step: speed.step },
      get: () => speed.max - s.textSpeed,
      put: (v) => set({ textSpeed: speed.max - v }),
      show: (v) => (v === speed.max - speed.min ? C.instant : `${speed.max - v} ms`),
      label: C.textSpeed,
    },
    autoWait: { range: SETTING_RANGES.autoWait, get: () => s.autoWait, put: (v) => set({ autoWait: v }), show: C.seconds, label: C.autoWait },
    windowOpacity: percent("windowOpacity"),
    textScale: percent("textScale"),
    master: volume("master", "se"),
    bgm: volume("bgm", "bgm"),
    se: volume("se", "se"),
    ambience: volume("ambience", "se"),
    voice: volume("voice", "voice"),
  };

  // 選択肢数が動的に決まる項目（言語、ディスプレイに収まるウィンドウ倍率、システムボイス）
  const sizes = o.screenSize ? WINDOW_SCALES.filter((k) => k === 0 || (o.screenSize!.game.width * k <= o.screenSize!.available.width && o.screenSize!.game.height * k <= o.screenSize!.available.height)) : [];
  const voices = o.systemVoice ? ["", ...o.systemVoice.characters, "off"] : [];
  const options: Record<string, { list: string; values: readonly Value[]; items: TemplateItem[] }> = {
    language: { list: "languages", values: languages, items: languages.map((l) => ({ fields: { label: languageName(l), lang: l } })) },
    windowScale: { list: "sizes", values: sizes, items: sizes.map((k) => ({ fields: { label: k === 0 ? C.windowSizeDefault : `${Math.round(o.screenSize!.game.width * k)}×${Math.round(o.screenSize!.game.height * k)}` } })) },
    systemVoice: { list: "voices", values: voices, items: voices.map((v) => ({ fields: { label: v === "" ? (o.systemVoice!.characters.length > 0 ? C.systemVoiceRandom : C.on) : v === "off" ? C.off : v } })) },
  };

  // 現在の環境・プロジェクト設定では無効な項目（行ごと DOM から除去する）
  const unavailable = new Set<string>([
    ...(languages.length > 1 ? [] : ["language"]),
    ...(fullscreen.supported() ? [] : ["fullscreen"]),
    ...(sizes.length > 1 ? [] : ["windowScale"]),
    ...(o.analytics ? [] : ["analytics"]),
    ...(o.contentFilter ? [] : ["contentFilter"]),
    ...(o.systemVoice ? [] : ["systemVoice"]),
    ...(o.inactive ? [] : ["whenHidden", "whenUnfocused"]),
  ]);
  const hiddenDefault = o.inactive?.hiddenDefault ?? "pause";
  /** 設定キーに対応する選択・トグル用バインディング仕様を返す（プロジェクト独自設定は `custom.<名前>`）。 */
  const valueOf = (key: string): ValueSpec | null => {
    const plain = (k: keyof Settings): ValueSpec => ({ get: () => s[k] as Value, put: (v) => set({ [k]: v }), parse: (raw) => parseLike(DEFAULT_SETTINGS[k], raw) });
    // 確認ダイアログ種別ごとの個別 ON/OFF（`data-setting="confirm.title"` 等。`true` で確認あり、`false` で確認スキップ）
    if (key.startsWith("confirm.")) {
      const kind = key.slice(8);
      return {
        get: () => !s.confirmOff.includes(kind),
        put: (v) => set({ confirmOff: v === true ? s.confirmOff.filter((k) => k !== kind) : [...new Set([...s.confirmOff, kind])] }),
        parse: (raw) => raw === "true",
      };
    }
    switch (key) {
      case "readColor":
        // プレイヤー未変更時はプロジェクト側の `readColor` 有無を初期状態にする
        return { get: () => s.readColor || (o.readColor ? "on" : "off"), put: (v) => set({ readColor: v as Settings["readColor"] }), parse: (raw) => raw };
      case "language":
        return { get: () => s.language || languages[0] || "", put: (v) => set({ language: v as string }), parse: (raw) => raw };
      case "windowScale":
        return { get: () => s.windowScale, put: (v) => set({ windowScale: v as number, fullscreen: false }), parse: Number };
      case "whenHidden":
        return { get: () => s.whenHidden || hiddenDefault, put: (v) => set({ whenHidden: v as InactiveAction }), parse: (raw) => raw };
      case "hideCursor":
        // ミリ秒単位の設定値。標準テンプレートの `"true"` / `"false"` は `5000`（5秒）と `0`（非表示にしない）へ変換する
        return { get: () => s.hideCursor, put: (v) => set({ hideCursor: v as number }), parse: (raw) => (raw === "true" ? 5000 : raw === "false" ? 0 : Number(raw)) };
      case "analytics":
        // `Settings` 本体ではなく端末ローカルに独立保存される項目（「初期設定に戻す」の対象外）
        return { get: () => o.analytics?.get() ?? false, put: (v) => o.analytics?.set(v === true), parse: (raw) => raw === "true" };
    }
    if (key.startsWith("custom.")) {
      const name = key.slice(7);
      return { get: () => s.custom[name] ?? null, put: (v) => set({ custom: { ...s.custom, [name]: v } }), parse: (raw) => parseLike(s.custom[name] ?? undefined, raw) };
    }
    return key in DEFAULT_SETTINGS && key !== "custom" ? plain(key as keyof Settings) : null;
  };

  // ---- 操作設定（キーボード・ゲームパッドの割り当て） ----
  /** 現在キー／ボタン入力待機中の行情報（同じ行の再クリックまたは別行の選択で待機解除）。 */
  let waiting: { list: string; index: number; stop(): void } | null = null;
  const PAD_ROLES = ["a", "b", "x", "y", "start", "select", "lb", "lt", "rb", "rt", "l3", "r3"];
  const physical = (role: string) => PAD_BUTTONS.find((p) => (s.pad[p] ?? p) === role) ?? role;
  const isWaiting = (list: string, i: number) => waiting?.list === list && waiting.index === i;
  const bindingItem = (list: string, i: number, label: string, now: string, wait: string, start: () => void): TemplateItem => ({
    fields: { label, keys: isWaiting(list, i) ? wait : now, waiting: String(isWaiting(list, i)) },
    roles: {
      change: () => {
        const was = waiting;
        stopWaiting();
        // 入力待機中の行を再度押した場合はキャンセルする
        if (was?.list === list && was.index === i) return;
        start();
        relist();
      },
    },
  });
  const keyItems = (): TemplateItem[] =>
    UI_KEY_ACTIONS.map((action, i) =>
      bindingItem("keys", i, C.keyActions[action] ?? action, [...new Set(o.controls!.keys(action, s.keys).map(keyName))].join(" / ") || C.noKey, C.pressKey, () => {
        const take = (e: KeyboardEvent) => {
          // 入力待機中に設定画面が閉じられた場合は解除する
          if (!view.el.isConnected) return stopWaiting();
          if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          stopWaiting();
          set({ keys: { ...s.keys, [action]: [e.key] } });
        };
        window.addEventListener("keydown", take, true);
        waiting = { list: "keys", index: i, stop: () => window.removeEventListener("keydown", take, true) };
      }),
    );
  // 論理ロールごとに割り当てられた物理ボタンを表示し、変更時は以前の担当ボタンとロールをスワップする
  const padItems = (): TemplateItem[] =>
    PAD_ROLES.map((role, i) =>
      bindingItem("buttons", i, C.padRoles[role] ?? role, padLabel(physical(role), s.padStyle), C.pressButton, () => {
        const controls = o.controls!;
        controls.capturePad((pressed) => {
          waiting = null;
          controls.capturePad(null);
          if (!view.el.isConnected) return;
          if (PAD_BUTTONS.includes(pressed)) {
            const before = physical(role);
            const pad = { ...s.pad };
            // 押された物理ボタンが持っていた旧ロールを、これまでこのロールを担当していたボタンへ移す
            pad[before] = pad[pressed] ?? pressed;
            pad[pressed] = role;
            for (const [k, v] of Object.entries(pad)) if (k === v) delete pad[k];
            set({ pad });
          }
          relist();
        });
        waiting = { list: "buttons", index: i, stop: () => controls.capturePad(null) };
      }),
    );
  let listed = "";
  /** キーおよびゲームパッド割り当て一覧を再描画する（割り当て変更時、入力待機開始・解除時）。 */
  const relist = () => {
    if (!o.controls) return;
    listed = JSON.stringify([s.keys, s.pad, s.padStyle]);
    view.list("keys", keyItems());
    view.list("buttons", padItems());
  };
  function stopWaiting(): void {
    if (!waiting) return;
    waiting.stop();
    waiting = null;
    relist();
  }

  // キャラクター別ボイス音量はボイス再生済みの話者のみ表示する（`speakers.all` 指定時は全員表示、`masked` 時は未再生キャラ名を伏せる）
  const heard = new Set(s.voiceSpeakers);
  const speakers = [...new Set([...(o.speakers?.all ?? []), ...s.voiceSpeakers])];
  const speakerLabel = (who: string) => C.speakerVoice(o.speakers?.masked && !heard.has(who) ? C.unknownSpeaker : who);

  const view = templates.screen("config", {
    fields: { "filter-label": o.contentFilter?.label },
    show: { controls: !!o.controls },
    roles: {
      close,
      page: (e) => e?.dataset.page && showTab(e.dataset.page),
      reset: () => {
        // `custom` 設定はプロジェクトのデフォルト値に定義されているキーのみ初期値へ戻す（`updateSettings` のキー単位マージと整合させる）
        const back = resetSettings(s, o.defaults ?? DEFAULT_SETTINGS);
        set({ ...back, custom: { ...s.custom, ...back.custom } });
        refresh();
      },
      export: o.exportSaves ? () => o.exportSaves!() : null,
      import: o.importSaves ? () => o.importSaves!() : null,
      "reset-controls": () => {
        stopWaiting();
        set({ keys: {}, pad: {} });
      },
    },
    lists: {
      ...Object.fromEntries(Object.values(options).map((x) => [x.list, x.items])),
      speakers: speakers.map((who) => ({ fields: { label: speakerLabel(who), who }, state: { unheard: !heard.has(who) } })),
      ...(o.controls ? { keys: keyItems(), buttons: padItems() } : {}),
    },
  });
  const root = view.el;
  listed = JSON.stringify([s.keys, s.pad, s.padStyle]);

  /** スライダー要素を初期化する（`outputs` は現在値テキストを表示する要素群）。 */
  const bindSlider = (input: HTMLElement, spec: SliderSpec, outputs: readonly HTMLElement[]) => {
    const part = uiSlider(input, {
      ...spec.range,
      value: spec.get(),
      ...(spec.label && !input.hasAttribute("aria-label") ? { label: spec.label } : {}),
      onChange: (v) => {
        spec.put(v);
        for (const out of outputs) out.textContent = spec.show?.(spec.get()) ?? "";
      },
    });
    // ユーザーがスライダー操作を確定したときのみ（初期同期や外部反映を除く）試聴サンプル等を鳴らす
    if (spec.commit) input.addEventListener("change", () => spec.commit!());
    const sync = () => {
      part.set(spec.get());
      for (const out of outputs) out.textContent = spec.show?.(spec.get()) ?? "";
    };
    syncs.push(sync);
    sync();
  };
  const bindChoice = (spec: ValueSpec, items: readonly { el: HTMLElement; value: Value }[]) => {
    for (const it of items) if (it.el instanceof HTMLButtonElement && !it.el.hasAttribute("type")) it.el.type = "button";
    const c = uiChoice(items, { value: spec.get(), onChange: (v) => spec.put(v) });
    syncs.push(() => c.set(spec.get()));
  };

  // 各設定行を走査し、無効な項目は削除、有効な項目はコントロールと設定値をバインドする
  for (const row of [...root.querySelectorAll<HTMLElement>("[data-setting]")]) {
    const key = row.dataset.setting!;
    if (unavailable.has(key)) {
      row.remove();
      continue;
    }
    const input = row.querySelector<HTMLElement>("input");
    const custom = key.startsWith("custom.") ? key.slice(7) : null;
    const slider =
      sliders[key] ??
      (custom !== null && input instanceof HTMLInputElement
        ? {
            range: { min: Number(input.getAttribute("min") ?? 0), max: Number(input.getAttribute("max") ?? 100), step: Number(input.getAttribute("step") ?? 1) },
            get: () => Number(s.custom[custom] ?? input.getAttribute("min") ?? 0),
            put: (v: number) => set({ custom: { ...s.custom, [custom]: v } }),
          }
        : undefined);
    if (slider && input) bindSlider(input, slider, [...root.querySelectorAll<HTMLElement>(`[data-field="${key}"]`)]);
    // 同一行内にスライダーと選択肢／トグルの両方を併置できる
    const spec = valueOf(key);
    if (!spec) {
      if (import.meta.hot) console.warn(`コンフィグのテンプレートの data-setting="${key}" は、設定の名前ではありません`);
      continue;
    }
    const picks = [...row.querySelectorAll<HTMLElement>("[data-value]")].map((e) => ({ el: e, value: spec.parse(e.dataset.value!) }));
    const opt = options[key];
    if (opt) view.items(opt.list).forEach((e, i) => picks.push({ el: e, value: opt.values[i]! }));
    if (picks.length > 0) bindChoice(spec, picks);
    const flip = row.querySelector<HTMLElement>("[data-toggle]");
    if (flip) {
      if (flip instanceof HTMLButtonElement && !flip.hasAttribute("type")) flip.type = "button";
      const t = uiToggle(flip, { value: spec.get() === true, onChange: (v) => spec.put(v) });
      syncs.push(() => t.set(spec.get() === true));
    }
  }
  // キャラクター別ボイス音量スライダーのバインド
  view.items("speakers").forEach((row, i) => {
    const who = speakers[i]!;
    const input = row.querySelector<HTMLElement>("input");
    if (!input) return;
    bindSlider(input, { range: SETTING_RANGES.voice, get: () => s.speakerVoice[who] ?? 100, put: (v) => set({ speakerVoice: { ...s.speakerVoice, [who]: v } }), show: String, label: speakerLabel(who) }, [...row.querySelectorAll<HTMLElement>('[data-field="volume"]')]);
  });

  // タブ切り替え: 選択された `data-page` に一致するペインのみ表示する
  const tabs = [...root.querySelectorAll<HTMLElement>("[data-role=page][data-page]")];
  const panes = [...root.querySelectorAll<HTMLElement>("[data-page]:not([data-role])")];
  function showTab(id: string): void {
    lastTab = id;
    for (const p of panes) p.hidden = !p.dataset.page!.split(/\s+/).includes(id);
    for (const t of tabs) {
      t.setAttribute("aria-pressed", String(t.dataset.page === id));
      t.toggleAttribute("data-lm-current", t.dataset.page === id);
    }
    stopWaiting();
  }
  const names = tabs.map((t) => t.dataset.page!);
  if (names.length > 0) showTab(names.includes(lastTab) ? lastTab : names[0]!);

  const sample = root.querySelector<HTMLElement>('[data-field="preview"]');
  function refresh(): void {
    syncing = true;
    try {
      for (const sync of syncs) sync();
    } finally {
      syncing = false;
    }
    if (JSON.stringify([s.keys, s.pad, s.padStyle]) !== listed) relist();
    // プレビュー文に選択中のフォントを適用する（文字サイズは本文と共通の `--text-scale` が反映される）
    if (sample) sample.style.fontFamily = fontFamilyOf(s.font, o.fontFamilies ?? []) ?? "";
  }

  // テキスト速度プレビュー: 現在の文字速度で 1 文字ずつ表示し、オート待機時間経過後にループ再生する
  let timer: ReturnType<typeof setTimeout> | undefined;
  function restartPreview(): void {
    refresh();
    clearTimeout(timer);
    if (!sample || (!root.isConnected && sample.childElementCount > 0)) return;
    const chars = [...C.previewText];
    sample.replaceChildren(
      ...chars.map((ch, i) => {
        const span = el("span", "ch", ch);
        if (s.textSpeed === 0) span.classList.add("shown");
        else span.style.animationDelay = `${i * s.textSpeed}ms`;
        return span;
      }),
    );
    timer = setTimeout(
      () => {
        if (root.isConnected) restartPreview();
      },
      chars.length * s.textSpeed + autoDelay(s, chars.length),
    );
  }
  restartPreview();
  // 外部での設定変更（`M` キーミュートやゲームパッド操作等）を開いている設定画面へ反映する
  const unsubscribe = o.subscribe?.((next) => {
    s = { ...next };
    refresh();
  });
  return {
    el: root,
    dispose() {
      unsubscribe?.();
      clearTimeout(timer);
      waiting?.stop();
      waiting = null;
      view.dispose();
    },
  };
}
