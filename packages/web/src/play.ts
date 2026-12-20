import type { StageState, Value } from "@liminalia/runtime";
import type { DomHost, RenderContext } from "./dom-host.ts";
import { SYSTEM_REQUESTS, type SystemRequest } from "./plugin.ts";
import { fullscreen } from "./system/fullscreen.ts";
import { argFilter, stageSound } from "./audio.ts";
import { TEXT } from "./system/strings.ts";
import { pushBackHandler } from "./back.ts";
import { canQuitApp, openExternal, quitApp } from "./native.ts";
import type { InputOffer } from "./input-offer.ts";

/**
 * プレイヤー制御に関わる組み込みコマンドの描画実装（システム画面要求、音声の一時停止・音量制御、テキスト入力、確認ダイアログ、@peek）。
 * システム画面への要求はまず SystemController.request に委譲し、未処理の場合のみ最小限のフォールバック動作を実行する。
 */

const num = (v: Value | undefined, d = 0) => (typeof v === "number" ? v : d);
const str = (v: Value | undefined, d = "") => (typeof v === "string" ? v : d);
const channel = (v: Value | undefined) => (v === undefined ? undefined : String(v));
const isRequest = (name: string): name is SystemRequest["name"] => (SYSTEM_REQUESTS as readonly string[]).includes(name);

export async function renderPlay(host: DomHost, ctx: RenderContext, name: string, a: Record<string, Value>, wait: boolean, stage: StageState): Promise<Value | void> {
  if (isRequest(name)) return request(host, ctx, { name, args: a });
  const t = (ms: number) => ctx.time(ms);
  switch (name) {
    case "pause-bgm": {
      ctx.audio.pauseBgm();
      // 一時停止位置（秒）を返して StageState に記録する（セーブデータに保存され、ロード後の @resume-bgm で途中から再開する）
      const at = ctx.audio.pausedBgmAt;
      return at === null ? null : Math.round(at * 1000) / 1000;
    }
    case "resume-bgm": {
      const at = stage.bgm?.pausedAt;
      // セーブデータのロード後などメモリ上に一時停止中の音源がない場合は、記録された再生位置（pausedAt）から新規再生する
      if (!ctx.audio.resumeBgm() && stage.bgm) void ctx.audio.playBgm(stage.bgm.file, stage.bgm.volume, stage.bgm.loop, 0, { ...stageSound(stage.bgm), ...(typeof at === "number" && at > 0 ? { offset: at } : {}) });
      return;
    }
    case "pause-se":
      ctx.audio.pauseSe(channel(a.channel));
      return;
    case "resume-se": {
      const resumed = ctx.audio.resumeSe(channel(a.channel));
      // セーブデータのロード後はメモリ上に一時停止中の効果音がないため、ループ効果音を先頭から再生し直す。
      for (const [c, se] of Object.entries(stage.loopingSe)) {
        if (!resumed.includes(c) && (a.channel === undefined || String(a.channel) === c)) void ctx.audio.playSe(c, se.file, se.volume, true, 0, stageSound(se));
      }
      return;
    }
    case "bgm-volume":
      ctx.audio.setBgmVolume(num(a.volume, 100), t(num(a.time)));
      return;
    case "se-volume":
      ctx.audio.setSeVolume(channel(a.channel), num(a.volume, 100), t(num(a.time)));
      return;
    case "wait-bgm":
      if (wait && !ctx.skipping) await ctx.audio.waitBgm();
      return;
    case "wait-se":
      if (wait && !ctx.skipping) await ctx.audio.waitSe(channel(a.channel));
      return;
    case "voice":
      // インライン @voice の即時再生（ページ外の @voice はランタイム側で次ページの VoiceCue に束ねられる）
      host.playVoice(str(a.folder, "voice"), str(a.file), num(a.volume, 100), typeof a.caption === "string" && a.caption !== "" ? a.caption : undefined, {
        ...(typeof a.channel === "number" ? { channel: a.channel } : {}),
        ...(typeof a.who === "string" && a.who !== "" ? { who: a.who } : {}),
        // コマンド個別のフィルタ指定または @voice-filter の継続指定を適用
        filter: argFilter(a),
      });
      return;
    case "voice-filter":
      ctx.audio.setVoiceFilter(argFilter(a), t(num(a.time)), typeof a.who === "string" && a.who !== "" ? a.who : undefined);
      return;
    case "stop-voice":
      ctx.audio.stopVoice(t(num(a.time)));
      return;
    case "wait-voice":
      if (wait && !ctx.skipping) await ctx.audio.waitVoice();
      return;
    case "text-input":
      return textInput(ctx, a);
    case "item-select":
      return host.pickItem ? host.pickItem(typeof a.title === "string" ? a.title : undefined) : null;
    case "item-add":
      if (a.notify !== false) host.onItemAdded?.(str(a.item));
      return;
    case "dialog":
      return dialog(ctx, a);
    case "peek":
      return peek(ctx, stage);
    default:
      return;
  }
}

