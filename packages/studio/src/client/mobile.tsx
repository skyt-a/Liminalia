import { createSignal, flush, For, getOwner, runWithOwner, Show, type Accessor } from "solid-js";
import { Portal } from "@solidjs/web";
import { pushLayer } from "./ui/layers.tsx";
import type { IconName } from "./icons.tsx";
import { closeOnBack } from "./mobile-back.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { gameUrl } from "./game-origin.ts";

/** モバイル版ホスト（`@liminalia/studio-mobile`）から Studio 本体へ渡すプラットフォーム連携インターフェース。 */
export interface MobileHost {
  /** 起動エントリ側から引き継ぐ初期ローディング画面要素。 */
  readonly startupScreen?: HTMLElement;
  /** フォルダを直接開くブラウザ版でだけ指定する。別の作業場の未保存原稿は自動復元しない。 */
  readonly draftScope?: string;
  /** 仮想ファイルに反映できても、実フォルダに書けなければ reject する。 */
  flushFolder?(): Promise<void>;
  /** フォルダ版では未保存のまま画面を閉じても入口から控えを回収できるようにする。 */
  readonly keepDraftOnLeave?: boolean;
  /** Mac 側の開発サーバーからのイベント接続状態を UI に反映する（LAN 接続時）。 */
  setConnected?(connected: boolean): void;
  /** 上部ヘッダーに配置する同期先・フォルダ切替ボタン要素を生成する。 */
  syncButton(ctx: MobileContext): HTMLElement;
  /** 編集中の内容を保存してからプロジェクト選択画面に戻る。 */
  switchProject?(): Promise<void>;
  exportWeb?(flush: () => Promise<void>, notify: (text: string) => void): Promise<void>;
}

export interface MobileContext {
  /** 未保存の変更を即座にフラッシュする。 */
  flush(): Promise<void>;
  notify(text: string): void;
}

/** モバイル版の下部ナビゲーションバーで切り替えるペイン種別。 */
export type MobilePane = "toc" | "script" | "ai" | "right" | "check" | "more";

/** 「その他」ボトムシート内に並べるサブ画面遷移項目。 */
export interface MobileScreenItem {
  id: string;
  label: string;
  icon: IconName;
  current?: boolean;
  badge?: string;
  run(): void;
}

/** 「その他」ボトムシート上部に並べるクイック操作項目。 */
export interface MobileQuickAction {
  label: string;
  icon: IconName;
  run(): void;
}

/** 下部ナビゲーションタブに付与するバッジ情報。 */
export interface MobileTabBadge {
  text: string;
  tone?: "accent" | "warning";
}

export interface MobileShellHost {
  root: HTMLElement;
  desk: HTMLElement;
  title: string;
  /** デスク要素にアクティブペイン（`data-pane`）とエディタ上部のミニプレビュー状態（`mb-mini-stage`）を反映する（`app/desk.tsx`）。 */
  showPane(pane: Exclude<MobilePane, "check" | "more">, miniStage: boolean): void;
  host: MobileHost;
  context: MobileContext;
  setSurface(surface: string): void;
  surface(): string;
  /** 「その他」シートに表示するサブ画面一覧を返す。 */
  screens(): readonly MobileScreenItem[];
  /** 「その他」シート上部のクイック操作（テストプレイ・書き出し・テーマ切替）を返す。 */
  quickActions(): readonly MobileQuickAction[];
  /** テストプレイを起動する。 */
  play(): void;
  /** AI 対話・相談機能が有効な環境か（LAN 接続スマホ）。 */
  aiEnabled?: () => boolean;
  /** カーソル行を対象にインライン AI 相談を開く。 */
  askAi?: () => void;
  search(): void;
  undo(): void;
  redo(): void;
  /** パーツ挿入パネルを閉じる。 */
  closeParts(): void;
  /** ペインサイズ変化時にエディタ等のレイアウトを再計測する。 */
  measure(): void;
  /** `change` によるレイアウト変更の前後で、指定座標（`null` ならカーソル行）の画面上の高さを維持する。 */
  keepInPlace(point: { x: number; y: number } | null, change: () => void): void;
  /** カーソル行が画面外に隠れていれば見える位置までスクロールする。 */
  revealCursor(): void;
  previewVisible(shown: boolean): void;
}

const MINI_KEY = "liminalia.studio.mobile.miniStage";

