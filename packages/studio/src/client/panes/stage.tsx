import { createEffect, createMemo, createSignal, For, onSettled, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { workScreen } from "../work-screen.ts";
import { STUDIO_DESKTOP_GLOBAL, STUDIO_STAGE_WINDOW, type MeasurePage, type StudioDesktopApi } from "../../protocol.ts";
import type { StageInputMessage, StageMessage, StageReply } from "../../protocol.ts";
import { gameOrigin, gameUrl } from "../game-origin.ts";
import type { StageAction } from "../model/stage-controls.ts";
import type { IconName } from "../icons.tsx";
import { S } from "../strings.ts";
import { Icon } from "../ui/icon.tsx";
import type { StageSlice } from "../app/stage-store.ts";

/*
 * プレビューペインのコンポーネント群。状態および通信ハンドルの対応先は app/stage-store.ts の StageSlice（執筆画面は store.stage、タイムライン画面は画面ローカルのインスタンス）。
 *
 * - StageSection（section.stage まで描画）: 表示状態は Accessor のまま受け取り（tag / empty / disconnected / paused / muted / follow / shotBusy / device）、
 *   操作はコールバック（action / pickDevice / popIn / key）、プレイヤーからの応答は received（別ウィンドウまたはペイン内 iframe からの postMessage のみ）、
 *   通信ハンドル StageLink はマウント前に link コールバックで一度だけ親へ渡す（親側が初期 URL を load で設定する）。
 * - StagePanel: StageSection に StageSlice を接続するラッパー（執筆画面の右ペインおよびタイムライン画面が配置）。
 * - LargeButton: 右ペインヘッダーに配置する拡大表示トグルボタン。
 *
 * 内部で保持する状態: 別ウィンドウ表示フラグ（popped）、全画面状態（fullscreenchange と擬似全画面 Signal から算出する memo）、
 * 画面サイズ計算（device の effect と ResizeObserver）、プレイヤー側 window のキー・マウス戻る／進む操作を Studio へ転送するリスナー。
 * プレイヤーの iframe は再生成によるリロードを防ぐため一度だけ生成し、src 属性もリアクティブバインドではなく StageLink.load から直接書き換える。
 */

/** プレビューの仮想デバイス種別。phone は一般的なスマートフォン画面サイズ（CSS px）、PC の解像度は deviceSize で算出する。 */
export type DeviceId = "pc-landscape" | "pc-portrait" | "phone-landscape" | "phone-portrait";
const DEVICES: { id: DeviceId; size?: { width: number; height: number } }[] = [
  { id: "pc-landscape" },
  { id: "pc-portrait" },
  { id: "phone-landscape", size: { width: 844, height: 390 } },
  { id: "phone-portrait", size: { width: 390, height: 844 } },
];

/** 仮想デバイスの論理画面サイズを返す。PC は長辺を 1280px とし、プロジェクトと同じ向きならプロジェクトのアスペクト比（余白なし）、逆向きなら 16:9 または 9:16 にする。 */
export function deviceSize(id: DeviceId): { width: number; height: number } {
  const fixed = DEVICES.find((d) => d.id === id)?.size;
  if (fixed) return fixed;
  const portrait = id === "pc-portrait";
  const work = workScreen();
  if (work.height > work.width !== portrait) return portrait ? { width: 720, height: 1280 } : { width: 1280, height: 720 };
  const scale = 1280 / Math.max(work.width, work.height);
  return { width: Math.round(work.width * scale), height: Math.round(work.height * scale) };
}
const DEVICE_KEY = "liminalia.studio.stageDevice";
/** 操作バーのボタンにテキストラベルを併記できるプレビュー領域の最小幅（px）。 */
const WIDE_CONTROLS = 600;
/** 別ウィンドウが閉じられたか監視するポーリング間隔（ms）。 */
const POPUP_WATCH = 500;

/** localStorage に保存されている仮想デバイス ID を返す（未保存または旧形式の値なら null）。 */
export function rememberedDevice(): DeviceId | null {
  try {
    const v = localStorage.getItem(DEVICE_KEY);
    if (v && DEVICES.some((d) => d.id === v)) return v as DeviceId;
  } catch {
    // localStorage が利用できない環境では未保存として扱う
  }
  return null;
}

/** 保存済みの仮想デバイス ID を返す（未保存ならプロジェクトの画面向きに合わせた PC デバイス）。 */
export function loadDevice(): DeviceId {
  const remembered = rememberedDevice();
  if (remembered) return remembered;
  const screen = workScreen();
  return screen.height > screen.width ? "pc-portrait" : "pc-landscape";
}

/** 選択した仮想デバイス ID を localStorage に保存する。 */
export function saveDevice(id: DeviceId): void {
  try {
    localStorage.setItem(DEVICE_KEY, id);
  } catch {
    // localStorage への保存に失敗してもメモリ上の切り替えは維持する
  }
}

/** 論理画面サイズ（CSS px）。 */
type Size = { width: number; height: number };

/**
 * プレビュープレイヤーへの通信・ウィンドウ制御ハンドル（コンポーネント生成時に link コールバックで親へ渡す）。
 * 送信先は別ウィンドウ展開中ならそのポップアップ、通常時はペイン内の iframe となり、内部の別ウィンドウ・全画面 Signal も更新する。
 */
export interface StageLink {
  /** プレイヤーへ postMessage でコマンドを送信する。 */
  post(msg: StageMessage): void;
  /** プレイヤーを指定 URL で開き直す（別ウィンドウなら location.href、通常時は iframe.src を更新し、同一 URL でも再読み込みする）。 */
  load(url: string): void;
  /** 現在の URL でプレイヤーを再読み込みする。 */
  reload(): void;
  /** 展開中の別ウィンドウ参照（未展開時は null）。 */
  readonly popup: Window | null;
  /** プレビューを別ウィンドウへ切り出す。音声の二重再生を防ぐためペイン内 iframe は空にし、開けなければ false を返す。閉じられたら props.popIn を呼ぶ。 */
  popOut(url: string, size: Size): boolean;
  /** 別ウィンドウを閉じ、ペイン内 iframe を指定 URL で開き直す。 */
  popIn(url: string): void;
  /** 別ウィンドウを前面化する（デスクトップ版は OS ウィンドウ制御、ブラウザ版は window.focus を使用）。 */
  focusPopup(): void;
  /** 別ウィンドウ内のコンテンツ領域を指定サイズにリサイズする。 */
  resizePopup(size: Size): void;
  /** プレビューセクション（操作バーを含む）が全画面表示中か（擬似全画面を含む。DOM 状態を即時参照する）。 */
  readonly fullscreen: boolean;
  /** 全画面表示を切り替える（失敗時は false。別ウィンドウ展開中はそのウィンドウを前面化するのみ）。 */
  toggleFullscreen(): Promise<boolean>;
}

/**
 * 本文ページがメッセージウィンドウからあふれるか計測するための非表示プレイヤーを起動する（プレビューと同じデバイスサイズ・言語で画面背面に配置）。
 * シナリオ画面以外では右ペインのプレビューが非表示でサイズ 0 になるため、計測専用の iframe を別途生成し、完了後に close で破棄する。
 */
export async function openStageMeasurer(url: string, size: Size): Promise<{ measure(pages: MeasurePage[]): Promise<{ overflow: boolean; lines: number; fits: number }[]>; close(): void }> {
  // 計測完了後に破棄する一時的な非表示 iframe のため、素の DOM API で直接生成する
  const frame = document.createElement("iframe");
  frame.className = "stage-measure";
  frame.title = "";
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("tabindex", "-1");
  frame.src = gameUrl(url);
  // ビューポート背面に透明配置する（画面外に置いたクロスオリジン iframe はブラウザの描画更新と requestAnimationFrame が停止するため）
  frame.style.cssText = `position: fixed; left: 0; top: 0; z-index: -1; opacity: 0; width: ${size.width}px; height: ${size.height}px; border: 0; pointer-events: none;`;
  const waiting = new Map<number, (r: { overflow: boolean; lines: number; fits: number }[]) => void>();
  let ready: () => void = () => {
    // 直後の new Promise コンストラクタ内で resolve 関数に差し替える
  };
  const isReady = new Promise<void>((r) => (ready = r));
  const listen = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || e.origin !== gameOrigin()) return;
    const msg = e.data as StageReply;
    if (msg?.type === "liminalia:stage-ready") ready();
    else if (msg?.type === "liminalia:stage-measured") {
      waiting.get(msg.id)?.(msg.results);
      waiting.delete(msg.id);
    }
  };
  window.addEventListener("message", listen);
  document.body.append(frame);
  const close = () => {
    window.removeEventListener("message", listen);
    frame.remove();
  };
  const timeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(S.overflow.noStage)), ms))]);
  try {
    await timeout(isReady, 60_000);
  } catch (e) {
    close();
    throw e;
  }
  let id = 0;
  return {
    measure: (pages) => {
      const n = ++id;
      const answer = new Promise<{ overflow: boolean; lines: number; fits: number }[]>((resolve) => waiting.set(n, resolve));
      frame.contentWindow?.postMessage({ type: "liminalia:stage-measure", id: n, pages } satisfies StageMessage, gameOrigin());
      return timeout(answer, 30_000);
    },
    close,
  };
}