/** ロード時に継続中の UI 状態（メニューボタン表示やショートカット有効状態）をシステム画面へ再同期し、開いていた入力パネルを破棄する。 */
export async function restorePlay(host: DomHost, ctx: RenderContext, stage: StageState): Promise<void> {
  // ロード・バックステップ前に開いていた旧セッションの入力パネルを閉じる（新セッションのコマンド実行で必要なら再表示される）
  for (const close of [...openPanels]) close();
  const ui = stage.ui ?? { menuButton: true, shortcuts: true, backlog: true };
  await request(host, ctx, { name: "menu-button", args: { mode: ui.menuButton ? "show" : "hide" } });
  await request(host, ctx, { name: "shortcuts", args: { mode: ui.shortcuts ? "on" : "off" } });
  await request(host, ctx, { name: "backlog", args: { mode: ui.backlog ? "on" : "off" } });
}

async function request(host: DomHost, ctx: RenderContext, req: SystemRequest): Promise<void> {
  if (await host.systemRequest?.(req)) return;
  const a = req.args;
  switch (req.name) {
    case "auto":
      host.auto = a.mode === "start";
      return;
    case "skip":
      host.skipping = a.mode === "start";
      return;
    case "shortcuts":
      host.shortcuts = a.mode === "on";
      return;
    case "config":
      if (a["bgm-volume"] !== undefined) ctx.audio.setMasterVolume("bgm", num(a["bgm-volume"]));
      if (a["se-volume"] !== undefined) ctx.audio.setMasterVolume("sound", num(a["se-volume"]));
      if (a["voice-volume"] !== undefined) ctx.audio.setMasterVolume("voice", num(a["voice-volume"]));
      if (a["text-speed"] !== undefined) host.setDefaultTextSpeed(num(a["text-speed"]));
      if (a["auto-wait"] !== undefined) host.autoWait = num(a["auto-wait"]);
      return;
    case "fullscreen":
      // プロジェクト設定で全画面切替が無効（ui.screen.fullscreen: false）な場合は何もしない
      if (!fullscreen.allowed()) return;
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      else await document.documentElement.requestFullscreen().catch(() => undefined);
      return;
    case "quit":
      // カスタムシステム画面等で未処理の場合のフォールバック終了処理。終了不可環境（iOS アプリや Web ブラウザ）では案内ダイアログを表示する
      if (!canQuitApp()) await dialog(ctx, { text: TEXT.quitUnavailable });
      else if (a.ask === false || (await dialog(ctx, { text: TEXT.confirm.exit, type: "confirm" })) === true) quitApp();
      return;
    case "window-title":
      document.title = str(a.title);
      return;
    case "presence":
      window.liminaliaDesktop?.presence?.(str(a.text));
      return;
    case "open-url":
      openExternal(str(a.url));
      return;
    case "check-update": {
      if (typeof __LIMINALIA_BROWSER_ONLY__ !== "undefined" && __LIMINALIA_BROWSER_ONLY__) return;
      // システム画面側でアップデート確認を処理しない場合はゲーム内の確認ダイアログで実行する
      const update = window.liminaliaDesktop?.update;
      if (update) {
        const { runUpdate } = await import("./system/update.ts");
        await runUpdate(update, { ask: async (m) => (await dialog(ctx, { text: m, type: "confirm" })) === true, toast: (m) => console.info(m), language: document.documentElement.lang || "ja" }, true);
      }
      return;
    }
    case "menu-button":
    case "backlog":
    case "backlog-add":
    case "replay-end":
    case "achieve":
      // システム画面が存在しない構成ではメニューボタン・バックログ・回想・実績通知 UI も存在しないため何もしない。
      return;
    default:
      console.info(`@${req.name} はシステム画面が扱っていないため、何もしませんでした`);
  }
}