/** モバイル版の上部ヘッダー・下部ナビ・キーボード補助バーを描画するための状態モデル（`app/mobile.tsx` が参照）。 */
export interface MobileChrome {
  title: string;
  /** モバイルホスト側が生成する接続先・フォルダ管理ボタン要素。 */
  sync: HTMLElement;
  shown: Accessor<{ pane: MobilePane; miniStage: boolean }>;
  keysOpen: Accessor<boolean>;
  moreOpen: Accessor<boolean>;
  aiEnabled(): boolean;
  askAi?(): void;
  close(): void;
  openScenes(): void;
  project(): void;
  play(): void;
  toggleMini(): void;
  undo(): void;
  redo(): void;
  search(): void;
  tap(id: MobilePane): void;
  closeMore(): void;
  screens(): readonly MobileScreenItem[];
  quickActions(): readonly MobileQuickAction[];
  insert(text: string, back: number): void;
  done(): void;
}

/**
 * タッチ端末向けの画面レイアウト制御。プレビュー `iframe` の再読み込みを防ぐため DOM 移動は行わず、`desk` の `data-pane` 属性と CSS（`views-mobile.css`）で
 * 表示ペインを切り替える。テキスト入力中は下部ナビを隠してソフトウェアキーボード上部に記号入力補助バーを表示する。
 * 外枠描画完了後に `start()` を呼び出してビューポート監視とイベントリスナーを開始する。
 */
export class MobileShell {
  private pane: MobilePane = "script";
  private miniStage: boolean;
  /** UI 描画用の表示ペイン・ミニプレビュー状態 Signal（内部フィールドを `apply()` で同期する）。 */
  private readonly shown = createSignal<{ pane: MobilePane; miniStage: boolean }>({ pane: "script", miniStage: true });
  /** ソフトウェアキーボード上部の記号補助バーを表示中か（シナリオエディタ入力中のみ有効）。 */
  private readonly keysOpen = createSignal(false);
  /** 「その他」ボトムシートを開いているか。 */
  private readonly moreOpen = createSignal(false);
  private releaseMore: (() => void) | null = null;
  private composition: { field: HTMLElement; dismissOnEnd: boolean } | null = null;
  /** シナリオエディタ以外のペインを表示中に「戻る」操作でエディタへ復帰するための履歴解除関数（`mobile-back.ts`）。 */
  private releaseBack: (() => void) | null = null;
  /** 外枠（`app/mobile.tsx`）が描画するモバイル UI クローム情報。 */
  readonly chrome: MobileChrome;
  /** Studio ルートの Owner（動的に追加する閉じるボタン等を同じライフサイクルで破棄するために保持）。 */
  private readonly owner = getOwner();