/**
 * StageSection に StageSlice を接続するコンポーネント（執筆画面の右ペインとタイムライン画面で使用）。
 * action は操作バーのボタンイベント、received はプレイヤーからの応答ハンドラ、key は Studio 側のショートカット受付コールバック。
 */
export function StagePanel(props: { stage: StageSlice; action(action: StageAction): void; received(msg: StageReply): void; key(e: KeyboardEvent): boolean; controls?: (() => JSX.Element) | undefined; overlay?: (() => JSX.Element) | undefined }) {
  const s = props.stage;
  return (
    <StageSection
      tag={s.tag}
      empty={s.empty}
      disconnected={s.disconnected}
      retry={() => s.reload()}
      paused={s.paused}
      muted={s.muted}
      follow={s.follow}
      shotBusy={s.shotBusy}
      device={s.device}
      controls={props.controls}
      overlay={props.overlay}
      action={(a) => props.action(a)}
      pickDevice={(id) => s.setDevice(id)}
      popIn={() => s.popIn()}
      key={(e) => props.key(e)}
      received={(msg) => props.received(msg)}
      link={(l) => s.attach(l)}
    />
  );
}

/** アイコンの操作名と説明をツールチップ（ホバー・フォーカス）と aria-label の両方に提供するトグルボタン。 */
function IconControl(props: { action: StageAction; icon: IconName; label: string; description: string; pressed: boolean; hidden?: boolean; onAction(action: StageAction): void }) {
  return (
    <button
      type="button"
      class={["stage-btn", `stage-${props.action}`]}
      hidden={props.hidden}
      aria-pressed={props.pressed ? "true" : "false"}
      aria-label={props.label}
      aria-description={props.description}
      data-tooltip={`${props.label}\n${props.description}`}
      onClick={() => props.onAction(props.action)}
    >
      <Icon name={props.icon} />
    </button>
  );
}

