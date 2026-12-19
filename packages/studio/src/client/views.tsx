import { createComponent, createEffect, createSignal, Errored, flush as flushSolid, getOwner, runWithOwner, Show, type Accessor, type Component, type Owner, type Setter } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { StudioContext, StudioPlugin, StudioProject, StudioView, StudioViewInstance } from "../plugin.ts";
import { STUDIO_PLUGIN_API_VERSION } from "../plugin-version.ts";
import { mountWithOwner, withOwner } from "./plugin-owner.ts";
import { pluginServer } from "./plugin-server.ts";
import { S, studioLanguage } from "./strings.ts";

/**
 * 組み込みタブ画面コンポーネントへ渡される共通プロパティ（プラグイン用の `StudioContext` に相当し、`ViewHost` が生成）。
 * 各プロパティは不変値または呼び出し時点の最新値を返す非リアクティブ関数であり、コンポーネント初期化時に安全に参照できる。
 */
export interface ScreenProps {
  /** 画面のルートコンテナ要素（`section.view-surface`、フォーカス判定やファイルドロップ受付に使用）。 */
  host: HTMLElement;
  /** 画面内での状態遷移前に呼び出し、現在のサブ位置を「戻る」履歴に記録する。 */
  remember(): void;
  /** 最新のプロジェクト情報を返す（リアクティブ購読は作らない）。 */
  project(): StudioProject;
  /** プロジェクト構造（ファイル一覧・キャスト・素材一覧）更新時のリスナーを登録し、解除関数を返す。 */
  onProjectChanged(listener: () => void): () => void;
  /** プロジェクトデータ（`data/*.json`）外部変更時のリスナーを登録し、解除関数を返す。 */
  onDataChanged(listener: (name: string) => void): () => void;
  readData: StudioContext["readData"];
  writeData: StudioContext["writeData"];
  assetUrl: StudioContext["assetUrl"];
  notify(text: string): void;
  /** 画面ライフサイクルフック（`show`・`hide`・`flush`・`refresh`・`navState`・`restoreNav`）を登録する（初期化時に1度呼ぶ）。 */
  handle(instance: StudioViewInstance): void;
}

/**
 * 組み込み画面の Solid コンポーネント定義と、マウント時にコンテナへ付与する CSS クラス配列。
 * 不要なリアクティブ Proxy 化を避けるため JSX スプレッドは使わず、`ScreenProps` オブジェクトをそのまま渡して生成する。
 */
export interface Screen {
  component: Component<ScreenProps>;
  class: readonly string[];
}

/** 組み込み画面コンポーネントを保持するラッパーインターフェース。 */
export interface BuiltinScreen {
  screen: Screen;
}

/**
 * 組み込み画面定義（キャラクター・素材・フローチャート・自動データフォームなど）。
 * プラグイン画面（`StudioView`）の `mount` の代わりに Solid コンポーネント `screen` を持ち、`ViewHost` がルートツリー内にマウントする。
 */
export type BuiltinView = Omit<StudioView, "mount"> & BuiltinScreen;
/** `ViewHost` が管理する画面定義（組み込み画面またはプロジェクトプラグイン画面）。 */
export type HostedView = StudioView | BuiltinView;
/** 組み込み画面を含められる拡張プラグイン定義（自動データフォームの「データ」グループ用）。 */
export type HostedPlugin = Omit<StudioPlugin, "views"> & { views?: readonly HostedView[] };

/** `StudioContext` から組み込み画面コンポーネント用の `ScreenProps` を構築する。 */
function screenProps(host: HTMLElement, ctx: StudioContext, handle: (instance: StudioViewInstance) => void): ScreenProps {
  return {
    host,
    remember: () => ctx.remember(),
    project: () => ctx.project,
    onProjectChanged: (listener) => ctx.onProjectChanged(listener),
    onDataChanged: (listener) => ctx.onDataChanged(listener),
    readData: (name) => ctx.readData(name),
    writeData: (name, text, baseHash) => ctx.writeData(name, text, baseHash),
    assetUrl: (kind, path) => ctx.assetUrl(kind, path),
    notify: (text) => ctx.notify(text),
    handle,
  };
}