  constructor(private readonly s: MobileShellHost) {
    s.root.classList.add("is-mobile");
    document.documentElement.classList.add("is-mobile");
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(MINI_KEY);
    } catch {
      // localStorage が利用不可の環境では既定値（表示）を使う
    }
    this.miniStage = stored !== "0";
    this.chrome = {
      title: s.title,
      sync: s.host.syncButton(s.context),
      shown: this.shown[0],
      keysOpen: this.keysOpen[0],
      moreOpen: this.moreOpen[0],
      aiEnabled: () => s.aiEnabled?.() ?? false,
      ...(s.askAi ? { askAi: () => s.askAi!() } : {}),
      close: () => this.show("script"),
      openScenes: () => this.show("toc"),
      project: () => s.setSurface("project"),
      play: () => s.play(),
      toggleMini: () => this.toggleMini(),
      undo: () => s.undo(),
      redo: () => s.redo(),
      search: () => s.search(),
      tap: (id) => this.tapped(id),
      closeMore: () => this.closeMore(),
      screens: () => s.screens(),
      quickActions: () => s.quickActions(),
      insert: (text, back) => insertAtCaret(text, back),
      done: () => this.dismissKeyboard(),
    };
  }

  /** 外枠の初回描画後に呼び出し、ビューポート監視・長押しメニュー・閉じるボタン・Esc ハンドラを初期化してエディタペインを表示する。 */
  start(): void {
    this.watchViewport();
    installLongPress(this.s.root);
    this.addCloseButtons();
    this.watchEscape();
    this.show("script");
  }

  /** Esc キーでボトムシートやサブペインからシナリオエディタへ戻る（メニューやモーダルが開いている場合はそちらを優先）。 */
  private watchEscape(): void {
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".ctx-menu, .overlay:not([hidden]), dialog[open], .mb-play")) return;
      if (this.moreOpen[0]()) {
        e.preventDefault();
        this.closeMore();
        return;
      }
      if (this.pane === "script" || this.pane === "check") return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.isContentEditable || a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT")) return;
      e.preventDefault();
      this.show("script");
    });
  }

  /** プレビューペインは DOM を移動できないため内部に閉じるボタンを注入する（パーツパネル側は `deskSlots` 経由で渡す）。 */
  private addCloseButtons(): void {
    // アプリ生存中は常駐させるため Studio ルートの Owner 配下で生成する
    const button = (cls: string, run: () => void) => runWithOwner(this.owner, () => <PaneClose class={cls} close={run} />) as HTMLElement;
    this.s.desk.querySelector(".stage-box")?.append(button("mb-stage-close", () => this.closeStage()));
  }

  /** プレビュー表示を閉じる（ミニプレビュー表示中なら折りたたみ、プレビューペイン表示中ならエディタペインへ戻る）。 */
  private closeStage(): void {
    if (this.pane === "right") return this.show("script");
    if (this.miniStage) this.toggleMini();
  }

  private toggleMini(): void {
    this.miniStage = !this.miniStage;
    try {
      localStorage.setItem(MINI_KEY, this.miniStage ? "1" : "0");
    } catch {
      // localStorage への保存に失敗しても動作は継続する
    }
    this.apply();
  }

  private tapped(id: MobilePane): void {
    if (id === "more") return this.toggleMore();
    this.closeMore();
    this.show(id);
  }

  private toggleMore(): void {
    if (this.moreOpen[0]()) this.closeMore();
    else this.openMore();
  }

  private openMore(): void {
    if (this.moreOpen[0]()) return;
    this.moreOpen[1](true);
    this.releaseMore = closeOnBack(() => {
      this.releaseMore = null;
      this.moreOpen[1](false);
    });
  }

  private closeMore(): void {
    if (!this.moreOpen[0]()) return;
    this.moreOpen[1](false);
    const release = this.releaseMore;
    this.releaseMore = null;
    release?.();
  }

  /** テストプレイを開始する（PWA ホーム画面起動時は別タブが外部ブラウザ扱いになるためオーバーレイで重ねる。`extra` は `&from=…` 等）。 */
  play(extra = ""): void {
    // Studio ルートのレイヤーホストにマウントし、Android の戻る操作でもアプリを閉じずオーバーレイだけ閉じられるようにする
    let remove = () => {
      // レイヤー登録完了前の初期ダミー関数
    };
    const release = closeOnBack(() => remove());
    remove = pushLayer(() => (
      <Portal>
        <PlayOverlay
          src={gameUrl(`/?play=1${extra}`)}
          close={() => {
            remove();
            release();
          }}
        />
      </Portal>
    ));
  }

  /** 指定ペインを前面に表示する（別サーフェス表示中であればデスク画面へ戻す）。 */
  show(pane: MobilePane): void {
    this.closeMore();
    this.pane = pane;
    if (pane === "check") {
      if (this.s.surface() !== "check") this.s.setSurface("check");
    } else if (this.s.surface() !== "desk") this.s.setSurface("desk");
    this.apply();
  }

  /** アクティブサーフェス切り替え時の同期処理（タブ・メニュー・ジャンプ遷移時）。 */
  surfaceChanged(surface: string): void {
    this.closeMore();
    if (surface === "check") this.pane = "check";
    else if (surface !== "desk") this.pane = "more";
    else if (this.pane === "check" || this.pane === "more") this.pane = "script";
    this.apply();
  }

  /** ファイルまたは行へのジャンプ完了時、目次やチェックペイン表示中であればエディタペインへ切り替える。 */
  opened(): void {
    if (this.pane === "toc" || this.pane === "check") this.show("script");
  }

  get current(): MobilePane {
    return this.pane;
  }

  private apply(): void {
    this.s.showPane(this.pane === "check" || this.pane === "more" ? "script" : this.pane, this.miniStage);
    // ヘッダーのミニプレビュー状態と下部ナビを即座に同期描画し、直後の呼び出し側によるサイズ計測に備える
    this.shown[1]({ pane: this.pane, miniStage: this.miniStage });
    flush();
    // エディタ以外のペインへ移った際は、端末の「戻る」操作でエディタへ戻れるよう履歴エントリを1つ積む
    if (this.pane !== "script" && !this.releaseBack) {
      this.releaseBack = closeOnBack(() => {
        this.releaseBack = null;
        this.show("script");
      });
    } else if (this.pane === "script" && this.releaseBack) {
      const release = this.releaseBack;
      this.releaseBack = null;
      release();
    }
    this.syncInert();
    this.s.measure();
  }

  /**
   * 画面外へ退避中のプレビューペイン（リロード防止のため DOM 上は維持）に `inert` を設定し、スクリーンリーダーや Tab フォーカスから除外する。
   * プレビューペイン表示中またはミニプレビュー展開中（非入力時）のみ操作可能にする。
   */
  private syncInert(): void {
    const right = this.s.desk.querySelector<HTMLElement>(":scope > .right");
    if (!right) return;
    const typing = this.s.root.classList.contains("kb-open");
    const shown = this.pane === "right" || (this.pane === "script" && this.miniStage && !typing);
    right.inert = !shown;
    this.s.previewVisible(shown);
  }

  private dismissKeyboard(): void {
    const field = document.activeElement;
    if (!(field instanceof HTMLElement)) return;
    if (this.composition?.field === field) this.composition.dismissOnEnd = true;
    field.blur();
  }

  /**
   * ソフトウェアキーボードの開閉に合わせて表示高を追従させる。iOS ではキーボード表示時もレイアウト高が変わらないため `visualViewport.height` を
   * CSS カスタムプロパティへ反映し、エディタ本文が押し上げられないようページ自体のスクロールを抑止する。
   */
  private watchViewport(): void {
    const vv = window.visualViewport;
    document.addEventListener("compositionstart", (e) => {
      if (e.target instanceof HTMLElement) this.composition = { field: e.target, dismissOnEnd: false };
    }, true);
    document.addEventListener("compositionend", (e) => {
      const composition = this.composition;
      if (!composition || composition.field !== e.target) return;
      this.composition = null;
      if (!composition.dismissOnEnd) return;
      // iOS Safari で IME 確定直後にフォーカスが意図せず入力欄へ戻される現象を回避する
      setTimeout(() => {
        if (!this.composition && document.activeElement === composition.field) composition.field.blur();
      }, 0);
    }, true);
    const root = document.documentElement;
    const editable = () => {
      const a = document.activeElement as HTMLElement | null;
      return !!a && (a.isContentEditable || a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && !["checkbox", "radio", "range", "color", "file", "button"].includes((a as HTMLInputElement).type)));
    };
    /** メインのシナリオコードエディタに入力中か判定する（AI チャット・インライン相談・検索欄では記号補助バーを出さない）。 */
    const inScriptEditor = () => {
      const a = document.activeElement as HTMLElement | null;
      return !!a && !!a.closest(".script .cm-content") && !a.closest(".blk-ask");
    };
    let lastHeight = vv?.height ?? innerHeight;
    let revealTimer: ReturnType<typeof setTimeout> | undefined;
    // タップ位置を記録しておく（キーボード展開後にカーソル位置が確定するため、タップ時点の座標で行位置を保持する）
    let touched: { x: number; y: number; at: number } | null = null;
    this.s.root.addEventListener(
      "touchend",
      (e) => {
        const t = e.changedTouches[0];
        if (t) touched = { x: t.clientX, y: t.clientY, at: Date.now() };
      },
      { passive: true },
    );
    const update = () => {
      const height = vv?.height ?? innerHeight;
      const zoomed = vv && vv.scale > 1.01;
      if (!zoomed) {
        const px = `${Math.round(height)}px`;
        if (root.style.getPropertyValue("--vvh") !== px) root.style.setProperty("--vvh", px);
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      }
      const open = editable();
      const showKeys = open && this.pane === "script" && inScriptEditor();
      const wasOpen = this.s.root.classList.contains("kb-open");
      if (open !== wasOpen) {
        // ミニプレビューや下部バーが折りたたまれる際も、タップした編集対象行の画面上の高さを維持する
        const point = open && touched && Date.now() - touched.at < 1000 ? touched : null;
        this.s.keepInPlace(point, () => {
          this.s.root.classList.toggle("kb-open", open);
          // レイアウト変更前後で行座標を計測するため、補助バー開閉をその場で同期描画する
          this.keysOpen[1](showKeys);
          flush();
        });
        this.syncInert();
        this.s.measure();
      } else if (showKeys !== this.keysOpen[0]()) {
        this.keysOpen[1](showKeys);
        this.s.measure();
      }
      // キーボード展開でエディタ高が縮んだ際、カーソル行が隠れた場合のみスクロール補正する
      // （iOS ではタップ行への選択反映が少し遅れるため、即座にスクロールすると旧カーソル位置へ飛んでしまうのを遅延で防ぐ）
      if (open && showKeys && !zoomed && height < lastHeight) {
        clearTimeout(revealTimer);
        revealTimer = setTimeout(() => this.s.revealCursor(), 200);
      }
      lastHeight = height;
    };
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", () => setTimeout(update, 0));
    document.addEventListener("focusout", () => setTimeout(update, 60));
    update();
  }
}

