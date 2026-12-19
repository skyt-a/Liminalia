import { playSound } from "../ui-parts.ts";

/**
 * キーボードの矢印キーおよびゲームパッドによる UI フォーカス移動と入力ポーリング。
 * - navigate: 現在のフォーカス要素（document.activeElement）から指定方向で最も近い操作要素へフォーカスを移す
 * - GamepadInput: 標準マッピングのゲームパッドのボタンとスティックを毎フレーム監視し、押下・解放イベントへ変換する
 */

export type Direction = "up" | "down" | "left" | "right";

const FOCUSABLE = "button:not([disabled]):not([hidden]), input:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * 本編プレイ中（モーダル画面も選択肢も出ていない状態）に矢印キーや十字キーでフォーカス移動できるコンテナの属性セレクタ（std の常駐 HUD ルート等）。
 * ステージ内の該当コンテナ配下にある可視ボタン等を移動対象とする（input.ts）。
 */
export const PLAY_NAV = "[data-lm-play-nav]";

/**
 * キーボードショートカットが割り当てられた操作要素の属性セレクタ（data-lm-key に KeyboardEvent.key 名を指定。std の @hud-button key= 等）。
 * 本編プレイ中および選択肢表示中に該当キー押下で発火する（1文字キーは大文字・小文字を区別しない）。
 */
export const KEYED = "[data-lm-key]";

/** 押下されたキー（KeyboardEvent.key）が割り当てキー名と一致するか判定する（単一文字の場合は大文字・小文字を区別しない）。 */
export function keyMatches(assigned: string | undefined, key: string): boolean {
  if (!assigned) return false;
  return assigned.length === 1 && key.length === 1 ? assigned.toLowerCase() === key.toLowerCase() : assigned === key;
}

/** 要素が画面上に表示されており操作可能か判定する（hidden、inert、サイズ 0、visibility: hidden の要素を除外）。 */
export function shown(el: HTMLElement): boolean {
  // hidden または inert 配下の要素（CG フルスクリーンビューア背面のギャラリー一覧など）は対象外とする
  if (el.closest("[hidden], [inert]")) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
}

/** root 配下の現在フォーカス・操作可能な要素一覧を返す。 */
export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(shown);
}

/**
 * root 配下で現在のフォーカス要素から指定方向に最も近い要素へフォーカスを移す（フォーカスが root 外にある場合は先頭要素を選択）。
 * range スライダー（input[type="range"]）にフォーカスがある状態の左右移動では値を1ステップ増減する。移動・変更した場合は true。
 */
export function navigate(root: HTMLElement, dir: Direction): boolean {
  return navigateAmong(focusables(root), dir);
}

/** 指定された可視要素リスト内で方向ベースのフォーカス移動を行う（現在フォーカスがリスト外の場合は先頭要素を選択）。 */
export function navigateAmong(items: readonly HTMLElement[], dir: Direction): boolean {
  if (items.length === 0) return false;
  const current = document.activeElement instanceof HTMLElement && items.includes(document.activeElement) ? document.activeElement : null;
  if (!current) {
    items[0]!.focus({ preventScroll: false });
    playSound("hover");
    return true;
  }
  if (current instanceof HTMLInputElement && current.type === "range" && (dir === "left" || dir === "right")) {
    if (dir === "left") current.stepDown();
    else current.stepUp();
    // キーボードやゲームパッドで1ステップ変更した時点で input / change イベントを発火させる（音量変更時のサンプル試聴などを即時反映するため）
    current.dispatchEvent(new Event("input", { bubbles: true }));
    current.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const from = current.getBoundingClientRect();
  const vertical = dir === "up" || dir === "down";
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of items) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    // 中心座標が指定方向側へ移動している要素のみを候補にする
    const dx = r.left + r.width / 2 - (from.left + from.width / 2);
    const dy = r.top + r.height / 2 - (from.top + from.height / 2);
    const center = dir === "down" ? dy : dir === "up" ? -dy : dir === "right" ? dx : -dx;
    if (center <= 1) continue;
    // 移動方向の辺同士の距離（main）と直交方向のずれ量（gap、重なっていれば 0）の和で近さを評価する
    // （中心間距離だけで比較すると、横幅の広いスライダー等の中心が遠く評価されてしまうため）
    const main = Math.max(0, dir === "down" ? r.top - from.bottom : dir === "up" ? from.top - r.bottom : dir === "right" ? r.left - from.right : from.left - r.right);
    const gap = vertical ? Math.max(0, r.left - from.right, from.left - r.right) : Math.max(0, r.top - from.bottom, from.top - r.bottom);
    const score = main + gap + center * 0.001;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (!best) return false;
  best.focus();
  best.scrollIntoView({ block: "nearest" });
  playSound("hover");
  return true;
}

