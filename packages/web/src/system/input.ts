import { focusables, GamepadInput, navigate, navigateAmong, PLAY_NAV, type Direction, type PadButton } from "./navigation.ts";
import "./input.css";

/**
 * システム画面の実装方式に依存しない共通プレイヤー入力ハンドラ（タッチ長押し・スワイプ、ゲームパッド、矢印キーフォーカス移動、
 * タッチ端末用メニューボタン、横長プロジェクトの縦持ち回転案内）。
 * 各操作に対応する具体的な処理（メニュー開閉、バックログ表示など）は controls コールバック経由で受け取り、未指定の操作は無視する。
 * 標準システム画面のほか、プラグインでシステム画面を差し替えたプロジェクトからも bindPlayerInput() で同じ操作系を利用できる。
 *
 * | アクション | タッチ操作 | ゲームパッド |
 * |---|---|---|
 * | menu | 長押し / メニューボタン | START / B（本編中および選択肢表示中） |
 * | back（最前面画面を閉じる） | — | B |
 * | backlog | 下スワイプ | Y（本編中および選択肢表示中） |
 * | setHidden(true / false) | 上スワイプ（非表示）/ 非表示中の長押し（再表示） | X（トグル）/ B（再表示） |
 * | config | — | SELECT |
 * | rollback / rollforward | 右スワイプ / 左スワイプ（swipeSide 有効時、画面端開始を除く） | LB / LT |
 * | skipHeld | — | RB 押下中 |
 * | auto / skip（トグル） | — | RT / L3 |
 * | mute（ミュート切り替え） | — | R3 |
 * | quickSave / quickLoad | — | 十字キー右 / 左（本編中でフォーカス対象ボタンが無いとき） |
 * | advance | タップ（DomHost 側で処理） | A（フォーカス中のボタンが無いとき） |
 *
 * - 矢印キーおよび十字キー（左スティック）は navRoot 内のフォーカス可能要素を方向ベースで移動し、A / Enter で決定する。
 * - navRoot が無い本編プレイ中はステージ内の PLAY_NAV（[data-lm-play-nav]。常駐 HUD ボタン等）を対象とし、十字キー左右はフォーカス中のみ移動（未フォーカス時は Qセーブ / Qロード）、B でフォーカス解除する。
 * - ゲーム操作に割り当て済みの矢印キー（reserved）はフォーカス移動より優先してゲーム操作側へ委譲する。
 * - 右スティックは navRoot 内のスクロール可能コンテナをスクロールする。
 * - ゲームパッド入力時はフォーカス要素（無ければ navRoot）へ先にカスタムイベント lm-pad（detail.button）および lm-stick（detail.x / y / dt）を送出し、preventDefault された場合は標準処理をスキップする（CG ビューア等の独自操作用）。
 * - 独自の keydown ハンドラを持つシステム画面では、矢印キーを先に処理できるよう自前のリスナー登録より前に bindPlayerInput() を呼ぶこと。
 */