/** モバイル版上部ヘッダー（ファイル・シーン切替、ミニプレビュートグル、テストプレイ、検索、同期先ボタン）。 */
export function MobileHead(props: {
  title: string;
  screenTitle?: string;
  scene: string;
  where: string;
  pane: MobilePane;
  miniStage: boolean;
  sync: HTMLElement;
  close(): void;
  openScenes(): void;
  project(): void;
  play(): void;
  toggleMini(): void;
  search(): void;
}) {
  const showBack = () => props.pane === "toc" || props.pane === "right" || props.pane === "more" || props.pane === "ai";
  return (
    <header class="mb-head">
      <Show when={showBack()}>
        <button type="button" class="ghost icon-btn mb-close" title={S.mobile.back} aria-label={S.mobile.back} onClick={() => props.close()}>
          <Icon name="back" />
        </button>
      </Show>
      <Show
        when={props.pane === "script"}
        fallback={
          <button type="button" class="mb-title" onClick={() => props.project()}>
            {props.screenTitle || props.title}
          </button>
        }
      >
        <button type="button" class="mb-scene-btn" title={S.mobile.scenesTitle} aria-label={S.mobile.scenesTitle} onClick={() => props.openScenes()}>
          <span class="mb-scene-text">
            <span class="mb-scene-file mono">{props.scene || props.title}</span>
            <Show when={props.where}>
              <span class="mb-scene-where">{props.where}</span>
            </Show>
          </span>
          <Icon name="chevron" />
        </button>
      </Show>
      <span class="spacer" />
      <button
        type="button"
        class="ghost icon-btn mb-mini"
        title={S.mobile.miniStage}
        aria-label={S.mobile.miniStage}
        aria-pressed={props.miniStage ? "true" : "false"}
        hidden={props.pane !== "script"}
        onClick={() => props.toggleMini()}
      >
        <Icon name="eye" />
      </button>
      <button type="button" class="ghost icon-btn mb-play-btn" title={S.mobile.play} aria-label={S.mobile.play} onClick={() => props.play()}>
        <Icon name="play" />
      </button>
      <button type="button" class="ghost icon-btn mb-search" title={S.mobile.search} aria-label={S.mobile.search} onClick={() => props.search()}>
        <Icon name="search" />
      </button>
      {props.sync}
    </header>
  );
}