/** 上部バー（またはプラグインサイドバー）で切り替える各サブ画面1つ分の管理スロット。 */
export interface ViewSlot {
  view: HostedView;
  /** この画面を提供したプロジェクトプラグイン名（標準組み込み画面では `null`、`ctx.server` のルーティングに使用）。 */
  plugin: string | null;
  /** タブに表示する画面タイトル。 */
  title: string;
  /** コンテナ内にマウントする組み込み画面定義（プラグイン画面では `null` となり `mount(el, ctx)` で描画）。 */
  screen: Screen | null;
  /** 現在アクティブな前面画面か（タブの選択クラス・`aria-current` およびコンテナの `hidden` に反映）。 */
  on: Accessor<boolean>;
  /** 画面マウント時に発生した例外メッセージ（コンテナ内にエラー表示する）。 */
  error: Accessor<string | null>;
  /** 初回オープン済みか（初回表示時に `true` となり以降はアンマウントせず `hidden` で切り替える）。 */
  opened: Accessor<boolean>;
  /** タブのツールチップ・折りたたみ非表示フラグ・バッジ文字列を返す（リアクティブ値を参照可能）。 */
  tab(): { tip?: string; hidden: boolean; badge?: string };
  /** タブクリック時の画面選択ハンドラ。 */
  select(): void;
  /** 画面内遷移前の履歴記録コールバック。 */
  remember(): void;
  /** プロジェクトプラグイン画面の `mount` を実行する（コンテナ表示後に未マウントなら1回だけ実行）。 */
  mount(): void;
  /** 画面コンテナ DOM 要素（`HostedSurface` の `ref` で設定）。 */
  el: HTMLElement | null;
  /** `HostedSurface` のリアクティブ Owner（プラグイン UI ヘルパー `splitter`・`assetField` のスコープ親として使用）。 */
  owner: Owner | null;
  instance: StudioViewInstance | null;
  mounted: boolean;
  /** 現在表示状態として通知済みか（`show()` / `hide()` フックを過不足なく1回ずつ呼ぶためのフラグ）。 */
  shown: boolean;
}

/**
 * サブ画面群の統合ホスト（タブ・サーフェス状態管理と、オープン済み画面へのライフサイクル配信）。
 * 初回表示時に遅延マウントし、未保存変更のフラッシュ・プロジェクト再読み込み・データ変更通知を配信する。画面内の例外は捕捉して通知に表示する。
 */
export interface ViewHost {
  /** タブ順の画面 ID 一覧。 */
  readonly ids: string[];
  /** 指定 ID の画面コンテナ DOM 要素を返す（未マウント時は `null`）。 */
  surface(id: string): HTMLElement | null;
  /** 指定 ID の画面タイトルを返す。 */
  title(id: string): string;
  has(id: string): boolean;
  /** 指定 ID の画面を前面に表示する（`null` なら全サブ画面を非表示にし、初回ならこの呼び出し内でマウントを完了させる）。 */
  show(id: string | null): void;
  /** 戻る・進む履歴用の画面内部状態を返す（非対応または未オープン画面では `undefined`）。 */
  navState(id: string): unknown;
  /** 戻る・進む操作時に画面内部状態を復元する。 */
  restoreNav(id: string, state: unknown): void;
  /** オープン済みの全画面の未保存変更をフラッシュする（失敗した画面があればそのエラー理由で reject する）。 */
  flush(): Promise<void>;
  /** オープン済み画面を再読み込みする（`id` 指定時はその画面のみ再読み込み: `view/reload`）。 */
  refresh(id?: string): Promise<void>;
  /** プロジェクトデータファイルの外部変更をオープン済み画面へ通知する。 */
  dataChanged(name: string): void;
  /** プロジェクト構造（ファイル・キャスト・素材一覧）の更新を通知する。 */
  projectChanged(): void;
  /**
   * 画面・右ペイン拡張・コマンドへ渡す `StudioContext` を生成する（`plugin` はプラグイン名、標準画面は `null`）。
   */
  contextFor(plugin: string | null, remember?: () => void): StudioContext;
  /** 指定 ID の内部スロット情報を返す（`HostedTab` / `HostedSurface` 描画用）。 */
  slot(id: string): ViewSlot | undefined;
}