export interface PlayerControls {
  /** ゲーム本編の通常進行中かどうか（モーダル画面・選択肢・確認パネルがいずれも出ていない状態）。長押し・上下スワイプ・パッド X はこの状態でのみ有効。 */
  playing(): boolean;
  /** 矢印キーによるフォーカス移動の前に評価するカスタムキーハンドラ（開いているカスタム画面が独自処理する場合用）。消費したら true。 */
  key?(e: KeyboardEvent): boolean;
  /** 矢印キー・十字キーによるフォーカス移動のルート要素（最前面モーダル画面・タイトル画面・選択肢コンテナ等）。無ければ null。 */
  navRoot(): HTMLElement | null;
  /** 本編プレイ中にゲーム操作へ割り当て済みのキーか判定する（true の場合、その矢印キーを常駐ボタンのフォーカス移動に使わない）。 */
  reserved?(key: string): boolean;
  /** 現在開いている最前面画面の識別名（"menu" や "backlog" の場合はパッドの START / Y 再押下で閉じる）。無ければ null。 */
  screen?(): string | null;
  /**
   * メニュー併用可能なゲーム内対話画面（調査画面、マップ、文字入力パネル等）のみが表示されており、
   * パッドの START / Y / SELECT で上からメニュー・バックログ・設定画面を開ける状態かどうか。
   */
  overScreen?(): boolean;
  /** メッセージウィンドウを非表示中かどうか。 */
  hidden?(): boolean;
  /** 選択肢を表示中かどうか（左右スワイプによるロールバックや、パッドの START / Y / B によるメニュー・バックログ表示は選択肢表示中も有効）。 */
  choosing?(): boolean;
  /** ゲーム本編の進行アクション（パッド A 用。オート・スキップ解除やウィンドウ復帰の挙動はシステム画面側で制御する）。 */
  advance?(): void;
  /** 最前面のモーダル画面を閉じる。閉じた場合は true を返す。 */
  back?(): boolean;
  menu?(): void;
  backlog?(): void;
  setHidden?(hidden: boolean): void;
  config?(): void;
  /** 1ステップ前へロールバック／ロールフォワードする。 */
  rollback?(): void;
  rollforward?(): void;
  /** ボタン押下中のみスキップを有効にする。 */
  skipHeld?(held: boolean): void;
  /** ミュート状態を切り替える（パッド R3）。 */
  mute?(): void;
  /** オートモード・スキップモードを切り替える（パッド RT / L3）。 */
  auto?(): void;
  skip?(): void;
  /** クイックセーブ・クイックロードを実行する（本編プレイ中の十字キー右 / 左）。 */
  quickSave?(): void;
  quickLoad?(): void;
}

export interface PlayerInputOptions {
  /** ゲームステージのルート要素（DomHost.stage）。 */
  stage: HTMLElement;
  controls: PlayerControls;
  /** 長押し・スワイプ判定の対象外とする要素か判定する（システム UI ボタン上など）。 */
  ignore?(target: Node): boolean;
  /** タッチジェスチャー操作を有効にするか（既定値: true）。 */
  touch?: boolean;
  /** 左右スワイプによる rollback / rollforward（右スワイプで戻る、左スワイプで進む）を有効にするか（既定値: true）。 */
  swipeSide?: boolean | (() => boolean);
  /** ゲームパッド入力を有効にするか（既定値: true）。 */
  gamepad?: boolean;
  /** 矢印キーによるフォーカス移動を有効にするか（既定値: true）。 */
  arrows?: boolean;
  /** タッチ端末用の右上メニューボタン設定（parent 内に追加し、押下時に controls.menu を呼ぶ。省略時は非表示）。 */
  touchMenu?: { parent: HTMLElement; label: string };
  /**
   * 横長プロジェクトを縦持ちした際の回転案内設定（ステージ外に追加。省略時は非表示）。
   * 縦持ち時に収まるステージ幅が ROTATE_FIT_WIDTH 未満の小画面では全画面オーバーレイを表示して onCover(true) を通知し、
   * ROTATE_FIT_WIDTH 以上の大画面（タブレット等）では上部バナーのみ表示して keep ボタン（「このまま遊ぶ」）で閉じられるようにする。
   */
  rotateHint?: { enabled?(): boolean; text: string; keep?: string; onCover?(covering: boolean): void };
  /** 非標準マッピング（mapping !== "standard"）のゲームパッドが初回検出された際の通知コールバック。 */
  onNonstandardPad?(id: string): void;
}

export interface PlayerInput {
  /** タッチ用メニューボタンの表示・非表示を切り替える（タッチ非対応環境では CSS により常時非表示）。 */
  setMenuButtonVisible(visible: boolean): void;
  /** 言語切り替え時にメニューボタンおよび回転案内オーバーレイのラベル文字列を更新する。 */
  relabel(o: { menu?: string; rotate?: string; rotateKeep?: string }): void;
  /** キーボード・ゲームパッド操作時のフォーカス表示モードを解除する（マウス移動時に自動解除される）。 */
  clearNavigation(): void;
  /** ゲームパッドのボタン割り当てマップを更新する（物理ボタン → 論理ボタン。設定画面の「操作」用）。 */
  setPadMap(map: Readonly<Record<string, string>>): void;
  /** 次に押されたゲームパッドの物理ボタン（リマップ前）を1回だけキャプチャする（設定画面のボタン割り当て用。null で解除）。 */
  capturePad(take: ((button: PadButton) => void) | null): void;
}