const NAV_TABS: readonly { id: MobilePane; label: () => string; icon: IconName; aiOnly?: boolean }[] = [
  { id: "script", label: () => S.mobile.script, icon: "edit" },
  { id: "ai", label: () => S.top.aiTab, icon: "spark", aiOnly: true },
  { id: "right", label: () => S.mobile.stage, icon: "eye" },
  { id: "check", label: () => S.mobile.check, icon: "check" },
  { id: "more", label: () => S.mobile.more, icon: "more" },
];

/** モバイル版下部ナビゲーションバー（最大5タブに絞り、エラー件数や AI 未確認件数をバッジ表示）。 */
export function MobileNav(props: {
  pane: MobilePane;
  moreOpen?: boolean;
  aiEnabled?: boolean;
  tap(id: MobilePane): void;
  badges?: Readonly<Partial<Record<MobilePane, MobileTabBadge>>>;
}) {
  const tabs = () => NAV_TABS.filter((t) => !t.aiOnly || props.aiEnabled);
  const active = (id: MobilePane) => (props.moreOpen ? id === "more" : props.pane === id || (id === "script" && props.pane === "toc"));
  return (
    <nav class={["mb-nav", { "has-ai": !!props.aiEnabled }]} aria-label={S.top.screens}>
      <For each={tabs()}>
        {(t) => {
          const b = () => props.badges?.[t.id];
          return (
            <button type="button" class={["mb-tab", { on: active(t.id) }]} aria-current={active(t.id) ? "page" : undefined} onClick={() => props.tap(t.id)}>
              <Icon name={t.icon} />
              <span>{t.label()}</span>
              <Show when={b()?.text}>
                {(text) => (
                  <span class={["badge mb-tab-badge", { "is-accent": b()?.tone === "accent", "is-warning": b()?.tone === "warning" }]}>
                    {text()}
                  </span>
                )}
              </Show>
            </button>
          );
        }}
      </For>
    </nav>
  );
}