/**
 * サブ画面ホストを生成する（Studio ルートの Owner スコープ下で呼び出し、タブとサーフェス自体は `HostedTab` / `HostedSurfaces` で配置する）。
 */
export function createViewHost(
  views: (HostedView & { plugin?: string })[],
  ctx: Omit<StudioContext, "onDataChanged" | "onProjectChanged" | "remember" | "server" | "stream">,
  select: (id: string) => void,
  report: (text: string) => void,
  remember: (id: string) => void = () => {},
  tabOf: (id: string) => { tip?: string; hidden: boolean; badge?: string } = () => ({ hidden: false }),
): ViewHost {
  const slots = new Map<string, ViewSlot & { setOn: Setter<boolean>; setError: Setter<string | null>; setOpened: Setter<boolean> }>();
  const dataListeners = new Set<(name: string) => void>();
  const projectListeners = new Set<() => void>();
  /** 生成時点のルート Owner（コマンドや補完ハンドラに渡すコンテキストの親スコープとして保持）。 */
  const rootOwner = getOwner();

  for (const view of views) {
    if (slots.has(view.id)) {
      report(S.views.duplicate(view.id));
      continue;
    }
    const [on, setOn] = createSignal(false);
    const [error, setError] = createSignal<string | null>(null);
    const [opened, setOpened] = createSignal(false);
    const id = view.id;
    slots.set(id, {
      view,
      plugin: view.plugin ?? null,
      title: pluginTitle(view),
      screen: "screen" in view ? view.screen : null,
      on,
      error,
      opened,
      tab: () => tabOf(id),
      select: () => select(id),
      remember: () => remember(id),
      mount: () => {
        const m = slots.get(id)!;
        if (!m.mounted && !m.screen) mountPlugin(m);
      },
      el: null,
      owner: null,
      instance: null,
      mounted: false,
      shown: false,
      setOn,
      setError,
      setOpened,
    });
  }

  const call = (m: ViewSlot, fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      report(`${m.title}: ${message(e)}`);
    }
  };

  const host: ViewHost = {
    ids: [...slots.keys()],
    surface: (id) => slots.get(id)?.el ?? null,
    title: (id) => slots.get(id)?.title ?? id,
    has: (id) => slots.has(id),
    show(id) {
      type InternalSlot = ViewSlot & { setOn: Setter<boolean>; setError: Setter<string | null>; setOpened: Setter<boolean> };
      const toHide: InternalSlot[] = [];
      let toShow: InternalSlot | null = null;
      let toShowWas = false;
      for (const [key, m] of slots) {
        const on = key === id;
        const was = m.shown;
        m.shown = on;
        if (on) {
          toShow = m;
          toShowWas = was;
        } else {
          m.setOn(false);
          if (was) toHide.push(m);
        }
      }
      if (toShow) toShow.setOn(true);
      // 非表示化と表示化を1回の同期描画でまとめ、前後2画面が一瞬同時に並ぶのを防ぐとともに、
      // 表示先コンテナが実サイズを持った状態で mount されるようにする
      flushSolid();
      for (const m of toHide) call(m, () => m.instance?.hide?.());
      if (toShow) {
        // effect 内からの呼び出しで flush が保留された場合でも、show() が返る前に確実にマウントさせる
        toShow.mount();
        if (!toShow.mounted && toShow.screen) {
          // 初回オープン時に組み込み画面の CSS クラスをコンテナへ付与する
          toShow.mounted = true;
          toShow.el?.classList.add(...toShow.screen.class);
          toShow.setOpened(true);
          // コンポーネント本体を同期評価して ctx.handle の登録を完了させてから instance.show() を呼ぶ
          flushSolid();
        }
        if (!toShowWas) call(toShow, () => toShow!.instance?.show?.());
      }
    },
    navState(id) {
      const m = slots.get(id);
      try {
        return m?.instance?.navState?.();
      } catch (e) {
        report(`${m!.title}: ${message(e)}`);
        return undefined;
      }
    },
    restoreNav(id, state) {
      const m = slots.get(id);
      if (m) call(m, () => m.instance?.restoreNav?.(state));
    },
    async flush() {
      for (const m of slots.values()) if (m.instance?.flush) await m.instance.flush();
    },
    async refresh(id) {
      for (const m of slots.values()) {
        if (id !== undefined && m.view.id !== id) continue;
        if (!m.instance?.refresh) continue;
        try {
          await m.instance.refresh();
        } catch (e) {
          report(`${m.title}: ${message(e)}`);
        }
      }
    },
    dataChanged(name) {
      for (const l of dataListeners) {
        try {
          l(name);
        } catch (e) {
          report(message(e));
        }
      }
    },
    projectChanged() {
      for (const l of projectListeners) {
        try {
          l();
        } catch (e) {
          report(message(e));
        }
      }
    },
    contextFor(plugin, remember = () => {}) {
      const base = ctx;
      return withOwner(
        {
          ...base,
          get project() {
            return base.project;
          },
          onDataChanged: (listener) => {
            dataListeners.add(listener);
            return () => dataListeners.delete(listener);
          },
          onProjectChanged: (listener) => {
            projectListeners.add(listener);
            return () => projectListeners.delete(listener);
          },
          remember,
          apiVersion: STUDIO_PLUGIN_API_VERSION,
          language: studioLanguage(),
          ...pluginServer(plugin),
        } satisfies StudioContext,
        rootOwner,
      );
    },
    slot: (id) => slots.get(id),
  };

  /** プラグイン画面の `mount(el, ctx)` を初回表示後に実行する。 */
  const mountPlugin = (m: ViewSlot & { setError: Setter<string | null> }): void => {
    const view = m.view;
    const el = m.el;
    if (!("mount" in view) || !el) return;
    m.mounted = true;
    // プラグイン画面内で生成される UI ヘルパー（splitter・assetField）をサーフェス自身の Owner 配下に紐づける
    const c = withOwner(host.contextFor(m.plugin, () => m.remember()), m.owner);
    // プラグインが mount 内で状態を書き換えてもリアクティブ違反にならないよう Owner スコープ外（null）で呼び出す
    runWithOwner(null, () => {
      try {
        m.instance = mountWithOwner(m.owner, () => view.mount(el, c)) ?? null;
      } catch (e) {
        // mount 途中で例外が投げられた場合は中途半端に作られた DOM をクリアし、エラーメッセージのみを表示する
        // （プラグイン用 ViewSurface は末尾へのテキスト挿入のみ行うため textContent クリア後もエラー表示が可能）
        el.textContent = "";
        m.setError(S.views.failed(m.title, message(e)));
      }
    });
  };
  return host;
}