// ---- テキスト入力・確認ダイアログパネル ----

/** 現在開いているモーダル入力パネルの破棄関数集合（ロード時に旧プレイのパネルを null 解決で強制クローズする）。 */
const openPanels = new Set<() => void>();

/** パネル内で消費し背面のページ送りへ伝播させないキー集合（クイックセーブ・バックログ・コンフィグ等のショートカットはシステム画面へ通す）。 */
const PANEL_KEYS: ReadonlySet<string> = new Set(["Enter", " ", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Backspace", "Delete"]);

/**
 * モーダルパネルを overlay レイヤーに表示し、選択結果で解決する。入力・移動キーはパネル内で消費して背面のページ送りを防ぎつつ、
 * その他のショートカットキーはシステム画面へ通してメニュー・セーブ・バックログ・コンフィグを開けるようにする。
 * 戻る操作（Escape、Android 戻る、ブラウザ戻る）は cancel ハンドラへ渡し（未指定時はシステムメニューを開く）、
 * build が返した InputOffer はパネル表示中 RenderContext.offer に公開して自動録画（lim shot --video）に対応する。
 * bare=true の場合は標準の枠（.lm-panel-box）を作らず .lm-panel ルートを直接 build に渡す（WebPlugin.screens.dialog 用）。
 */
function panel(ctx: RenderContext, build: (box: HTMLDivElement, done: (v: Value) => void) => InputOffer | void, cancel?: (done: (v: Value) => void) => void, bare = false): Promise<Value> {
  return new Promise((resolve) => {
    const root = document.createElement("div");
    root.className = bare ? "lm-panel lm-panel-custom" : "lm-panel";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    // カスタムダイアログ（WebPlugin.screens.dialog）では標準の .lm-panel-box を省略してバックドロップ直下にマウントする
    const box = bare ? root : document.createElement("div");
    if (!bare) {
      box.className = "lm-panel-box";
      root.append(box);
    }
    let release = () => {
      // 戻るハンドラ登録前にクローズされた場合は解除処理不要
    };
    // タッチ端末ではソフトウェアキーボードに隠れないよう visualViewport の可視領域に合わせてパネル位置を調整する
    const unfit = typeof matchMedia === "function" && matchMedia("(any-pointer: coarse)").matches ? fitToKeyboard(root) : () => undefined;
    let withdraw = () => {
      // InputOffer 登録前にクローズされた場合は解除処理不要
    };
    let closed = false;
    const done = (v: Value) => {
      if (closed) return;
      closed = true;
      openPanels.delete(discard);
      release();
      withdraw();
      unfit();
      root.remove();
      resolve(v);
    };
    const discard = () => done(null);
    openPanels.add(discard);
    // パネルより前面にシステム画面（メニュー、セーブ、バックログ等）が開いている間はキー・戻る操作をシステム画面側に委ねる
    const covered = () => !!ctx.system?.status?.screen;
    const back = () => {
      if (covered()) return false;
      if (cancel) cancel(done);
      else void ctx.system?.perform("menu");
      return true;
    };
    release = pushBackHandler(back);
    root.addEventListener("click", (e) => e.stopPropagation());
    root.addEventListener("keydown", (e) => {
      if (covered()) return;
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        back();
      }
      const t = e.target;
      const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
      if (typing || e.isComposing || PANEL_KEYS.has(e.key)) e.stopPropagation();
    });
    const offer = build(box, done);
    if (offer && !closed) withdraw = ctx.offer?.(offer) ?? withdraw;
    ctx.layers.overlay.append(root);
    (box.querySelector("input") ?? box.querySelector("button"))?.focus();
  });
}

/**
 * ソフトウェアキーボードを除いた可視領域（visualViewport）の上部・高さをステージ論理 px に換算して CSS 変数（--lm-visible-top / --lm-visible-height）に反映する。
 * 戻り値の関数でリスナーを解除する。
 */
function fitToKeyboard(root: HTMLElement): () => void {
  root.classList.add("lm-panel-touch");
  const vv = window.visualViewport;
  if (!vv) return () => undefined;
  const update = () => {
    const stage = root.parentElement;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const k = r.height / (stage.offsetHeight || 1) || 1;
    const top = Math.max(0, (vv.offsetTop - r.top) / k);
    const height = Math.max(0, Math.min(stage.offsetHeight - top, vv.height / k));
    root.style.setProperty("--lm-visible-top", `${top}px`);
    root.style.setProperty("--lm-visible-height", `${height}px`);
  };
  requestAnimationFrame(update);
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  return () => {
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
  };
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function field(a: Record<string, Value>): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.value = str(a.initial);
  input.placeholder = str(a.placeholder);
  if (typeof a.max === "number") input.maxLength = a.max;
  return input;
}

/** テキスト入力モード（@text-input mode=）を input 要素に適用する（number は数値キーボード＋数字限定、password は伏せ字入力）。 */
function applyMode(input: HTMLInputElement, mode: string): void {
  if (mode === "password") input.type = "password";
  if (mode === "number") {
    input.inputMode = "numeric";
    input.autocomplete = "off";
    // 全角数字は半角へ正規化し、数字以外の文字を除去する
    input.addEventListener("input", () => {
      const v = input.value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^0-9]/g, "");
      if (v !== input.value) input.value = v;
    });
  }
}