/** 「その他」タブから開くボトムシート（クイック操作と全サブ画面一覧）。 */
export function MobileMoreSheet(props: {
  switchProject?: (() => void) | undefined;
  open: boolean;
  title: string;
  screens(): readonly MobileScreenItem[];
  quickActions(): readonly MobileQuickAction[];
  project(): void;
  close(): void;
}) {
  return (
    <Show when={props.open}>
      <div
        class="mb-sheet-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget) props.close();
        }}
      >
        <div class="mb-sheet" role="dialog" aria-modal="true" aria-label={S.mobile.moreTitle}>
          <div class="mb-sheet-head">
            <button
              type="button"
              class="mb-sheet-project"
              onClick={() => {
                props.close();
                props.project();
              }}
            >
              <Icon name="folder" />
              <span>{props.title}</span>
            </button>
            <button type="button" class="ghost icon-btn" title={S.mobile.done} aria-label={S.mobile.done} onClick={() => props.close()}>
              <Icon name="close" />
            </button>
          </div>
          <Show when={props.switchProject}>
            <button type="button" class="mb-sheet-action" onClick={() => {
              props.close();
              props.switchProject?.();
            }}>
              <Icon name="folder" />
              <span>{S.top.switchProject}</span>
            </button>
          </Show>
          <div class="mb-sheet-quick">
            <For each={props.quickActions()}>
              {(a) => (
                <button
                  type="button"
                  class="mb-sheet-action"
                  onClick={() => {
                    props.close();
                    a.run();
                  }}
                >
                  <Icon name={a.icon} />
                  <span>{a.label}</span>
                </button>
              )}
            </For>
          </div>
          <div class="mb-sheet-grid">
            <For each={props.screens()}>
              {(item) => (
                <button
                  type="button"
                  class={["mb-sheet-item", { on: item.current }]}
                  aria-current={item.current ? "page" : undefined}
                  onClick={() => {
                    props.close();
                    item.run();
                  }}
                >
                  <Icon name={item.icon} />
                  <span class="mb-sheet-item-label">{item.label}</span>
                  <Show when={item.badge}>
                    {(b) => <span class="badge is-accent">{b()}</span>}
                  </Show>
                </button>
              )}
            </For>
          </div>
        </div>
      </div>
    </Show>
  );
}

/** ソフトウェアキーボード上部に並べる記号入力ボタン定義（`back` は挿入後にカーソルを左へ戻す文字数）。 */
const KEYS: readonly { label: string; text: string; back?: number }[] = [
  { label: "「」", text: "「」", back: 1 },
  { label: "、", text: "、" },
  { label: "。", text: "。" },
  { label: "……", text: "……" },
  { label: "――", text: "――" },
  { label: "！", text: "！" },
  { label: "？", text: "？" },
  { label: "@", text: "@" },
  { label: "#", text: "# " },
  { label: "//", text: "// " },
];

