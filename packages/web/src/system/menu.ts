import { screenActionName, type ScreenAction, type SystemAction } from "../plugin.ts";
import { DEFAULT_MENU_BAR_ITEMS, type MenuBarItem, type UiMenuBar } from "@liminalia/lang";
import { TEXT } from "./strings.ts";
import { button, el } from "./ui.ts";

export type MenuAction = SystemAction;
/** メニューバーおよびメニュー画面に配置可能なエントリ（標準アクションまたはカスタム画面起動 "screen:<名前>"）。 */
export type MenuEntry = SystemAction | ScreenAction;

/** 回想再生中は無効化するセーブ・ロード系アクション集合。 */
const SAVE_ACTIONS: ReadonlySet<MenuAction> = new Set(["quick-save", "quick-load", "save", "load"]);
/** メニューバー専用でメニュー画面には並べないアクション集合（1ページ単位のロールバック／ロールフォワード、フルスクリーン切り替え）。 */
const BAR_ONLY: ReadonlySet<MenuAction> = new Set(["rollback", "rollforward", "fullscreen"]);

/** メニューバーの左右マージン（default.css の .lm-menubar の left / right と一致させる）。 */
const BAR_MARGIN = 64;
const PORTRAIT_BAR_MARGIN = 16;

/** メニューバーおよびメニュー画面の標準表示順。exit はデスクトップ版のみ有効。ラベルは言語切り替えに追従するため関数で解決する。 */
const ACTIONS: { action: MenuAction; label: () => string }[] = [
  { action: "quick-save", label: () => TEXT.menu.quickSave },
  { action: "quick-load", label: () => TEXT.menu.quickLoad },
  { action: "save", label: () => TEXT.menu.save },
  { action: "load", label: () => TEXT.menu.load },
  { action: "auto", label: () => TEXT.menu.auto },
  { action: "skip", label: () => TEXT.menu.skip },
  { action: "rollback", label: () => TEXT.menu.rollback },
  { action: "rollforward", label: () => TEXT.menu.rollforward },
  { action: "prev-choice", label: () => TEXT.menu.prevChoice },
  { action: "next-choice", label: () => TEXT.menu.nextChoice },
  { action: "next-unread", label: () => TEXT.menu.nextUnread },
  { action: "backlog", label: () => TEXT.menu.backlog },
  { action: "replay-voice", label: () => TEXT.menu.replayVoice },
  { action: "items", label: () => TEXT.menu.items },
  { action: "help", label: () => TEXT.menu.help },
  { action: "config", label: () => TEXT.menu.config },
  { action: "flowchart", label: () => TEXT.menu.flowchart },
  { action: "screenshot", label: () => TEXT.menu.screenshot },
  { action: "hide", label: () => TEXT.menu.hide },
  { action: "title", label: () => TEXT.menu.title },
  { action: "fullscreen", label: () => TEXT.menu.fullscreen },
  { action: "check-update", label: () => TEXT.menu.checkUpdate },
  { action: "exit", label: () => TEXT.menu.exit },
];

/** アクションの標準表示ラベルを現在のプレイ言語で返す（カスタムメニューバーやカスタムメニューにも渡す）。 */
export function menuLabel(action: MenuAction): string {
  return ACTIONS.find((a) => a.action === action)?.label() ?? action;
}

/** ゲーム内対話画面（調査画面・マップ等）の上に重ねて開いたメニューでは除外する、テキスト進行系アクション集合。 */
const READING_ACTIONS: ReadonlySet<MenuAction> = new Set(["auto", "skip", "prev-choice", "next-choice", "next-unread", "replay-voice", "hide"]);

/** メニュー項目の有効・無効判定に必要な現在の状態コンテキスト。 */
export interface MenuContext {
  desktop: boolean;
  replay?: boolean;
  flowchart?: boolean;
  items?: boolean;
  update?: boolean;
  voice?: boolean;
  overScreen?: boolean;
}

/**
 * 指定アクションが現在のメニューコンテキストで実行可能か判定する。
 * - 回想再生中はセーブ・ロード系を除外
 * - ボイス再生は現在ページにボイスがある場合のみ
 * - 終了（exit）はデスクトップ版のみ、アップデート確認はデスクトップ版かつ build.update 設定時のみ
 * - フローチャートおよび所持アイテムはプロジェクトで有効な場合のみ
 * - overScreen（ゲーム内対話画面上のメニュー）ではテキスト進行系アクションを除外し、menu アクション自身も除外する
 */
export function menuAllows(a: MenuAction, o: MenuContext): boolean {
  return (
    a !== "menu" &&
    !(a === "replay-voice" && !o.voice) &&
    !(a === "exit" && !o.desktop) &&
    !(a === "flowchart" && !o.flowchart) &&
    !(a === "items" && !o.items) &&
    !(a === "check-update" && !o.update) &&
    !(o.replay && SAVE_ACTIONS.has(a)) &&
    !(o.overScreen && READING_ACTIONS.has(a))
  );
}