/** 長押し判定時間（ms）、タップ許容移動量（px）、スワイプ判定の最大時間（ms）と最小距離（px）。 */
const LONG_PRESS = 550;
const TOUCH_SLOP = 12;
const SWIPE_TIME = 600;
const SWIPE_DISTANCE = 60;
/** 左右スワイプを無視する画面端の除外幅（px。iOS Safari 等の画面端エッジスワイプによるブラウザ履歴戻るとの競合回避）。 */
const SWIPE_EDGE = 24;
/** 縦持ち時にステージが収まる幅がこの値（CSS px）以上であれば、全画面ブロックではなくバナー通知のみにする閾値（タブレット等）。 */
export const ROTATE_FIT_WIDTH = 560;
/** KeyboardEvent.key の矢印キー名と移動方向の対応マップ。 */
const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** 仮想ゲームパッド入力を受け取る登録済みリスナー集合（bindPlayerInput が登録）。 */
const virtualPads = new Set<(button: PadButton, pressed: boolean) => void>();

/**
 * ゲームパッドボタンの押下・解放イベントを外部から注入する。
 * Gamepad API を経由しない入力（Steam Input のデジタルアクション等）を標準ゲームパッド操作と同一のパイプラインで処理する。
 */
export function pressPadButton(button: PadButton, pressed: boolean): void {
  for (const pad of virtualPads) pad(button, pressed);
}