/** StageSection コンポーネントの props。 */
export interface StageProps {
  tag: Accessor<string | null>;
  empty: Accessor<boolean>;
  disconnected: Accessor<boolean>;
  retry(): void;
  paused: Accessor<boolean>;
  muted: Accessor<boolean>;
  follow: Accessor<boolean | null>;
  shotBusy: Accessor<boolean | null>;
  device: Accessor<DeviceId>;
  /** 操作バーの一時停止・消音・追従ボタンの後ろに差し込む追加コントロール用スロット（span.stage-controls-slot 内）。 */
  controls?: (() => JSX.Element) | undefined;
  /** プレビューコンテナ上に重ねるオーバーレイ要素（画面上コメントのクリック受付レイヤーとピン表示。コンテナ内比率で配置するためリサイズ時の再計測は不要）。 */
  overlay?: (() => JSX.Element) | undefined;
  action(action: StageAction): void;
  pickDevice(id: DeviceId): void;
  /** 別ウィンドウを閉じてペイン内表示へ戻すコールバック（案内表示の「戻す」ボタンおよび別ウィンドウクローズ検知時に呼ばれる）。 */
  popIn(): void;
  /** プレイヤー側 window から転送されたショートカットキーを処理するコールバック（処理した場合は true）。 */
  key(e: KeyboardEvent): boolean;
  /** プレイヤーからの応答メッセージ受信コールバック（アクティブな送信先からの postMessage のみ）。 */
  received(msg: StageReply): void;
  /** 通信・制御ハンドルを受け取るコールバック（DOM 生成後、マウント前に一度だけ呼ばれる）。 */
  link(link: StageLink): void;
}