/** メニュー画面に表示する有効な標準アクション一覧を返す（メニューバー専用アクションは除外）。 */
export function menuItems(o: MenuContext): MenuAction[] {
  return ACTIONS.map((a) => a.action).filter((a) => !BAR_ONLY.has(a) && menuAllows(a, o));
}

/** メニュー項目一覧にカスタム登録画面を挿入する（「タイトルへ」「アップデート確認」「終了」の直前、無ければ末尾）。 */
export function withScreens(items: readonly MenuAction[], screens: readonly ScreenAction[]): MenuEntry[] {
  const at = items.findIndex((a) => a === "title" || a === "check-update" || a === "exit");
  const i = at < 0 ? items.length : at;
  return [...items.slice(0, i), ...screens, ...items.slice(i)];
}

/**
 * ゲーム本編中にメッセージウィンドウ下部等へ常駐表示するクイックメニューバー。
 * オート・スキップは有効中にアクティブ表示とし、「終了」は誤操作防止のため配置しない（右クリック / Esc のメニュー画面のみ）。
 */
const barImage = (url: string) => `url("${url.replace(/"/g, '\\"')}")`;

const SVG_NS = "http://www.w3.org/2000/svg";

/** クイックメニューバー用の 16×16 線画アイコンパス定義（テキストノードを持たないため button.textContent に影響しない）。 */
const MENU_ICON_PATHS: Readonly<Record<MenuAction, readonly string[]>> = {
  "quick-save": ["M4 2.4h8a1 1 0 0 1 1 1v10.2l-5-3-5 3V3.4a1 1 0 0 1 1-1Z", "M8 4.8v3.6", "M6.5 7l1.5 1.5L9.5 7"],
  "quick-load": ["M4 2.4h8a1 1 0 0 1 1 1v10.2l-5-3-5 3V3.4a1 1 0 0 1 1-1Z", "M8 8.6V5", "M6.5 6.5L8 5l1.5 1.5"],
  save: ["M3.2 3.2h7.8l2 2v7.6a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1Z", "M5.4 3.2v2.9h4.4V3.2", "M5.2 13.8v-3.7h5.6v3.7"],
  load: ["M2.4 5.4a1 1 0 0 1 1-1h3l1.3 1.5h4.9a1 1 0 0 1 1 1v5.3a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V5.4Z", "M8 11V7.7", "M6.6 9.1L8 7.6l1.4 1.5"],
  auto: ["M8 2.2a5.8 5.8 0 1 0 5.8 5.8A5.8 5.8 0 0 0 8 2.2Z", "M6.7 5.8l3.7 2.2-3.7 2.2V5.8Z"],
  skip: ["M3 4.6L7.6 8 3 11.4V4.6Z", "M8.3 4.6L12.9 8l-4.6 3.4V4.6Z"],
  rollback: ["M10.4 3.8L5.8 8l4.6 4.2"],
  rollforward: ["M5.6 3.8L10.2 8l-4.6 4.2"],
  "prev-choice": ["M12.4 8H4", "M6.8 5.2L4 8l2.8 2.8"],
  "next-choice": ["M3.6 8H12", "M9.2 5.2L12 8l-2.8 2.8"],
  "next-unread": ["M2.8 4.6L8.2 8l-5.4 3.4V4.6Z", "M9.6 4.6L13 8l-3.4 3.4", "M13.2 4.6v6.8"],
  backlog: ["M3.2 4.5h9.6", "M3.2 8h7.2", "M3.2 11.5h8.6"],
  "replay-voice": ["M2.8 6.4H5l3.3-2.6v8.4L5 9.6H2.8V6.4Z", "M10.7 5.8a3.2 3.2 0 0 1 0 4.4"],
  items: ["M3.2 6h9.6a1 1 0 0 1 1 1v5.2a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z", "M6 6V4.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V6"],
  help: ["M8 2.2a5.8 5.8 0 1 0 5.8 5.8A5.8 5.8 0 0 0 8 2.2Z", "M6.6 6.3a1.5 1.5 0 1 1 2.2 1.3c-.5.3-.8.6-.8 1.2", "M8 11.3h.02"],
  config: ["M3 5.2h10", "M3 10.8h10", "M6.2 3.6v3.2", "M10.2 9.2v3.2"],
  flowchart: ["M3.6 3.6h2.8v2.8H3.6Z", "M9.6 9.6h2.8v2.8H9.6Z", "M6.4 5h1.8v6h1.4"],
  screenshot: ["M2.6 5.5a1 1 0 0 1 1-1h1.6l.9-1.3h3.8l.9 1.3h1.6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3.6a1 1 0 0 1-1-1v-6Z", "M8 6.4a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2Z"],
  hide: ["M2.5 8s2.2-3.5 5.5-3.5S13.5 8 13.5 8s-2.2 3.5-5.5 3.5S2.5 8 2.5 8Z", "M3.2 12.8L12.8 3.2"],
  title: ["M2.8 7.4L8 3l5.2 4.4", "M4.4 6.5v6h7.2v-6"],
  fullscreen: ["M3 5.6V3h2.6", "M10.4 3H13v2.6", "M13 10.4V13h-2.6", "M5.6 13H3v-2.6"],
  "check-update": ["M3.4 8a4.6 4.6 0 0 1 7.9-3.2L12.6 6", "M12.6 3.4V6H10", "M12.6 8a4.6 4.6 0 0 1-7.9 3.2L3.4 10", "M3.4 12.6V10H6"],
  menu: ["M3.2 4.6h9.6", "M3.2 8h9.6", "M3.2 11.4h9.6"],
  exit: ["M6 3.2H3.8a1 1 0 0 0-1 1v7.6a1 1 0 0 0 1 1H6", "M7.5 8h5.7", "M10.6 5.4L13.2 8l-2.6 2.6"],
};