/** ゲームパッドの論理ボタン名（l3 / r3 は左右スティック押し込み）。 */
export type PadButton = "a" | "b" | "x" | "y" | "lb" | "rb" | "lt" | "rt" | "select" | "start" | "l3" | "r3" | "up" | "down" | "left" | "right";

/** W3C Standard Gamepad マッピング（https://w3c.github.io/gamepad/#remapping）のボタン番号対応表。 */
const BUTTONS: Record<number, PadButton> = { 0: "a", 1: "b", 2: "x", 3: "y", 4: "lb", 5: "rb", 6: "lt", 7: "rt", 8: "select", 9: "start", 10: "l3", 11: "r3", 12: "up", 13: "down", 14: "left", 15: "right" };
/** 左スティックを方向入力とみなすデッドゾーン閾値。 */
const STICK = 0.55;
/** 十字キー・左スティック押しっぱなし時のキーリピート開始遅延とリピート間隔（ミリ秒）。 */
const REPEAT_DELAY = 380;
const REPEAT_EVERY = 120;

/** 右スティック入力を有効とみなすデッドゾーン閾値。 */
const RIGHT_STICK = 0.2;

export interface GamepadInputOptions {
  /** 右スティックが傾けられている間、毎フレーム呼ばれるコールバック（x / y は -1〜1、dt は前フレームからの経過ミリ秒）。 */
  onStick?(x: number, y: number, dt: number): void;
  /** 標準マッピング（mapping === "standard"）以外のゲームパッドを初回検出した際のコールバック。 */
  onNonstandard?(id: string): void;
}

/**
 * 接続中のゲームパッドを毎フレームポーリングしてボタンの状態変化を通知する。左スティックは十字キー入力へ統合する。
 * 方向ボタンの長押し時はキーリピートを発火し（repeat: true）、右スティックの傾きは onStick へ渡す。
 */
export class GamepadInput {
  private frame = 0;
  private readonly held = new Map<PadButton, { since: number; last: number }>();
  /** 非標準マッピング通知済みのゲームパッド ID 集合。 */
  private readonly warned = new Set<string>();
  private lastFrame = 0;

  constructor(
    private readonly onButton: (button: PadButton, pressed: boolean, repeat: boolean) => void,
    private readonly o: GamepadInputOptions = {},
  ) {
    window.addEventListener("gamepadconnected", () => this.start());
    if (typeof navigator.getGamepads === "function" && [...navigator.getGamepads()].some((p) => p)) this.start();
  }

  private start(): void {
    if (this.frame) return;
    const loop = (now: number) => {
      const pads = [...navigator.getGamepads()].filter((p): p is Gamepad => !!p);
      if (pads.length === 0) {
        this.frame = 0;
        this.lastFrame = 0;
        this.held.clear();
        return;
      }
      const down = new Set<PadButton>();
      let rx = 0;
      let ry = 0;
      for (const pad of pads) {
        if (pad.mapping !== "standard" && !this.warned.has(pad.id)) {
          this.warned.add(pad.id);
          this.o.onNonstandard?.(pad.id);
        }
        pad.buttons.forEach((b, i) => {
          const name = BUTTONS[i];
          if (name && b.pressed) down.add(name);
        });
        const [x = 0, y = 0, x2 = 0, y2 = 0] = pad.axes;
        if (x < -STICK) down.add("left");
        if (x > STICK) down.add("right");
        if (y < -STICK) down.add("up");
        if (y > STICK) down.add("down");
        // 右スティック（Standard Gamepad の軸インデックス 2 および 3）
        if (Math.abs(x2) > Math.abs(rx)) rx = x2;
        if (Math.abs(y2) > Math.abs(ry)) ry = y2;
      }
      const dt = this.lastFrame ? Math.min(100, now - this.lastFrame) : 16;
      this.lastFrame = now;
      if (Math.hypot(rx, ry) > RIGHT_STICK) this.o.onStick?.(rx, ry, dt);
      for (const name of down) {
        const h = this.held.get(name);
        if (!h) {
          this.held.set(name, { since: now, last: now });
          this.onButton(name, true, false);
        } else if ((name === "up" || name === "down" || name === "left" || name === "right") && now - h.since > REPEAT_DELAY && now - h.last > REPEAT_EVERY) {
          h.last = now;
          this.onButton(name, true, true);
        }
      }
      for (const name of [...this.held.keys()]) {
        if (down.has(name)) continue;
        this.held.delete(name);
        this.onButton(name, false, false);
      }
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }
}