/** `ViewHost` 管理画面の切替タブボタン（上部バーおよびプラグインタブ左サイドバーに配置）。 */
export function HostedTab(props: { host: ViewHost; id: string; class?: string }) {
  const m = props.host.slot(props.id)!;
  return <ViewTab class={props.class} title={m.title} tip={m.tab().tip} hidden={m.tab().hidden} badge={m.tab().badge} on={m.on()} select={() => m.select()} />;
}

/**
 * `ViewHost` 管理画面のサーフェスコンテナ。組み込み画面は初回オープン時に内部コンポーネントをマウントし、
 * プラグイン画面はコンテナ表示後に `mount(el, ctx)` を呼び出してプラグイン自身に描画させる。
 */
export function HostedSurface(props: { host: ViewHost; id: string }) {
  const host = props.host;
  const m = host.slot(props.id)!;
  // プラグイン UI ヘルパー用の親 Owner を記録し、コンテナ破棄時に一緒にクリーンアップされるようにする
  m.owner = getOwner();
  const screen = m.screen;
  if (!screen) {
    // 表示状態になったらプラグイン画面をマウントする（show() の同期 flush 中に走り、show() 完了までに初期化される）
    createEffect(
      () => m.on(),
      (on) => {
        if (on) m.mount();
      },
    );
  }
  // 一度マウントした組み込み画面は破棄せず維持し、hidden 属性の切り替えでスクロール位置や入力状態を保つ
  const body = screen
    ? () => (
        <Show when={m.opened()}>
          <ScreenBody screen={screen} title={m.title} props={() => screenPropsOf(host, m)} />
        </Show>
      )
    : undefined;
  return <ViewSurface id={m.view.id} on={m.on()} error={m.error()} body={body} surfaceRef={(el) => (m.el = el)} />;
}