const CUSTOM_SCREEN_PATHS: readonly string[] = [
  "M4 2.8h8a1 1 0 0 1 1 1v8.4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1Z",
  "M5.6 6h4.8",
  "M5.6 9h3.4",
];

function createMenuIcon(action: MenuEntry): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "lm-menubar-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const paths = screenActionName(action) !== null ? CUSTOM_SCREEN_PATHS : (MENU_ICON_PATHS[action as MenuAction] ?? CUSTOM_SCREEN_PATHS);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

export class MenuBar {
  readonly el: HTMLElement;
  private readonly toggles = new Map<MenuAction, HTMLButtonElement>();
  /** ボタンごとの固定カスタムラベル（ui.menuBar.labels）。指定されたボタンは言語切り替え時も固定文字列を維持する。 */
  private labels: UiMenuBar["labels"];

  constructor(
    private readonly run: (a: MenuEntry) => void,
    config?: UiMenuBar,
    private readonly asset?: (path: string) => string,
    /** カスタム画面（"screen:<名前>"）の表示ラベル取得関数（defineScreen の label、未指定時は null で画面名にフォールバック）。 */
    private readonly screenLabel: (name: string) => string | null = () => null,
  ) {
    this.labels = config?.labels;
    this.el = el("nav", "lm-menubar");
    this.el.setAttribute("aria-label", TEXT.menu.heading);
    // メニューバー上のクリックがステージのテキスト送りに伝播しないよう遮断する（ホイール操作はステージ側へ通す）
    this.el.addEventListener("click", (e) => e.stopPropagation());
    this.configure(config);
  }

  /** メニューバーの配置ボタン・並び順・表示位置を設定する（liminalia.json の ui.menuBar）。 */
  configure(config: UiMenuBar | undefined): void {
    this.toggles.clear();
    this.labels = config?.labels;
    const items: readonly MenuEntry[] = config?.items ?? DEFAULT_MENU_BAR_ITEMS;
    this.el.replaceChildren();
    for (const action of items) {
      const entry = ACTIONS.find((a) => a.action === action);
      const screen = screenActionName(action);
      if ((!entry && screen === null) || action === "exit") continue;
      const labelText = config?.labels?.[action as MenuBarItem] ?? this.labelOf(action);
      const b = button("lm-menubar-button", labelText, () => this.run(action));
      b.dataset.action = action;
      // 画像ボタン指定（ui.menuBar.images）。テキストはスクリーンリーダー用のラベルとして維持する
      const image = config?.images?.[action as MenuBarItem];
      if (image && this.asset) {
        b.classList.add("has-image");
        b.style.setProperty("--lm-bar-image", barImage(this.asset(image)));
        // 画像ボタンの表示幅指定（ui.menuBar.imageWidth）。高さは画像のアスペクト比から自動算出する
        if (typeof config?.imageWidth === "number") {
          b.style.setProperty("--lm-bar-image-w", `${config.imageWidth}px`);
          const probe = new Image();
          probe.onload = () => {
            if (probe.naturalWidth > 0) b.style.setProperty("--lm-bar-image-h", `${(config.imageWidth! * probe.naturalHeight) / probe.naturalWidth}px`);
          };
          probe.src = this.asset(image);
        }
        const active = config?.activeImages?.[action as MenuBarItem];
        if (active) b.style.setProperty("--lm-bar-active-image", barImage(this.asset(active)));
        const hover = config?.hoverImages?.[action as MenuBarItem];
        if (hover) {
          b.style.setProperty("--lm-bar-hover-image", barImage(this.asset(hover)));
          b.classList.add("has-hover-image");
        }
        const pressed = config?.pressedImages?.[action as MenuBarItem];
        if (pressed) b.style.setProperty("--lm-bar-pressed-image", barImage(this.asset(pressed)));
      } else {
        b.replaceChildren(createMenuIcon(action), labelText);
      }
      if (action === "auto" || action === "skip") {
        b.setAttribute("aria-pressed", "false");
        this.toggles.set(action, b);
      }
      this.el.append(b);
    }
    this.position = config?.position ?? "bottom-right";
    for (const c of [...this.el.classList]) if (c.startsWith("lm-menubar-at-")) this.el.classList.remove(c);
    this.el.classList.add(`lm-menubar-at-${this.position}`);
    // X / Y 座標の直接指定（ui.menuBar.x / y）。指定された軸のみ position プリセットより優先する
    const style = this.el.style;
    for (const p of ["left", "top", "right", "bottom", "transform"]) style.removeProperty(p);
    if (typeof config?.x === "number" && Number.isFinite(config.x)) {
      style.left = `${config.x}px`;
      style.right = "auto";
      style.transform = "none";
    }
    if (typeof config?.y === "number" && Number.isFinite(config.y)) {
      style.top = `${config.y}px`;
      style.bottom = "auto";
    }
    this.unfit = true;
  }