export function bindPlayerInput(o: PlayerInputOptions): PlayerInput {
  const c = o.controls;
  let padMap: Record<string, string> = {};
  let padCapture: ((button: PadButton) => void) | null = null;
  const stage = o.stage;
  const setNavigating = (on: boolean) => stage.classList.toggle("lm-nav", on);
  /** 本編プレイ中にフォーカス移動可能なステージ上の常駐要素一覧（PLAY_NAV 配下の可視ボタン等。本編外では空配列）。 */
  const playItems = (): HTMLElement[] => (c.playing() ? [...stage.querySelectorAll<HTMLElement>(PLAY_NAV)].flatMap((r) => focusables(r)) : []);
  /** 本編プレイ中に現在フォーカスされている PLAY_NAV 配下の要素（無ければ null）。 */
  const playFocused = (): HTMLElement | null => {
    const a = document.activeElement;
    return a instanceof HTMLElement && stage.contains(a) && a.closest(PLAY_NAV) && c.navRoot() === null ? a : null;
  };
  const nav = (dir: Direction, pad = false): boolean => {
    const root = c.navRoot();
    if (!root) {
      // 本編プレイ中は常駐ナビゲーション要素を対象にする。パッド十字キーの左右は既にフォーカス中のみ移動し、未フォーカス時は Qセーブ / Qロードに回す
      const items = playItems();
      if (items.length === 0 || (pad && (dir === "left" || dir === "right") && !playFocused())) return false;
      setNavigating(true);
      return navigateAmong(items, dir);
    }
    setNavigating(true);
    // フォーカス可能要素を持たないモーダル画面（CG フルスクリーンビューア等）では false を返して画面側のキー処理に委ねる
    if (focusables(root).length === 0) return false;
    navigate(root, dir);
    return true;
  };
  /** フォーカス中の要素（無ければ navRoot）へゲームパッド用カスタムイベントを送出し、preventDefault されたら true を返す。 */
  const notify = (type: "lm-pad" | "lm-stick", detail: Record<string, unknown>): boolean => {
    const root = c.navRoot();
    if (!root) return false;
    const active = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : root;
    return !active.dispatchEvent(new CustomEvent(type, { bubbles: true, cancelable: true, detail }));
  };
  /** 右スティック入力で開いているモーダル画面内のスクロールコンテナをスクロールする。 */
  const scrollScreen = (x: number, y: number, dt: number) => {
    const root = c.navRoot();
    if (!root || notify("lm-stick", { x, y, dt })) return;
    const scrolls = (el: Element) => {
      const s = getComputedStyle(el);
      return (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1) || (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1);
    };
    let target: Element | null = null;
    for (let n: Element | null = document.activeElement; n && root.contains(n); n = n.parentElement) {
      if (scrolls(n)) {
        target = n;
        break;
      }
    }
    target ??= [root, ...root.querySelectorAll("*")].find((el) => !el.closest("[inert], [hidden]") && scrolls(el)) ?? null;
    if (!target) return;
    const speed = 1.2 * dt;
    target.scrollBy({ left: x * speed, top: y * speed });
  };
  stage.addEventListener("pointermove", () => setNavigating(false));
  /** 左右スワイプが現在有効かどうかを評価する。 */
  const side = () => (typeof o.swipeSide === "function" ? o.swipeSide() : o.swipeSide !== false);

  // ---- タッチ端末用メニューボタンと縦持ち回転案内 ----
  let menuButton: HTMLButtonElement | null = null;
  if (o.touchMenu) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "lm-touch-menu";
    b.textContent = o.touchMenu.label;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      c.menu?.();
    });
    o.touchMenu.parent.append(b);
    menuButton = b;
  }
  let rotate: HTMLElement | null = null;
  let rotateText: HTMLElement | null = null;
  let rotateKeep: HTMLButtonElement | null = null;
  if (o.rotateHint) {
    const hint = o.rotateHint;
    rotate = document.createElement("div");
    rotate.className = "lm-rotate";
    rotate.setAttribute("role", "status");
    rotateText = document.createElement("span");
    rotateText.textContent = hint.text;
    rotateKeep = document.createElement("button");
    rotateKeep.type = "button";
    rotateKeep.className = "lm-rotate-keep";
    rotateKeep.textContent = hint.keep ?? "OK";
    rotate.append(rotateText, rotateKeep);
    document.body.append(rotate);
    /** プレイヤーが「このまま遊ぶ」でバナーを閉じたかどうか（同一セッション中は再表示しない）。 */
    let kept = false;
    let covering = false;
    const update = () => {
      const touch = matchMedia("(pointer: coarse)").matches || document.documentElement.classList.contains("lm-emulate-touch");
      const portrait = matchMedia("(orientation: portrait)").matches;
      const on = touch && portrait && hint.enabled?.() !== false;
      // 縦持ち時にアスペクト比を維持して収まるステージ表示幅を算出する
      const aspect = stage.offsetWidth > 0 && stage.offsetHeight > 0 ? stage.offsetWidth / stage.offsetHeight : 16 / 9;
      const fit = Math.min(window.innerWidth, window.innerHeight * aspect);
      const notice = on && fit >= ROTATE_FIT_WIDTH;
      const cover = on && !notice;
      rotate!.classList.toggle("is-cover", cover);
      rotate!.classList.toggle("is-notice", notice && !kept);
      if (cover !== covering) {
        covering = cover;
        hint.onCover?.(cover);
      }
    };
    rotateKeep.addEventListener("click", (e) => {
      e.stopPropagation();
      kept = true;
      update();
    });
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    update();
  }

  // ---- タッチ長押し・スワイプ判定 ----
  /** 直近に長押しでメニューを開いた時刻（直後に発火する Android の擬似 contextmenu イベントを抑止するため）。 */
  let longPressAt = -Infinity;
  if (o.touch !== false) {
    let start: { x: number; y: number; t: number; lastX: number; lastY: number } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let swallowUntil = 0;
    stage.addEventListener(
      "touchstart",
      (e) => {
        const t = e.touches[0];
        // 選択肢表示中は左右スワイプによるロールバック／ロールフォワードのみ受け付ける
        const sideOnly = !c.playing() && side() && c.choosing?.() === true;
        if (!t || e.touches.length > 1 || (!c.playing() && !sideOnly) || o.ignore?.(e.target as Node)) {
          start = null;
          return;
        }
        start = { x: t.clientX, y: t.clientY, t: performance.now(), lastX: t.clientX, lastY: t.clientY };
        clearTimeout(timer);
        if (sideOnly) return;
        timer = setTimeout(() => {
          if (!start || !c.playing()) return;
          start = null;
          // 長押し成立直後に発火する合成 click や Android の contextmenu イベントを一定時間無効化する
          longPressAt = performance.now();
          swallowUntil = longPressAt + 600;
          if (c.hidden?.()) c.setHidden?.(false);
          else c.menu?.();
        }, LONG_PRESS);
      },
      { passive: true },
    );
    // 本編ステージ上のタッチ移動ではブラウザの既定スクロールを抑止する（スクロールに奪われるとスワイプ判定が中断されるため）
    stage.addEventListener(
      "touchmove",
      (e) => {
        const t = e.touches[0];
        if (!start || !t) return;
        // 選択肢表示中は選択肢リストの縦スクロールを妨げないよう preventDefault しない
        if (c.playing()) e.preventDefault();
        start.lastX = t.clientX;
        start.lastY = t.clientY;
        if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > TOUCH_SLOP) clearTimeout(timer);
      },
      { passive: false },
    );
    stage.addEventListener("touchend", () => {
      clearTimeout(timer);
      if (!start) return;
      const from = start;
      const dx = from.lastX - from.x;
      const dy = from.lastY - from.y;
      const quick = performance.now() - from.t < SWIPE_TIME;
      start = null;
      const playing = c.playing();
      if (!quick || (!playing && !c.choosing?.())) return;
      if (Math.abs(dy) >= SWIPE_DISTANCE && Math.abs(dy) >= Math.abs(dx) * 1.5) {
        if (!playing) return;
        if (dy > 0) c.backlog?.();
        else c.setHidden?.(true);
        return;
      }
      // 左右スワイプ: 右スワイプでロールバック、左スワイプでロールフォワード。画面端からの開始は OS のエッジ戻るジェスチャーと競合するため除外する
      if (!side() || Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (from.x < SWIPE_EDGE || from.x > window.innerWidth - SWIPE_EDGE) return;
      if (dx > 0) c.rollback?.();
      else c.rollforward?.();
    });
    stage.addEventListener("touchcancel", () => {
      clearTimeout(timer);
      start = null;
    });
    // 長押し成立直後の click イベントが DomHost のテキスト送りに伝播しないようキャプチャフェーズで遮断する
    stage.addEventListener(
      "click",
      (e) => {
        if (performance.now() > swallowUntil) return;
        swallowUntil = 0;
        e.stopImmediatePropagation();
      },
      true,
    );
    stage.addEventListener(
      "contextmenu",
      (e) => {
        if (performance.now() - longPressAt > 1000) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true,
    );
  }

  // ---- ゲームパッド入力 ----
  if (o.gamepad !== false) {
    const onPad = (button: PadButton, pressed: boolean) => {
      if (button === "rb") {
        c.skipHeld?.(pressed);
        return;
      }
      if (!pressed) return;
      // 開いている画面側がカスタムイベント（lm-pad）を preventDefault して独自処理した場合はここで終了する
      if (notify("lm-pad", { button })) return;
      if (button === "up" || button === "down" || button === "left" || button === "right") {
        // フォーカス移動先が無い本編プレイ中は、十字キー右でクイックセーブ、左でクイックロードを実行する
        if (nav(button, true) || !c.playing()) return;
        if (button === "right") c.quickSave?.();
        else if (button === "left") c.quickLoad?.();
        return;
      }
      const root = c.navRoot();
      // モーダルルート要素自体への初期フォーカスは選択中ボタンとみなさない（click するとモーダル外クリック扱いになるため）
      const focused = document.activeElement instanceof HTMLElement && document.activeElement !== root && root?.contains(document.activeElement) ? document.activeElement : null;
      const screen = c.screen?.() ?? null;
      switch (button) {
        case "a": {
          const picked = focused ?? playFocused();
          if (picked) {
            setNavigating(true);
            picked.click();
          } else if (root) nav("down");
          else c.advance?.();
          return;
        }
        case "b": {
          if (c.back?.()) return;
          // 常駐 HUD ボタンにフォーカスがある場合はフォーカスを解除する
          const picked = playFocused();
          if (picked) {
            picked.blur();
            return;
          }
          if (c.hidden?.()) c.setHidden?.(false);
          else if (c.playing() || c.choosing?.()) c.menu?.();
          return;
        }
        case "x":
          if (c.playing()) c.setHidden?.(!c.hidden?.());
          return;
        case "y":
          if (screen === "backlog") c.back?.();
          else if (c.playing() || c.choosing?.() || c.overScreen?.()) c.backlog?.();
          return;
        case "start":
          if (screen === "menu") c.back?.();
          else if (c.playing() || c.choosing?.() || c.overScreen?.()) c.menu?.();
          return;
        case "select":
          if (!screen || c.overScreen?.()) c.config?.();
          return;
        // ロールバック／ロールフォワードは選択肢表示中も実行可能
        case "lb":
          if (!screen) c.rollback?.();
          return;
        case "lt":
          if (!screen) c.rollforward?.();
          return;
        case "rt":
          if (!screen) c.auto?.();
          return;
        case "l3":
          if (!screen) c.skip?.();
          return;
        case "r3":
          c.mute?.();
          return;
      }
    };
    // 物理ボタン入力はボタン割り当てマップを通して論理ボタンへ変換する（ボタン割り当てキャプチャ中は変換前の物理ボタンをそのまま渡す）
    new GamepadInput(
      (button, pressed) => {
        if (padCapture) {
          if (pressed) {
            const take = padCapture;
            padCapture = null;
            take(button);
          }
          return;
        }
        onPad((padMap[button] as PadButton | undefined) ?? button, pressed);
      },
      {
        onStick: (x, y, dt) => {
          if (!padCapture) scrollScreen(x, y, dt);
        },
        ...(o.onNonstandardPad ? { onNonstandard: o.onNonstandardPad } : {}),
      },
    );
    // ストア側のコントローラー入力（Steam Input 等）は既に論理アクション解決済みのためリマップせず直接処理する
    virtualPads.add(onPad);
  }

  // ---- 矢印キーによるフォーカス移動 ----
  if (o.arrows !== false) {
    window.addEventListener(
      "keydown",
      (e) => {
        const arrow = ARROWS[e.key];
        if (!arrow || e.altKey || e.metaKey || e.ctrlKey) return;
        if (c.key?.(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        const active = document.activeElement;
        // テキスト入力欄でのカーソル移動や range スライダーでの値増減（左右キー）はブラウザ標準の動作に委ねる
        if (((active instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit"].includes(active.type)) || active instanceof HTMLTextAreaElement) && (arrow === "left" || arrow === "right")) {
          if (active instanceof HTMLInputElement && active.type === "range") setNavigating(true);
          return;
        }
        // 本編プレイ中にゲームアクションへ割り当てられている矢印キーは、常駐ボタンのフォーカス移動ではなくゲームアクション側へ委ねる
        if (!c.navRoot() && c.reserved?.(e.key)) return;
        if (nav(arrow)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      true,
    );
  }

  return {
    setMenuButtonVisible(visible) {
      if (menuButton) menuButton.hidden = !visible;
    },
    relabel(l) {
      if (menuButton && l.menu !== undefined) menuButton.textContent = l.menu;
      if (rotateText && l.rotate !== undefined) rotateText.textContent = l.rotate;
      if (rotateKeep && l.rotateKeep !== undefined) rotateKeep.textContent = l.rotateKeep;
    },
    clearNavigation() {
      setNavigating(false);
    },
    setPadMap(map) {
      padMap = { ...map };
    },
    capturePad(take) {
      padCapture = take;
    },
  };
}