/** 登録されている全サブ画面の `HostedSurface` をタブ順に並べて描画する。 */
export function HostedSurfaces(props: { host: ViewHost }) {
  return <>{props.host.ids.map((id) => <HostedSurface host={props.host} id={id} />)}</>;
}

/** スロットに対応する組み込み画面用の `ScreenProps` を生成する。 */
function screenPropsOf(host: ViewHost, m: ViewSlot): ScreenProps {
  return screenProps(m.el!, host.contextFor(m.plugin, () => m.remember()), (instance) => (m.instance = instance));
}

/** タブボタンのプレゼンテーションコンポーネント（ラベル・ツールチップ・非表示状態・件数バッジを描画）。 */
export function ViewTab(props: { class?: string | undefined; title: string; tip?: string | undefined; hidden?: boolean; badge?: string | undefined; on: boolean; select(): void }) {
  return (
    <button type="button" class={[props.class ?? "tab", { on: props.on }]} title={props.tip} hidden={props.hidden ?? false} aria-current={props.on ? "page" : undefined} onClick={() => props.select()}>
      {props.title}
      <span class="badge is-accent" hidden={!props.badge}>
        {props.badge ?? ""}
      </span>
    </button>
  );
}

/**
 * 画面サーフェスの外枠 `<section>` コンポーネント。プラグイン画面では `mount` が DOM を直接操作するため子マーカーを置かずエラー時のみ表示し、
 * 組み込み画面では `body`（`<Show>` ラッパー）を内部に配置する。
 */
export function ViewSurface(props: { id: string; on: boolean; error: string | null; body?: (() => JSX.Element) | undefined; surfaceRef?(el: HTMLElement): void }) {
  const error = () => <Show when={props.error}>{(text) => <p class="view-error">{text()}</p>}</Show>;
  // プラグイン画面が el.textContent = "" 等で中身を書き換えても壊れないよう、エラー発生時のみ末尾へ要素を追加する
  const body = props.body;
  if (!body) {
    return (
      <section class="view-surface" hidden={!props.on} data-view={props.id} ref={(el) => props.surfaceRef?.(el)}>
        {error()}
      </section>
    );
  }
  return (
    <section class="view-surface" hidden={!props.on} data-view={props.id} ref={(el) => props.surfaceRef?.(el)}>
      {body()}
      {error()}
    </section>
  );
}

/** 組み込み画面を `ErrorBoundary` 付きで描画し、描画時例外もプラグイン `mount` 失敗と同じエラー表示に揃える。 */
function ScreenBody(props: { screen: Screen; title: string; props: () => ScreenProps }) {
  return (
    <Errored fallback={(e) => <p class="view-error">{S.views.failed(props.title, message(e()))}</p>}>
      {createComponent(props.screen.component, props.props())}
    </Errored>
  );
}

/** プラグイン画面・ペイン・コマンドの表示タイトルを返す（英語 UI かつ `titleEn` 定義時は英語名を優先）。 */
export const pluginTitle = (x: { title: string; titleEn?: string }): string => (studioLanguage() === "en" ? (x.titleEn ?? x.title) : x.title);

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