  private position: string = "bottom-right";
  /** ボタン構成またはラベル文字列が変化し、バー全体の幅計測・縮小率再計算が必要な状態フラグ。 */
  private unfit = true;

  /**
   * メニューバーがステージ幅（左右余白を除く）を超える場合、フォントサイズとパディングを等比縮小して1行に収める
   * （ボタン数が多い場合に1〜2文字ずつ折り返してレイアウトが崩れたり、2段になってメッセージ枠と重なるのを防ぐため）。
   * 実寸計測はバーが表示状態になったタイミングで行う。
   */
  private fit(): void {
    const stage = this.el.offsetParent as HTMLElement | null;
    if (!stage) return;
    this.unfit = false;
    this.el.style.removeProperty("--lm-menubar-fit");
    // 縦長レイアウトのステージでは左右マージンが狭い（system/portrait.css の .lm-menubar）
    const room = stage.clientWidth - (stage.closest(".lm-portrait") ? PORTRAIT_BAR_MARGIN : BAR_MARGIN) * 2;
    const need = this.el.offsetWidth;
    if (need <= room) return;
    // カプセル枠の border 幅を除いた比率から縮小率を算出する（padding・gap・アイコン・文字は --lm-menubar-fit に連動して等比縮小される）
    const cs = getComputedStyle(this.el);
    const borderX = (parseFloat(cs.borderLeftWidth || "0") || 0) + (parseFloat(cs.borderRightWidth || "0") || 0);
    const scale = Math.floor(((room - borderX) / Math.max(1, need - borderX)) * 100) / 100;
    if (scale > 0) this.el.style.setProperty("--lm-menubar-fit", String(scale));
  }

  /** 項目の表示ラベルを返す（カスタム画面アクションは defineScreen の label または画面名）。 */
  private labelOf(action: MenuEntry): string {
    const screen = screenActionName(action);
    return screen === null ? menuLabel(action as MenuAction) : (this.screenLabel(screen) ?? screen);
  }

  /** 言語切り替え後やカスタム画面登録後に全ボタンのラベルを再描画する。 */
  relabel(): void {
    this.el.setAttribute("aria-label", TEXT.menu.heading);
    for (const b of this.el.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
      const action = b.dataset.action as MenuEntry;
      const text = this.labels?.[action as MenuBarItem] ?? this.labelOf(action);
      if (b.classList.contains("has-image")) b.textContent = text;
      else b.replaceChildren(createMenuIcon(action), text);
    }
    this.unfit = true;
  }

  sync(state: { visible: boolean; auto: boolean; skip: boolean; replay?: boolean; canRollback?: boolean; canRollforward?: boolean; canReplayVoice?: boolean }): void {
    this.el.hidden = !state.visible || this.position === "hidden";
    for (const b of this.el.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
      const action = b.dataset.action as MenuAction;
      b.hidden = !!state.replay && SAVE_ACTIONS.has(action);
      if (action === "rollback") b.disabled = !state.canRollback;
      if (action === "rollforward") b.disabled = !state.canRollforward;
      if (action === "replay-voice") b.disabled = !state.canReplayVoice;
    }
    this.toggles.get("auto")?.setAttribute("aria-pressed", String(state.auto));
    this.toggles.get("skip")?.setAttribute("aria-pressed", String(state.skip));
    if (!this.el.hidden && this.unfit) this.fit();
  }
}