/** ソフトウェアキーボード上部の記号・操作補助バー（ボタン押下でエディタのフォーカスを奪わないよう `pointerdown` を抑止）。 */
export function MobileKeys(props: { open: boolean; askAi?: () => void; insert(text: string, back: number): void; undo(): void; redo(): void; done(): void }) {
  // ボタン押下中にエディタからフォーカスが外れないよう pointerdown / mousedown の既定動作を抑止する
  return (
    <div
      class="mb-keys"
      hidden={!props.open}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      <Show when={props.askAi}>
        {(run) => (
          <button type="button" class="mb-key mb-key-ai" tabindex="-1" title={S.agents.consult} aria-label={S.agents.consult} onClick={() => run()()}>
            <Icon name="spark" />
            <span>{S.top.aiTab}</span>
          </button>
        )}
      </Show>
      <div class="mb-keys-scroll">
        <For each={KEYS}>
          {(k) => (
            <button type="button" class="mb-key" tabindex="-1" data-text={k.text} data-back={String(k.back ?? 0)} onClick={() => props.insert(k.text, k.back ?? 0)}>
              {k.label}
            </button>
          )}
        </For>
        <button type="button" class="mb-key" tabindex="-1" onClick={() => props.undo()}>
          {S.mobile.undo}
        </button>
        <button type="button" class="mb-key" tabindex="-1" onClick={() => props.redo()}>
          {S.mobile.redo}
        </button>
      </div>
      <button type="button" class="mb-key mb-key-tag" tabindex="-1" aria-label={S.mobile.openTag} onClick={() => props.insert("{", 0)}>
        {"{"}
      </button>
      <button type="button" class="mb-key mb-key-done" tabindex="-1" onClick={() => props.done()}>
        {S.mobile.done}
      </button>
    </div>
  );
}

/** プレビューペインやパーツパネル内に配置するモバイル用クローズボタン。 */
export function PaneClose(props: { class: string; close(): void }) {
  return (
    <button type="button" class={["mb-pane-close", props.class]} title={S.mobile.done} aria-label={S.mobile.done} onClick={() => props.close()}>
      <Icon name="close" />
    </button>
  );
}

/** モバイル画面上にフルスクリーンで重ねるテストプレイオーバーレイ。 */
export function PlayOverlay(props: { src: string; close(): void }) {
  return (
    <div class="mb-play">
      <iframe class="mb-play-frame" title={S.mobile.play} src={props.src} allow="autoplay; fullscreen" />
      <button type="button" class="mb-play-close" onClick={() => props.close()}>
        {S.mobile.done}
      </button>
    </div>
  );
}

/** 現在フォーカス中の入力位置（CodeMirror または標準入力欄）にテキストを挿入し、必要に応じてカーソルを戻す。 */
function insertAtCaret(text: string, caretBack: number): void {
  document.execCommand("insertText", false, text);
  const a = document.activeElement;
  if (caretBack === 0) return;
  if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) {
    const at = (a.selectionStart ?? 0) - caretBack;
    a.setSelectionRange(at, at);
  } else {
    const sel = document.getSelection();
    for (let i = 0; i < caretBack; i++) sel?.modify("move", "backward", "character");
  }
}

/** 長押しジェスチャでコンテキストメニュー（`contextmenu`）を発火させる（iOS Safari 対応。テキスト入力欄内は範囲選択を優先して除外）。 */
function installLongPress(root: HTMLElement): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number } | null = null;
  /** 長押しでメニューを開いた指がまだ画面から離れていないかのフラグ。 */
  let fired = false;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  root.addEventListener(
    "touchstart",
    (e) => {
      cancel();
      fired = false;
      if (e.touches.length !== 1) return;
      const t = e.touches[0]!;
      const target = t.target as HTMLElement;
      if (target.isContentEditable || target.closest("input, textarea, select, .cm-editor")) return;
      start = { x: t.clientX, y: t.clientY };
      timer = setTimeout(() => {
        timer = null;
        fired = true;
        getSelection()?.removeAllRanges();
        target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: t.clientX, clientY: t.clientY, button: 2 }));
      }, 500);
    },
    { passive: true },
  );
  root.addEventListener(
    "touchmove",
    (e) => {
      const t = e.touches[0];
      if (t && start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 8) cancel();
    },
    { passive: true },
  );
  // 指の直下にメニューが開くため、指を離した瞬間の touchend でメニュー項目が誤タップされないよう抑止する
  root.addEventListener(
    "touchend",
    (e) => {
      cancel();
      if (fired) e.preventDefault();
      fired = false;
    },
    { passive: false },
  );
  root.addEventListener("touchcancel", cancel, { passive: true });
  // Android 等でブラウザ標準の contextmenu が発火した場合は長押しタイマーをキャンセルして二重表示を防ぐ
  root.addEventListener("contextmenu", (e) => {
    if (e.isTrusted) cancel();
  }, true);
}