/** 入力検証用の正規表現（@text-input pattern=、全体一致）を生成する。不正な正規表現または未指定時は null（制限なし）。 */
function patternOf(a: Record<string, Value>): RegExp | null {
  if (typeof a.pattern !== "string" || a.pattern === "") return null;
  try {
    return new RegExp(`^(?:${a.pattern})$`, "u");
  } catch {
    console.warn(`@text-input の pattern を正規表現として読めません: ${a.pattern}`);
    return null;
  }
}

/** ゲームパッドが現在接続されているか判定する（接続時はオンスクリーンキーボードを表示する）。 */
function padConnected(): boolean {
  try {
    return typeof navigator.getGamepads === "function" && [...navigator.getGamepads()].some((p) => !!p);
  } catch {
    return false;
  }
}

/** ゲームパッド操作用オンスクリーンキーボードの文字セット定義（mode="number" 時は数字のみ使用）。 */
const KEYBOARD_SETS: Record<string, string[]> = {
  kana: ["あいうえお", "かきくけこ", "さしすせそ", "たちつてと", "なにぬねの", "はひふへほ", "まみむめも", "やゆよ", "らりるれろ", "わをんー", "ゃゅょっ", "がぎぐげご", "ざじずぜぞ", "だぢづでど", "ばびぶべぼ", "ぱぴぷぺぽ"],
  katakana: ["アイウエオ", "カキクケコ", "サシスセソ", "タチツテト", "ナニヌネノ", "ハヒフヘホ", "マミムメモ", "ヤユヨ", "ラリルレロ", "ワヲンー", "ャュョッ", "ガギグゲゴ", "ザジズゼゾ", "ダヂヅデド", "バビブベボ", "パピプペポ"],
  latin: ["ABCDEFGHIJ", "KLMNOPQRST", "UVWXYZ", "abcdefghij", "klmnopqrst", "uvwxyz", "0123456789", "-.'!? "],
  number: ["123", "456", "789", "0"],
};

/**
 * ゲームパッド操作用のオンスクリーンキーボードを生成する（十字キーで移動し決定ボタンで入力）。
 * 文字種タブ切替（日本語環境では かな / カナ / 英数）と 1 文字削除を備え、変更時に input イベントを発火する。
 */