/**
 * プレビューセクション本体（section.stage）。プレビューコンテナ（iframe とステータスオーバーレイ）、下部の操作バーを描画する。
 * プレイヤーの iframe は Show / For の外で一度だけ生成し、URL 読み込み・postMessage・別ウィンドウ・全画面操作は StageLink 経由で行う。
 */
export function StageSection(props: StageProps) {
  let section!: HTMLElement;
  let box!: HTMLElement;
  let frame!: HTMLIFrameElement;
  /** 別ウィンドウ展開中の Window 参照（未展開時は null）。送信先判定用の非リアクティブ変数で、UI 表示切り替えには popped Signal を使う。 */
  let popup: Window | null = null;
  const [popped, setPopped] = createSignal(false);
  /** Fullscreen API 非対応環境（iOS Safari など）で画面全体に固定配置して代替する擬似全画面フラグ。 */
  let pseudo = false;
  /** 全画面状態の変化を通知するリビジョンカウンタ（fullscreenchange および擬似全画面の切り替え時にインクリメント）。 */
  const [fullscreenRev, setFullscreenRev] = createSignal(0);
  const fullscreenNow = () => document.fullscreenElement === section || pseudo;
  const fullscreen = createMemo(() => {
    fullscreenRev();
    return fullscreenNow();
  });
  /** 現在適用中の仮想デバイス ID（device の effect で更新し、ResizeObserver からの再計算で参照する）。 */
  let fitted: DeviceId | null = null;

  /** メッセージ送信先の Window を返す（別ウィンドウ展開中なら popup、通常時はペイン内 iframe）。 */
  const target = (): Window | null => popup ?? frame.contentWindow;

  /** 仮想デバイスの論理ピクセル解像度で描画させたうえで、ペイン幅に収まるよう CSS スケールで縮小配置する。 */
  const fit = () => {
    // 操作バーの「コメント」ボタンにラベルとショートカット表記を併記できる幅があるか判定する（狭幅時はアイコンのみ表示）
    section.classList.toggle("is-wide", (section.clientWidth || box.clientWidth) >= WIDE_CONTROLS);
    if (!fitted) return;
    const size = deviceSize(fitted);
    box.dataset.device = fitted;
    box.style.aspectRatio = `${size.width} / ${size.height}`;
    box.style.setProperty("--device-ratio", String(size.width / size.height));
    const scale = box.clientWidth / size.width || 1;
    Object.assign(frame.style, { width: `${size.width}px`, height: `${size.height}px`, transform: `scale(${scale})`, transformOrigin: "0 0" });
  };
  createEffect(
    () => props.device(),
    (device) => {
      fitted = device;
      fit();
    },
  );

  /**
   * プレイヤー（ゲーム画面オリジン）から転送されたキーボードおよびマウス戻る／進む入力（StageInputMessage）を Studio 側のイベントとして再発火する。
   * プレイヤーにフォーカスがあっても ⌘ / Ctrl 系ショートカットなどが Studio へ転送される（@liminalia/web の forwardStudioInput）。
   */
  const stageInput = (m: StageInputMessage) => {
    if (m.type === "liminalia:stage-mouse") {
      if (m.button === 3 || m.button === 4) window.dispatchEvent(new MouseEvent("mouseup", { button: m.button }));
      return;
    }
    props.key(new KeyboardEvent("keydown", { key: m.key, code: m.code, metaKey: m.metaKey, ctrlKey: m.ctrlKey, shiftKey: m.shiftKey, altKey: m.altKey, repeat: m.repeat, cancelable: true }));
  };


  const focusPopup = () => {
    const fallback = () => {
      if (popup && !popup.closed) popup.focus();
    };
    const desktop = (window as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL];
    if (typeof desktop?.focusStagePopup !== "function") return fallback();
    void desktop.focusStagePopup().then((found) => { if (!found) fallback(); }).catch(fallback);
  };

  const setPseudoFullscreen = (on: boolean) => {
    pseudo = on;
    section.classList.toggle("stage-pseudo-fs", on);
    document.documentElement.classList.toggle("stage-pseudo-fs-on", on);
    setFullscreenRev((n) => n + 1);
  };

  /** 直近に読み込んだプレビュー URL（再読み込み時に再設定するため保持）。 */
  let loaded = "";
  const link: StageLink = {
    post: (msg) => target()?.postMessage(msg, gameOrigin()),
    load: (url) => {
      loaded = gameUrl(url);
      if (popup) popup.location.href = loaded;
      else frame.src = loaded;
    },
    // クロスオリジンとなるゲーム画面の location.reload() は直接呼べないため、同じ URL を再代入してリロードする
    reload: () => {
      if (!loaded) return;
      if (popup) popup.location.href = loaded;
      else frame.src = loaded;
    },
    get popup() {
      return popup;
    },
    popOut: (url, size) => {
      loaded = gameUrl(url);
      const win = window.open(loaded, STUDIO_STAGE_WINDOW, `popup,width=${size.width},height=${size.height}`);
      if (!win) return false;
      popup = win;
      frame.src = "about:blank";
      setPopped(true);
      // クロスオリジンウィンドウのクローズ専用イベントは無いため（pagehide はリロードでも発火する）、win.closed を定期監視する
      const watch = setInterval(() => {
        if (popup !== win) return clearInterval(watch);
        if (win.closed) {
          clearInterval(watch);
          props.popIn();
        }
      }, POPUP_WATCH);
      return true;
    },
    popIn: (url) => {
      const win = popup;
      popup = null;
      if (win && !win.closed) win.close();
      setPopped(false);
      loaded = gameUrl(url);
      frame.src = loaded;
    },
    focusPopup,
    resizePopup: (size) => {
      // 別ウィンドウはゲーム画面オリジンで動作しているため、ウィンドウサイズ変更は postMessage 経由でプレイヤー側に依頼する
      popup?.postMessage({ type: "liminalia:stage-resize", width: size.width, height: size.height } satisfies StageMessage, gameOrigin());
    },
    get fullscreen() {
      return fullscreenNow();
    },
    toggleFullscreen: async () => {
      if (popup) {
        focusPopup();
        return true;
      }
      if (pseudo) {
        setPseudoFullscreen(false);
        return true;
      }
      try {
        if (document.fullscreenElement === section) await document.exitFullscreen();
        else if (typeof section.requestFullscreen === "function" && document.fullscreenEnabled !== false) await section.requestFullscreen({ navigationUI: "hide" });
        else setPseudoFullscreen(true);
        return true;
      } catch {
        // Fullscreen API が拒否された環境でも擬似全画面モードへフォールバックする
        setPseudoFullscreen(true);
        return true;
      }
    },
  };

  onSettled(() => {
    // ペインのリサイズ時にプレビューの表示倍率を再計算する
    const resize = new ResizeObserver(() => fit());
    resize.observe(box);
    const onFullscreen = () => setFullscreenRev((n) => n + 1);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pseudo) setPseudoFullscreen(false);
    };
    // 子フレームにフォーカスを移す操作と別アプリへの切り替えを区別する。
    const focusChanged = () => {
      if (popup) return;
      const idle = document.hidden || !document.hasFocus();
      frame.contentWindow?.postMessage({ type: "liminalia:stage-idle", idle } satisfies StageMessage, gameOrigin());
    };
    const blur = () => queueMicrotask(focusChanged);
    const onMessage = (e: MessageEvent) => {
      if (e.source !== target() || e.origin !== gameOrigin()) return;
      const type = (e.data as { type?: unknown } | null)?.type;
      if (type === "liminalia:stage-key" || type === "liminalia:stage-mouse") return stageInput(e.data as StageInputMessage);
      if (type === "liminalia:stage-ready") focusChanged();
      props.received(e.data as StageReply);
    };
    // Studio 本体を閉じた際は親無しで残らないよう別ウィンドウのプレビューも一緒に閉じる
    const onLeave = () => popup?.close();
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("keydown", onKey);
    window.addEventListener("message", onMessage);
    window.addEventListener("focus", focusChanged);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", focusChanged);
    window.addEventListener("pagehide", onLeave);
    return () => {
      resize.disconnect();
      document.removeEventListener("fullscreenchange", onFullscreen);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("focus", focusChanged);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", focusChanged);
      window.removeEventListener("pagehide", onLeave);
    };
  });

  const view = (
    <section class="stage" aria-label={S.stage} ref={(el) => (section = el)}>
      <div class="stage-fit">
        <div class="stage-box" ref={(el) => (box = el)}>
          <iframe
            class="stage-frame"
            title={S.stage}
            ref={(el) => {
              // プレイヤー内をクリックして iframe がフォーカスを持っていても Studio のショートカット（再生制御、文字サイズ変更、⌘P など）が効くよう、
              // プレイヤー側からキー入力が転送される（stageInput）。デスクトップ版のメニュー操作による ⌘+ などもフォーカス中のプレイヤー経由で処理される
              frame = el;
            }}
          />
          {/* まだプレビュー対象が無い状態（起動直後にコメント行へカーソルがある場合など）では、暗転のままにせず案内文を表示する */}
          <div class="stage-overlay stage-empty" hidden={!props.empty()}>
            <span>{S.stageEmpty}</span>
          </div>
          <div class="stage-overlay" hidden={!props.disconnected()}>
            <b role="status">{S.stageDisconnected}</b>
            <button type="button" class="ghost" onClick={() => props.retry()}>{S.stageRetry}</button>
          </div>
          <div class="stage-away" hidden={!popped()}>
            <b>{S.stagePoppedOut}</b>
            <span class="stage-away-actions">
              <button type="button" onClick={() => focusPopup()}>
                {S.stagePopupFocus}
              </button>
              <button type="button" onClick={() => props.popIn()}>
                {S.stagePopIn}
              </button>
            </span>
          </div>
          <span class="stage-paused" hidden={!props.paused()}>
            {S.stagePaused}
          </span>
          {/* コンテナ上に重ねるオーバーレイ（iframe を再生成しないよう iframe の後続兄弟要素として配置する） */}
          {props.overlay?.()}
        </div>
      </div>
      {/* プレビュー下部の操作バー: 左に一時停止・消音・追従、右にデバイス選択・スクリーンショット・別ウィンドウ・全画面を配置 */}
      <div class="stage-controls" role="group" aria-label={S.stageControls}>
        <IconControl
          action="pause"
          icon={props.paused() ? "play" : "pause"}
          label={props.paused() ? S.stageResume : S.stagePause}
          description={props.paused() ? S.stageResumeTitle : S.stagePauseTitle}
          pressed={props.paused()}
          onAction={props.action}
        />
        <IconControl action="mute" icon={props.muted() ? "soundOff" : "sound"} label={S.stageMute} description={props.muted() ? S.stageUnmuteTitle : S.stageMuteTitle} pressed={props.muted()} onAction={props.action} />
        <FollowButton follow={props.follow()} action={props.action} />
        {/* 画面固有の追加コントロールを差し込むスロット */}
        <span class="stage-controls-slot">{props.controls?.()}</span>
        <span class="spacer" />
        <select class="stage-device" title={S.stageDevice} aria-label={S.stageDevice} onChange={(e) => props.pickDevice(e.currentTarget.value as DeviceId)}>
          <For each={DEVICES}>
            {(d) => (
              <option value={d.id} selected={d.id === props.device()}>
                {S.stageDevices[d.id]!}
              </option>
            )}
          </For>
        </select>
        {/* スクリーンショットボタンは省スペースのためアイコンのみ表示（名称は aria-label とツールチップで提示） */}
        <button
          type="button"
          class="stage-btn stage-shot"
          disabled={props.shotBusy() === true}
          aria-busy={props.shotBusy() === null ? undefined : props.shotBusy() ? "true" : "false"}
          title={props.shotBusy() ? S.shot.busy : S.shot.take}
          aria-label={props.shotBusy() ? S.shot.busy : S.shot.take}
          onClick={() => props.action("shot")}
        >
          <Icon name="camera" />
        </button>
        {/* 操作バーが 1 行に収まるようアイコンのみ表示（名称は aria-label とツールチップで提示） */}
        <button
          type="button"
          class="stage-btn stage-popout"
          aria-pressed={popped() ? "true" : "false"}
          aria-label={popped() ? S.stagePopIn : S.stagePopOut}
          title={popped() ? S.stagePopInTitle : S.stagePopOutTitle}
          onClick={() => props.action("popout")}
        >
          <Icon name={popped() ? "popin" : "popout"} />
        </button>
        <IconControl
          action="fullscreen"
          icon={fullscreen() ? "fullscreenExit" : "fullscreen"}
          label={fullscreen() ? S.stageFullscreenExit : S.stageFullscreen}
          description={fullscreen() ? S.stageFullscreenExitTitle : S.stageFullscreenTitle}
          pressed={fullscreen()}
          hidden={popped()}
          onAction={props.action}
        />
      </div>
      <p class="stage-tag" title={props.tag() ?? undefined}>
        {props.tag() ?? ""}
      </p>
    </section>
  );
  // DOM 要素生成後（マウント前）に StageLink を親へ渡し、親側で初期 URL を設定して初回ロードを 1 回だけ行う
  props.link(link);
  return view;
}