function padKeyboard(input: HTMLInputElement, mode: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "lm-keyboard";
  const keys = document.createElement("div");
  keys.className = "lm-keyboard-keys";
  const type = (s: string) => {
    if (input.maxLength > 0 && [...input.value].length >= input.maxLength) return;
    input.value += s;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const show = (set: string) => {
    keys.replaceChildren(
      ...KEYBOARD_SETS[set]!.map((row) => {
        const line = document.createElement("div");
        line.className = "lm-keyboard-row";
        for (const ch of [...row]) line.append(button(ch === " " ? TEXT.dialog.space : ch, () => type(ch)));
        return line;
      }),
    );
  };
  const sets = mode === "number" ? ["number"] : (document.documentElement.lang || "ja").startsWith("ja") ? ["kana", "katakana", "latin"] : ["latin"];
  const tools = document.createElement("div");
  tools.className = "lm-keyboard-tools";
  if (sets.length > 1)
    for (const set of sets) {
      const b = button(TEXT.dialog.keyboardSets[set] ?? set, () => {
        for (const x of tools.querySelectorAll("[aria-pressed]")) x.setAttribute("aria-pressed", String(x === b));
        show(set);
      });
      b.setAttribute("aria-pressed", String(set === sets[0]));
      tools.append(b);
    }
  tools.append(
    button(TEXT.dialog.backspace, () => {
      input.value = [...input.value].slice(0, -1).join("");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }),
  );
  show(sets[0]!);
  wrap.append(keys, tools);
  return wrap;
}

/** カスタムダイアログレンダラ（WebPlugin.screens.dialog）を取得する（未設定時は null）。 */
const dialogLook = (ctx: RenderContext) => ctx.host.screens?.dialog ?? null;

/** @text-input の mode パラメータを正規化する（未知の値は "text"）。 */
const inputMode = (a: Record<string, Value>): "text" | "number" | "password" => (a.mode === "number" || a.mode === "password" ? a.mode : "text");

/** カスタムダイアログレンダラに渡す入力欄仕様オブジェクトを構築する。 */
const inputSpec = (a: Record<string, Value>, mode: "text" | "number" | "password") => ({ initial: str(a.initial), placeholder: str(a.placeholder), max: typeof a.max === "number" ? a.max : null, mode, required: a.required === true });

function textInput(ctx: RenderContext, a: Record<string, Value>): Promise<Value> {
  const pattern = patternOf(a);
  // required=true での空欄（空白のみ含む）および pattern 指定時の不一致では確定を許可しない
  const accepts = (v: string) => !((a.required === true && v.trim() === "") || (pattern !== null && !pattern.test(v)));
  const look = dialogLook(ctx);
  if (look) {
    return panel(
      ctx,
      (root, done) => {
        const ok = (v?: string) => {
          const value = typeof v === "string" ? v : str(a.initial);
          if (accepts(value)) done(value);
        };
        root.append(look({ kind: "text", message: str(a.prompt), input: inputSpec(a, inputMode(a)), okLabel: TEXT.dialog.ok, cancelLabel: null, accepts, ok, cancel: () => undefined }));
        // 自動録画（lim shot --video）では初期文字列（initial）のまま確定して進行させる
        return { options: [TEXT.dialog.ok], proceed: 0, choose: () => done(str(a.initial)) };
      },
      undefined,
      true,
    );
  }
  return panel(ctx, (box, done) => {
    const input = field(a);
    const mode = str(a.mode, "text");
    applyMode(input, mode);
    const blocked = () => !accepts(input.value);
    const ok = () => {
      if (!blocked()) done(input.value);
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && ok());
    const buttons = document.createElement("div");
    buttons.className = "lm-panel-buttons";
    const okButton = button(TEXT.dialog.ok, ok);
    const refresh = () => {
      okButton.toggleAttribute("disabled", blocked());
      input.toggleAttribute("aria-invalid", pattern !== null && input.value !== "" && !pattern.test(input.value));
    };
    input.addEventListener("input", refresh);
    refresh();
    buttons.append(okButton);
    if (typeof a.prompt === "string" && a.prompt !== "") {
      const prompt = document.createElement("p");
      prompt.textContent = a.prompt;
      box.append(prompt);
      input.setAttribute("aria-label", a.prompt);
    }
    box.append(input);
    // ゲームパッド接続時はオンスクリーンキーボードを併設する（Steam 純正フローティングキーボードが使えるデスクトップ版を除く）
    if (padConnected() && !window.liminaliaDesktop?.gamepadText) box.append(padKeyboard(input, mode));
    box.append(buttons);
    // Steam Deck / ゲームパッド接続時のデスクトップ版では Steam のオーバーレイキーボードを起動する（入力確定時は即時決定、キャンセル時は入力欄に残す）
    const keyboard = window.liminaliaDesktop?.gamepadText;
    if (keyboard) {
      void keyboard({ description: str(a.prompt, str(a.placeholder)), max: typeof a.max === "number" ? a.max : 64, text: input.value }).then((text) => {
        if (text === null || !input.isConnected) return;
        input.value = text;
        ok();
      });
    }
    // 自動録画（lim shot --video）では初期値のまま確定して進行させる（autoplay と同じくバリデーション未達でも進行を止めない）
    return { options: [okButton.textContent ?? TEXT.dialog.ok], proceed: 0, choose: () => done(input.value) };
  });
}

function dialog(ctx: RenderContext, a: Record<string, Value>): Promise<Value> {
  const type = str(a.type, "alert");
  const look = dialogLook(ctx);
  const cancelled = (done: (v: Value) => void) => done(type === "alert" ? true : type === "input" ? null : false);
  if (look) {
    const kind = type === "confirm" || type === "input" ? type : "alert";
    const okLabel = str(a["ok-label"], TEXT.dialog.ok);
    const cancelLabel = kind === "alert" ? null : str(a["cancel-label"], TEXT.dialog.cancel);
    return panel(
      ctx,
      (root, done) => {
        const ok = (v?: string) => done(kind === "input" ? (typeof v === "string" ? v : str(a.initial)) : true);
        const cancel = () => cancelled(done);
        root.append(look({ kind, message: str(a.text), input: kind === "input" ? inputSpec(a, "text") : null, okLabel, cancelLabel, accepts: () => true, ok, cancel }));
        // 自動録画（lim shot --video）では OK（先頭候補）を選択して進行させる
        return { options: cancelLabel === null ? [okLabel] : [okLabel, cancelLabel], proceed: 0, choose: (i) => (i === 0 ? ok() : cancel()) };
      },
      cancelled,
      true,
    );
  }
  return panel(ctx, (box, done) => {
    const text = document.createElement("p");
    text.textContent = str(a.text);
    box.append(text);
    const input = type === "input" ? field(a) : null;
    if (input) {
      input.addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && done(input.value));
      box.append(input);
    }
    const buttons = document.createElement("div");
    buttons.className = "lm-panel-buttons";
    // ボタンラベル未指定時は現在の表示言語のシステム UI 文言を使用する（翻訳ファイルの ui.dialog.ok / cancel で上書き可能）
    const okButton = button(str(a["ok-label"], TEXT.dialog.ok), () => done(input ? input.value : true));
    buttons.append(okButton);
    if (type !== "alert") buttons.append(button(str(a["cancel-label"], TEXT.dialog.cancel), () => done(input ? null : false)));
    box.append(buttons);
    // 自動録画（lim shot --video）では OK ボタンで進行させる（autoplay と同じ挙動）
    return { buttons: [...buttons.children] as HTMLElement[], proceed: 0 };
  }, cancelled);
}

/** メッセージウィンドウを一時的に非表示にしてクリックを待ち、クリック後に元の表示状態へ戻す（@peek 用、本文テキストは維持）。 */
async function peek(ctx: RenderContext, stage: StageState): Promise<void> {
  ctx.message.root.classList.remove("visible");
  await ctx.waitClick();
  ctx.message.root.classList.toggle("visible", stage.window);
}