/** カーソル追従トグルボタン。follow が null の間は非表示とする（タイムライン画面のプレビューでは追従機能を使用しない）。 */
function FollowButton(props: { follow: boolean | null; action(action: StageAction): void }) {
  const label = () => (props.follow === null ? undefined : S.stageFollow);
  const description = () => (props.follow === null ? undefined : props.follow ? `${S.stageFollowTitle} ${S.stageFollowOffTitle}` : S.stageFollowTitle);
  return (
    <button
      type="button"
      class="stage-btn stage-follow"
      aria-pressed={props.follow === null ? undefined : props.follow ? "true" : "false"}
      aria-label={label()}
      aria-description={description()}
      data-tooltip={props.follow === null ? undefined : `${label()}\n${description()}`}
      onClick={() => props.action("follow")}
    >
      {props.follow !== null && <Icon name="cursorSync" />}
    </button>
  );
}

/**
 * プレビュー拡大トグルボタン（右ペインのヘッダーに配置）。large が null の間はラベルとツールチップを付与しない。
 */
export function LargeButton(props: { large: Accessor<boolean | null>; action(): void }) {
  return (
    <button
      type="button"
      // 右ペインヘッダーのツールボタン（panel-tool）として配置する
      class="stage-btn stage-large panel-tool"
      aria-pressed={props.large() === null ? undefined : props.large() ? "true" : "false"}
      title={props.large() === null ? undefined : props.large() ? S.stageSmallTitle : S.stageLargeTitle}
      onClick={() => props.action()}
    >
      {props.large() === null ? "" : props.large() ? S.stageSmall : S.stageLarge}
    </button>
  );
}
